// Run with: node --test   (from lambda/reframe-custom-cmaf-handler)
//
// start-rekognition always stages the Mimir rendition for Rekognition (its
// cross-account S3 read is not documented), and also returns inPlaceVideoUri
// for the scene encodes when SOURCE_MEDIA_BUCKETS lists the bucket and
// HeadObject succeeds; '' otherwise. S3 and Rekognition are in-process fakes
// and fetch is stubbed, so nothing reaches AWS.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let s3Calls;
let s3Send;
let rekognitionInput;
const cmd = (name) => class { constructor(input) { this.input = input; this.name = name; } };
const fakes = {
  '@aws-sdk/client-s3': {
    S3Client: class { async send(c) { s3Calls.push(c); return s3Send(c); } },
    GetObjectCommand: cmd('GetObject'),
    PutObjectCommand: cmd('PutObject'),
    DeleteObjectsCommand: cmd('DeleteObjects'),
    ListObjectsV2Command: cmd('ListObjectsV2'),
    HeadObjectCommand: cmd('HeadObject'),
  },
  '@aws-sdk/client-rekognition': {
    RekognitionClient: class { async send(c) { rekognitionInput = c.input; return { JobId: 'rk-1' }; } },
    StartSegmentDetectionCommand: cmd('StartSegmentDetection'),
    GetSegmentDetectionCommand: cmd('GetSegmentDetection'),
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const HIGHRES = 'https://example-upload-stna-1234-us-east-1.s3.us-east-1.amazonaws.com/upload/News%20Clips/STNA/Clip_1.mp4?X-Amz-Signature=sig';
const start = (extra = {}) => handler({ action: 'start-rekognition', itemId: 'item', sourceVideoUri: HIGHRES, executionTimestamp: 7, sourceRendition: 'highRes', ...extra });

let handler;
let fetches;
const originalFetch = global.fetch;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);
before(() => {
  process.env.STAGING_BUCKET = 'staging-bucket';
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  s3Calls = [];
  s3Send = () => ({ ContentLength: 1000 });
  fetches = 0;
  process.env.SOURCE_MEDIA_BUCKETS = JSON.stringify(['example-upload-*']);
  global.fetch = async () => { fetches += 1; return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1]).buffer }; };
});
after(() => {
  global.fetch = originalFetch;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
  delete process.env.SOURCE_MEDIA_BUCKETS;
});

describe('reframe-custom-cmaf-handler start-rekognition', () => {
  it('stages for Rekognition and returns the original in place for the encodes', async () => {
    const out = await start();
    assert.equal(out.stagedVideoUri, 's3://staging-bucket/reframe-custom/item/7/source.mp4');
    assert.equal(out.inPlaceVideoUri, 's3://example-upload-stna-1234-us-east-1/upload/News Clips/STNA/Clip_1.mp4');
    assert.deepEqual(rekognitionInput.Video.S3Object, { Bucket: 'staging-bucket', Name: 'reframe-custom/item/7/source.mp4' });
    assert.deepEqual(s3Calls.map((c) => [c.name, c.input.Bucket]), [['PutObject', 'staging-bucket'], ['HeadObject', 'example-upload-stna-1234-us-east-1']]);
    assert.equal(fetches, 1);
  });

  it('blank SOURCE_MEDIA_BUCKETS: no HeadObject and no in-place URI (as before)', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '[]';
    const out = await start();
    assert.equal(out.inPlaceVideoUri, '');
    assert.deepEqual(s3Calls.map((c) => c.name), ['PutObject']);
  });

  it('an unlisted bucket: no HeadObject and no in-place URI', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = JSON.stringify(['media-archive']);
    const out = await start();
    assert.equal(out.inPlaceVideoUri, '');
    assert.deepEqual(s3Calls.map((c) => c.name), ['PutObject']);
  });

  it('HeadObject 403: the encodes use the staged copy', async () => {
    s3Send = (c) => { if (c.name === 'HeadObject') throw Object.assign(new Error('Forbidden'), { name: '403' }); return {}; };
    const out = await start();
    assert.equal(out.inPlaceVideoUri, '');
  });

  it('an s3:// source is used as is, with no in-place URI', async () => {
    const out = await start({ sourceVideoUri: 's3://some-bucket/a.mp4' });
    assert.equal(out.stagedVideoUri, 's3://some-bucket/a.mp4');
    assert.equal(out.inPlaceVideoUri, '');
    assert.equal(fetches, 0);
  });

  it('logs no pre-signed query string', async () => {
    const lines = [];
    console.log = (...a) => { lines.push(a.map(String).join(' ')); };
    try { await start(); } finally { console.log = () => {}; }
    assert.ok(lines.some((l) => l.includes('"source":"direct-s3"')), lines.join('\n'));
    assert.ok(lines.some((l) => l.includes('"source":"staged-from-highres"')), lines.join('\n'));
    assert.ok(lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));
  });
});

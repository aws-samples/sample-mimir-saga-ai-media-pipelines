// Run with: node --test   (from lambda/embedding-trigger-handler)
//
// check-access decides whether the Rough Cut EnsureEmbeddings step reads the
// original in place; start sends the video format to Nova embeddings and
// always writes the output to the staging bucket. The AWS SDK modules are
// in-process fakes, so nothing reaches AWS.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let sent;
let headResult;
class Command { constructor(input) { this.input = input; } }
const fakes = {
  '@aws-sdk/client-bedrock-runtime': {
    BedrockRuntimeClient: class { async send(cmd) { sent.push(cmd); return { invocationArn: 'arn:test:invocation' }; } },
    StartAsyncInvokeCommand: class extends Command {},
    GetAsyncInvokeCommand: class extends Command {},
  },
  '@aws-sdk/client-s3': {
    S3Client: class {
      async send(cmd) {
        sent.push(cmd);
        const r = typeof headResult === 'function' ? headResult(cmd.input) : headResult;
        if (r instanceof Error) throw r;
        return r;
      }
    },
    HeadObjectCommand: class extends Command {},
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const originalLog = console.log;
let handler;

before(() => {
  process.env.VIDEO_STAGING_BUCKET = 'test-staging-bucket';
  console.log = () => {};
  ({ handler } = require('./index.js'));
});

after(() => {
  console.log = originalLog;
  Module._load = originalLoad;
  delete process.env.VIDEO_STAGING_BUCKET;
  delete process.env.SOURCE_MEDIA_BUCKETS;
});

beforeEach(() => {
  sent = [];
  headResult = { ContentLength: 141e6 };
  process.env.SOURCE_MEDIA_BUCKETS = '[]';
});

describe('check-access', () => {
  it('blank: HeadObject only, as before (any bucket, any size)', async () => {
    headResult = { ContentLength: 3e9 };
    assert.deepEqual(await handler({ action: 'check-access', s3Uri: 's3://any/clip.mxf' }), { accessible: true, s3Uri: 's3://any/clip.mxf' });
    assert.equal(sent.length, 1);
  });

  it('set: a listed .mov within 2 GB is read in place and carries its format', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]';
    assert.deepEqual(await handler({ action: 'check-access', s3Uri: 's3://example-upload-a/x/clip.mov' }),
      { accessible: true, s3Uri: 's3://example-upload-a/x/clip.mov', source: 'direct-s3', format: 'mov' });
  });

  it('set: unlisted bucket and .mxf get no HeadObject; over 2 GB or a failed HeadObject is not in place', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]';
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://other/clip.mov' })).accessible, false);
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://example-upload-a/clip.mxf' })).accessible, false);
    assert.equal(sent.length, 0);
    headResult = { ContentLength: 2e9 + 1 };
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://example-upload-a/clip.mov' })).accessible, false);
    headResult = Object.assign(new Error('denied'), { name: 'Forbidden' });
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://example-upload-a/clip.mov' })).accessible, false);
  });

  const PROXY = 'https://example-proxy-stnb-5678-us-east-1.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc';
  async function logged(fn) {
    const lines = [];
    console.log = (...a) => { lines.push(a.join(' ')); };
    try { return { result: await fn(), lines }; } finally { console.log = () => {}; }
  }

  it('blank: a proxy URL is ignored (HeadObject on the original only)', async () => {
    assert.deepEqual(await handler({ action: 'check-access', s3Uri: 's3://any/clip.mov', proxyUrl: PROXY }), { accessible: true, s3Uri: 's3://any/clip.mov' });
    assert.deepEqual(sent.map((c) => c.input), [{ Bucket: 'any', Key: 'clip.mov' }]);
  });

  it('set: the proxy in a listed bucket comes first (mp4), with no signature in the log', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*","example-proxy-*"]';
    const { result, lines } = await logged(() => handler({ action: 'check-access', s3Uri: 's3://example-upload-a/x/clip.mov', proxyUrl: PROXY }));
    assert.deepEqual(result, { accessible: true, s3Uri: 's3://example-proxy-stnb-5678-us-east-1/item-1/proxy_1.mp4', source: 'proxy-in-place', format: 'mp4' });
    assert.deepEqual(sent.map((c) => c.input), [{ Bucket: 'example-proxy-stnb-5678-us-east-1', Key: 'item-1/proxy_1.mp4' }]);
    assert.ok(lines.length > 0 && lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));
  });

  it('set: a proxy that fails HeadObject or is outside the list falls back to the original', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*","example-proxy-*"]';
    const original = { accessible: true, s3Uri: 's3://example-upload-a/x/clip.mov', source: 'direct-s3', format: 'mov' };
    headResult = ({ Bucket }) => (Bucket.startsWith('example-proxy') ? Object.assign(new Error('denied'), { name: 'Forbidden' }) : { ContentLength: 141e6 });
    const { result, lines } = await logged(() => handler({ action: 'check-access', s3Uri: 's3://example-upload-a/x/clip.mov', proxyUrl: PROXY }));
    assert.deepEqual(result, original);
    assert.deepEqual(sent.map((c) => c.input.Bucket), ['example-proxy-stnb-5678-us-east-1', 'example-upload-a']);
    assert.ok(lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]';
    sent = [];
    assert.deepEqual(await handler({ action: 'check-access', s3Uri: 's3://example-upload-a/x/clip.mov', proxyUrl: PROXY }), original);
    assert.deepEqual(sent.map((c) => c.input.Bucket), ['example-upload-a']);
  });
});

describe('start', () => {
  const videoOf = (cmd) => cmd.input.modelInput.segmentedEmbeddingParams.video;

  it('sends mp4 for the staged proxy and writes output to the staging bucket only', async () => {
    await handler({ action: 'start', s3Uri: 's3://test-staging-bucket/videos/i/1.mp4', itemId: 'i' });
    assert.equal(videoOf(sent[0]).format, 'mp4');
    assert.equal(sent[0].input.outputDataConfig.s3OutputDataConfig.s3Uri, 's3://test-staging-bucket/embeddings/i/');
  });

  it('sends the original\'s format when it is one Nova reads, else mp4', async () => {
    await handler({ action: 'start', s3Uri: 's3://example-upload-a/clip.mov', itemId: 'i', format: 'mov', source: 'direct-s3' });
    await handler({ action: 'start', s3Uri: 's3://example-upload-a/clip.mov', itemId: 'i', format: 'mxf' });
    assert.equal(videoOf(sent[0]).format, 'mov');
    assert.equal(videoOf(sent[0]).source.s3Location.uri, 's3://example-upload-a/clip.mov');
    assert.equal(sent[0].input.outputDataConfig.s3OutputDataConfig.s3Uri, 's3://test-staging-bucket/embeddings/i/');
    assert.equal(videoOf(sent[1]).format, 'mp4');
  });
});

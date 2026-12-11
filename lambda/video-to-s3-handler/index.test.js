// Run with: node --test   (from lambda/video-to-s3-handler)
//
// The Summarize/Chapterize Transcribe fallback downloads the Mimir proxy. An
// item Mimir is still processing has none yet, and the error says so. With
// SOURCE_MEDIA_BUCKETS set, Embed and Rough Cut get the Mimir proxy object in
// place (source 'proxy-in-place'), else the original (source 'direct-s3'),
// when it is readable and within the consumer's limits; nothing is written
// then. The AWS SDK modules are in-process fakes
// and fetch is stubbed, so nothing reaches AWS or Mimir.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let uploads;
let heads;
let headResult;
const fakes = {
  '@aws-sdk/client-s3': {
    S3Client: class {
      async send(cmd) {
        heads.push(cmd.input);
        const r = typeof headResult === 'function' ? headResult(cmd.input) : headResult;
        if (r instanceof Error) throw r;
        return r;
      }
    },
    HeadObjectCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/lib-storage': {
    Upload: class {
      constructor(opts) { this.opts = opts; }
      async done() { uploads.push(this.opts.params); }
    },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const ITEM_ID = '00000000-0000-4000-8000-000000000001';
const PROXY = 'https://media.example.com/p.mp4';
const ORIGINAL = { ingestSourceS3Bucket: 'example-upload-stna-1234-us-east-1', ingestSourceFullPath: 'media/clip.mov' };
const originalFetch = global.fetch;
const originalLog = console.log;
let handler;
let fetched;

before(() => {
  process.env.VIDEO_STAGING_BUCKET = 'test-staging-bucket';
  global.fetch = async (url) => { fetched.push(url); return { ok: true, status: 200, body: 'BYTES' }; };
  console.log = () => {};
  ({ handler } = require('./index.js'));
});

after(() => {
  global.fetch = originalFetch;
  console.log = originalLog;
  Module._load = originalLoad;
  delete process.env.VIDEO_STAGING_BUCKET;
  delete process.env.SOURCE_MEDIA_BUCKETS;
});

beforeEach(() => {
  fetched = [];
  uploads = [];
  heads = [];
  headResult = { ContentLength: 141 * 1000 * 1000 };
  process.env.SOURCE_MEDIA_BUCKETS = '[]';
});

function assertStaged(out, proxyUrl = PROXY) {
  assert.equal(out.source, 'staged-from-proxy');
  assert.deepEqual(fetched, [proxyUrl]);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].Bucket, 'test-staging-bucket');
  assert.match(out.s3Uri, new RegExp(`^s3://test-staging-bucket/videos/${ITEM_ID}/\\d+\\.mp4$`));
}

describe('video-to-s3-handler', () => {
  for (const proxyUrl of [null, '', undefined]) {
    it(`names an item still processing when proxyUrl is ${JSON.stringify(proxyUrl)}`, async () => {
      await assert.rejects(handler({ id: ITEM_ID, proxyUrl }),
        { message: `Mimir item ${ITEM_ID} is still processing (no proxy yet); retry when it is ready` });
      assert.equal(fetched.length, 0);
    });
  }

  it('requires the item id', async () => {
    await assert.rejects(handler({ proxyUrl: PROXY }), /itemId \(id\) is required/);
  });

  it('streams the proxy to the staging bucket', async () => {
    assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY }));
    assert.equal(heads.length, 0);
  });

  it('blank SOURCE_MEDIA_BUCKETS: stages the proxy with no HeadObject, even with a consumer and an original', async () => {
    for (const consumer of ['transcribe', 'nova-embeddings']) {
      fetched = []; uploads = [];
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer, ...ORIGINAL }));
    }
    assert.equal(heads.length, 0);
  });

  describe('with SOURCE_MEDIA_BUCKETS set', () => {
    beforeEach(() => { process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]'; });

    it('returns the original in place for Nova embeddings and writes nothing', async () => {
      const out = await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'nova-embeddings', ...ORIGINAL });
      assert.deepEqual(out, {
        s3Uri: 's3://example-upload-stna-1234-us-east-1/media/clip.mov',
        bucket: 'example-upload-stna-1234-us-east-1',
        key: 'media/clip.mov',
        source: 'direct-s3',
        format: 'mov',
      });
      assert.deepEqual(heads, [{ Bucket: ORIGINAL.ingestSourceS3Bucket, Key: ORIGINAL.ingestSourceFullPath }]);
      assert.equal(fetched.length, 0);
      assert.equal(uploads.length, 0);
    });

    it('does not need a proxy when the original is readable (no wait for Mimir processing)', async () => {
      const out = await handler({ id: ITEM_ID, proxyUrl: null, consumer: 'nova-embeddings', ...ORIGINAL });
      assert.equal(out.source, 'direct-s3');
    });

    it('stages the proxy for Transcribe when the original is a .mov (not a Transcribe format), with no HeadObject', async () => {
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'transcribe', ...ORIGINAL }));
      assert.equal(heads.length, 0);
    });

    it('reads an .mp4 original in place for Transcribe', async () => {
      const out = await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'transcribe', ...ORIGINAL, ingestSourceFullPath: 'media/clip.MP4' });
      assert.equal(out.source, 'direct-s3');
      assert.equal(out.format, 'mp4');
    });

    it('stages the proxy over the 2 GB limit; exactly 2 GB is read in place', async () => {
      headResult = { ContentLength: 2e9 + 1 };
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'nova-embeddings', ...ORIGINAL }));
      fetched = []; uploads = [];
      headResult = { ContentLength: 2e9 };
      assert.equal((await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'nova-embeddings', ...ORIGINAL })).source, 'direct-s3');
    });

    it('stages the proxy when HeadObject fails', async () => {
      headResult = Object.assign(new Error('Forbidden'), { name: 'Forbidden' });
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'nova-embeddings', ...ORIGINAL }));
    });

    it('skips the HeadObject for a bucket that matches no pattern', async () => {
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'nova-embeddings', ...ORIGINAL, ingestSourceS3Bucket: 'other-bucket' }));
      assert.equal(heads.length, 0);
    });

    it('stages the proxy with forceStage (the retry after the original failed)', async () => {
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'nova-embeddings', forceStage: true, ...ORIGINAL }));
      assert.equal(heads.length, 0);
    });

    it('stages the proxy without a consumer (Summarize/Chapterize callers) or without ingest fields', async () => {
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, ...ORIGINAL }));
      fetched = []; uploads = [];
      assertStaged(await handler({ id: ITEM_ID, proxyUrl: PROXY, consumer: 'nova-embeddings', ingestSourceS3Bucket: '', ingestSourceFullPath: '' }));
      assert.equal(heads.length, 0);
    });
  });
});

describe('proxy first (SOURCE_MEDIA_BUCKETS lists the proxy and original buckets)', () => {
  const S3_PROXY = 'https://example-proxy-stnb-5678-us-east-1.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc';
  const PROXY_OBJECT = { Bucket: 'example-proxy-stnb-5678-us-east-1', Key: 'item-1/proxy_1.mp4' };
  const ORIGINAL_OBJECT = { Bucket: ORIGINAL.ingestSourceS3Bucket, Key: ORIGINAL.ingestSourceFullPath };
  const denyProxy = ({ Bucket }) => (Bucket.startsWith('example-proxy') ? Object.assign(new Error('denied'), { name: 'Forbidden' }) : { ContentLength: 141e6 });
  let lines;
  beforeEach(() => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*","example-proxy-*"]';
    lines = [];
    console.log = (...a) => { lines.push(a.join(' ')); };
  });
  const noSignatureLogged = () => assert.ok(lines.length > 0 && lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));

  for (const consumer of ['transcribe', 'nova-embeddings']) {
    it(`${consumer}: returns the proxy in place, before the original, and writes nothing`, async () => {
      const out = await handler({ id: ITEM_ID, proxyUrl: S3_PROXY, consumer, ...ORIGINAL });
      assert.deepEqual(out, {
        s3Uri: 's3://example-proxy-stnb-5678-us-east-1/item-1/proxy_1.mp4',
        bucket: PROXY_OBJECT.Bucket,
        key: PROXY_OBJECT.Key,
        source: 'proxy-in-place',
        format: 'mp4',
      });
      assert.deepEqual(heads, [PROXY_OBJECT]);
      assert.equal(fetched.length, 0);
      assert.equal(uploads.length, 0);
      noSignatureLogged();
    });
  }

  it('uses the original when the proxy fails HeadObject, is over the limit or is outside the list', async () => {
    headResult = denyProxy;
    assert.equal((await handler({ id: ITEM_ID, proxyUrl: S3_PROXY, consumer: 'nova-embeddings', ...ORIGINAL })).source, 'direct-s3');
    assert.deepEqual(heads, [PROXY_OBJECT, ORIGINAL_OBJECT]);
    heads = [];
    headResult = ({ Bucket }) => ({ ContentLength: Bucket.startsWith('example-proxy') ? 2e9 + 1 : 141e6 });
    assert.equal((await handler({ id: ITEM_ID, proxyUrl: S3_PROXY, consumer: 'nova-embeddings', ...ORIGINAL })).source, 'direct-s3');
    heads = [];
    headResult = { ContentLength: 141e6 };
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]';
    assert.equal((await handler({ id: ITEM_ID, proxyUrl: S3_PROXY, consumer: 'nova-embeddings', ...ORIGINAL })).source, 'direct-s3');
    assert.deepEqual(heads, [ORIGINAL_OBJECT]);
    assert.equal(uploads.length, 0);
    noSignatureLogged();
  });

  it('stages the proxy when neither can be read in place', async () => {
    headResult = denyProxy;
    assertStaged(await handler({ id: ITEM_ID, proxyUrl: S3_PROXY, consumer: 'transcribe', ...ORIGINAL }), S3_PROXY);
    assert.deepEqual(heads, [PROXY_OBJECT]); // the .mov original is not a Transcribe format: no HeadObject
    noSignatureLogged();
  });

  it('forceStage (the retry after a proxy-in-place read failed) stages the proxy and never tries the original', async () => {
    assertStaged(await handler({ id: ITEM_ID, proxyUrl: S3_PROXY, consumer: 'nova-embeddings', forceStage: true, ...ORIGINAL }), S3_PROXY);
    assert.equal(heads.length, 0);
    noSignatureLogged();
  });

  it('blank SOURCE_MEDIA_BUCKETS: an S3 proxy URL is still staged, with no HeadObject', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '[]';
    assertStaged(await handler({ id: ITEM_ID, proxyUrl: S3_PROXY, consumer: 'nova-embeddings', ...ORIGINAL }), S3_PROXY);
    assert.equal(heads.length, 0);
    noSignatureLogged();
  });
});

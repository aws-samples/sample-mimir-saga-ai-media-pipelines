// Run with: node --test   (from lambda/video-to-s3-handler)
//
// The Summarize/Chapterize Transcribe fallback downloads the Mimir proxy. An
// item Mimir is still processing has none yet, and the error says so. The AWS
// SDK modules are in-process fakes and fetch is stubbed, so nothing reaches AWS
// or Mimir.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let uploads;
const fakes = {
  '@aws-sdk/client-s3': { S3Client: class {} },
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
});

describe('video-to-s3-handler', () => {
  for (const proxyUrl of [null, '', undefined]) {
    it(`names an item still processing when proxyUrl is ${JSON.stringify(proxyUrl)}`, async () => {
      fetched = [];
      await assert.rejects(handler({ id: ITEM_ID, proxyUrl }),
        { message: `Mimir item ${ITEM_ID} is still processing (no proxy yet); retry when it is ready` });
      assert.equal(fetched.length, 0);
    });
  }

  it('requires the item id', async () => {
    await assert.rejects(handler({ proxyUrl: 'https://media.example.com/p.mp4' }), /itemId \(id\) is required/);
  });

  it('streams the proxy to the staging bucket', async () => {
    fetched = [];
    uploads = [];
    const out = await handler({ id: ITEM_ID, proxyUrl: 'https://media.example.com/p.mp4' });
    assert.deepEqual(fetched, ['https://media.example.com/p.mp4']);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].Bucket, 'test-staging-bucket');
    assert.match(out.s3Uri, new RegExp(`^s3://test-staging-bucket/videos/${ITEM_ID}/\\d+\\.mp4$`));
  });
});

// Run with: npm ci && node --test   (from lambda/chapterize-handler)
//
// The handler throws on every real error, so the state machine's catch marks
// the item failed instead of the run ending SUCCEEDED with no chapters. Zero
// chapters (an unparseable reply, or every chapter outside the video) is an
// error: ChapterizeNoChapters.
// Bedrock, S3 and Secrets Manager are in-process fakes and fetch is stubbed,
// so nothing touches AWS or Mimir.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let converse;
const fakes = {
  '@aws-sdk/client-bedrock-runtime': {
    BedrockRuntimeClient: class { async send() { return converse(); } },
    ConverseCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { return { SecretString: 'FAKE-MIMIR-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': {
    S3Client: class { async send() { return {}; } },
    PutObjectCommand: class { constructor(input) { this.input = input; } },
    HeadObjectCommand: class { constructor(input) { this.input = input; } },
    GetObjectCommand: class { constructor(input) { this.input = input; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const ITEM_ID = '00000000-0000-4000-8000-000000000002';
const event = (durationMs = 60000) => ({
  mimirApiKey: 'FAKE-MIMIR-KEY',
  itemDetails: {
    id: ITEM_ID, title: 'Clip', itemType: 'video',
    ingestSourceS3Bucket: 'src-bucket', ingestSourceFullPath: 'clips/a.mp4',
    mimirDetails: { technicalMetadata: { formData: { technical_media_duration: durationMs } } },
  },
});
const reply = (text) => () => ({ output: { message: { content: [{ text }] } } });

let handler;
const originalFetch = global.fetch;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);

before(() => {
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  global.fetch = async () => ({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) });
});
after(() => {
  global.fetch = originalFetch;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

describe('chapterize-handler errors', () => {
  it('rethrows a Bedrock error instead of returning an empty chapter list', async () => {
    converse = () => { throw Object.assign(new Error('model timed out'), { name: 'ModelTimeoutException' }); };
    await assert.rejects(handler(event()), { name: 'ModelTimeoutException' });
  });

  it('throws ChapterizeNoChapters for a reply with no chapters JSON', async () => {
    converse = reply('I could not watch this video.');
    await assert.rejects(handler(event()), { name: 'ChapterizeNoChapters', message: new RegExp(ITEM_ID) });
  });

  it('throws ChapterizeNoChapters for an empty chapters array', async () => {
    converse = reply('{"chapters": []}');
    await assert.rejects(handler(event()), { name: 'ChapterizeNoChapters' });
  });

  it('throws ChapterizeNoChapters when every chapter is outside the video', async () => {
    converse = reply('{"chapters": [{"startMs": 90000, "endMs": 95000, "title": "Late"}]}');
    await assert.rejects(handler(event(60000)), { name: 'ChapterizeNoChapters', message: /outside/ });
  });
});

describe('chapterize-handler results', () => {
  it('returns the parsed chapters', async () => {
    converse = reply('{"chapters": [{"startMs": 0, "endMs": 30000, "title": "Opening"}, {"startMs": 30000, "endMs": 60000, "title": "Interview"}]}');
    const out = await handler(event(60000));
    assert.equal(out.id, ITEM_ID);
    assert.deepEqual(out.chapters.map((c) => c.title), ['Opening', 'Interview']);
    assert.equal(out.error, undefined);
  });
});

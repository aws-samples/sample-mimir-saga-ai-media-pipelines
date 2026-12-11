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
let sentCommands = [];
let s3Commands = [];
const fakes = {
  '@aws-sdk/client-bedrock-runtime': {
    BedrockRuntimeClient: class { async send(cmd) { sentCommands.push(cmd); return converse(); } },
    ConverseCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { return { SecretString: 'FAKE-MIMIR-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': {
    // HeadObject succeeds (a 141 MB original), so a listed original is read in place.
    S3Client: class { async send(cmd) { s3Commands.push(cmd); return cmd.constructor.name === 'HeadObjectCommand' ? { ContentLength: 141 * 1024 * 1024 } : {}; } },
    PutObjectCommand: class PutObjectCommand { constructor(input) { this.input = input; } },
    HeadObjectCommand: class HeadObjectCommand { constructor(input) { this.input = input; } },
    GetObjectCommand: class GetObjectCommand { constructor(input) { this.input = input; } },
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

const PROXY_URL = 'https://proxy.example/clip.mp4';
const savedSourceMediaBuckets = process.env.SOURCE_MEDIA_BUCKETS;

before(() => {
  // Read at module load, like the deployed Lambda's environment.
  process.env.SOURCE_MEDIA_BUCKETS = '["src-*"]';
  process.env.VIDEO_STAGING_BUCKET = 'staging-bucket';
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  sentCommands = [];
  s3Commands = [];
  global.fetch = async (url) => (String(url) === PROXY_URL
    ? { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) }
    : { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) });
});
after(() => {
  global.fetch = originalFetch;
  if (savedSourceMediaBuckets === undefined) delete process.env.SOURCE_MEDIA_BUCKETS;
  else process.env.SOURCE_MEDIA_BUCKETS = savedSourceMediaBuckets;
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

describe('chapterize-handler video source (SourceMediaBucketArns)', () => {
  const CHAPTERS = '{"chapters": [{"startMs": 0, "endMs": 60000, "title": "Opening"}]}';
  const withSource = (bucket, key) => {
    const e = event(60000);
    Object.assign(e.itemDetails, { ingestSourceS3Bucket: bucket, ingestSourceFullPath: key, proxyUrl: PROXY_URL });
    return e;
  };
  const heads = () => s3Commands.filter((c) => c.constructor.name === 'HeadObjectCommand');
  const uriOf = (cmd) => cmd.input.messages[0].content[0].video.source.s3Location.uri;

  it('reads a listed original in place', async () => {
    converse = reply(CHAPTERS);
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'direct-s3');
    assert.equal(uriOf(sentCommands[0]), 's3://src-bucket/clips/a.mov');
    assert.equal(sentCommands[0].input.messages[0].content[0].video.format, 'mov');
  });

  it('skips the HeadObject for a bucket no pattern matches and stages the proxy', async () => {
    converse = reply(CHAPTERS);
    const out = await handler(withSource('mimir-upload-wrgb-7473-us-east-1', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(heads().length, 0);
    assert.match(uriOf(sentCommands[0]), /^s3:\/\/staging-bucket\/chapterize\//);
  });

  it('retries once with the staged proxy when Bedrock rejects the original', async () => {
    let calls = 0;
    converse = () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Access denied to the S3 object'), { name: 'AccessDeniedException' });
      return { output: { message: { content: [{ text: CHAPTERS }] } } };
    };
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(out.chapters.length, 1);
    assert.deepEqual(sentCommands.map(uriOf).map((u) => u.split('/')[2]), ['src-bucket', 'staging-bucket']);
  });

  it('reads the proxy in place first; a Bedrock rejection is retried once with the staged proxy; no signature is logged', async () => {
    const S3_PROXY = 'https://src-proxy.s3.us-east-1.amazonaws.com/item-2/proxy_1.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc';
    const lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
    global.fetch = async (url) => (String(url) === S3_PROXY
      ? { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) }
      : { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) });
    try {
      converse = reply(CHAPTERS);
      const e = withSource('src-bucket', 'clips/a.mov');
      e.itemDetails.proxyUrl = S3_PROXY;
      const first = await handler(e);
      assert.equal(first.videoSource, 'proxy-in-place');
      assert.equal(uriOf(sentCommands[0]), 's3://src-proxy/item-2/proxy_1.mp4');
      assert.deepEqual(heads().map((c) => c.input.Bucket), ['src-proxy']);

      sentCommands = [];
      s3Commands = [];
      let calls = 0;
      converse = () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error('Unable to read'), { name: 'ValidationException' });
        return { output: { message: { content: [{ text: CHAPTERS }] } } };
      };
      const retried = await handler(e);
      assert.equal(retried.videoSource, 'staged-from-proxy');
      assert.deepEqual(sentCommands.map(uriOf).map((u) => u.split('/')[2]), ['src-proxy', 'staging-bucket']);
      assert.deepEqual(heads().map((c) => c.input.Bucket), ['src-proxy'], 'the retry never tries the original');
      assert.deepEqual(s3Commands.filter((c) => c.constructor.name === 'PutObjectCommand').map((c) => c.input.Bucket), ['staging-bucket']);
      assert.ok(lines.length > 0 && lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));
    } finally {
      for (const k of ['log', 'warn', 'error']) console[k] = () => {};
    }
  });
});

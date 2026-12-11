// Run with: npm ci && node --test   (from lambda/summarizer-handler)
//
// The handler throws on every real error, so the state machine's catch marks
// the item failed and UpdateMimirWithSummary never runs. It never returns an
// error text or a placeholder as `summary`: that text would be PATCHed into
// the item's description. An empty model reply is an error (SummaryEmpty).
// A non-video item returns status skipped and no summary.
// Bedrock, S3 and Secrets Manager are in-process fakes and fetch is stubbed,
// so nothing touches AWS or Mimir. The stub also records every request, which
// proves the handler itself never writes to Mimir.
const { describe, it, before, beforeEach, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let converse; // () => response, or throws
let sentCommands = [];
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
    // HeadObject succeeds by default (headObject below), so the video is read
    // in place (no staging).
    S3Client: class { async send(cmd) { s3Commands.push(cmd); return cmd.constructor.name === 'HeadObjectCommand' ? headObject(cmd) : {}; } },
    PutObjectCommand: class PutObjectCommand { constructor(input) { this.input = input; } },
    HeadObjectCommand: class HeadObjectCommand { constructor(input) { this.input = input; } },
    GetObjectCommand: class GetObjectCommand { constructor(input) { this.input = input; } },
  },
};
let s3Commands = [];
let headObject = () => ({ ContentLength: 141 * 1024 * 1024 });
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const ITEM_ID = '00000000-0000-4000-8000-000000000001';
const event = (itemType = 'video') => ({
  mimirApiKey: 'FAKE-MIMIR-KEY',
  itemDetails: { id: ITEM_ID, title: 'Clip', itemType, ingestSourceS3Bucket: 'src-bucket', ingestSourceFullPath: 'clips/a.mp4' },
});
const reply = (text) => () => ({ output: { message: { content: text === undefined ? [] : [{ text }] } } });

let handler;
let requests;
const originalFetch = global.fetch;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);

const PROXY_URL = 'https://proxy.example/clip.mp4';
const savedSourceMediaBuckets = process.env.SOURCE_MEDIA_BUCKETS;

before(() => {
  // Read at module load, like the deployed Lambda's environment.
  process.env.SOURCE_MEDIA_BUCKETS = '["src-*","mimir-upload-*"]';
  process.env.VIDEO_STAGING_BUCKET = 'staging-bucket';
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  requests = [];
  s3Commands = [];
  sentCommands = [];
  headObject = () => ({ ContentLength: 141 * 1024 * 1024 });
  // No transcript in Mimir; the proxy URL serves a few bytes of video.
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET' });
    if (String(url) === PROXY_URL) return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
  };
});
after(() => {
  global.fetch = originalFetch;
  if (savedSourceMediaBuckets === undefined) delete process.env.SOURCE_MEDIA_BUCKETS;
  else process.env.SOURCE_MEDIA_BUCKETS = savedSourceMediaBuckets;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

function assertNoMimirWrite() {
  assert.deepEqual(requests.filter((r) => r.method !== 'GET'), [], 'the handler sends no write to Mimir');
}

describe('summarizer-handler errors', () => {
  it('rethrows a Bedrock error instead of returning it as the summary', async () => {
    converse = () => { throw Object.assign(new Error('ThrottlingException: slow down'), { name: 'ThrottlingException' }); };
    await assert.rejects(handler(event()), { name: 'ThrottlingException', message: /slow down/ });
    assertNoMimirWrite();
  });

  it('throws SummaryEmpty when the model returns no text', async () => {
    converse = reply(undefined);
    await assert.rejects(handler(event()), { name: 'SummaryEmpty', message: new RegExp(ITEM_ID) });
    assertNoMimirWrite();
  });

  it('throws SummaryEmpty when the model returns only whitespace', async () => {
    converse = reply('   \n ');
    await assert.rejects(handler(event()), { name: 'SummaryEmpty' });
  });

  it('throws when the video cannot be located', async () => {
    converse = reply('unused');
    const e = event();
    e.itemDetails.ingestSourceS3Bucket = '';
    await assert.rejects(handler(e), /No video URL available/);
  });
});

describe('summarizer-handler results', () => {
  it('returns the trimmed model text as the summary', async () => {
    converse = reply('  A reporter talks to residents.  ');
    const out = await handler(event());
    assert.equal(out.summary, 'A reporter talks to residents.');
    assert.equal(out.id, ITEM_ID);
    assert.equal(out.error, undefined);
    assertNoMimirWrite();
  });

  it('asks for plain text, since the summary is written to a Mimir metadata field', async () => {
    // Nova 2 Lite (VideoModelId) answers in Markdown unless told not to.
    sentCommands = [];
    converse = reply('Summary.');
    await handler(event());
    const texts = sentCommands[0].input.messages[0].content.filter((c) => c.text).map((c) => c.text);
    assert.match(texts[texts.length - 1], /plain text .*no Markdown/);
  });

  it('returns status skipped and no summary for a non-video item', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    const out = await handler(event('audio'));
    assert.equal(out.status, 'skipped');
    assert.equal(out.summary, undefined, 'no text that could be written to the description');
  });
});

describe('summarizer-handler video source (SourceMediaBucketArns)', () => {
  const withSource = (bucket, key) => {
    const e = event();
    Object.assign(e.itemDetails, { ingestSourceS3Bucket: bucket, ingestSourceFullPath: key, proxyUrl: PROXY_URL });
    return e;
  };
  const heads = () => s3Commands.filter((c) => c.constructor.name === 'HeadObjectCommand');
  const puts = () => s3Commands.filter((c) => c.constructor.name === 'PutObjectCommand');
  const videoOf = (cmd) => cmd.input.messages[0].content[0].video;

  it('reads a listed original in place, with its own format', async () => {
    converse = reply('Summary.');
    const out = await handler(withSource('mimir-upload-wrgb-7473-us-east-1', 'clips/a.mov'));
    assert.equal(out.videoSource, 'direct-s3');
    assert.equal(heads().length, 1);
    assert.equal(puts().length, 0);
    assert.deepEqual(videoOf(sentCommands[0]), { format: 'mov', source: { s3Location: { uri: 's3://mimir-upload-wrgb-7473-us-east-1/clips/a.mov' } } });
  });

  it('skips the HeadObject for a bucket no pattern matches and stages the proxy', async () => {
    converse = reply('Summary.');
    const out = await handler(withSource('other-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(heads().length, 0, 'no HeadObject, so no 403');
    assert.equal(puts().length, 1);
    assert.match(videoOf(sentCommands[0]).source.s3Location.uri, /^s3:\/\/staging-bucket\/summarizer\//);
    assert.equal(videoOf(sentCommands[0]).format, 'mp4');
  });

  it('stages the proxy when HeadObject is denied', async () => {
    headObject = () => { throw Object.assign(new Error('Forbidden'), { name: 'Unknown', $metadata: { httpStatusCode: 403 } }); };
    converse = reply('Summary.');
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(heads().length, 1);
  });

  it("stages the proxy for an original over Nova's 1 GB S3 limit", async () => {
    headObject = () => ({ ContentLength: 1e9 + 1 });
    converse = reply('Summary.');
    const out = await handler(withSource('src-bucket', 'clips/big.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(sentCommands.length, 1);
  });

  it('reads an original of exactly 1 GB in place', async () => {
    headObject = () => ({ ContentLength: 1e9 });
    converse = reply('Summary.');
    const out = await handler(withSource('src-bucket', 'clips/a.mp4'));
    assert.equal(out.videoSource, 'direct-s3');
  });

  it('retries once with the staged proxy when Bedrock rejects the original', async () => {
    let calls = 0;
    converse = () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Unsupported video format'), { name: 'ValidationException' });
      return { output: { message: { content: [{ text: 'Summary from proxy.' }] } } };
    };
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.summary, 'Summary from proxy.');
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(sentCommands.length, 2);
    assert.equal(videoOf(sentCommands[0]).source.s3Location.uri, 's3://src-bucket/clips/a.mov');
    assert.match(videoOf(sentCommands[1]).source.s3Location.uri, /^s3:\/\/staging-bucket\/summarizer\//);
    assertNoMimirWrite();
  });
});

describe('summarizer-handler proxy first (SourceMediaBucketArns lists the proxy bucket)', () => {
  const S3_PROXY = 'https://mimir-kelda-wwmt-2456-us-east-1.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc';
  const PROXY_URI = 's3://mimir-kelda-wwmt-2456-us-east-1/item-1/proxy_1.mp4';
  const ORIGINAL = { ingestSourceS3Bucket: 'mimir-upload-wrgb-7473-us-east-1', ingestSourceFullPath: 'clips/a.mov' };
  const withProxy = () => {
    const e = event();
    Object.assign(e.itemDetails, ORIGINAL, { proxyUrl: S3_PROXY, mimirDetails: { proxy: S3_PROXY } });
    return e;
  };
  const heads = () => s3Commands.filter((c) => c.constructor.name === 'HeadObjectCommand').map((c) => c.input.Bucket);
  const puts = () => s3Commands.filter((c) => c.constructor.name === 'PutObjectCommand');
  const videoOf = (cmd) => cmd.input.messages[0].content[0].video;
  const denyProxy = (cmd) => {
    if (cmd.input.Bucket.startsWith('mimir-kelda')) throw Object.assign(new Error('Forbidden'), { name: 'Forbidden' });
    return { ContentLength: 141e6 };
  };
  let proxyHandler;
  let lines;
  const load = (patterns) => {
    const saved = process.env.SOURCE_MEDIA_BUCKETS;
    process.env.SOURCE_MEDIA_BUCKETS = patterns;
    delete require.cache[require.resolve('./index.js')];
    const h = require('./index.js').handler;
    process.env.SOURCE_MEDIA_BUCKETS = saved;
    delete require.cache[require.resolve('./index.js')];
    return h;
  };
  before(() => { proxyHandler = load('["src-*","mimir-upload-*","mimir-kelda-*"]'); });
  beforeEach(() => {
    const serve = global.fetch;
    global.fetch = async (url, init) => (String(url) === S3_PROXY
      ? (requests.push({ url: String(url), method: 'GET' }), { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) })
      : serve(url, init));
    lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  });
  afterEach(() => { for (const k of ['log', 'warn', 'error']) console[k] = () => {}; });
  const noSignatureLogged = () => assert.ok(lines.length > 0 && lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));

  it('reads the proxy in place first: no download, no staging write, the original is not touched', async () => {
    converse = reply('Summary.');
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'proxy-in-place');
    assert.deepEqual(heads(), ['mimir-kelda-wwmt-2456-us-east-1']);
    assert.equal(puts().length, 0);
    assert.deepEqual(requests.filter((r) => r.url === S3_PROXY), []);
    assert.deepEqual(videoOf(sentCommands[0]), { format: 'mp4', source: { s3Location: { uri: PROXY_URI } } });
    noSignatureLogged();
  });

  it('falls back to the original when the proxy HeadObject fails', async () => {
    headObject = denyProxy;
    converse = reply('Summary.');
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'direct-s3');
    assert.deepEqual(heads(), ['mimir-kelda-wwmt-2456-us-east-1', 'mimir-upload-wrgb-7473-us-east-1']);
    assert.equal(videoOf(sentCommands[0]).source.s3Location.uri, 's3://mimir-upload-wrgb-7473-us-east-1/clips/a.mov');
    noSignatureLogged();
  });

  it('stages the proxy when neither is readable', async () => {
    headObject = () => { throw Object.assign(new Error('Forbidden'), { name: 'Forbidden' }); };
    converse = reply('Summary.');
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(puts().length, 1);
    assert.equal(puts()[0].input.Bucket, 'staging-bucket');
    noSignatureLogged();
  });

  it('retries a Bedrock rejection of the proxy in place once with the staged proxy, never the original', async () => {
    let calls = 0;
    converse = () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Unable to read'), { name: 'ValidationException' });
      return { output: { message: { content: [{ text: 'Summary from staged proxy.' }] } } };
    };
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(sentCommands.length, 2);
    assert.equal(videoOf(sentCommands[0]).source.s3Location.uri, PROXY_URI);
    assert.match(videoOf(sentCommands[1]).source.s3Location.uri, /^s3:\/\/staging-bucket\/summarizer\//);
    assert.deepEqual(heads(), ['mimir-kelda-wwmt-2456-us-east-1'], 'no HeadObject on the original');
    assert.deepEqual(puts().map((c) => c.input.Bucket), ['staging-bucket'], 'the only write is to staging');
    assertNoMimirWrite();
    noSignatureLogged();
  });

  it('blank SourceMediaBucketArns: the S3 proxy URL is ignored and the original gets its HeadObject, as before', async () => {
    const blankHandler = load('[]');
    converse = reply('Summary.');
    const out = await blankHandler(withProxy());
    assert.equal(out.videoSource, 'direct-s3');
    assert.deepEqual(heads(), ['mimir-upload-wrgb-7473-us-east-1']);
    noSignatureLogged();
  });
});

describe('summarizer-handler cost allocation', () => {
  const PROFILE = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123';
  const MODEL = 'us.amazon.nova-pro-v1:0';
  const saved = {};
  beforeEach(() => {
    sentCommands = [];
    for (const k of ['BEDROCK_INFERENCE_PROFILES', 'COST_WORKFLOW']) saved[k] = process.env[k];
  });
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  };

  it('calls the model id when no inference profiles are configured', async () => {
    delete process.env.BEDROCK_INFERENCE_PROFILES;
    converse = reply('Summary.');
    const out = await handler(event());
    restore();
    assert.equal(sentCommands[0].input.modelId, MODEL);
    assert.equal(out.modelUsed, MODEL);
  });

  it("calls the summarize workflow's inference profile when configured, and still reports the model id", async () => {
    process.env.BEDROCK_INFERENCE_PROFILES = JSON.stringify({ summarize: { [MODEL]: PROFILE } });
    process.env.COST_WORKFLOW = 'summarize';
    converse = reply('Summary.');
    const out = await handler(event());
    restore();
    assert.equal(sentCommands[0].input.modelId, PROFILE);
    assert.equal(out.modelUsed, MODEL);
  });
});

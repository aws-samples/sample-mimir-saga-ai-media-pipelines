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
const { describe, it, before, beforeEach, after } = require('node:test');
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
    // HeadObject succeeds, so the video is read in place (no staging).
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

before(() => {
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  requests = [];
  // No transcript in Mimir.
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET' });
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
  };
});
after(() => {
  global.fetch = originalFetch;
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

  it('returns status skipped and no summary for a non-video item', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    const out = await handler(event('audio'));
    assert.equal(out.status, 'skipped');
    assert.equal(out.summary, undefined, 'no text that could be written to the description');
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

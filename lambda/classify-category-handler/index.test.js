// Run with: node --test   (from lambda/classify-category-handler)
//
// The Mimir key is no longer in the Reframe + Graphics execution input, so the
// handler must read it from Secrets Manager when it fetches a Mimir transcript.
// AWS SDK clients and fetch are replaced with in-process fakes.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const FAKE_KEY = 'FAKE-MIMIR-KEY-123';
const secretReads = [];
const fetchCalls = [];
const VALID_REPLY = '{"category":"WEATHER","line1":"STORM","line2":"","line3":"","headline":"Storm","location":""}';
let modelReply = VALID_REPLY;
// Converse requests the handler sent, and a reply content array that replaces
// the single text block when set.
const converseCalls = [];
let modelContent = null;

const fakes = {
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send(cmd) { secretReads.push(cmd.input.SecretId); return { SecretString: FAKE_KEY }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-bedrock-runtime': {
    BedrockRuntimeClient: class {
      async send(cmd) {
        converseCalls.push(cmd.input);
        return { output: { message: { content: modelContent || [{ text: modelReply }] } } };
      }
    },
    ConverseCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': {
    S3Client: class { async send() { throw new Error('S3 not expected in this test'); } },
    GetObjectCommand: class { constructor(input) { this.input = input; } },
  },
};

let handler;
let inferenceSettings;
let replyText;
const originalLoad = Module._load;
const originalFetch = global.fetch;

before(() => {
  Module._load = function (request, ...rest) {
    return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
  };
  process.env.MIMIR_API_KEY_SECRET_ARN = 'arn:fake:secret:mimir';
  ({ handler, inferenceSettings, replyText } = require('./index.js'));
});

after(() => { Module._load = originalLoad; global.fetch = originalFetch; });

beforeEach(() => {
  secretReads.length = 0;
  fetchCalls.length = 0;
  converseCalls.length = 0;
  modelReply = VALID_REPLY;
  modelContent = null;
  global.fetch = async (url, opts) => {
    fetchCalls.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ fullTranscript: 'a storm is coming' }) };
  };
});

describe('classify-category-handler Mimir key', () => {
  it('reads the key from Secrets Manager when it is not in the event', async () => {
    const res = await handler({
      itemId: 'item-1',
      title: 'Storm',
      mimirDetails: { timedTranscriptUrl: 'https://mimir.example.com/transcript/item-1' },
    });
    assert.equal(res.category, 'WEATHER');
    assert.deepEqual(secretReads, ['arn:fake:secret:mimir']);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].opts.headers['x-mimir-cognito-id-token'], `Bearer ${FAKE_KEY}`);
  });

  it('does not read the secret when no Mimir transcript fetch is needed', async () => {
    await handler({ itemId: '', title: 'Storm', transcript: 'given transcript' });
    assert.equal(secretReads.length, 0);
    assert.equal(fetchCalls.length, 0);
  });
});

describe('classify-category-handler fallback category', () => {
  const quiet = async (fn) => {
    const { error, warn } = console;
    console.error = () => {}; console.warn = () => {};
    try { return await fn(); } finally { console.error = error; console.warn = warn; }
  };

  it('a valid model reply keeps its category and carries no classificationFallback', async () => {
    const res = await handler({ itemId: '', title: 'Storm', transcript: 't' });
    assert.equal(res.category, 'WEATHER');
    assert.equal('classificationFallback' in res, false);
  });

  for (const [name, reply] of [
    ['unparseable JSON', 'Sorry, I cannot help with that.'],
    ['an unknown category', '{"category":"CELEBRITY GOSSIP","line1":"STAR","headline":"A star"}'],
    ['a missing category', '{"line1":"STAR","headline":"A star"}'],
    ['a JSON value that is not an object', '"BREAKING NEWS"'],
  ]) {
    it(`${name} -> LOCAL NEWS with classificationFallback: true, never BREAKING NEWS`, async () => {
      modelReply = reply;
      const res = await quiet(() => handler({ itemId: '', title: 'Quiet town fair', transcript: 't' }));
      assert.equal(res.category, 'LOCAL NEWS');
      assert.notEqual(res.category, 'BREAKING NEWS');
      assert.equal(res.classificationFallback, true);
      assert.ok(res.line1.length > 0 && res.line1.length <= 12);
    });
  }

  it('a producer gfxTemplate still wins over the fallback category', async () => {
    modelReply = 'not json';
    const res = await quiet(() => handler({ itemId: '', title: 'Fair', transcript: 't', userMetadata: { gfxTemplate: 'SPORTS' } }));
    assert.equal(res.category, 'SPORTS');
  });
});

describe('classify-category-handler inference settings per HeadlineModelId', () => {
  it('Nova Pro and Nova 2 Lite keep temperature 0.1 and 256 tokens', () => {
    for (const id of ['us.amazon.nova-pro-v1:0', 'us.amazon.nova-2-lite-v1:0']) {
      assert.deepEqual(inferenceSettings(id), { inferenceConfig: { maxTokens: 256, temperature: 0.1 } }, id);
    }
  });

  it('GPT Sol gets no temperature and room to reason, and no extra fields', () => {
    assert.deepEqual(inferenceSettings('us.openai.gpt-6.2-sol'), { inferenceConfig: { maxTokens: 2048 } });
  });

  it('Claude Haiku 5.5 gets no temperature, room to think, and the lowest effort', () => {
    assert.deepEqual(inferenceSettings('us.anthropic.claude-haiku-5-5'), {
      inferenceConfig: { maxTokens: 2048 },
      additionalModelRequestFields: { thinking: { type: 'adaptive' }, output_config: { effort: 'low' } },
    });
  });

  it('the handler sends the default model\'s settings (CLASSIFY_MODEL_ID unset = Nova Pro)', async () => {
    await handler({ itemId: '', title: 'Storm', transcript: 't' });
    assert.equal(converseCalls.length, 1);
    assert.equal(converseCalls[0].modelId, 'us.amazon.nova-pro-v1:0');
    assert.deepEqual(converseCalls[0].inferenceConfig, { maxTokens: 256, temperature: 0.1 });
    assert.equal('additionalModelRequestFields' in converseCalls[0], false);
  });

  it('reads the reply text after a reasoning block', async () => {
    modelContent = [{ reasoningContent: { reasoningText: { text: 'thinking' } } }, { text: VALID_REPLY }];
    const res = await handler({ itemId: '', title: 'Storm', transcript: 't' });
    assert.equal(res.category, 'WEATHER');
    assert.equal('classificationFallback' in res, false);
  });

  it('replyText joins text blocks and is empty without any', () => {
    assert.equal(replyText({ output: { message: { content: [{ text: '{"a":' }, { reasoningContent: {} }, { text: '1}' }] } } }), '{"a":1}');
    assert.equal(replyText({ output: { message: { content: [{ reasoningContent: {} }] } } }), '');
    assert.equal(replyText({}), '');
  });
});

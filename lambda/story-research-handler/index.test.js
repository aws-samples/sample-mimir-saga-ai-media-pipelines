// Run with: node --test   (from lambda/story-research-handler)
//
// Failed research items: none of their error text reaches Saga, a partial run
// adds one "N of M items could not be generated" line, and a run where every
// item fails throws StoryResearchAllFailed. AWS SDK clients and fetch are
// in-process fakes; nothing reaches Bedrock or Saga.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Prompt substring -> error to throw; anything else gets a reply.
let failPrompts = [];
const fakes = {
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send(cmd) { return { SecretString: cmd.input.SecretId === 'arn:url' ? 'https://saga.example.com/v1' : 'FAKE-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-bedrock-runtime': {
    BedrockRuntimeClient: class {
      async send(cmd) {
        const text = cmd.input.messages[0].content[0].text;
        if (failPrompts.some((p) => p === '*' || text.includes(p))) {
          const err = new Error('ThrottlingException: Too many requests, model internal detail xyz');
          err.name = 'ThrottlingException';
          throw err;
        }
        return { output: { message: { content: [{ text: 'Generated research text.' }] } } };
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
let researchNotes;
const originalLoad = Module._load;
const originalFetch = global.fetch;
const calls = [];

before(() => {
  Module._load = function (request, ...rest) {
    return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
  };
  process.env.MIMIR_API_KEY_SECRET_ARN = 'arn:mimir';
  process.env.SAGA_API_KEY_SECRET_ARN = 'arn:key';
  process.env.SAGA_API_URL_SECRET_ARN = 'arn:url';
  ({ handler, researchNotes } = require('./index.js'));
});

after(() => { Module._load = originalLoad; global.fetch = originalFetch; });

beforeEach(() => {
  failPrompts = [];
  calls.length = 0;
  let n = 0;
  global.fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ url, method, body: opts.body ? JSON.parse(opts.body) : undefined });
    if (method === 'GET') return { ok: true, status: 200, json: async () => ({ notes: [] }) };
    if (method === 'POST') return { ok: true, status: 201, json: async () => ({ id: `ORG-NTE-${++n}` }) };
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
});

const event = { storyId: 'story-1', storyContext: { story: { mTitle: 'Town fair' }, assets: [] } };
const quiet = async (fn) => {
  const { error, log } = console;
  console.error = () => {}; console.log = () => {};
  try { return await fn(); } finally { console.error = error; console.log = log; }
};
const written = () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body);

describe('story-research-handler failed items', () => {
  it('all items succeed: every note written, no count line, no itemsFailed', async () => {
    const out = await quiet(() => handler(event));
    assert.equal(out.status, 'success');
    assert.equal(out.itemsGenerated, 6);
    assert.equal('itemsFailed' in out, false);
    assert.ok(written().every((b) => !/could not be generated/.test(b.description)));
  });

  it('some items fail: they are left out, one count line is added, no error text reaches Saga', async () => {
    failPrompts = ['voice-over script', 'complete broadcast news package'];
    const out = await quiet(() => handler(event));
    const notes = written();
    const total = out.itemsGenerated + out.itemsFailed.length;
    assert.equal(out.itemsFailed.length, 2);
    assert.equal(notes.length, total - 2);
    const sent = JSON.stringify(calls);
    assert.ok(!sent.includes('Generation failed'));
    assert.ok(!sent.includes('ThrottlingException') && !sent.includes('xyz'));
    const lines = notes.filter((b) => b.description.includes(`2 of ${total} items could not be generated`));
    assert.equal(lines.length, 1, 'exactly one note carries the count line');
    assert.deepEqual(out.itemsFailed.map((f) => f.error), ['ThrottlingException', 'ThrottlingException']);
  });

  it('every item fails: throws StoryResearchAllFailed and writes nothing to Saga', async () => {
    failPrompts = ['*'];
    await assert.rejects(() => quiet(() => handler(event)), (err) => {
      assert.equal(err.name, 'StoryResearchAllFailed');
      assert.match(err.message, /^All 6 research items failed/);
      return true;
    });
    assert.equal(calls.length, 0);
  });

  it('an empty model reply counts as failed', () => {
    const { notes, failed } = researchNotes([
      { id: 'a', label: 'A', content: 'text' },
      { id: 'b', label: 'B', content: '' },
    ]);
    assert.equal(notes.length, 1);
    assert.equal(failed[0].error, 'EmptyResponse');
    assert.match(notes[0].content, /\n\n1 of 2 items could not be generated$/);
  });
});

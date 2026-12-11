// Run with: node --test   (from lambda/mimir-logging-handler)
//
// Log lines never carry a pre-signed URL's query (X-Amz-*): the event dump
// keeps host and path only. Secrets Manager is an in-process fake and fetch is
// stubbed, so nothing touches AWS or Mimir.
const { it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const util = require('node:util');

const fakes = {
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { return { SecretString: 'FAKE-MIMIR-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const signed = (u) => `${u}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc`;
const PROXY = signed('https://example-proxy-x.s3.us-east-1.amazonaws.com/item-1/proxy.mp4');

const logs = [];
const levels = ['log', 'info', 'warn', 'error'];
const saved = levels.map((k) => [k, console[k]]);
const originalFetch = global.fetch;
const originalFormId = process.env.CHAPTER_FORM_ID;
let handler;

before(() => {
  process.env.CHAPTER_FORM_ID = 'chapter-form';
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' });
  for (const k of levels) console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: null }))).join(' '));
  ({ handler } = require('./index.js'));
});

after(() => {
  for (const [k, f] of saved) console[k] = f;
  global.fetch = originalFetch;
  if (originalFormId === undefined) delete process.env.CHAPTER_FORM_ID; else process.env.CHAPTER_FORM_ID = originalFormId;
  Module._load = originalLoad;
});

it('logs the event without pre-signed query strings', async () => {
  const out = await handler({
    itemId: 'item-1', mimirApiKey: 'k',
    chapters: [{ startMs: 0, endMs: 30000, title: 'Opening' }],
    mimirDetails: { proxyUrl: PROXY },
  });
  assert.equal(out.status, 'success');
  const text = logs.join('\n');
  assert.ok(text.includes('https://example-proxy-x.s3.us-east-1.amazonaws.com/item-1/proxy.mp4?<query omitted>'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

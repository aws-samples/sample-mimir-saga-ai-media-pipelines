// Run with: node --test   (from lambda/story-context-handler)
//
// Log lines never carry a pre-signed URL's query (X-Amz-*): the event dump
// keeps host and path only. AWS SDK clients and fetch are in-process fakes, so
// nothing touches AWS, Saga or Mimir.
const { it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const util = require('node:util');

const SECRETS = {
  'arn:fake:secret:mimir': 'FAKE-MIMIR-KEY',
  'arn:fake:secret:saga-key': 'FAKE-SAGA-KEY',
  'arn:fake:secret:saga-url': 'https://saga.example.com/v1',
};
const fakes = {
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send(cmd) { return { SecretString: SECRETS[cmd.input.SecretId] }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3vectors': {
    S3VectorsClient: class { async send() { return { vectors: [] }; } },
    GetVectorsCommand: class { constructor(input) { this.input = input; } },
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
let handler;

before(() => {
  process.env.MIMIR_API_KEY_SECRET_ARN = 'arn:fake:secret:mimir';
  global.fetch = async (url) => {
    if (url.endsWith('/assets')) return { ok: true, status: 200, json: async () => ({ assets: [] }) };
    if (url.endsWith('/instances')) return { ok: true, status: 200, json: async () => ({ instances: [] }) };
    if (url.endsWith('/notes')) return { ok: true, status: 200, json: async () => ({ notes: [] }) };
    return { ok: true, status: 200, json: async () => ({ mTitle: 'A story' }) };
  };
  for (const k of levels) console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: null }))).join(' '));
  ({ handler } = require('./index.js'));
});

after(() => {
  for (const [k, f] of saved) console[k] = f;
  global.fetch = originalFetch;
  Module._load = originalLoad;
});

it('logs the event without pre-signed query strings', async () => {
  await handler({
    storyId: 'story-1',
    sagaApiKeySecretArn: 'arn:fake:secret:saga-key',
    sagaApiUrlSecretArn: 'arn:fake:secret:saga-url',
    assets: [{ mimirItemId: 'item-1', proxyUrl: PROXY }],
  });
  const text = logs.join('\n');
  assert.ok(text.includes('Story context handler received:'), text);
  assert.ok(text.includes('https://example-proxy-x.s3.us-east-1.amazonaws.com/item-1/proxy.mp4?<query omitted>'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

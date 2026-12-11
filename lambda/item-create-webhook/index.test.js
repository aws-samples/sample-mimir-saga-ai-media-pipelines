// Run with: node --test   (from lambda/item-create-webhook)
//
// Log lines never carry a pre-signed URL's query (X-Amz-*): the Step Functions
// payload, the copy result and the title update result are logged with host
// and path only. Secrets Manager is an in-process fake and fetch is stubbed, so
// nothing touches AWS or Mimir.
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
const HIGH_RES = signed('https://example-upload-x.s3.amazonaws.com/m1/high.mov');
const PROXY = signed('https://example-proxy-x.s3.us-east-1.amazonaws.com/new/proxy.mp4');

const logs = [];
const levels = ['log', 'info', 'warn', 'error'];
const saved = levels.map((k) => [k, console[k]]);
const requests = [];
const originalFetch = global.fetch;
let handler;

before(() => {
  process.env.MIMIR_API_KEY_SECRET_ARN = 'arn:fake:secret:mimir';
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET', body: init.body });
    const body = { id: 'new', highRes: HIGH_RES, proxy: PROXY };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  for (const k of levels) console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: null }))).join(' '));
  ({ handler } = require('./index.js'));
});

after(() => {
  for (const [k, f] of saved) console[k] = f;
  global.fetch = originalFetch;
  Module._load = originalLoad;
});

it('logs the payload and Mimir results without pre-signed query strings', async () => {
  const out = await handler({
    titleExtraction: { extractedTitle: 'CLIP' },
    item: { id: 'new', proxy: PROXY },
    sagaLookup: { Item: { mimirItemId: { S: 'm1' }, slugline: { S: 'Slug' }, highResUrl: { S: HIGH_RES } } },
  });
  assert.equal(out.statusCode, 200, logs.join('\n'));
  assert.ok(requests.some((r) => r.url.endsWith('/items/merge')));
  const text = logs.join('\n');
  assert.ok(text.includes('https://example-proxy-x.s3.us-east-1.amazonaws.com/new/proxy.mp4?<query omitted>'), text);
  assert.ok(text.includes('Title update result:'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

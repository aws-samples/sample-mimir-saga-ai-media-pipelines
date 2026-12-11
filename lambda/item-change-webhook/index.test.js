// Run with: node --test   (from lambda/item-change-webhook)
//
// Log lines never carry a pre-signed URL's query (X-Amz-*): the webhook event,
// the Mimir search results and the copy result are logged with host and path
// only. Secrets Manager is an in-process fake and fetch is stubbed, so nothing
// touches AWS or Mimir.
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
const HIGH_RES = signed('https://example-upload-x.s3.amazonaws.com/src/high.mov');
const PROXY = signed('https://example-proxy-x.s3.us-east-1.amazonaws.com/src/proxy.mp4');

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
    let body = {};
    if (url.includes('/folders/path')) body = [{ '03_ABC': 'folder-1' }];
    else if (url.includes('/search')) body = { _embedded: { collection: [{ id: 'src', itemState: 'complete', highRes: HIGH_RES, proxy: PROXY }] } };
    else if (url.includes('/items/merge')) body = { id: 'placeholder', highRes: HIGH_RES };
    else if (url.includes('/items/')) body = { id: 'src', highRes: HIGH_RES, proxy: PROXY };
    return { ok: true, status: 200, json: async () => body };
  };
  for (const k of levels) console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: null }))).join(' '));
  ({ handler } = require('./index.js'));
});

after(() => {
  for (const [k, f] of saved) console[k] = f;
  global.fetch = originalFetch;
  Module._load = originalLoad;
});

it('logs the event, search results and copy result without pre-signed query strings', async () => {
  const event = { body: JSON.stringify({ event: 'item_changed', item: { id: 'placeholder', title: 'CLIP', proxy: PROXY } }) };
  const out = await handler(event);
  assert.equal(out.statusCode, 200);
  const merge = requests.find((r) => r.url.endsWith('/items/merge'));
  assert.deepEqual(JSON.parse(merge.body), { sourceItemId: 'src', targetItemId: 'placeholder', mediaToCopy: 'highRes' });
  const text = logs.join('\n');
  assert.ok(text.includes('Search results:'), text);
  assert.ok(text.includes('https://example-upload-x.s3.amazonaws.com/src/high.mov?<query omitted>'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

it('masks the x-mimir-webhook-token header (any case, single and multi-value) in the logged event', async () => {
  const TOKEN = 'webhook-secret-value-7f3a';
  logs.length = 0;
  const event = {
    headers: { 'X-Mimir-Webhook-Token': TOKEN, 'Content-Type': 'application/json' },
    multiValueHeaders: { 'x-mimir-webhook-token': [TOKEN], 'Content-Type': ['application/json'] },
    body: JSON.stringify({ event: 'item_changed', item: { id: 'placeholder', title: 'CLIP' } }),
  };
  const out = await handler(event);
  assert.equal(out.statusCode, 200);
  const text = logs.join('\n');
  assert.ok(text.includes('Item Change Webhook received:'), text);
  assert.ok(text.includes('***REDACTED***'), text);
  assert.ok(text.includes('application/json'), text);
  assert.ok(!logs.some((line) => line.includes(TOKEN)), text);
  assert.equal(event.headers['X-Mimir-Webhook-Token'], TOKEN, 'the event itself is not changed');
});

// Run with: node --test   (from lambda/saga-feed-handler)
//
// Log lines never carry a pre-signed URL's query (X-Amz-*): the event (Mimir
// highResUrl / thumbnailUrl), the Saga feed payload and the Saga response are
// logged with host and path only, while the payload sent to Saga keeps the
// full URLs. Secrets Manager is an in-process fake and fetch is stubbed, so
// nothing touches AWS or Saga.
const { it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const util = require('node:util');

const SECRETS = { 'arn:fake:saga-key': 'FAKE-SAGA-KEY', 'arn:fake:saga-url': 'https://saga.example.test/v1' };
const fakes = {
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send(cmd) { return { SecretString: SECRETS[cmd.input.SecretId] }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': { S3Client: class {}, GetObjectCommand: class {} },
  '@aws-sdk/s3-request-presigner': { getSignedUrl: async () => { throw new Error('not used'); } },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const signed = (u) => `${u}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc`;
const HIGH_RES = signed('https://example-upload-x.s3.amazonaws.com/m1/high.mp4');
const THUMB = signed('https://mimir-thumbs-x.s3.amazonaws.com/m1/thumb.jpg');

const logs = [];
const levels = ['log', 'info', 'warn', 'error'];
const saved = levels.map((k) => [k, console[k]]);
const requests = [];
const originalFetch = global.fetch;
let handler;

before(() => {
  process.env.SAGA_API_KEY_SECRET_ARN = 'arn:fake:saga-key';
  process.env.SAGA_API_URL_SECRET_ARN = 'arn:fake:saga-url';
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET', body: init.body });
    return { ok: true, status: 200, text: async () => JSON.stringify({ accepted: [{ uri: HIGH_RES }] }) };
  };
  for (const k of levels) console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: null }))).join(' '));
  ({ handler } = require('./index.js'));
});

after(() => {
  for (const [k, f] of saved) console[k] = f;
  global.fetch = originalFetch;
  Module._load = originalLoad;
});

it('logs the event, payload and response without pre-signed query strings, and sends the full URLs to Saga', async () => {
  const out = await handler({
    mappedFeedData: { uri: { S: 'urn:feed:1' }, provider: { S: 'ABC' }, slugline: { S: 'Slug' }, highResUrl: { S: HIGH_RES } },
    mimirDetailsResult: { Payload: { highResUrl: HIGH_RES, thumbnailUrl: THUMB } },
  });
  assert.equal(out.statusCode, 200);
  const post = requests.find((r) => r.url === 'https://saga.example.test/v1/feeds');
  assert.ok(post.body.includes(HIGH_RES) && post.body.includes(THUMB), 'Saga still gets the full URLs');
  const text = logs.join('\n');
  assert.ok(text.includes('Payload:') && text.includes('Saga response:'), text);
  assert.ok(text.includes('https://example-upload-x.s3.amazonaws.com/m1/high.mp4?<query omitted>'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

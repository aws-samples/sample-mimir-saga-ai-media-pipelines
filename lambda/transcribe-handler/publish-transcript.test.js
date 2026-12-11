// Run with: npm ci && node --test   (from lambda/transcribe-handler)
//
// publish-transcript's handling of Mimir refusals (Mimir answers 403 while its
// own transcription holds the transcript, or when the API key's user may not
// edit transcripts). S3 is stubbed on the client
// prototype and fetch is stubbed, so nothing reaches AWS or Mimir; the API key
// is passed in the event, so Secrets Manager is never called.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');

const ITEM = '00000000-0000-4000-8000-000000000001';
const BASE = 'https://mimir.test';
const NOT_ALLOWED = 'This action is not allowed.';

let s3Calls;
let s3Fn;
let requests;
let routes; // url -> { status, body }
const originalS3Send = S3Client.prototype.send;
const originalFetch = global.fetch;
const quiet = ['log', 'warn'].map((k) => [k, console[k]]);
let warnings;

function respond({ status = 200, body = {} } = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) };
}

let handler;
beforeEach(() => {
  process.env.VIDEO_STAGING_BUCKET = 'test-staging-bucket';
  process.env.MIMIR_API_BASE = BASE;
  s3Calls = [];
  s3Fn = () => ({});
  S3Client.prototype.send = async function (command) { s3Calls.push(command); return s3Fn(command); };
  requests = [];
  routes = {};
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET', headers: init.headers, body: init.body });
    const r = routes[`${init.method || 'GET'} ${url}`];
    if (!r) throw new Error(`unexpected request ${init.method || 'GET'} ${url}`);
    return respond(r);
  };
  warnings = [];
  console.log = () => {};
  console.warn = (...a) => warnings.push(a.join(' '));
  delete require.cache[require.resolve('./index')];
  handler = require('./index').handler;
});
afterEach(() => {
  S3Client.prototype.send = originalS3Send;
  global.fetch = originalFetch;
  for (const [k, f] of quiet) console[k] = f;
  delete process.env.VIDEO_STAGING_BUCKET;
  delete process.env.MIMIR_API_BASE;
});

describe('publish-transcript', () => {
  const PUT_URL = `PUT ${BASE}/api/v1/items/${ITEM}/transcript`;
  beforeEach(() => {
    s3Fn = (cmd) => {
      assert.ok(cmd instanceof GetObjectCommand);
      return { Body: { transformToString: async () => JSON.stringify({ sentences: [{ words: [
        { word: 'Hi.', startTime: 0.1, endTime: 0.5 },
      ] }] }) } };
    };
  });
  const publish = () => handler({ action: 'publish-transcript', itemId: ITEM, mimirApiKey: 'FAKE-KEY' });

  it('publishes the words in milliseconds', async () => {
    routes[PUT_URL] = { body: {} };
    assert.deepEqual(await publish(), { itemId: ITEM, published: true, wordCount: 1 });
    const put = requests.find((r) => r.method === 'PUT');
    assert.deepEqual(JSON.parse(put.body), { languageCode: 'en-US', timedTranscript: [{ content: 'Hi.', startTime: 100, endTime: 500 }] });
  });

  it('does not throw on 403: returns published false and names the missing permission', async () => {
    routes[PUT_URL] = { status: 403, body: NOT_ALLOWED };
    const out = await publish();
    assert.deepEqual(out, { itemId: ITEM, published: false, status: 403,
      reason: `the Mimir API key's user lacks permission for editing the transcript on item ${ITEM} (Mimir: 403 ${NOT_ALLOWED})` });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /non-fatal/);
  });

  it('does not throw on another Mimir error', async () => {
    routes[PUT_URL] = { status: 500, body: 'boom' };
    const out = await publish();
    assert.deepEqual([out.published, out.status], [false, 500]);
    assert.equal(out.reason, `Mimir editing the transcript failed for item ${ITEM}: 500 boom`);
  });
});

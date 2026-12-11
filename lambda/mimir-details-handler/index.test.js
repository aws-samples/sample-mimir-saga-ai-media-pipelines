// Run with: npm ci && node --test   (from lambda/mimir-details-handler)
//
// - A 404 from Mimir (an item still ingesting) throws MimirItemNotReady, which
//   Step Functions retries on by name; other non-2xx responses keep the plain
//   Mimir API error.
// - With requireRendition set, an item with neither highRes nor proxy throws
//   MimirItemNotReady. Without it (the embedding poll loop, saga feeds) the
//   same item still returns normally.
// - sourceVideoUri is highRes when set, else proxy.
// Secrets Manager is an in-process fake and fetch is stubbed, so nothing
// touches AWS or Mimir.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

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

const ITEM_ID = '00000000-0000-4000-8000-000000000001';
const HIGH_RES = 'https://media.example.com/high.mp4';
const PROXY = 'https://media.example.com/proxy.mp4';

let handler;
let nextResponse;
const originalFetch = global.fetch;
const originalLog = console.log;
const originalError = console.error;
let logs;

function respond(status, body = {}) {
  nextResponse = { ok: status >= 200 && status < 300, status, statusText: `status ${status}`, json: async () => body };
}

before(() => {
  process.env.MIMIR_API_KEY_SECRET_ARN = 'arn:fake:secret:mimir';
  global.fetch = async () => nextResponse;
  ({ handler } = require('./index.js'));
});

beforeEach(() => {
  logs = [];
  console.log = (...args) => logs.push(args.join(' '));
  console.error = () => {};
});

after(() => {
  global.fetch = originalFetch;
  console.log = originalLog;
  console.error = originalError;
  Module._load = originalLoad;
});

const rcEvent = { id: ITEM_ID, itemType: 'video', metadata: {}, requireRendition: true };

describe('mimir-details-handler', () => {
  it('throws MimirItemNotReady on a 404', async () => {
    respond(404);
    await assert.rejects(handler(rcEvent), { name: 'MimirItemNotReady' });
    await assert.rejects(handler({ id: ITEM_ID }), { name: 'MimirItemNotReady' });
  });

  it('keeps a plain Error for other non-2xx responses', async () => {
    respond(500);
    await assert.rejects(handler(rcEvent), (err) => err.name === 'Error' && /Mimir API error: 500/.test(err.message));
  });

  it('throws MimirItemNotReady when requireRendition is set and there are no renditions', async () => {
    respond(200, { id: ITEM_ID, highRes: '', proxy: null });
    await assert.rejects(handler(rcEvent), { name: 'MimirItemNotReady' });
  });

  it('returns normally with no renditions when requireRendition is not set', async () => {
    respond(200, { id: ITEM_ID, itemState: 'processing' });
    const out = await handler({ id: ITEM_ID, itemType: 'video', metadata: {} });
    assert.equal(out.sourceVideoUri, '');
    assert.equal(out.mimirDetails.itemState, 'processing');
  });

  it('falls back to proxy when highRes is empty, and logs it', async () => {
    respond(200, { id: ITEM_ID, highRes: '', proxy: PROXY });
    const out = await handler(rcEvent);
    assert.equal(out.sourceVideoUri, PROXY);
    assert.equal(out.sourceRendition, 'proxy');
    assert.equal(out.proxyUrl, PROXY);
    assert.ok(logs.some((l) => l.includes(ITEM_ID) && l.includes('source rendition proxy')));
  });

  it('uses highRes when it is set', async () => {
    respond(200, { id: ITEM_ID, highRes: HIGH_RES, proxy: PROXY });
    const out = await handler(rcEvent);
    assert.equal(out.sourceVideoUri, HIGH_RES);
    assert.equal(out.sourceRendition, 'highRes');
    assert.equal(out.highRes, HIGH_RES);
    assert.ok(logs.some((l) => l.includes(ITEM_ID) && l.includes('source rendition highRes')));
  });

  it('returns the Mimir transcription fields on mimirDetails for a call with only the id', async () => {
    // Summarize/Chapterize's RefreshMimirDetails sends { id } and reads
    // $.Payload.mimirDetails while Mimir's own transcription runs.
    const item = { id: ITEM_ID, proxy: PROXY, transcriptionEnabled: true, transcriptionService: 'trintSpeechToText',
      transcriptionState: 'progressing', transcriptionBy: 'someone', transcriptionChannels: [0], transcriptOffsetMs: 0,
      languageCode: 'en-US' };
    respond(200, item);
    const out = await handler({ id: ITEM_ID });
    assert.deepEqual(out.mimirDetails, item);
    assert.equal(out.mimirDetails.timedTranscriptUrl, undefined);
  });

  it('logs the Mimir response without the pre-signed query strings, and returns the URLs whole', async () => {
    const signed = (u) => `${u}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc`;
    const proxy = signed('https://example-proxy-x.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4');
    respond(200, { id: ITEM_ID, highRes: signed('https://example-upload-x.s3.amazonaws.com/a.mov'), proxy, timedTranscriptUrl: signed('https://t.s3.amazonaws.com/t.json') });
    const out = await handler({ id: ITEM_ID });
    assert.equal(out.proxyUrl, proxy);
    assert.ok(logs.some((l) => l.includes('https://example-proxy-x.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4?<query omitted>')), logs.join('\n'));
    assert.ok(logs.every((l) => !l.includes('X-Amz-')), logs.join('\n'));
  });
});


// Run with: npm ci && node --test   (from lambda/classify-clip-handler)
//
// Mimir metadata field IDs are unique per Mimir tenant, so they come from the
// stack (MIMIR_CONTENT_TYPE_FIELD_ID, MIMIR_CLIP_TYPE_FIELD_ID):
// - Either one blank: the clip is skipped with a log line and a reason, and
//   nothing is read from Secrets Manager, Mimir or S3.
// - Both set: the content type field is read and compared case-insensitively
//   with MIMIR_RAW_CONTENT_TYPE_VALUE (default raw); the classification is
//   added to the clip type field.
// S3 and Secrets Manager are in-process fakes and fetch is stubbed, so
// nothing touches AWS or Mimir. The field IDs are made up.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let secretReads = 0;
let s3Reads = 0;
const fakes = {
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { secretReads++; return { SecretString: 'FAKE-MIMIR-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': {
    S3Client: class {
      async send() {
        s3Reads++;
        const words = Array(60).fill('word').join(' ');
        return { Body: { transformToString: async () => JSON.stringify({ fullTranscript: words, sentences: [{ startTime: 0, endTime: 10 }] }) } };
      }
    },
    GetObjectCommand: class { constructor(input) { this.input = input; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const CONTENT_FIELD = '11111111-aaaa-4bbb-8ccc-000000000001';
const CLIP_FIELD = '22222222-aaaa-4bbb-8ccc-000000000002';
const ITEM_ID = '00000000-0000-4000-8000-000000000001';
const ENV = ['MIMIR_CONTENT_TYPE_FIELD_ID', 'MIMIR_CLIP_TYPE_FIELD_ID', 'MIMIR_RAW_CONTENT_TYPE_VALUE'];

let handler;
let formData;
let requests;
let logs;
const saved = {};
const originalFetch = global.fetch;
const originalLog = console.log;

before(() => {
  for (const k of ENV) saved[k] = process.env[k];
  handler = require('./index.js').handler;
});
beforeEach(() => {
  for (const k of ENV) delete process.env[k];
  secretReads = 0;
  s3Reads = 0;
  requests = [];
  logs = [];
  console.log = (...a) => logs.push(a.join(' '));
  formData = {};
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({ metadata: { formId: 'default', formData } }), text: async () => '' };
  };
});
after(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  global.fetch = originalFetch;
  console.log = originalLog;
  Module._load = originalLoad;
});

const setIds = () => {
  process.env.MIMIR_CONTENT_TYPE_FIELD_ID = CONTENT_FIELD;
  process.env.MIMIR_CLIP_TYPE_FIELD_ID = CLIP_FIELD;
};
const patches = () => requests.filter((r) => r.method === 'PATCH');

describe('classify-clip-handler field IDs', () => {
  for (const [name, env, reason] of [
    ['both blank', {}, 'MimirContentTypeFieldId and MimirClipTypeFieldId not set'],
    ['content type field blank', { MIMIR_CLIP_TYPE_FIELD_ID: CLIP_FIELD }, 'MimirContentTypeFieldId not set'],
    ['clip type field blank', { MIMIR_CONTENT_TYPE_FIELD_ID: CONTENT_FIELD }, 'MimirClipTypeFieldId not set'],
    ['whitespace only', { MIMIR_CONTENT_TYPE_FIELD_ID: '  ', MIMIR_CLIP_TYPE_FIELD_ID: CLIP_FIELD }, 'MimirContentTypeFieldId not set'],
  ]) {
    it(`${name}: skips with a reason and calls nothing`, async () => {
      Object.assign(process.env, env);
      const out = await handler({ itemId: ITEM_ID, title: 'Clip' });
      assert.deepEqual(out, { itemId: ITEM_ID, clipType: 'skipped', title: 'Clip', reason });
      assert.equal(requests.length, 0);
      assert.equal(secretReads, 0);
      assert.equal(s3Reads, 0);
      assert.ok(logs.some((l) => l.startsWith(`Skipping clip classification for ${ITEM_ID}: ${reason}`)), logs.join('\n'));
      assert.ok(!logs.some((l) => l.includes('FAKE-MIMIR-KEY')));
    });
  }

  it('both set: reads the content type field and adds the class to the clip type field', async () => {
    setIds();
    formData = { [CONTENT_FIELD]: 'raw', [CLIP_FIELD]: ['b_roll'], other: 'kept' };
    const out = await handler({ itemId: ITEM_ID });
    // 60 words in 10 s of transcript (the S3 fake): sustained speech.
    assert.equal(out.clipType, 'interview');
    assert.equal(patches().length, 1);
    assert.match(patches()[0].url, new RegExp(`/api/v1/itemMetadata/${ITEM_ID}$`));
    assert.deepEqual(patches()[0].body, { metadataDelta: { formId: 'default', formData: { [CLIP_FIELD]: ['b_roll', 'interview'] } } });
    assert.ok(!logs.some((l) => l.includes('FAKE-MIMIR-KEY')));
  });

  it('compares the raw value case-insensitively (the MDF may store Raw)', async () => {
    setIds();
    formData = { [CONTENT_FIELD]: 'Raw' };
    const out = await handler({ itemId: ITEM_ID });
    assert.equal(out.clipType, 'interview');
    assert.equal(patches().length, 1);
  });

  it('skips an item whose content type is not the raw value, writing nothing', async () => {
    setIds();
    formData = { [CONTENT_FIELD]: '01_package' };
    const out = await handler({ itemId: ITEM_ID, title: 'Pkg' });
    assert.deepEqual(out, { itemId: ITEM_ID, clipType: 'skipped', title: 'Pkg', contentType: '01_package' });
    assert.equal(patches().length, 0);
    assert.equal(s3Reads, 0);
  });

  it('honours a custom MIMIR_RAW_CONTENT_TYPE_VALUE', async () => {
    setIds();
    process.env.MIMIR_RAW_CONTENT_TYPE_VALUE = 'camera_original';
    formData = { [CONTENT_FIELD]: 'raw' };
    assert.equal((await handler({ itemId: ITEM_ID })).clipType, 'skipped');
    formData = { [CONTENT_FIELD]: 'CAMERA_ORIGINAL' };
    assert.equal((await handler({ itemId: ITEM_ID })).clipType, 'interview');
    assert.equal(patches().length, 1);
  });
});

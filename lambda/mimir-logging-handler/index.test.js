// Run with: npm ci && node --test   (from lambda/mimir-logging-handler)
//
// A Mimir error while writing chapters throws, so the state machine's catch
// marks the item failed. An explicitly empty chapter list stays a success with
// chaptersCreated 0. Secrets Manager is an in-process fake and fetch is
// stubbed, so nothing touches AWS or Mimir.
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

const ITEM_ID = '00000000-0000-4000-8000-000000000003';
const CHAPTERS = [{ startMs: 0, endMs: 30000, title: 'Opening' }];

let handler;
let putStatus;
let requests;
const originalFetch = global.fetch;
const originalFormId = process.env.CHAPTER_FORM_ID;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);

before(() => {
  // Skips the MDF lookup, so the only request is the timed-metadata PUT.
  process.env.CHAPTER_FORM_ID = 'chapter-form';
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  requests = [];
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET' });
    const ok = putStatus >= 200 && putStatus < 300;
    return { ok, status: putStatus, statusText: `status ${putStatus}`, text: async () => 'server said no', json: async () => ({}) };
  };
});
after(() => {
  global.fetch = originalFetch;
  if (originalFormId === undefined) delete process.env.CHAPTER_FORM_ID; else process.env.CHAPTER_FORM_ID = originalFormId;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

describe('mimir-logging-handler', () => {
  it('throws when Mimir rejects the chapters', async () => {
    putStatus = 500;
    await assert.rejects(handler({ itemId: ITEM_ID, chapters: CHAPTERS, mimirApiKey: 'k' }), /Mimir API error: 500/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'PUT');
  });

  it('names the missing permission when Mimir answers 403', async () => {
    putStatus = 403;
    await assert.rejects(handler({ itemId: ITEM_ID, chapters: CHAPTERS, mimirApiKey: 'k' }),
      { message: `the Mimir API key's user lacks permission for editing timed metadata (chapters) on item ${ITEM_ID} (Mimir: 403 server said no)` });
  });

  it('returns success with the chapter count when Mimir accepts them', async () => {
    putStatus = 200;
    const out = await handler({ itemId: ITEM_ID, chapters: CHAPTERS, mimirApiKey: 'k' });
    assert.equal(out.status, 'success');
    assert.equal(out.chaptersCreated, 1);
  });

  it('keeps an explicitly empty chapter list a success and sends nothing', async () => {
    const out = await handler({ itemId: ITEM_ID, chapters: [] });
    assert.equal(out.status, 'success');
    assert.equal(out.chaptersCreated, 0);
    assert.equal(requests.length, 0);
  });
});

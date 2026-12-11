// Run with: npm ci && node --test   (from lambda/mimir-update-handler)
//
// The metadata PATCH stays fatal: any Mimir error throws, so the state
// machine's catch marks the item failed. A 403 names the missing permission.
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

const ITEM_ID = '00000000-0000-4000-8000-000000000004';
let handler;
let status;
let errorBody = 'This action is not allowed.';
let requests;
const originalFetch = global.fetch;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);

before(() => {
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  requests = [];
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET', body: init.body });
    const ok = status >= 200 && status < 300;
    return { ok, status, text: async () => (ok ? '{}' : errorBody), json: async () => ({}) };
  };
});
after(() => {
  global.fetch = originalFetch;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

describe('mimir-update-handler', () => {
  it('names the missing permission when Mimir answers 403', async () => {
    status = 403;
    await assert.rejects(handler({ itemId: ITEM_ID, summary: 'S', mimirApiKey: 'k' }),
      { message: `the Mimir API key's user lacks permission for editing metadata on item ${ITEM_ID} (Mimir: 403 This action is not allowed.)` });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'PATCH');
  });

  it("names the missing permission for the customer's 403 body (User is not permitted to update metadata)", async () => {
    // Seen live 2026-12-10: Summarize items with a Mimir transcript failed at
    // UpdateMimirWithSummary with 'Mimir API error: 403 - User is not permitted to update metadata'.
    status = 403;
    errorBody = 'User is not permitted to update metadata';
    try {
      await assert.rejects(handler({ itemId: ITEM_ID, summary: 'S', mimirApiKey: 'k' }),
        { message: `the Mimir API key's user lacks permission for editing metadata on item ${ITEM_ID} (Mimir: 403 User is not permitted to update metadata)` });
    } finally {
      errorBody = 'This action is not allowed.';
    }
  });

  it('throws on another Mimir error', async () => {
    status = 500;
    await assert.rejects(handler({ itemId: ITEM_ID, summary: 'S', mimirApiKey: 'k' }), /Mimir API error: 500/);
  });

  it('writes the summary to the description field', async () => {
    status = 200;
    const out = await handler({ itemId: ITEM_ID, summary: 'S', mimirApiKey: 'k' });
    assert.equal(out.status, 'updated');
    assert.deepEqual(JSON.parse(requests[0].body), { metadataDelta: { formId: 'default', formData: { description: 'S' } } });
  });
});

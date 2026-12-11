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
    requests.push({ url: String(url), method: init.method || 'GET', body: init.body });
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

  it('writes each chapter under the MDF form id with formData.chapterTitle', async () => {
    putStatus = 200;
    await handler({ itemId: ITEM_ID, chapters: CHAPTERS, mimirApiKey: 'k' });
    const sent = JSON.parse(requests[0].body);
    const ev = sent.items[`${ITEM_ID}-0-30000`];
    assert.deepEqual(ev, { id: `${ITEM_ID}-0-30000`, startMs: 0, endMs: 30000,
      data: { formId: 'chapter-form', formData: { chapterTitle: 'Opening' } } });
  });
});

// Shape of a ChapterMarker MDF as GET /api/v1/mdfs/{id} returns it, with a field
// a Mimir admin added ('producerNote') and the chapterTitle view entries carrying an
// id that is not the field's id (the Logging table then shows '-').
const FIELD_ID = 'cccccccc-0000-4000-8000-000000000001';
const EXTRA_FIELD_ID = '7b2f0c1e-0000-4000-8000-00000000f0f0';
const VIEWS = ['scheduler', 'createPlaceholder', 'search', 'item', 'folder', 'upload', 'share', 'copyItem', 'editing', 'newVersion'];
function customerMdf({ viewId = 'aaaaaaaa-0000-4000-8000-000000000001', multiline = false } = {}) {
  const views = {};
  for (const v of VIEWS) {
    views[v] = [
      { visible: true, mdfSource: 'ChapterMarker', flex: 12, multiline, fieldHeight: 2, id: viewId, showAlways: true, fieldId: 'chapterTitle', label: 'Title' },
      { visible: true, mdfSource: 'ChapterMarker', flex: 12, multiline: true, fieldHeight: 2, id: EXTRA_FIELD_ID, showAlways: true, fieldId: 'producerNote' },
    ];
  }
  views.customView = [{ id: EXTRA_FIELD_ID, fieldId: 'producerNote', visible: true }];
  return {
    id: 'mdf-1', label: 'ChapterMarker', displayName: 'Chapter Marker', flavor: 'timed-metadata', active: true,
    rule: '{chapterTitle}', icon: 'bookmark', color: '#4A90D9FF', permissions: { read: {}, write: {} },
    fields: [
      { id: FIELD_ID, type: 'text', required: false, fieldId: 'chapterTitle', userCanRead: true, userCanWrite: true },
      { id: EXTRA_FIELD_ID, type: 'text', required: false, fieldId: 'producerNote', userCanRead: true, userCanWrite: true },
    ],
    views, viewSections: { item: [] },
  };
}

describe('ChapterMarker MDF body', () => {
  const { buildChapterMdfBody, chapterMdfNeedsRepair } = require('./index.js');

  it('builds a new MDF whose view entry ids equal the field id, multiline in the item view', () => {
    const body = buildChapterMdfBody('f-1');
    assert.deepEqual(body.fields, [{ id: 'f-1', fieldId: 'chapterTitle', type: 'text', required: false }]);
    assert.deepEqual(Object.keys(body.views).sort(), [...VIEWS].sort());
    for (const v of VIEWS) {
      assert.equal(body.views[v].length, 1);
      assert.equal(body.views[v][0].id, 'f-1');
      assert.equal(body.views[v][0].multiline, v === 'item');
      assert.equal(body.views[v][0].fieldHeight, 2);
    }
    assert.equal(body.rule, '{chapterTitle}');
    assert.equal(chapterMdfNeedsRepair(body), false);
  });

  it('flags a configured MDF whose chapterTitle view ids do not match the field id', () => {
    assert.equal(chapterMdfNeedsRepair(customerMdf()), true);
    assert.equal(chapterMdfNeedsRepair(customerMdf({ viewId: FIELD_ID })), false, 'multiline is the admin choice, not repaired');
    assert.equal(chapterMdfNeedsRepair(customerMdf({ viewId: FIELD_ID, multiline: true })), false);
    assert.equal(chapterMdfNeedsRepair({ fields: [], views: {} }), true);
  });

  it('repairs only the chapterTitle entries and keeps an admin-added field and its view entries', () => {
    const before = customerMdf();
    const body = buildChapterMdfBody(FIELD_ID, before);
    assert.deepEqual(body.fields, before.fields);
    assert.deepEqual(body.permissions, before.permissions);
    assert.deepEqual(body.views.customView, before.views.customView);
    for (const v of VIEWS) {
      assert.equal(body.views[v].length, 2);
      const [mine, theirs] = body.views[v];
      assert.deepEqual(theirs, before.views[v][1]);
      assert.equal(mine.id, FIELD_ID);
      assert.equal(mine.label, 'Title', 'keeps the admin label');
      assert.equal(mine.multiline, false, 'keeps the admin multiline choice');
    }
    assert.equal(chapterMdfNeedsRepair(body), false);
  });
});

describe('ChapterMarker MDF lookup', () => {
  let fresh;
  let calls;
  let stored;
  before(() => { delete process.env.CHAPTER_FORM_ID; });
  beforeEach(() => {
    // A fresh module per test: the MDF id is cached per Lambda container.
    delete require.cache[require.resolve('./index.js')];
    fresh = require('./index.js').handler;
  });
  after(() => {
    process.env.CHAPTER_FORM_ID = 'chapter-form';
    delete require.cache[require.resolve('./index.js')];
  });

  it('repairs an existing customer MDF in place on the next run, then writes the chapters', async () => {
    stored = customerMdf();
    calls = [];
    global.fetch = async (url, init = {}) => {
      const method = init.method || 'GET';
      calls.push({ url: String(url), method });
      const json = async () => {
        if (String(url).endsWith('/api/v1/mdfs')) return { _embedded: { collection: [{ id: 'mdf-1', label: 'ChapterMarker', displayName: 'Chapter Marker', flavor: 'timed-metadata' }] } };
        return stored;
      };
      if (method === 'PUT' && String(url).endsWith('/mdfs/mdf-1')) stored = JSON.parse(init.body);
      return { ok: true, status: 200, json, text: async () => '' };
    };
    const out = await fresh({ itemId: ITEM_ID, chapters: CHAPTERS, mimirApiKey: 'k' });
    assert.equal(out.chaptersCreated, 1);
    assert.deepEqual(calls.map(c => `${c.method} ${c.url.replace(/^https:\/\/[^/]+/, '')}`), [
      'GET /api/v1/mdfs', 'GET /api/v1/mdfs/mdf-1', 'PUT /api/v1/mdfs/mdf-1', 'GET /api/v1/mdfs/mdf-1',
      `PUT /api/v1/items/${ITEM_ID}/timedMetadata`,
    ]);
    assert.equal(stored.fields.length, 2, 'producerNote kept');
    assert.ok(stored.views.item.every(e => e.fieldId !== 'chapterTitle' || (e.id === FIELD_ID && e.multiline === false)), 'id fixed, admin multiline kept');
  });

  it('creates the MDF and re-PUTs the views when Mimir gives the new field its own id', async () => {
    stored = null;
    const puts = [];
    global.fetch = async (url, init = {}) => {
      const method = init.method || 'GET';
      const path = String(url).replace(/^https:\/\/[^/]+/, '');
      if (method === 'GET' && path === '/api/v1/mdfs') return { ok: true, status: 200, json: async () => ({ _embedded: { collection: [] } }) };
      if (method === 'POST') return { ok: true, status: 201, json: async () => ({ id: 'mdf-2' }) };
      if (method === 'PUT' && path === '/api/v1/mdfs/mdf-2') {
        const body = JSON.parse(init.body);
        puts.push(body);
        // Mimir keeps an id it already has, and assigns its own to a new field.
        body.fields = body.fields.map(f => (f.id === 'server-id' ? f : { ...f, id: 'server-id' }));
        stored = body;
        return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
      }
      if (method === 'GET' && path === '/api/v1/mdfs/mdf-2') return { ok: true, status: 200, json: async () => stored };
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    };
    await fresh({ itemId: ITEM_ID, chapters: CHAPTERS, mimirApiKey: 'k' });
    assert.equal(puts.length, 2);
    assert.ok(puts[1].views.item.every(e => e.id === 'server-id'));
    assert.ok(Object.values(stored.views).every(entries => entries.every(e => e.id === 'server-id')));
  });

  it('does not PUT over an existing MDF it cannot read', async () => {
    const methods = [];
    global.fetch = async (url, init = {}) => {
      methods.push(`${init.method || 'GET'} ${String(url).replace(/^https:\/\/[^/]+/, '')}`);
      if (String(url).endsWith('/api/v1/mdfs')) return { ok: true, status: 200, json: async () => ({ _embedded: { collection: [{ id: 'mdf-1', label: 'ChapterMarker', flavor: 'timed-metadata' }] } }) };
      if (String(url).endsWith('/mdfs/mdf-1')) return { ok: false, status: 500, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
    };
    await fresh({ itemId: ITEM_ID, chapters: CHAPTERS, mimirApiKey: 'k' });
    assert.deepEqual(methods, ['GET /api/v1/mdfs', 'GET /api/v1/mdfs/mdf-1', `PUT /api/v1/items/${ITEM_ID}/timedMetadata`]);
  });
});

// Run with: node --test   (from lambda/story-context-handler)
//
// The rough-cut failure note (#77): text per failure reason, one note per run
// (dedupe by title), a failed write swallowed and logged, and the
// ROUGH_CUT_FAILURE_NOTE switch. fetch is a fake; nothing reaches Saga.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { writeFailureNote, failureNoteText } = require('./failure-note');

const SECRETS = { 'arn:key': 'FAKE-SAGA-KEY', 'arn:url': 'https://saga.example.com/v1' };
const getSecret = async (arn) => {
  if (!(arn in SECRETS)) throw new Error('no such secret');
  return SECRETS[arn];
};
const RUN = 'generate-vosot-1765000000000-abc123def';
const event = (over = {}) => ({
  action: 'roughCutFailureNote', storyId: 'story-1', roughCutType: 'vosot', executionName: RUN,
  error: 'RoughCutNoSoundbite', failedState: 'InvokeRoughCutAgent',
  sagaApiKeySecretArn: 'arn:key', sagaApiUrlSecretArn: 'arn:url', ...over,
});

// Fake Saga notes API: `notes` is the story's note list; `fail` maps a method to an HTTP status.
function fakeSaga({ notes = [], fail = {} } = {}) {
  const calls = [];
  const fetch = async (url, opts) => {
    const method = opts.method || 'GET';
    calls.push({ url, method, headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : undefined });
    if (fail[method]) return { ok: false, status: fail[method], json: async () => ({}) };
    if (method === 'GET') return { ok: true, status: 200, json: async () => ({ notes }) };
    if (method === 'POST') return { ok: true, status: 201, json: async () => ({ id: 'ORG-NTE-new' }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  return { fetch, calls };
}

let warnings;
let origWarn;
let origLog;
beforeEach(() => {
  delete process.env.ROUGH_CUT_FAILURE_NOTE;
  warnings = [];
  origWarn = console.warn;
  origLog = console.log;
  console.warn = (m) => warnings.push(String(m));
  console.log = () => {};
});
afterEach(() => {
  console.warn = origWarn;
  console.log = origLog;
});

describe('failure note text', () => {
  const cases = [
    ['RoughCutNoVideo', 'InvokeRoughCutAgent', 'the story has no usable video.', 'Add at least one video clip', '[RoughCutNoVideo]'],
    ['RoughCutNoSoundbite', 'InvokeRoughCutAgent', "no soundbite was found in the story's video.", 'use Generate VO instead', '[RoughCutNoSoundbite]'],
    ['ScriptAnalysisError', 'InvokeRoughCutAgent', 'the script could not be analysed.', 'has a script', '[ScriptAnalysisError]'],
    ['SourceMaterialError', 'InvokeRoughCutAgent', "the script could not be matched to the story's video.", 'finished processing', '[SourceMaterialError]'],
    ['TimelineAssemblyError', 'InvokeRoughCutAgent', 'the timeline could not be built.', 'Run the action again', '[TimelineAssemblyError]'],
    ['States.Timeout', 'InvokeRoughCutAgent', 'the run took too long and was stopped.', 'times out again', '[Timeout]'],
    ['Lambda.Unknown', 'GatherStoryContext', 'the story could not be read from Saga.', 'Run the action again', '[StoryReadError]'],
    ['RoughCutAgentError', 'InvokeRoughCutAgent', 'an internal error stopped the run.', 'run name below', '[RoughCutAgentError]'],
    ['ConfigurationError', 'InvokeRoughCutAgent', 'an internal error stopped the run.', 'run name below', '[RoughCutAgentError]'],
  ];
  for (const [error, failedState, reason, next, tag] of cases) {
    it(`${error} from ${failedState}`, () => {
      const { title, description } = failureNoteText(event({ error, failedState }));
      assert.equal(title, `Rough cut failed (Generate VOSOT) - run ${RUN}`);
      assert.ok(description.startsWith(`Rough cut failed (Generate VOSOT): ${reason}`), description);
      assert.ok(description.includes(next), description);
      assert.ok(description.endsWith(`Run: ${RUN} ${tag}`), description);
    });
  }

  it('labels each rough-cut type, defaulting to AI VO', () => {
    assert.match(failureNoteText(event({ roughCutType: 'package' })).title, /\(Generate Package\)/);
    assert.match(failureNoteText(event({ roughCutType: 'vo' })).title, /\(Generate VO\)/);
    assert.match(failureNoteText(event({ roughCutType: undefined })).title, /\(Generate AI VO\)/);
  });

  it('never carries anything but the execution name: no cause, no odd run name', () => {
    const { title, description } = failureNoteText(event({
      executionName: 'x arn:aws:states:us-east-1:123456789012:execution', cause: 'arn:aws:secret token=abc',
    }));
    assert.equal(title, 'Rough cut failed (Generate VOSOT)');
    assert.doesNotMatch(title + description, /arn|token|123456789012|story-1/);
  });
});

describe('writeFailureNote', () => {
  it('creates the note, then patches in description and Slate content', async () => {
    const saga = fakeSaga();
    const r = await writeFailureNote(event(), { getSecret, fetch: saga.fetch });
    assert.equal(r.written, true);
    assert.deepEqual(saga.calls.map((c) => c.method), ['GET', 'POST', 'PATCH']);
    assert.equal(saga.calls[0].url, 'https://saga.example.com/v1/stories/story-1/notes');
    assert.equal(saga.calls[2].url, 'https://saga.example.com/v1/stories/story-1/notes/ORG-NTE-new');
    assert.equal(saga.calls[0].headers['x-api-key'], 'FAKE-SAGA-KEY');
    const patch = saga.calls[2].body;
    assert.equal(patch.title, `Rough cut failed (Generate VOSOT) - run ${RUN}`);
    assert.match(patch.description, /\[RoughCutNoSoundbite\]$/);
    assert.equal(patch.content.document[0].children[0].text, patch.description.split('\n')[0]);
  });

  it('dedupes: a retry finds its own note by title and updates it instead of adding one', async () => {
    const title = `Rough cut failed (Generate VOSOT) - run ${RUN}`;
    const saga = fakeSaga({ notes: [{ id: 'ORG-NTE-other', title: 'Key Facts' }, { id: 'ORG-NTE-mine', title }] });
    const r = await writeFailureNote(event(), { getSecret, fetch: saga.fetch });
    assert.equal(r.written, true);
    assert.equal(r.updated, true);
    assert.deepEqual(saga.calls.map((c) => c.method), ['GET', 'PATCH']);
    assert.match(saga.calls[1].url, /\/notes\/ORG-NTE-mine$/);
  });

  it('a different run on the same story gets its own note', async () => {
    const saga = fakeSaga({ notes: [{ id: 'ORG-NTE-old', title: 'Rough cut failed (Generate VOSOT) - run generate-vosot-1-old' }] });
    await writeFailureNote(event(), { getSecret, fetch: saga.fetch });
    assert.deepEqual(saga.calls.map((c) => c.method), ['GET', 'POST', 'PATCH']);
  });

  for (const method of ['GET', 'POST', 'PATCH']) {
    it(`swallows a failed ${method} and logs only the status`, async () => {
      const saga = fakeSaga({ fail: { [method]: 403 } });
      const r = await writeFailureNote(event(), { getSecret, fetch: saga.fetch });
      assert.deepEqual(r, { written: false, reason: 'HTTP 403' });
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /Could not write the rough-cut failure note: Error \(HTTP 403\)/);
      assert.doesNotMatch(warnings[0], /saga\.example\.com|FAKE-SAGA-KEY/);
    });
  }

  it('swallows a network error or an unreadable secret', async () => {
    const r1 = await writeFailureNote(event(), { getSecret, fetch: async () => { throw new TypeError('fetch failed https://saga.example.com/v1'); } });
    assert.deepEqual(r1, { written: false, reason: 'TypeError' });
    const r2 = await writeFailureNote(event({ sagaApiKeySecretArn: 'arn:missing' }), { getSecret, fetch: fakeSaga().fetch });
    assert.equal(r2.written, false);
    for (const w of warnings) assert.doesNotMatch(w, /saga\.example\.com/);
  });

  for (const value of ['false', '0', 'off', 'NO']) {
    it(`writes nothing when ROUGH_CUT_FAILURE_NOTE=${value}`, async () => {
      process.env.ROUGH_CUT_FAILURE_NOTE = value;
      const saga = fakeSaga();
      assert.deepEqual(await writeFailureNote(event(), { getSecret, fetch: saga.fetch }), { written: false, reason: 'disabled' });
      assert.equal(saga.calls.length, 0);
    });
  }

  it('writes nothing without a story id', async () => {
    const saga = fakeSaga();
    assert.equal((await writeFailureNote(event({ storyId: '' }), { getSecret, fetch: saga.fetch })).written, false);
    assert.equal(saga.calls.length, 0);
  });

  it('falls back to the Lambda environment for the secret ARNs', async () => {
    process.env.SAGA_API_KEY_SECRET_ARN = 'arn:key';
    process.env.SAGA_API_URL_SECRET_ARN = 'arn:url';
    try {
      const saga = fakeSaga();
      const r = await writeFailureNote(event({ sagaApiKeySecretArn: undefined, sagaApiUrlSecretArn: undefined }), { getSecret, fetch: saga.fetch });
      assert.equal(r.written, true);
    } finally {
      delete process.env.SAGA_API_KEY_SECRET_ARN;
      delete process.env.SAGA_API_URL_SECRET_ARN;
    }
  });
});

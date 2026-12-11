// Run with: node --test   (from lambda/story-context-handler)
//
// The rough-cut failure note (#77): text per failure reason, one note per run
// (dedupe by the run name Saga keeps in the title), a failed write swallowed and logged, and the
// ROUGH_CUT_FAILURE_NOTE switch. fetch is a fake; nothing reaches Saga.
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { writeFailureNote, failureNoteText, writeWarningNote, warningNoteText } = require('./failure-note');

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
      assert.equal(title, `Rough cut failed (Generate VOSOT) - run ${RUN} ${tag}`);
      const lines = description.split('\n');
      assert.equal(lines[0], title); // Saga keeps the first line as the title
      assert.equal(lines[1].toLowerCase(), reason.toLowerCase());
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
    assert.equal(title, 'Rough cut failed (Generate VOSOT) [RoughCutNoSoundbite]');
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
    assert.equal(patch.title, `Rough cut failed (Generate VOSOT) - run ${RUN} [RoughCutNoSoundbite]`);
    assert.match(patch.description, /\[RoughCutNoSoundbite\]$/);
    assert.equal(patch.content.document[0].children[0].text, patch.description.split('\n')[0]);
  });

  // A note as Saga's GET /stories/{id}/notes returns it after the write: the
  // title and description are both the first line of the sent description.
  const stored = (id, run = RUN, over = {}) => {
    const first = failureNoteText(event({ executionName: run })).title;
    return { contentUrl: `https://content.example.com/${id}`, createdAt: '2026-12-09T03:58:00.000Z', description: first,
      entityId: 'story-1', id, title: first, type: 'note', updatedAt: '2026-12-09T03:58:01.000Z', ...over };
  };

  it('dedupes: a retry finds its own note under the title Saga stored and updates it', async () => {
    const saga = fakeSaga({ notes: [{ id: 'NTE-other', title: 'Key Facts' }, stored('NTE-mine')] });
    const r = await writeFailureNote(event(), { getSecret, fetch: saga.fetch });
    assert.equal(r.written, true);
    assert.equal(r.updated, true);
    assert.deepEqual(saga.calls.map((c) => c.method), ['GET', 'PATCH']);
    assert.match(saga.calls[1].url, /\/notes\/NTE-mine$/);
  });

  it('dedupes on the stored title even when Saga drops the sent title entirely', async () => {
    // The shape seen live before this fix: title = description = first line.
    const first = failureNoteText(event()).description.split('\n')[0];
    const saga = fakeSaga({ notes: [stored('NTE-mine', RUN, { title: first, description: first })] });
    assert.equal((await writeFailureNote(event(), { getSecret, fetch: saga.fetch })).updated, true);
  });

  it('dedupes on the shape read live after this fix: title kept, description = second line', async () => {
    const { title, description } = failureNoteText(event());
    const saga = fakeSaga({ notes: [stored('NTE-mine', RUN, { title, description: description.split('\n')[1] })] });
    const r = await writeFailureNote(event(), { getSecret, fetch: saga.fetch });
    assert.equal(r.updated, true);
    assert.deepEqual(saga.calls.map((c) => c.method), ['GET', 'PATCH']);
  });

  it('a different run on the same story gets its own note, also when its name extends this one', async () => {
    const saga = fakeSaga({ notes: [stored('NTE-old', 'generate-vosot-1-old'), stored('NTE-longer', `${RUN}-2`)] });
    await writeFailureNote(event(), { getSecret, fetch: saga.fetch });
    const notesCalls = saga.calls.filter((c) => !c.url.startsWith('https://content.example.com/'));
    assert.deepEqual(notesCalls.map((c) => c.method), ['GET', 'POST', 'PATCH']);
  });

  it('falls back to the Run line in contentUrl when the stored title does not name the run', async () => {
    const cut = 'Rough cut failed (Generate VOSOT) - run generate-vo'; // e.g. a shortened title
    const notes = [stored('NTE-mine', RUN, { title: cut, description: cut })];
    const saga = fakeSaga({ notes });
    const contentFetch = async (url, opts) => {
      if (url === 'https://content.example.com/NTE-mine') {
        assert.equal(opts.headers, undefined); // no Saga key to the content URL
        return { ok: true, status: 200, text: async () => JSON.stringify({ document: [{ children: [{ text: `Run: ${RUN} [RoughCutNoSoundbite]` }] }] }) };
      }
      return saga.fetch(url, opts);
    };
    const r = await writeFailureNote(event(), { getSecret, fetch: contentFetch });
    assert.equal(r.updated, true);
    assert.deepEqual(saga.calls.map((c) => c.method), ['GET', 'PATCH']);
  });

  it('a content fetch that fails counts as no match: one new note, nothing thrown', async () => {
    const cut = 'Rough cut failed (Generate VOSOT)';
    const saga = fakeSaga({ notes: [stored('NTE-x', RUN, { title: cut, description: cut })] });
    const f = async (url, opts) => (url.startsWith('https://content.example.com/') ? { ok: false, status: 403 } : saga.fetch(url, opts));
    const r = await writeFailureNote(event(), { getSecret, fetch: f });
    assert.equal(r.written, true);
    assert.equal(r.updated, false);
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

describe('warning note (rough cut succeeded off-spec)', () => {
  const wevent = (over = {}) => ({
    action: 'roughCutWarningNote', storyId: 'story-1', roughCutType: 'package', executionName: RUN,
    warnings: ['audio-past-v1', 'v1-length-off-target'],
    sagaApiKeySecretArn: 'arn:key', sagaApiUrlSecretArn: 'arn:url', ...over,
  });

  it('names the run and lists one fixed line per warning, never the raw code for a known one', () => {
    const { title, description } = warningNoteText(wevent());
    assert.equal(title, `Rough cut finished with warnings (Generate Package) - run ${RUN} [RoughCutOffSpec]`);
    const lines = description.split('\n');
    assert.equal(lines[0], title);
    assert.ok(lines.includes('- An audio track runs past the end of the video track.'));
    assert.ok(lines.includes('- The video track (V1) is longer or shorter than the target length.'));
    assert.equal(lines[lines.length - 1], `Run: ${RUN} [RoughCutOffSpec]`);
    assert.ok(!description.includes('audio-past-v1'));
  });

  it('has a fixed line for the Stage 1 source checks', () => {
    const { description } = warningNoteText(wevent({ warnings: ['sources-disagree', 'sot-not-in-media'] }));
    assert.ok(description.includes("- The story text and the story's video name different people. Check that they are the same story."));
    assert.ok(description.includes("- A soundbite quote is in none of the story's transcripts or the script, so it was left out of the script."));
    assert.ok(!description.includes('Check failed'));
  });

  it('shows an unknown code only when it is a plain token, and drops anything else', () => {
    const { description, codes } = warningNoteText(wevent({ warnings: ['new-check', 'Bad <b>text</b> https://x', '', null] }));
    assert.deepEqual(codes, ['new-check']);
    assert.ok(description.includes('- Check failed: new-check.'));
    assert.ok(!description.includes('https://'));
  });

  it('writes one note, then a retry updates the same note', async () => {
    const saga = fakeSaga();
    const first = await writeWarningNote(wevent(), { getSecret, fetch: saga.fetch });
    assert.equal(first.written, true);
    assert.equal(saga.calls.filter((c) => c.method === 'POST').length, 1);
    const stored = { id: 'ORG-NTE-new', title: first.title, description: first.title };
    const again = fakeSaga({ notes: [stored] });
    const second = await writeWarningNote(wevent(), { getSecret, fetch: again.fetch });
    assert.equal(second.updated, true);
    assert.equal(again.calls.filter((c) => c.method === 'POST').length, 0);
  });

  it('writes nothing for an empty or missing warnings list (a clean cut)', async () => {
    for (const warnings of [[], undefined, ['']]) {
      const saga = fakeSaga();
      const out = await writeWarningNote(wevent({ warnings }), { getSecret, fetch: saga.fetch });
      assert.equal(out.written, false);
      assert.equal(saga.calls.length, 0);
    }
  });

  it('honours ROUGH_CUT_FAILURE_NOTE=false and swallows a failed write', async () => {
    process.env.ROUGH_CUT_FAILURE_NOTE = 'false';
    const off = fakeSaga();
    assert.equal((await writeWarningNote(wevent(), { getSecret, fetch: off.fetch })).reason, 'disabled');
    assert.equal(off.calls.length, 0);
    delete process.env.ROUGH_CUT_FAILURE_NOTE;
    const failing = fakeSaga({ fail: { POST: 500 } });
    const out = await writeWarningNote(wevent(), { getSecret, fetch: failing.fetch });
    assert.equal(out.written, false);
    assert.ok(warnings.some((w) => w.includes('warning note') && w.includes('HTTP 500')));
  });
});

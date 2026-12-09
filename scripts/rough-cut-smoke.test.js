// Run: node --test scripts/rough-cut-smoke.test.js (from the repo root). No AWS calls.
const { test } = require('node:test');
const assert = require('node:assert');
const { evaluateRun, attachStoryNotes, parseCause } = require('./rough-cut-smoke');

const clip = (id, start, end, extra = {}) => ({ mimirItemId: id, start, end, ...extra });
const cover = (id, start, end, extra = {}) => clip(id, start, end, { brollCover: true, ...extra });
const result = (v1, a1 = [], a2 = [], totalDurationMs) => ({
  summary: { totalDurationMs: totalDurationMs ?? Math.max(0, ...v1.map((c) => c.end)) },
  sequenceDetails: { tracks: [{ id: 1, clips: v1 }, { id: 2, clips: [] }, { id: 3, clips: a1 }, { id: 4, clips: a2 }] },
});
// The execution-output summary of fix/rough-cut-reliability-1/-2.
const quality = (over = {}) => ({
  totalDurationMs: 30000, clipCount: 9, v1DurationMs: 30000, targetMs: 30000, soundbiteCount: 0,
  soundbiteShare: 0, a1ClipCount: 0, coverFromTalkingClips: 0, warnings: [], ...over,
});
const levels = (r, level) => evaluateRun(r).checks.filter((c) => c.level === level).map((c) => c.name);
const failed = (r) => levels(r, 'FAIL');
const check = (r, name) => evaluateRun(r).checks.find((c) => c.name === name);

// --- artifact path (runs before the quality fields) -------------------------

test('a 30 s live-read VO with gapless cover passes', () => {
  const v1 = [0, 4000, 8000, 12000, 16000, 20000, 24000, 27000].map((s, i, a) => cover(`b${i}`, s, a[i + 1] || 30000));
  const r = evaluateRun({ type: 'vo', status: 'SUCCEEDED', finalResult: result(v1), wordCounts: {}, videoAssets: 10 });
  assert.strictEqual(r.verdict, 'PASS');
});

test('a VOSOT with no SOT on V1 fails (#27)', () => {
  const v1 = [cover('b1', 0, 15000), cover('b2', 15000, 30000)];
  const r = { type: 'vosot', status: 'SUCCEEDED', finalResult: result(v1), wordCounts: { b1: 0, b2: 3 }, videoAssets: 10 };
  assert.deepStrictEqual(failed(r), ['sot-present']);
});

test('a 94 s VOSOT fails the length check against the 30 s target (12-08 case)', () => {
  const v1 = [clip('i1', 0, 94000)];
  const r = { type: 'vosot', status: 'SUCCEEDED', finalResult: result(v1), wordCounts: { i1: 1131 }, videoAssets: 10 };
  assert.ok(failed(r).includes('v1-length'));
  assert.strictEqual(check(r, 'sot-share').level, 'WARN');
});

test('a Package with no video on V1 fails (12-08 no-video Package case)', () => {
  const a1 = [clip('vo1', 0, 12000), clip('vo2', 12000, 24254)];
  const r = { type: 'package', status: 'SUCCEEDED', finalResult: result([], a1, [], 47639), wordCounts: {}, videoAssets: 0 };
  const out = evaluateRun(r);
  assert.ok(failed(r).includes('v1-has-video'));
  assert.ok(out.checks.some((c) => c.name === 'fixture-has-video' && c.level === 'INVALID_FIXTURE'));
  assert.strictEqual(out.verdict, 'FAIL');
});

test('an audible wordy clip used as AI VO cover fails the doubled-voice check (#22)', () => {
  const v1 = [cover('pkg', 0, 15000), cover('b1', 15000, 30000)];
  const a1 = [clip('vo1', 5000, 25000)];
  const r = { type: 'ai-vo', status: 'SUCCEEDED', finalResult: result(v1, a1), wordCounts: { pkg: 240, b1: 0 }, videoAssets: 10 };
  assert.deepStrictEqual(failed(r), ['no-doubled-voice']);
});

test('a muted talking clip as AI VO cover is a WARN, not a FAIL (#22)', () => {
  const v1 = [cover('pkg', 0, 15000, { muteAudio: true }), cover('b1', 15000, 30000)];
  const a1 = [clip('vo1', 5000, 25000)];
  const r = { type: 'ai-vo', status: 'SUCCEEDED', finalResult: result(v1, a1), wordCounts: { pkg: 240, b1: 0 }, videoAssets: 10 };
  assert.deepStrictEqual(failed(r), []);
  assert.strictEqual(check(r, 'no-doubled-voice').level, 'PASS');
  assert.strictEqual(check(r, 'talking-cover-muted').level, 'WARN');
  assert.strictEqual(evaluateRun(r).verdict, 'WARN');
});

test('SOT audio on A2 under its own soundbite is not a doubled voice', () => {
  const v1 = [cover('b1', 0, 30000), clip('i1', 30000, 45000), cover('b2', 45000, 90000)];
  const a1 = [clip('vo1', 0, 30000), clip('vo2', 45000, 90000)];
  const a2 = [clip('i1', 30000, 45000)];
  const r = { type: 'package', status: 'SUCCEEDED', finalResult: result(v1, a1, a2), wordCounts: { b1: 0, b2: 2, i1: 300 }, videoAssets: 10 };
  assert.strictEqual(evaluateRun(r).verdict, 'PASS');
});

test('a talking A2 clip outside a soundbite is not graded (Cutter never plays A2)', () => {
  const v1 = [cover('b1', 0, 30000)];
  const a1 = [clip('vo1', 0, 30000)];
  const a2 = [clip('pc', 5000, 10000)];
  const r = { type: 'ai-vo', status: 'SUCCEEDED', finalResult: result(v1, a1, a2), wordCounts: { b1: 0, pc: 400 }, videoAssets: 10 };
  assert.strictEqual(evaluateRun(r).verdict, 'PASS');
});

test('an AI voice on a live-read VO fails', () => {
  const v1 = [cover('b1', 0, 30000)];
  const r = { type: 'vo', status: 'SUCCEEDED', finalResult: result(v1, [clip('vo1', 0, 20000)]), wordCounts: {}, videoAssets: 5 };
  assert.deepStrictEqual(failed(r), ['no-ai-voice']);
});

test('a FAILED execution fails without needing the artifact, and names the error', () => {
  const r = evaluateRun({ type: 'ai-vo', status: 'FAILED', failedState: 'InvokeRoughCutAgent', errorName: 'RoughCutNoVideo', finalResult: null });
  assert.strictEqual(r.verdict, 'FAIL');
  assert.deepStrictEqual(r.checks.map((c) => c.name), ['status']);
  assert.match(r.checks[0].detail, /FAILED \(InvokeRoughCutAgent: RoughCutNoVideo\)/);
});

test('a V1 gap fails', () => {
  const v1 = [cover('b1', 0, 10000), cover('b2', 12000, 30000)];
  const r = { type: 'vo', status: 'SUCCEEDED', finalResult: result(v1), wordCounts: {}, videoAssets: 5 };
  assert.deepStrictEqual(failed(r), ['v1-gapless']);
});

test('a SUCCEEDED older run with neither artifact nor quality fields fails on the artifact', () => {
  const r = { type: 'vo', status: 'SUCCEEDED', summary: { totalDurationMs: 30000, clipCount: 4 }, finalResult: null };
  assert.deepStrictEqual(failed(r), ['artifact']);
});

// --- execution-summary path (fix/rough-cut-reliability-1/-2) -----------------

test('a VO graded from the summary alone passes with an artifact WARN', () => {
  const r = { type: 'vo', status: 'SUCCEEDED', summary: quality(), finalResult: null, videoAssets: 5 };
  const out = evaluateRun(r);
  assert.strictEqual(out.verdict, 'WARN');
  assert.deepStrictEqual(levels(r, 'WARN'), ['artifact']);
  assert.match(check(r, 'v1-length').detail, /\(summary\)/);
});

test('summary fields take precedence over the artifact for structural checks', () => {
  // The artifact V1 is 30 s, but the summary says 47 s with a gap and an AI voice.
  const v1 = [cover('b1', 0, 30000)];
  const s = quality({ v1DurationMs: 47000, totalDurationMs: 47000, a1ClipCount: 2,
    warnings: ['v1-not-gapless', 'v1-length-off-target'] });
  const r = { type: 'vo', status: 'SUCCEEDED', summary: s, finalResult: result(v1), wordCounts: {}, videoAssets: 5 };
  assert.deepStrictEqual(failed(r), ['v1-gapless', 'v1-length', 'no-ai-voice']);
  assert.strictEqual(check(r, 'agent-warnings').detail, 'v1-not-gapless, v1-length-off-target');
});

test('the 12-08 no-video Package shape fails from the summary alone', () => {
  const s = quality({ v1DurationMs: 0, targetMs: 90000, totalDurationMs: 24254, a1ClipCount: 2,
    clipCount: 2, warnings: ['v1-length-off-target', 'no-soundbite', 'audio-past-v1'] });
  const r = { type: 'package', status: 'SUCCEEDED', summary: s, finalResult: null, videoAssets: 0 };
  assert.deepStrictEqual(failed(r), ['v1-has-video', 'v1-length']);
  assert.strictEqual(evaluateRun(r).verdict, 'FAIL');
});

test('the summary target is used for the length check', () => {
  const s = quality({ targetMs: 60000, v1DurationMs: 60000, totalDurationMs: 60000, a1ClipCount: 3, soundbiteCount: 1, soundbiteShare: 0.2 });
  const r = { type: 'package', status: 'SUCCEEDED', summary: s, finalResult: null, videoAssets: 5 };
  assert.deepStrictEqual(failed(r), []);
  assert.match(check(r, 'v1-length').detail, /want 45-75s/);
});

test('without the artifact, VOSOT soundbite checks use the agent count', () => {
  const none = { type: 'vosot', status: 'SUCCEEDED', summary: quality(), finalResult: null, videoAssets: 5 };
  assert.deepStrictEqual(failed(none), ['sot-present']);
  const one = { ...none, summary: quality({ soundbiteCount: 1, soundbiteShare: 0.333 }) };
  assert.deepStrictEqual(failed(one), []);
  assert.match(check(one, 'sot-present').detail, /agent count/);
  const high = { ...none, summary: quality({ soundbiteCount: 1, soundbiteShare: 0.84 }) };
  assert.strictEqual(check(high, 'sot-share').level, 'WARN');
});

test('without the artifact, doubled voice reads coverFromTalkingClips', () => {
  const base = { type: 'ai-vo', status: 'SUCCEEDED', finalResult: null, videoAssets: 5 };
  const clean = { ...base, summary: quality({ a1ClipCount: 2 }) };
  assert.strictEqual(check(clean, 'no-doubled-voice').level, 'PASS');
  const muted = { ...base, summary: quality({ a1ClipCount: 2, coverFromTalkingClips: 2, warnings: ['cover-from-talking-clip'] }) };
  assert.deepStrictEqual(failed(muted), []);
  assert.strictEqual(check(muted, 'talking-cover-muted').level, 'WARN');
  const unknown = { ...base, summary: quality({ a1ClipCount: 2, coverFromTalkingClips: null }) };
  assert.strictEqual(check(unknown, 'no-doubled-voice').level, 'WARN');
});

// --- negative fixtures --------------------------------------------------------

test('a no-video fixture that fails with RoughCutNoVideo passes', () => {
  const r = { type: 'package', status: 'FAILED', failedState: 'InvokeRoughCutAgent', errorName: 'RoughCutNoVideo',
    expectError: 'RoughCutNoVideo', videoAssets: 0 };
  assert.strictEqual(evaluateRun(r).verdict, 'PASS');
});

test('a no-video fixture that succeeds, or fails with another error, fails', () => {
  const ok = { type: 'package', status: 'SUCCEEDED', expectError: 'RoughCutNoVideo', videoAssets: 0, summary: quality() };
  assert.deepStrictEqual(failed(ok), ['expected-failure']);
  const other = { type: 'package', status: 'FAILED', failedState: 'InvokeRoughCutAgent', errorName: 'TimelineAssemblyError',
    expectError: 'RoughCutNoVideo', videoAssets: 0 };
  assert.deepStrictEqual(failed(other), ['expected-failure']);
});

test('a no-video fixture whose story has video is an invalid fixture', () => {
  const r = { type: 'package', status: 'FAILED', failedState: 'InvokeRoughCutAgent', errorName: 'RoughCutNoVideo',
    expectError: 'RoughCutNoVideo', videoAssets: 4 };
  assert.strictEqual(evaluateRun(r).verdict, 'INVALID_FIXTURE');
});

test('a no-soundbite VOSOT fixture with no talking clip that fails with RoughCutNoSoundbite passes', () => {
  const r = { type: 'vosot', status: 'FAILED', failedState: 'InvokeRoughCutAgent', errorName: 'RoughCutNoSoundbite',
    expectError: 'RoughCutNoSoundbite', videoAssets: 6, talkingVideoAssets: 0 };
  assert.strictEqual(evaluateRun(r).verdict, 'PASS');
});

test('a no-soundbite fixture with a talking clip, or not a VOSOT, is an invalid fixture', () => {
  const talking = { type: 'vosot', status: 'FAILED', failedState: 'InvokeRoughCutAgent', errorName: 'RoughCutNoSoundbite',
    expectError: 'RoughCutNoSoundbite', videoAssets: 6, talkingVideoAssets: 1 };
  assert.deepStrictEqual(levels(talking, 'INVALID_FIXTURE'), ['fixture-has-no-talking-clip']);
  const pkg = { ...talking, type: 'package', talkingVideoAssets: 0 };
  assert.deepStrictEqual(levels(pkg, 'INVALID_FIXTURE'), ['fixture-is-vosot']);
});

test('an unknown expected error is an invalid fixture', () => {
  const r = { type: 'vo', status: 'FAILED', errorName: 'X', expectError: 'NoSuchError' };
  assert.strictEqual(evaluateRun(r).verdict, 'INVALID_FIXTURE');
});

test('parseCause reads the state and error name from the failure cause', () => {
  assert.deepStrictEqual(parseCause('InvokeRoughCutAgent: RoughCutNoVideo: Story has no video assets (8 assets)'),
    { failedState: 'InvokeRoughCutAgent', errorName: 'RoughCutNoVideo' });
  assert.deepStrictEqual(parseCause('InvokeRoughCutAgent: States.Timeout: '),
    { failedState: 'InvokeRoughCutAgent', errorName: 'States.Timeout' });
  assert.deepStrictEqual(parseCause(undefined), { failedState: null, errorName: null });
});

// --- failure note (#77) ---------------------------------------------------------

const NAME = 'smoke-package-1-abc';
// As GatherStoryContext passes a note on: Saga stores the first line of the
// description as both title and description.
const note = (tag, name = NAME) => {
  const first = `Rough cut failed (Generate Package) - run ${name} [${tag}]`;
  return { title: first, description: first };
};
const failedRun = (over = {}) => ({ name: NAME, type: 'package', status: 'FAILED', failedState: 'InvokeRoughCutAgent',
  errorName: 'RoughCutNoVideo', expectError: 'RoughCutNoVideo', videoAssets: 0,
  noteWrite: { written: true }, ...over });

test('an expected failure whose note is on the story passes', () => {
  assert.strictEqual(evaluateRun(failedRun({ storyNotesAfter: [note('RoughCutNoVideo')] })).verdict, 'PASS');
});

test('a written note not yet read back passes, and says so', () => {
  const c = check(failedRun(), 'failure-note');
  assert.strictEqual(c.level, 'PASS');
  assert.match(c.detail, /not read back/);
});

test('a note missing from the next read, or with the wrong tag, fails', () => {
  assert.deepStrictEqual(failed(failedRun({ storyNotesAfter: [] })), ['failure-note']);
  assert.deepStrictEqual(failed(failedRun({ storyNotesAfter: [note('RoughCutNoVideo', 'another-run')] })), ['failure-note']);
  assert.deepStrictEqual(failed(failedRun({ storyNotesAfter: [note('RoughCutNoVideo', `${NAME}-2`)] })), ['failure-note']);
  // The pre-fix shape: Saga kept "...: the story has no usable video." and dropped the run name.
  const old = 'Rough cut failed (Generate Package): the story has no usable video.';
  assert.deepStrictEqual(failed(failedRun({ storyNotesAfter: [{ title: old, description: old }] })), ['failure-note']);
  assert.deepStrictEqual(failed(failedRun({ storyNotesAfter: [note('RoughCutAgentError')] })), ['failure-note']);
});

test('a note that was not written, or a run without WriteFailureNote, is a WARN', () => {
  assert.strictEqual(check(failedRun({ noteWrite: { written: false, reason: 'HTTP 403' } }), 'failure-note').level, 'WARN');
  assert.match(check(failedRun({ noteWrite: { written: false, reason: 'disabled' } }), 'failure-note').detail, /ROUGH_CUT_FAILURE_NOTE is off/);
  assert.strictEqual(check(failedRun({ noteWrite: null }), 'failure-note').level, 'WARN');
});

test('the expected tag follows the note text: timeouts, story-read failures and unknown errors', () => {
  const timeout = failedRun({ expectError: undefined, errorName: 'States.Timeout', storyNotesAfter: [note('Timeout')] });
  assert.strictEqual(check(timeout, 'failure-note').level, 'PASS');
  const early = failedRun({ expectError: undefined, failedState: 'GatherStoryContext', errorName: 'Lambda.Unknown',
    storyNotesAfter: [note('StoryReadError')] });
  assert.strictEqual(check(early, 'failure-note').level, 'PASS');
  const other = failedRun({ expectError: undefined, errorName: 'ConfigurationError', storyNotesAfter: [note('RoughCutAgentError')] });
  assert.strictEqual(check(other, 'failure-note').level, 'PASS');
});

test('a success has no failure-note check', () => {
  const ok = { type: 'vo', status: 'SUCCEEDED', summary: quality(), finalResult: null, videoAssets: 5, storyNotesAfter: [] };
  assert.strictEqual(check(ok, 'failure-note'), undefined);
});

test('attachStoryNotes gives each run the next read of its story, and skips when another run ended in between', () => {
  const st = (v) => [{ title: v }];
  const a1 = { storyId: 's1', gatherMs: 0, stopMs: 100, storyNotesAtStart: st('old') };
  const a2 = { storyId: 's1', gatherMs: 200, stopMs: 300, storyNotesAtStart: st('after a1') };
  const b1 = { storyId: 's2', gatherMs: 0, stopMs: 100, storyNotesAtStart: st('other story') };
  attachStoryNotes([a1, a2, b1]);
  assert.deepStrictEqual(a1.storyNotesAfter, st('after a1'));
  assert.strictEqual(a2.storyNotesAfter, undefined); // last round: check by hand
  assert.strictEqual(b1.storyNotesAfter, undefined);

  // Concurrent runs on one story: c2 ended after c1 and before c3 read the story.
  const c1 = { storyId: 's3', gatherMs: 0, stopMs: 100, storyNotesAtStart: st('x') };
  const c2 = { storyId: 's3', gatherMs: 10, stopMs: 150, storyNotesAtStart: st('x') };
  const c3 = { storyId: 's3', gatherMs: 200, stopMs: 300, storyNotesAtStart: st('after c2') };
  attachStoryNotes([c1, c2, c3]);
  assert.strictEqual(c1.storyNotesAfter, undefined);
  assert.deepStrictEqual(c2.storyNotesAfter, st('after c2'));
});

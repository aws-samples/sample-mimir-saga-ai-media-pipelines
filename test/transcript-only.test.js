// Run with: npx cdk synth --quiet && node --test test/transcript-only.test.js
//
// Transcript-only mode for Summarize and Chapterize (lambda/*/transcript-only.js):
// a live recording without a flat file (Mimir liveRecording, no proxy, no
// highRes, media.segmentCount > 0; for example a finished NDI recording kept
// as 7703 MPEG-TS segments) has no video Nova or Amazon Transcribe can read.
//  - With timedTranscriptUrl the item goes to LiveRecordingChoice*, which
//    sends it to the live flatten step (PlanLiveWindows*, MP4 windows) and
//    then the model step; every other item goes straight to the model step.
//  - Without it, after the Mimir transcription wait, the Transcribe fallback
//    sends such an item to the live flatten step at VideoStagedFor*, before
//    the 20-minute proxy wait and before any download or Transcribe job; the
//    handler then uses the windows, whatever transcript Mimir has, or fails
//    the item with NoVideoFile naming the case.
//  - Every other item takes the fallback exactly as before.
// Checks the state-machines/*.asl.json files and the synthesized template,
// with a small Choice-rule evaluator (missing paths throw, as in Step
// Functions, except under IsPresent). Needs no AWS credentials. Set CDK_OUT
// to use another cloud assembly directory.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SM_DIR = path.join(ROOT, 'state-machines');
const CDK_OUT = process.env.CDK_OUT || path.join(ROOT, 'cdk.out');
const TEMPLATE = path.join(CDK_OUT, 'MSAI-CoreStack.template.json');

const MACHINES = [
  { file: 'summarize-content', map: 'ProcessItemsSummarizer', choice: 'HasMimirTranscript', details: 'GetMimirDetailsSummarizer',
    staged: 'VideoStagedForTranscript', proxyStatus: 'MimirProxyStatusForTranscript', useStaged: 'UseStagedVideoUri', content: 'SummarizeContent',
    live: 'LiveRecordingChoiceSummarizer', plan: 'PlanLiveWindowsSummarizer' },
  { file: 'chapterize-content', map: 'ProcessItemsChapterize', choice: 'HasMimirTranscriptChapterize', details: 'GetMimirDetailsChapterize',
    staged: 'VideoStagedForChapters', proxyStatus: 'MimirProxyStatusForChapters', useStaged: 'UseStagedVideoUriChapters', content: 'ChapterizeContent',
    live: 'LiveRecordingChoiceChapterize', plan: 'PlanLiveWindowsChapterize' },
];

// --- Choice rule evaluator (the operators these machines use) -------------
const MISSING = Symbol('missing');
function get(input, p) {
  let v = input;
  for (const k of p.replace(/^\$\.?/, '').split('.').filter(Boolean)) {
    if (v === null || typeof v !== 'object' || !(k in v)) return MISSING;
    v = v[k];
  }
  return v;
}
function rule(r, input) {
  if (r.And) return r.And.every((x) => rule(x, input));
  if (r.Or) return r.Or.some((x) => rule(x, input));
  if (r.Not) return !rule(r.Not, input);
  const v = get(input, r.Variable);
  if ('IsPresent' in r) return (v !== MISSING) === r.IsPresent;
  if (v === MISSING) throw new Error(`States.Runtime: Invalid path '${r.Variable}'`);
  if ('IsNull' in r) return (v === null) === r.IsNull;
  if ('IsNumeric' in r) return (typeof v === 'number') === r.IsNumeric;
  if ('NumericGreaterThan' in r) return typeof v === 'number' && v > r.NumericGreaterThan;
  if ('BooleanEquals' in r) return v === r.BooleanEquals;
  if ('StringEquals' in r) return v === r.StringEquals;
  throw new Error(`operator not modelled: ${JSON.stringify(r)}`);
}
function next(state, input) {
  const hit = state.Choices.find((c) => rule(c, input));
  return hit ? hit.Next : state.Default;
}

// --- Fixtures: what reaches VideoStagedFor* (fake ids and URLs) -----------
const LIVE_MIMIR = {
  id: '00000000-0000-4000-8000-0000000000aa', title: 'COUNCIL MEETING 2', itemState: 'resources_deleted', mediaType: 'video/mp2t',
  liveRecording: { state: 'finished' }, media: { segmentCount: 7703 }, generatedContentLocation: 'example-media-bucket/feeds/',
  proxy: null, transcriptionEnabled: true, transcriptionState: 'complete',
};
const state = (mimirDetails, extra = {}) => ({
  id: mimirDetails.id || 'item', itemType: 'video', proxyUrl: mimirDetails.proxy ?? null, ingestSourceS3Bucket: '',
  ingestSourceFullPath: '', mimirDetails, videoCheck: { exists: false }, mimirTranscription: { outcome: 'completed-without-transcript-url', waitedSeconds: 0 }, ...extra,
});
// 'plan': the live flatten step (test/live-flatten.test.js), then the model step.
const CASES = [
  ['live recording without a flat file', state(LIVE_MIMIR), 'plan'],
  ['live recording, proxy key absent (not null)', state({ ...LIVE_MIMIR, proxy: undefined }), 'plan'],
  ['live recording with a proxy', state({ ...LIVE_MIMIR, proxy: 'https://proxy.example/p.mp4' }), 'proxyStatus'],
  ['live recording with a highRes', state({ ...LIVE_MIMIR, highRes: 'https://media.example/h.mp4' }), 'proxyStatus'],
  ['live recording with no segments', state({ ...LIVE_MIMIR, media: { segmentCount: 0 } }), 'proxyStatus'],
  ['liveRecording null', state({ ...LIVE_MIMIR, liveRecording: null }), 'proxyStatus'],
  ['normal item still processing (no proxy yet)', state({ id: 'n1', proxy: null, technicalMetadata: {} }), 'proxyStatus'],
  ['normal item with a proxy', state({ id: 'n2', proxy: 'https://proxy.example/p.mp4' }), 'proxyStatus'],
  ['a staged copy wins, as before', state(LIVE_MIMIR, { videoCheck: { exists: true } }), 'useStaged'],
];
for (const [, s] of CASES) {
  if (s.mimirDetails.proxy === undefined) delete s.mimirDetails.proxy;
}

const states = (def, m) => def.States[m.map].ItemProcessor.States;

function assertShape(def, m, label) {
  const st = states(def, m);
  const staged = st[m.staged];
  assert.equal(staged.Type, 'Choice');
  assert.deepEqual(staged.Choices[0], { Variable: '$.videoCheck.exists', BooleanEquals: true, Next: m.useStaged }, `${label}: staged copy first`);
  assert.equal(staged.Choices.length, 2);
  assert.equal(staged.Choices[1].Next, m.plan, `${label}: live recording without a flat file goes to ${m.plan}`);
  assert.equal(staged.Default, m.proxyStatus, `${label}: every other item waits for the proxy as before`);
  for (const [name, input, want] of CASES) {
    assert.equal(next(staged, input), m[want], `${label}: ${name}`);
  }
  // A live item with Mimir's transcript never reaches the fallback; it is
  // flattened first. Every other item with a transcript goes to the model step.
  const live = st[m.live];
  assert.equal(next(st[m.choice], state({ ...LIVE_MIMIR, timedTranscriptUrl: 'https://t.example/x.json' })), m.live, `${label}: transcript short-cut`);
  assert.equal(live.Default, m.content, `${label}: ${m.live} default`);
  assert.deepEqual(live.Choices[0].And, staged.Choices[1].And, `${label}: ${m.live} uses the VideoStagedFor* live rule`);
  for (const [name, input, want] of CASES.filter(([n]) => !n.startsWith('a staged'))) {
    assert.equal(next(live, input), want === 'plan' ? m.plan : m.content, `${label}: ${m.live}: ${name}`);
  }
}

const readFile = (k) => JSON.parse(fs.readFileSync(path.join(SM_DIR, `${k}.asl.json`), 'utf8'));

describe('transcript-only (state-machines/*.asl.json)', () => {
  for (const m of MACHINES) it(m.file, () => assertShape(readFile(m.file), m, m.file));

  it('the no-transcribe-fallback variants go from the Mimir details to the model step (live recordings through the flatten step)', () => {
    for (const m of MACHINES) {
      const st = states(readFile(`${m.file}.no-transcribe-fallback`), m);
      assert.equal(st[m.details].Next, m.live, m.file);
      assert.equal(st[m.live].Default, m.content, m.file);
      assert.equal(st[m.live].Choices[0].Next, m.plan, m.file);
      assert.ok(!Object.values(st).some((s) => s.Type === 'Wait'), `${m.file}: no wait`);
    }
  });
});

describe('transcript-only (synth)', () => {
  let defs;
  before(() => {
    assert.ok(fs.existsSync(TEMPLATE), `${TEMPLATE} not found: run \`npx cdk synth --quiet\` first`);
    const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf-8'));
    defs = Object.values(template.Resources)
      .filter((r) => r.Type === 'AWS::StepFunctions::StateMachine')
      .map((r) => {
        const def = r.Properties.DefinitionString;
        let s = typeof def === 'string' ? def : def['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'TOKEN')).join('');
        for (const [k, v] of Object.entries(r.Properties.DefinitionSubstitutions || {})) s = s.split(`\${${k}}`).join(typeof v === 'string' ? v : 'TOKEN');
        return JSON.parse(s);
      });
  });
  for (const m of MACHINES) {
    it(m.file, () => {
      const def = defs.find((d) => d.States && d.States[m.map] && states(d, m)[m.proxyStatus]);
      assert.ok(def, `state machine with ${m.map} not found`);
      assertShape(def, m, `synth ${m.file}`);
    });
  }
});

describe('transcript-only.js copies', () => {
  it('lambda/summarizer-handler and lambda/chapterize-handler carry the same file', () => {
    const read = (d) => fs.readFileSync(path.join(ROOT, 'lambda', d, 'transcript-only.js'), 'utf8');
    assert.equal(read('chapterize-handler'), read('summarizer-handler'));
  });

  it('isLiveRecordingWithoutFlatFile matches the state machines on the same fixtures', () => {
    const { isLiveRecordingWithoutFlatFile } = require(path.join(ROOT, 'lambda', 'summarizer-handler', 'transcript-only.js'));
    for (const [name, input, want] of CASES.filter(([n]) => !n.startsWith('a staged'))) {
      assert.equal(isLiveRecordingWithoutFlatFile(input), want === 'plan', name);
    }
    // Also takes a Mimir item itself.
    assert.equal(isLiveRecordingWithoutFlatFile(LIVE_MIMIR), true);
  });
});

// Run with: npx cdk synth --quiet && node --test test/map-item-failures.test.js
//
// Summarize, Chapterize, Vertical Reframe and Reframe + Graphics process items
// (or aspect ratios) in a Map. A failed item used to end as a Pass that looked
// like a normal result, so the run ended SUCCEEDED with the item missing, and
// Summarize could write an error text into the description. Now:
//  - every Task in the Map iterator catches States.ALL, keeps its input with
//    the error at $.error, and goes to a failure Pass, so siblings keep running
//    (no Fail state inside the iterator);
//  - each failure Pass is a JSONata Pass whose output is {status: 'failed',
//    reason, itemId (and aspectRatio), error, cause};
//  - after the Map a JSONata Choice counts results with status 'failed' and
//    goes to a Fail state naming them, otherwise to a Succeed state, so a run
//    with no failed item ends as before;
//  - Summarize writes to Mimir only on SummarizeContent's success path, and
//    only video items reach it.
// The exceptions are the optional transcript steps listed as nonFatal (the
// item re-fetches while Mimir's own transcription runs or its proxy is not
// made yet, and the transcript publish), whose catch continues the item instead.
// Checks every state-machines/*.asl.json variant directly, and the four state
// machines in the synthesized template. Needs no AWS credentials. Set CDK_OUT
// to use another cloud assembly directory.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SM_DIR = path.join(__dirname, '..', 'state-machines');
const CDK_OUT = process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out');
const TEMPLATE = path.join(CDK_OUT, 'MSAI-CoreStack.template.json');

const MACHINES = [
  { files: ['summarize-content', 'summarize-content.no-transcribe-fallback'], map: 'ProcessItemsSummarizer',
    check: 'CheckSummarizeItemsResults', fail: 'SummarizeItemsFailed', error: 'Summarize.ItemsFailed',
    failurePasses: ['SummaryFailed'], key: 'itemId',
    // Optional steps whose failure must not fail the item (test/transcript-detection.test.js).
    nonFatal: {
      RefreshMimirDetails: { ResultPath: '$.mimirTranscriptionRefreshError', Next: 'MimirTranscriptionStatus' },
      RefreshMimirProxyForTranscript: { ResultPath: '$.mimirProxyRefreshError', Next: 'MimirProxyStatusForTranscript' },
      PublishTranscript: { ResultPath: '$.transcriptPublishError', Next: 'TranscriptPublishFailed' },
      // A failed live flatten plan: the model step uses the transcript (test/live-flatten.test.js).
      PlanLiveWindowsSummarizer: { ResultPath: '$.livePlanError', Next: 'SummarizeContent' },
    } },
  { files: ['chapterize-content', 'chapterize-content.no-transcribe-fallback'], map: 'ProcessItemsChapterize',
    check: 'CheckChapterizeItemsResults', fail: 'ChapterizeItemsFailed', error: 'Chapterize.ItemsFailed',
    failurePasses: ['ChapterizeFailed'], key: 'itemId',
    nonFatal: {
      RefreshMimirDetailsChapters: { ResultPath: '$.mimirTranscriptionRefreshError', Next: 'MimirTranscriptionStatusChapters' },
      RefreshMimirProxyForChapters: { ResultPath: '$.mimirProxyRefreshError', Next: 'MimirProxyStatusForChapters' },
      PublishTranscriptChapters: { ResultPath: '$.transcriptPublishError', Next: 'TranscriptPublishFailedChapters' },
      PlanLiveWindowsChapterize: { ResultPath: '$.livePlanError', Next: 'ChapterizeContent' },
    } },
  { files: ['vertical-reframe'], map: 'ProcessItemsReframe',
    check: 'CheckReframeItemsResults', fail: 'ReframeItemsFailed', error: 'VerticalReframe.ItemsFailed',
    failurePasses: ['ReframeFailed', 'UploadFailed'], key: 'itemId' },
  { files: ['reframe-with-graphics'], map: 'ProcessAspectRatios',
    check: 'CheckAspectRatiosResults', fail: 'AspectRatiosFailed', error: 'ReframeGraphics.AspectRatiosFailed',
    failurePasses: ['SmartCropFailed', 'CompositedFailed', 'OverlayFailed', 'UploadFailed'], key: 'aspectRatio' },
];

const readFile = (k) => JSON.parse(fs.readFileSync(path.join(SM_DIR, `${k}.asl.json`), 'utf8'));

// Same renderer as test/reframe-custom-scene-failure.test.js.
function renderDefinition({ DefinitionString: def, DefinitionSubstitutions: subs = {} }) {
  let s = typeof def === 'string' ? def
    : def['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'TOKEN')).join('');
  for (const [k, v] of Object.entries(subs)) s = s.split(`\${${k}}`).join(typeof v === 'string' ? v : 'TOKEN');
  return s;
}

function assertShape(def, m, label) {
  const map = def.States[m.map];
  assert.ok(map, `${label}: Map ${m.map} missing`);
  const it = map.ItemProcessor.States;

  // No state inside the iterator can stop its siblings.
  for (const [name, st] of Object.entries(it)) {
    assert.notEqual(st.Type, 'Fail', `${label}: ${name} is a Fail inside the Map`);
    if (st.Type !== 'Task') continue;
    const all = (st.Catch || []).find((c) => c.ErrorEquals.includes('States.ALL'));
    assert.ok(all, `${label}: Task ${name} has no States.ALL catch`);
    const nonFatal = (m.nonFatal || {})[name];
    if (nonFatal) {
      assert.deepEqual({ ResultPath: all.ResultPath, Next: all.Next }, nonFatal, `${label}: ${name} is non-fatal`);
      continue;
    }
    assert.equal(all.ResultPath, '$.error', `${label}: ${name} catch must keep the input`);
    // A catch may go through a Choice first (the one-time retry of an original
    // read in place with the Mimir proxy); its Default is the failure Pass.
    const target = it[all.Next];
    const failNext = target && target.Type === 'Choice' ? target.Default : all.Next;
    assert.ok(m.failurePasses.includes(failNext), `${label}: ${name} catch goes to ${all.Next}`);
  }

  for (const name of m.failurePasses) {
    const p = it[name];
    assert.equal(p.Type, 'Pass', `${label}: ${name}`);
    assert.equal(p.QueryLanguage, 'JSONata');
    assert.equal(p.End, true);
    assert.equal(p.Output.status, 'failed');
    for (const f of ['reason', m.key, 'error', 'cause']) assert.ok(p.Output[f], `${label}: ${name} output lacks ${f}`);
    assert.match(p.Output.error, /\$states\.input\.error\.Error \?/, `${label}: ${name} reads the caught error behind a guard`);
    assert.match(p.Output.cause, /\$states\.input\.error\.Cause \?/);
    // Chapterize's iterator input is {item: {...}} until GetMimirDetails
    // returns, so the item id is looked up there too.
    if (m.key === 'itemId') assert.match(p.Output.itemId, /\$states\.input\.item\.id \?/, `${label}: ${name} itemId`);
  }

  // After the Map: count failed results, Fail naming them, else Succeed.
  assert.equal(map.End, undefined, `${label}: Map must not end the run`);
  assert.equal(map.Next, m.check);
  const check = def.States[m.check];
  assert.equal(check.Type, 'Choice');
  assert.equal(check.QueryLanguage, 'JSONata');
  assert.equal(check.Choices.length, 1);
  assert.match(check.Choices[0].Condition, /\$count\(\$states\.input\[status = 'failed'\]\) > 0/);
  assert.equal(check.Choices[0].Next, m.fail);
  assert.equal(def.States[check.Default].Type, 'Succeed');
  const fail = def.States[m.fail];
  assert.equal(fail.Type, 'Fail');
  assert.equal(fail.QueryLanguage, 'JSONata');
  assert.equal(fail.Error, m.error);
  assert.match(fail.Cause, /^\{%.*%\}$/);
  assert.ok(fail.Cause.includes(m.key), `${label}: cause names each failed ${m.key}`);
  assert.ok(fail.Cause.includes('.cause'), `${label}: cause carries the first error`);
}

describe('Map item failures fail the run after the Map (state-machines/*.asl.json)', () => {
  for (const m of MACHINES) {
    for (const k of m.files) it(k, () => assertShape(readFile(k), m, k));
  }

  it('Summarize writes to Mimir only after a successful SummarizeContent, and only for video', () => {
    for (const k of MACHINES[0].files) {
      const it = readFile(k).States.ProcessItemsSummarizer.ItemProcessor.States;
      const into = Object.entries(it)
        .filter(([, st]) => st.Next === 'UpdateMimirWithSummary' || (st.Choices || []).some((c) => c.Next === 'UpdateMimirWithSummary'))
        .map(([n]) => n);
      assert.deepEqual(into, ['SummarizeContent'], `${k}: only SummarizeContent leads to UpdateMimirWithSummary`);
      assert.ok(it.SummarizeContent.Catch.every((c) => c.Next === 'SummaryFailed'));
      assert.equal(it.SummaryFailed.Type, 'Pass', 'the failure path writes nothing');
      const type = it.CheckItemTypeSummarizer;
      assert.deepEqual(type.Choices.map((c) => [c.Variable, c.StringEquals]), [['$.itemType', 'video']]);
      assert.equal(type.Default, 'SkipItemSummarizer');
    }
  });

  it('MediaConvert CANCELED is a failed item, not an endless poll', () => {
    const vr = readFile('vertical-reframe').States.ProcessItemsReframe.ItemProcessor.States;
    assert.ok(vr.CheckReframeStatus.Choices.some((c) => c.StringEquals === 'CANCELED' && c.Next === 'ReframeFailed'));
    const rg = readFile('reframe-with-graphics').States.ProcessAspectRatios.ItemProcessor.States;
    assert.ok(rg.CheckSmartCropStatus.Choices.some((c) => c.StringEquals === 'CANCELED' && c.Next === 'SmartCropFailed'));
    assert.ok(rg.CheckCompositedStatus.Choices.some((c) => c.StringEquals === 'CANCELED' && c.Next === 'CompositedFailed'));
  });
});

describe('Map item failures (synth)', () => {
  let defs;
  before(() => {
    assert.ok(fs.existsSync(TEMPLATE), `${TEMPLATE} not found: run \`npx cdk synth --quiet\` first`);
    const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf-8'));
    defs = Object.values(template.Resources)
      .filter((r) => r.Type === 'AWS::StepFunctions::StateMachine')
      .map((r) => JSON.parse(renderDefinition(r.Properties)));
  });
  for (const m of MACHINES) {
    it(`${m.files[0]} has the post-Map check`, () => {
      const def = defs.find((d) => d.States && d.States[m.map]);
      assert.ok(def, `state machine with ${m.map} not found`);
      assertShape(def, m, `synth ${m.files[0]}`);
    });
  }
});

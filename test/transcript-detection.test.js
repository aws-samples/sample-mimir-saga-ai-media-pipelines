// Run with: npx cdk synth --quiet && node --test test/transcript-detection.test.js
//
// Summarize and Chapterize ran Amazon Transcribe while Mimir's own
// transcription of the item was still running (transcriptionEnabled: true,
// transcriptionState: 'progressing', no timedTranscriptUrl yet), and then
// failed the item when PublishTranscript's PUT got 403 from Mimir, which holds
// the transcript while it makes it. Now:
//  - with no timedTranscriptUrl, MimirTranscriptionStatus (a JSONata Pass)
//    records mimirTranscription {state, waitedSeconds, outcome}; while Mimir
//    transcription is enabled and not done or failed, the item waits 60 s,
//    re-fetches the item with mimir-details-handler and checks again, for at
//    most 1200 s; once timedTranscriptUrl appears it goes to the model step;
//    a failed state, a timeout, a done state with no URL, disabled
//    transcription or a failed re-fetch go to the Transcribe fallback;
//  - the fallback downloads the Mimir proxy only after MimirProxyStatus*: an
//    item with no proxy yet (still processing) waits 60 s and is re-fetched,
//    sharing the 1200 s cap with the transcription wait; on timeout the item
//    fails with 'Mimir item <id> is still processing (no proxy yet); retry when
//    it is ready';
//  - PublishTranscript is skipped when transcriptionEnabled is true (Mimir
//    owns the transcript) and non-fatal when it runs;
//  - the Mimir write after the model step stays fatal.
// The no-transcribe-fallback variants have no transcript choice.
// Checks the state-machines/*.asl.json files and the synthesized template.
// Needs no AWS credentials. Set CDK_OUT to use another cloud assembly directory.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SM_DIR = path.join(__dirname, '..', 'state-machines');
const CDK_OUT = process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out');
const TEMPLATE = path.join(CDK_OUT, 'MSAI-CoreStack.template.json');

const WAIT_SECONDS = 60;
const CAP_SECONDS = 1200;

const MACHINES = [
  { file: 'summarize-content', map: 'ProcessItemsSummarizer', choice: 'HasMimirTranscript',
    details: 'GetMimirDetailsSummarizer', status: 'MimirTranscriptionStatus', loop: 'MimirTranscriptionChoice',
    wait: 'WaitForMimirTranscription', refresh: 'RefreshMimirDetails', fallback: 'HasSourceUriForTranscript',
    content: 'SummarizeContent', live: 'LiveRecordingChoiceSummarizer', complete: 'TranscribeCompleteChoice', publish: 'PublishTranscript',
    skipPublish: 'SkipPublishTranscript', publishFailed: 'TranscriptPublishFailed',
    write: 'UpdateMimirWithSummary', failed: 'SummaryFailed',
    staged: 'VideoStagedForTranscript', download: 'DownloadVideoForTranscript', proxySfx: 'ForTranscript' },
  { file: 'chapterize-content', map: 'ProcessItemsChapterize', choice: 'HasMimirTranscriptChapterize',
    details: 'GetMimirDetailsChapterize', status: 'MimirTranscriptionStatusChapters', loop: 'MimirTranscriptionChoiceChapters',
    wait: 'WaitForMimirTranscriptionChapters', refresh: 'RefreshMimirDetailsChapters', fallback: 'HasSourceUriForChapters',
    content: 'ChapterizeContent', live: 'LiveRecordingChoiceChapterize', complete: 'TranscribeCompleteChoiceChapters', publish: 'PublishTranscriptChapters',
    skipPublish: 'SkipPublishTranscriptChapters', publishFailed: 'TranscriptPublishFailedChapters',
    write: 'UpdateMimirWithChapters', failed: 'ChapterizeFailed',
    staged: 'VideoStagedForChapters', download: 'DownloadVideoForChapters', proxySfx: 'ForChapters' },
];

const states = (def, m) => def.States[m.map].ItemProcessor.States;

// Same renderer as test/map-item-failures.test.js.
function renderDefinition({ DefinitionString: def, DefinitionSubstitutions: subs = {} }) {
  let s = typeof def === 'string' ? def
    : def['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'TOKEN')).join('');
  for (const [k, v] of Object.entries(subs)) s = s.split(`\${${k}}`).join(typeof v === 'string' ? v : 'TOKEN');
  return s;
}

const catches = (st) => st.Catch.map((c) => [c.ErrorEquals, c.ResultPath, c.Next]);

function assertShape(def, m, label) {
  const st = states(def, m);
  // timedTranscriptUrl still short-cuts to the model step; without it the
  // item goes to the Mimir transcription check, never straight to the fallback.
  const choice = st[m.choice];
  const byUrl = choice.Choices.find((c) => c.Variable === '$.mimirDetails.timedTranscriptUrl');
  // (through the live recording check: test/transcript-only.test.js)
  assert.equal(byUrl.Next, m.live, `${label}: timedTranscriptUrl goes to ${m.live}`);
  assert.equal(st[m.live].Default, m.content, `${label}: ${m.live} defaults to ${m.content}`);
  const targets = [...choice.Choices.map((c) => c.Next), choice.Default];
  assert.ok(targets.includes(m.status), `${label}: ${m.choice} reaches ${m.status}`);
  assert.ok(!targets.includes(m.fallback), `${label}: ${m.choice} must not skip the Mimir transcription check`);

  // The status Pass computes the outcome; the order of the checks is the behaviour.
  const status = st[m.status];
  assert.equal(status.Type, 'Pass');
  assert.equal(status.QueryLanguage, 'JSONata');
  assert.equal(status.Next, m.loop);
  const expr = status.Output;
  assert.match(expr, /^\{% \(.*\) %\}$/);
  const order = ["'refresh-failed'", "'transcript-ready'", "$d.transcriptionEnabled = true", "'transcription-failed'",
    "'completed-without-transcript-url'", `$waited >= ${CAP_SECONDS} ? 'timed-out' : 'waiting'`, "'transcription-disabled'"];
  let at = -1;
  for (const part of order) {
    const i = expr.indexOf(part, at + 1);
    assert.ok(i > at, `${label}: ${part} checked in order`);
    at = i;
  }
  assert.ok(expr.includes(`$in.mimirTranscription.waitedSeconds + ${WAIT_SECONDS} : 0`), `${label}: counter starts at 0, +${WAIT_SECONDS} per wait`);
  assert.ok(expr.includes("$s in ['failed',"), `${label}: failed states listed`);
  assert.ok(expr.includes("$s in ['done', 'completed',"), `${label}: done states listed`);
  assert.ok(expr.includes('$lowercase($state)'), `${label}: states compared case-insensitively`);
  assert.ok(expr.includes("$k != 'mimirTranscriptionRefresh'"), `${label}: the re-fetch result is folded into mimirDetails, not kept`);
  assert.ok(expr.includes("'mimirTranscription': {'state': $state, 'waitedSeconds': $waited, 'outcome': $outcome}"), `${label}: records why`);

  const loop = st[m.loop];
  assert.equal(loop.Type, 'Choice');
  assert.deepEqual(loop.Choices.map((c) => [c.Variable, c.StringEquals, c.Next]), [
    ['$.mimirTranscription.outcome', 'transcript-ready', m.live],
    ['$.mimirTranscription.outcome', 'waiting', m.wait],
  ]);
  assert.equal(loop.Default, m.fallback, `${label}: every other outcome runs the Transcribe fallback`);

  assert.deepEqual(st[m.wait], { Type: 'Wait', Seconds: WAIT_SECONDS, Next: m.refresh });
  // 20 waits of 60 s reach the 1200 s cap; the run's own timeout leaves room for Transcribe after it.
  assert.equal(CAP_SECONDS / WAIT_SECONDS, 20);
  assert.ok(def.TimeoutSeconds >= CAP_SECONDS + 1800, `${label}: TimeoutSeconds ${def.TimeoutSeconds} leaves room after the wait`);

  // The re-fetch is the same mimir-details Lambda as GetMimirDetails; its failure is not fatal.
  const refresh = st[m.refresh];
  assert.equal(refresh.Type, 'Task');
  assert.equal(refresh.Resource, st[m.details].Resource);
  assert.equal(refresh.Parameters.FunctionName, st[m.details].Parameters.FunctionName);
  assert.deepEqual(refresh.Parameters.Payload, { 'id.$': '$.id' });
  assert.deepEqual(refresh.ResultSelector, { 'mimirDetails.$': '$.Payload.mimirDetails' });
  assert.equal(refresh.ResultPath, '$.mimirTranscriptionRefresh', `${label}: re-fetch keeps the item state`);
  assert.deepEqual(refresh.Retry, st[m.details].Retry);
  assert.equal(refresh.Next, m.status);
  assert.deepEqual(catches(refresh), [[['States.ALL'], '$.mimirTranscriptionRefreshError', m.status]],
    `${label}: a re-fetch error is recorded and runs the fallback`);

  // A refreshed item's renditions reach the model step, which reads proxyUrl/highResUrl.
  assert.ok(expr.includes("$d.proxy ? {'proxyUrl': $d.proxy} : {}"), `${label}: refreshed proxy kept`);
  assert.ok(expr.includes("$d.highRes ? {'highRes': $d.highRes, 'highResUrl': $d.highRes} : {}"), `${label}: refreshed highRes kept`);

  // The fallback's proxy download waits for Mimir to make the proxy.
  const ps = m.proxySfx;
  assert.equal(st[m.staged].Default, `MimirProxyStatus${ps}`, `${label}: no download before the proxy check`);
  const pstatus = st[`MimirProxyStatus${ps}`];
  assert.equal(pstatus.Type, 'Pass');
  assert.equal(pstatus.QueryLanguage, 'JSONata');
  assert.equal(pstatus.Next, `MimirProxyChoice${ps}`);
  const pexpr = pstatus.Output;
  assert.ok(pexpr.includes('$proxy := $in.proxyUrl ? $in.proxyUrl : $d.proxy'), `${label}: proxy from state or the re-fetch`);
  assert.ok(pexpr.includes('$before := $in.mimirTranscription.waitedSeconds'), `${label}: shares the transcription wait's counter`);
  assert.ok(pexpr.includes(`$in.mimirProxy ? $in.mimirProxy.waitedSeconds + ${WAIT_SECONDS} : $before`), `${label}: +${WAIT_SECONDS} per wait`);
  assert.ok(pexpr.includes(`$waited >= ${CAP_SECONDS} ? 'timed-out' : 'waiting'`), `${label}: same cap`);
  assert.ok(pexpr.indexOf("'proxy-ready'") < pexpr.indexOf("'refresh-failed'"), `${label}: a proxy wins`);
  assert.ok(pexpr.includes("$proxy ? {'proxyUrl': $proxy} : {}"), `${label}: the download gets the new proxy`);
  assert.ok(pexpr.includes("$k != 'mimirProxyRefresh'"), `${label}: the re-fetch result is folded into mimirDetails`);
  const pchoice = st[`MimirProxyChoice${ps}`];
  assert.deepEqual(pchoice.Choices.map((c) => [c.Variable, c.StringEquals, c.Next]), [
    ['$.mimirProxy.outcome', 'waiting', `WaitForMimirProxy${ps}`],
    ['$.mimirProxy.outcome', 'timed-out', `MimirItemStillProcessing${ps}`],
  ]);
  assert.equal(pchoice.Default, m.download, `${label}: proxy-ready or a failed re-fetch goes to the download`);
  assert.deepEqual(st[`WaitForMimirProxy${ps}`], { Type: 'Wait', Seconds: WAIT_SECONDS, Next: `RefreshMimirProxy${ps}` });
  const prefresh = st[`RefreshMimirProxy${ps}`];
  assert.deepEqual(
    { Resource: prefresh.Resource, Parameters: prefresh.Parameters, ResultSelector: prefresh.ResultSelector, Retry: prefresh.Retry },
    { Resource: refresh.Resource, Parameters: refresh.Parameters, ResultSelector: refresh.ResultSelector, Retry: refresh.Retry },
    `${label}: same re-fetch as the transcription wait`);
  assert.equal(prefresh.ResultPath, '$.mimirProxyRefresh');
  assert.equal(prefresh.Next, `MimirProxyStatus${ps}`);
  assert.deepEqual(catches(prefresh), [[['States.ALL'], '$.mimirProxyRefreshError', `MimirProxyStatus${ps}`]]);
  assert.deepEqual(st[`MimirItemStillProcessing${ps}`], {
    Type: 'Pass',
    ResultPath: '$.error',
    Parameters: { Error: 'MimirItemNotReady',
      'Cause.$': "States.Format('Mimir item {} is still processing (no proxy yet); retry when it is ready', $.id)" },
    Next: m.failed,
  }, `${label}: a proxy timeout fails the item with a clear cause`);

  // Never overwrite Mimir transcription: with transcriptionEnabled the
  // Transcribe output feeds the model step and is not published.
  const complete = st[m.complete];
  const completed = complete.Choices.filter((c) => c.StringEquals === 'COMPLETED'
    || (c.And || []).some((a) => a.StringEquals === 'COMPLETED'));
  assert.equal(completed.length, 2, `${label}: COMPLETED is split on transcriptionEnabled`);
  assert.deepEqual(completed[0].And, [
    { Variable: '$.transcribeStatus.status', StringEquals: 'COMPLETED' },
    { Variable: '$.mimirDetails.transcriptionEnabled', IsPresent: true },
    { Variable: '$.mimirDetails.transcriptionEnabled', BooleanEquals: true },
  ], `${label}: skip check comes first, IsPresent before BooleanEquals`);
  assert.equal(completed[0].Next, m.skipPublish);
  assert.equal(completed[1].Next, m.publish);
  const skip = st[m.skipPublish];
  assert.equal(skip.Type, 'Pass');
  assert.equal(skip.ResultPath, '$.transcriptPublish');
  assert.equal(skip.Result.published, false);
  assert.equal(skip.Result.skipped, true);
  assert.equal(skip.Next, m.content);

  const publish = st[m.publish];
  assert.equal(publish.ResultPath, '$.transcriptPublish');
  assert.equal(publish.Next, m.content);
  assert.deepEqual(catches(publish), [[['States.ALL'], '$.transcriptPublishError', m.publishFailed]],
    `${label}: a publish error is not fatal`);
  const pf = st[m.publishFailed];
  assert.equal(pf.Type, 'Pass');
  assert.equal(pf.QueryLanguage, 'JSONata');
  assert.equal(pf.Next, m.content, `${label}: a failed publish continues to ${m.content}`);
  assert.match(pf.Output, /^\{% \$merge\(\[\$states\.input, \{'transcriptPublish': \{'published': false, 'status': .*'reason': .*\}\}\]\) %\}$/);
  assert.match(pf.Output, /\$states\.input\.transcriptPublishError\.Cause \?/, `${label}: Cause read behind a guard`);

  // The removed lookup (GET /items/{id}/transcript answers 405) stays gone.
  const text = JSON.stringify(def);
  assert.ok(!text.includes('lookup-mimir-transcript'), `${label}: no lookup-mimir-transcript action`);
  assert.ok(!text.includes('mimirTranscriptLookup'), `${label}: no mimirTranscriptLookup state`);

  // The Mimir write after the model step stays fatal.
  assert.ok(st[m.write].Catch.every((c) => c.Next === m.failed), `${label}: ${m.write} failure fails the item`);
}

const readFile = (k) => JSON.parse(fs.readFileSync(path.join(SM_DIR, `${k}.asl.json`), 'utf8'));

describe('Mimir transcript detection (state-machines/*.asl.json)', () => {
  for (const m of MACHINES) it(m.file, () => assertShape(readFile(m.file), m, m.file));

  it('the no-transcribe-fallback variants have no transcript choice and no Transcribe step', () => {
    for (const m of MACHINES) {
      const text = fs.readFileSync(path.join(SM_DIR, `${m.file}.no-transcribe-fallback.asl.json`), 'utf8');
      assert.ok(!text.includes('timedTranscriptUrl'), m.file);
      assert.ok(!text.includes('TranscribeHandlerArn'), m.file);
    }
  });

  it('no other state machine branches on timedTranscriptUrl', () => {
    const files = fs.readdirSync(SM_DIR).filter((f) => f.endsWith('.asl.json'));
    const using = files.filter((f) => fs.readFileSync(path.join(SM_DIR, f), 'utf8').includes('timedTranscriptUrl'));
    assert.deepEqual(using.sort(), MACHINES.map((m) => `${m.file}.asl.json`).sort());
  });
});

describe('Mimir transcript detection (synth)', () => {
  let defs;
  before(() => {
    assert.ok(fs.existsSync(TEMPLATE), `${TEMPLATE} not found: run \`npx cdk synth --quiet\` first`);
    const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf-8'));
    defs = Object.values(template.Resources)
      .filter((r) => r.Type === 'AWS::StepFunctions::StateMachine')
      .map((r) => JSON.parse(renderDefinition(r.Properties)));
  });
  for (const m of MACHINES) {
    it(m.file, () => {
      const def = defs.find((d) => d.States && d.States[m.map]);
      assert.ok(def, `state machine with ${m.map} not found`);
      assertShape(def, m, `synth ${m.file}`);
    });
  }
});

// Run with: npx cdk synth --quiet && node --test test/surface-degraded-results.test.js
//
// Fix 2 of the silent-failure review:
//  - one failure alarm per state machine (failed + timed-out executions > 0 in
//    5 minutes), notifying one SNS topic created with no subscriptions;
//  - the rough cut writes a warning note only when summary.warnings is
//    non-empty, and the note can never change the run's outcome or output;
//  - Reframe Custom adds degraded / fallbackReason only on the single-scene
//    and fallback paths;
//  - Reframe + Graphics fails an aspect ratio with no template by name.
// Reads the state-machines/*.asl.json files and the synthesized templates.
// Needs no AWS credentials. Set CDK_OUT to use another cloud assembly.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SM_DIR = path.join(__dirname, '..', 'state-machines');
const CDK_OUT = process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out');
const readAsl = (k) => JSON.parse(fs.readFileSync(path.join(SM_DIR, `${k}.asl.json`), 'utf8'));
const template = (stack) => JSON.parse(fs.readFileSync(path.join(CDK_OUT, `MSAI-${stack}.template.json`), 'utf8'));
const ofType = (t, type) => Object.entries(t.Resources).filter(([, r]) => r.Type === type);

describe('state machine failure alarms (synth)', () => {
  let core;
  let feeds;
  before(() => { core = template('CoreStack'); feeds = template('SagaFeedsStack'); });

  it('one alarm per state machine, in the stack that owns it', () => {
    const machines = (t) => ofType(t, 'AWS::StepFunctions::StateMachine').map(([id]) => id).sort();
    const alarmedMachines = (t) => ofType(t, 'AWS::CloudWatch::Alarm')
      .map(([, a]) => a.Properties.Metrics.find((m) => m.Id === 'failed').MetricStat.Metric.Dimensions[0].Value.Ref).sort();
    assert.equal(machines(core).length, 9);
    assert.deepEqual(alarmedMachines(core), machines(core));
    assert.deepEqual(alarmedMachines(feeds), machines(feeds));
    assert.equal(machines(feeds).length, 1);
  });

  it('alarm = FILL(failed) + FILL(timedOut) > 0 over one 5-minute period, missing data not breaching', () => {
    for (const [, a] of [...ofType(core, 'AWS::CloudWatch::Alarm'), ...ofType(feeds, 'AWS::CloudWatch::Alarm')]) {
      const p = a.Properties;
      assert.match(p.AlarmName, /^msai-[a-z-]+-executions-failed$/);
      assert.equal(p.ComparisonOperator, 'GreaterThanThreshold');
      assert.equal(p.Threshold, 0);
      assert.equal(p.EvaluationPeriods, 1);
      assert.equal(p.TreatMissingData, 'notBreaching');
      const expr = p.Metrics.find((m) => m.ReturnData);
      assert.equal(expr.Expression, 'FILL(failed, 0) + FILL(timedOut, 0)');
      const stats = p.Metrics.filter((m) => m.MetricStat).map((m) => `${m.MetricStat.Metric.MetricName}/${m.MetricStat.Period}/${m.MetricStat.Stat}`).sort();
      assert.deepEqual(stats, ['ExecutionsFailed/300/Sum', 'ExecutionsTimedOut/300/Sum']);
      assert.deepEqual(p.AlarmActions, p.OKActions, 'ALARM and OK notify the same topic');
    }
  });

  it('alarm names match Terraform (<prefix>-<key>-executions-failed)', () => {
    const names = [...ofType(core, 'AWS::CloudWatch::Alarm'), ...ofType(feeds, 'AWS::CloudWatch::Alarm')].map(([, a]) => a.Properties.AlarmName).sort();
    assert.deepEqual(names, [
      'chapterize-content', 'embed-video-content', 'reframe-custom', 'reframe-with-graphics', 'rough-cut-timeline',
      'saga-feeds-ingestion-state-machine', 'saga-feeds-webhook', 'story-research', 'summarize-content', 'vertical-reframe',
    ].map((k) => `msai-${k}-executions-failed`));
  });

  it('one topic with no subscriptions, SSL only, CloudWatch of this account may publish; feeds alarm uses it by name', () => {
    const topics = ofType(core, 'AWS::SNS::Topic');
    assert.equal(topics.length, 1);
    const [topicId, topic] = topics[0];
    assert.equal(topic.Properties.TopicName, 'msai-state-machine-alarms');
    assert.equal(ofType(core, 'AWS::SNS::Subscription').length + ofType(feeds, 'AWS::SNS::Subscription').length, 0);
    for (const [, a] of ofType(core, 'AWS::CloudWatch::Alarm')) assert.deepEqual(a.Properties.AlarmActions, [{ Ref: topicId }]);
    const stmts = ofType(core, 'AWS::SNS::TopicPolicy')[0][1].Properties.PolicyDocument.Statement;
    assert.ok(stmts.some((s) => s.Effect === 'Deny' && s.Condition.Bool['aws:SecureTransport'] === 'false'));
    const cw = stmts.find((s) => s.Sid === 'AllowCloudWatchAlarms');
    assert.equal(cw.Principal.Service, 'cloudwatch.amazonaws.com');
    assert.ok(cw.Condition.StringEquals['aws:SourceAccount']);
    assert.equal(ofType(feeds, 'AWS::SNS::Topic').length, 0);
    const feedsAction = JSON.stringify(ofType(feeds, 'AWS::CloudWatch::Alarm')[0][1].Properties.AlarmActions);
    assert.ok(feedsAction.includes(':msai-state-machine-alarms'));
  });
});

describe('rough cut warning note (ASL)', () => {
  const S = readAsl('rough-cut-timeline').States;

  it('InvokeRoughCutAgent -> CheckQualityWarnings: only a non-empty summary.warnings reaches WriteWarningNote', () => {
    assert.equal(S.InvokeRoughCutAgent.Next, 'CheckQualityWarnings');
    const c = S.CheckQualityWarnings;
    assert.equal(c.Type, 'Choice');
    assert.equal(c.Default, 'HandleSuccess');
    assert.equal(c.Choices.length, 1);
    assert.equal(c.Choices[0].Next, 'WriteWarningNote');
    assert.match(c.Choices[0].Condition, /\$exists\(\$states\.input\.summary\.warnings\) and \$count\(\$states\.input\.summary\.warnings\) > 0/);
  });

  it('WriteWarningNote calls the story-context handler and ends in HandleSuccess with the run output kept, success or error', () => {
    const w = S.WriteWarningNote;
    assert.equal(w.Arguments.FunctionName, '${StoryContextHandlerArn}');
    assert.equal(w.Arguments.Payload.action, 'roughCutWarningNote');
    assert.equal(w.Arguments.Payload.warnings, '{% $states.input.summary.warnings %}');
    assert.equal(w.Next, 'HandleSuccess');
    assert.equal(w.Output, '{% $states.input %}');
    assert.deepEqual(w.Catch, [{ ErrorEquals: ['States.ALL'], Next: 'HandleSuccess', Output: '{% $states.input %}' }]);
    assert.equal(S.HandleSuccess.Type, 'Succeed');
  });

  it('the failure path is unchanged: WriteFailureNote -> HandleFailure', () => {
    assert.equal(S.WriteFailureNote.Arguments.Payload.action, 'roughCutFailureNote');
    assert.equal(S.WriteFailureNote.Next, 'HandleFailure');
  });
});

describe('Reframe Custom degraded output (ASL)', () => {
  const S = readAsl('reframe-custom').States;

  it('a clean run assigns degraded false at the start and reports the upload result unchanged', () => {
    assert.deepEqual(S.RCGetMimirDetails.Assign, { degraded: false, fallbackReason: '' });
    assert.equal(S.RCUploadToMimir.Next, 'RCReportResult');
    assert.equal(S.RCUploadToMimir.End, undefined);
    const r = S.RCReportResult;
    assert.equal(r.QueryLanguage, 'JSONata');
    assert.equal(r.End, true);
    assert.equal(r.Output, "{% $degraded ? $merge([$states.input, {'degraded': true, 'fallbackReason': $fallbackReason}]) : $states.input %}");
  });

  it('Rekognition FAILED -> single scene sets degraded and a fallbackReason', () => {
    assert.equal(S.RCCheckRekognitionStatus.Choices.find((c) => c.StringEquals === 'FAILED').Next, 'RCUseSingleScene');
    assert.equal(S.RCUseSingleScene.Assign.degraded, true);
    assert.match(S.RCUseSingleScene.Assign.fallbackReason, /Rekognition/);
  });

  it('the Reframe + Graphics fallback output carries degraded: true and its fallbackReason', () => {
    for (const n of ['RCCmafFailed', 'RCEiFailed']) {
      assert.equal(S[n].Parameters.degraded, true);
      assert.ok(S[n].Parameters.fallbackReason);
      assert.equal(S[n].Next, 'RCEmitFallbackMetric');
    }
    assert.equal(S.RCInvokeFallback.ResultPath, '$.fallbackResult');
  });
});

describe('Reframe + Graphics unsupported aspect ratio (ASL)', () => {
  const S = readAsl('reframe-with-graphics').States.ProcessAspectRatios.ItemProcessor.States;

  it('only 9:16, 1:1 and 4:5 pick a template; anything else is UnsupportedAspectRatio', () => {
    const r = S.ResolveTemplate;
    assert.deepEqual(r.Choices.map((c) => [c.StringEquals, c.Next]),
      [['9:16', 'SetTemplate916'], ['1:1', 'SetTemplate11'], ['4:5', 'SetTemplate45']]);
    assert.equal(r.Default, 'UnsupportedAspectRatio');
  });

  it('UnsupportedAspectRatio is a failed result the post-Map check counts, with the ratio named', () => {
    const u = S.UnsupportedAspectRatio;
    assert.equal(u.Type, 'Pass');
    assert.equal(u.End, true);
    assert.equal(u.Output.status, 'failed');
    assert.equal(u.Output.error, 'ReframeGraphics.UnsupportedAspectRatio');
    assert.equal(u.Output.aspectRatio, '{% $string($states.input.aspectRatio) %}');
    assert.match(u.Output.cause, /is not supported/);
  });
});

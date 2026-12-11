// Run with: npx cdk synth --quiet && node --test test/reframe-custom-scene-failure.test.js
//
// Synth assertions on the ReframeCustom state machine:
//  - a scene whose MediaConvert job ends ERROR or CANCELED fails the run through
//    a Fail state whose cause names the scene and the MediaConvert error, instead
//    of a Pass that let the run go on to stitch an empty list (an ERROR on the
//    original read in place is first retried once with the staged copy, see
//    test/reframe-in-place.test.js);
//  - a stitch poll that reports ERROR or CANCELED fails the run through a Fail
//    state, instead of a Pass that ended the run SUCCEEDED with nothing uploaded;
//  - a failure in RCGetMimirDetails, RCClassifyCategory or RCUploadToMimir fails
//    the run through a Fail state per step, instead of the RCTerminalFailure
//    Pass that ended the run SUCCEEDED with nothing in Mimir;
//  - those stitch, Mimir details, classify and upload Fail states build their
//    cause with JSONata that tolerates a missing error Cause or errorMessage;
//  - every scene encode gets the real source size from RCConvertToCmaf.
// Reads the synthesized template, so it needs no AWS credentials. Set CDK_OUT to
// use another cloud assembly directory.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CDK_OUT = process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out');
const TEMPLATE = path.join(CDK_OUT, 'MSAI-CoreStack.template.json');

// DefinitionString is a plain string or an Fn::Join whose tokens all sit
// inside JSON string values, so a placeholder keeps the JSON valid. The
// ${Placeholder}s from state-machines/*.asl.json are filled from
// DefinitionSubstitutions: a number placeholder (RoughCutEmbedConcurrency)
// sits outside quotes, so it must be filled to parse.
function renderDefinition({ DefinitionString: def, DefinitionSubstitutions: subs = {} }) {
  let s = typeof def === 'string' ? def
    : def['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'TOKEN')).join('');
  for (const [k, v] of Object.entries(subs)) s = s.split(`\${${k}}`).join(typeof v === 'string' ? v : 'TOKEN');
  return s;
}

// A Fail state whose cause reads fields that can be missing uses a JSONata
// Cause, not a States.Format CausePath: States.Format raises States.Runtime on a
// missing path, which hides the Fail state's own error name. Each optional
// field is read only behind a `field ? ... : ...` guard.
function assertOptionalCause(failed, fields, optional) {
  assert.equal(failed.QueryLanguage, 'JSONata');
  assert.equal(failed.CausePath, undefined);
  assert.equal(failed.ErrorPath, undefined);
  assert.match(failed.Cause, /^\{%.*%\}$/);
  assert.doesNotMatch(failed.Error, /\{%/, 'the error name stays a constant');
  for (const f of fields) {
    assert.ok(failed.Cause.includes(`$states.input.${f}`), `cause should include ${f}`);
  }
  for (const f of optional) {
    assert.ok(failed.Cause.includes(`($states.input.${f} ? `), `cause should read ${f} only behind a guard`);
  }
}

let rc;

before(() => {
  assert.ok(fs.existsSync(TEMPLATE), `${TEMPLATE} not found: run \`npx cdk synth --quiet\` first`);
  const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf-8'));
  rc = Object.values(template.Resources)
    .filter((r) => r.Type === 'AWS::StepFunctions::StateMachine')
    .map((r) => JSON.parse(renderDefinition(r.Properties)))
    .find((d) => d.States && d.States.RCEncodeScenes);
  assert.ok(rc, 'ReframeCustom state machine (RCEncodeScenes) not found');
});

describe('ReframeCustom scene encode failure (synth)', () => {
  it('RCSceneEncodeFailed is a Fail state that names the scene and its MediaConvert error', () => {
    const failed = rc.States.RCEncodeScenes.ItemProcessor.States.RCSceneEncodeFailed;
    assert.equal(failed.Type, 'Fail');
    assert.equal(failed.Error, 'ReframeCustom.SceneEncodeFailed');
    assert.match(failed.CausePath, /^States\.Format\(/);
    for (const p of ['$.sceneIndex', '$.encodePoll.Payload.jobId', '$.encodePoll.Payload.errorMessage']) {
      assert.ok(failed.CausePath.includes(p), `cause should include ${p}`);
    }
    assert.equal(failed.End, undefined);
    assert.equal(failed.Next, undefined);
  });

  it('routes ERROR and CANCELED MediaConvert jobs to RCSceneEncodeFailed (through the one-time in-place retry check)', () => {
    const states = rc.States.RCEncodeScenes.ItemProcessor.States;
    const choice = states.RCCheckSceneEncodeStatus;
    const toFailed = choice.Choices.filter((c) => c.Next === 'RCSceneEncodeErrorChoice');
    assert.equal(toFailed.length, 1);
    const statuses = (toFailed[0].Or || [toFailed[0]]).map((c) => c.StringEquals).sort();
    assert.deepEqual(statuses, ['CANCELED', 'ERROR']);
    assert.equal(states.RCSceneEncodeErrorChoice.Default, 'RCSceneEncodeFailed');
  });

  it('the scene Map has no catch or tolerated failures that would let the run reach stitch', () => {
    const map = rc.States.RCEncodeScenes;
    assert.equal(map.Catch, undefined);
    assert.equal(map.ToleratedFailurePercentage, undefined);
    assert.equal(map.ToleratedFailureCount, undefined);
  });
});

describe('ReframeCustom stitch failure (synth)', () => {
  it('RCStitchFailed is a Fail state that names the stitch job and its error', () => {
    const failed = rc.States.RCStitchFailed;
    assert.equal(failed.Type, 'Fail');
    assert.equal(failed.Error, 'ReframeCustom.StitchFailed');
    assertOptionalCause(failed, ['stitchJob.Payload.jobId', 'stitchPoll.Payload.status'], ['stitchPoll.Payload.errorMessage']);
    assert.equal(failed.End, undefined);
    assert.equal(failed.Next, undefined);
  });

  it('routes ERROR and CANCELED stitch polls to RCStitchFailed', () => {
    const choice = rc.States.RCCheckStitchStatus;
    const toFailed = choice.Choices.filter((c) => c.Next === 'RCStitchFailed');
    assert.equal(toFailed.length, 1);
    const statuses = (toFailed[0].Or || [toFailed[0]]).map((c) => c.StringEquals).sort();
    assert.deepEqual(statuses, ['CANCELED', 'ERROR']);
  });
});

describe('ReframeCustom Mimir details, classify and upload failures (synth)', () => {
  const cases = [
    ['RCGetMimirDetails', 'RCMimirDetailsFailed', 'ReframeCustom.MimirDetailsFailed'],
    ['RCClassifyCategory', 'RCClassifyFailed', 'ReframeCustom.ClassifyFailed'],
    ['RCUploadToMimir', 'RCUploadFailed', 'ReframeCustom.UploadFailed'],
  ];

  for (const [task, failName, error] of cases) {
    it(`${task} catches every error into the ${failName} Fail state`, () => {
      const catches = rc.States[task].Catch;
      assert.equal(catches.length, 1);
      assert.deepEqual(catches[0].ErrorEquals, ['States.ALL']);
      assert.equal(catches[0].ResultPath, '$.error');
      assert.equal(catches[0].Next, failName);

      const failed = rc.States[failName];
      assert.equal(failed.Type, 'Fail');
      assert.equal(failed.Error, error);
      assertOptionalCause(failed, [], ['error.Error', 'error.Cause']);
      assert.equal(failed.End, undefined);
      assert.equal(failed.Next, undefined);
    });
  }

  it('no Pass state ends the run with a failed result', () => {
    assert.equal(rc.States.RCTerminalFailure, undefined);
    for (const [name, s] of Object.entries(rc.States)) {
      if (s.Type === 'Pass' && s.End) {
        assert.notEqual(s.Result && s.Result.status, 'failed', `${name} ends the run SUCCEEDED as failed`);
      }
    }
  });
});

describe('ReframeCustom source size (synth)', () => {
  it('RCEncodeScenes passes the probed source size to every scene', () => {
    const sel = rc.States.RCEncodeScenes.ItemSelector;
    assert.equal(sel['sourceWidth.$'], '$.cmafResult.sourceWidth');
    assert.equal(sel['sourceHeight.$'], '$.cmafResult.sourceHeight');
    assert.equal(sel['sourceRotation.$'], '$.cmafResult.sourceRotation');
  });

  it('the MediaConvert and tile encodes receive the source size', () => {
    const states = rc.States.RCEncodeScenes.ItemProcessor.States;
    for (const name of ['RCStartSceneEncode', 'RCStartTileEncode']) {
      const payload = states[name].Parameters.Payload;
      assert.equal(payload['sourceWidth.$'], '$.sourceWidth', `${name} sourceWidth`);
      assert.equal(payload['sourceHeight.$'], '$.sourceHeight', `${name} sourceHeight`);
    }
    assert.equal(states.RCStartSceneEncode.Parameters.Payload['sourceRotation.$'], '$.sourceRotation');
  });
});

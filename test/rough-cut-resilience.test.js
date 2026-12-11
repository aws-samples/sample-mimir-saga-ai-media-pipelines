// Run with: npx cdk synth --quiet && node --test test/rough-cut-resilience.test.js
//
// Synth assertions for the msai-rough-cut-timeline state machine (Generate VO /
// VOSOT / AI VO / Package):
// - Map Items are always arrays: a JSONata filter with one match returns an
//   object, and Map then fails with States.QueryEvaluationError.
// - Each per-asset task catches into a skip state, so one asset's error does
//   not fail the Map and drop transcripts/embeddings for every asset.
// - HandleFailure reports the failing state and error, not a fixed string,
//   after WriteFailureNote leaves the producer a note on the story (#77).
// - TimeoutSeconds is in the definition (and in story-research's), and the
//   Transcribe and embedding poll loops stop at a poll cap.
// Reads the synthesized template, so it needs no AWS credentials. Set CDK_OUT
// to use another cloud assembly directory.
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

let definitions;
let machine;
let states;

before(() => {
  assert.ok(fs.existsSync(TEMPLATE), `${TEMPLATE} not found: run \`npx cdk synth --quiet\` first`);
  const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf-8'));
  definitions = Object.values(template.Resources)
    .filter((r) => r.Type === 'AWS::StepFunctions::StateMachine')
    .map((r) => JSON.parse(renderDefinition(r.Properties)));
  machine = definitions.find((d) => d.States && d.States.InvokeRoughCutAgent);
  assert.ok(machine, 'rough-cut state machine not found');
  states = machine.States;
});

describe('rough-cut state machine resilience (synth)', () => {
  const maps = ['TranscribeAssets', 'ClassifyAssets', 'EnsureEmbeddings'];

  it('wraps every Map Items filter in an array constructor', () => {
    for (const name of maps) {
      assert.match(states[name].Items, /^\{% \[.*\] %\}$/, `${name}.Items is not array-wrapped`);
    }
  });

  it('catches every per-asset Task into the Map\'s skip state', () => {
    const skip = { TranscribeAssets: 'SkipFailedAsset', ClassifyAssets: 'ClassifySkipped', EnsureEmbeddings: 'EmbedFailed' };
    for (const name of maps) {
      const inner = states[name].ItemProcessor.States;
      assert.ok(inner[skip[name]], `${name} has no ${skip[name]} state`);
      const tasks = Object.entries(inner).filter(([, s]) => s.Type === 'Task');
      assert.ok(tasks.length > 0);
      for (const [taskName, task] of tasks) {
        const c = (task.Catch || []).find((x) => x.ErrorEquals.includes('States.ALL'));
        assert.ok(c, `${name}.${taskName} has no States.ALL Catch`);
        // A catch may go through a Choice first (the one-time retry of an
        // original read in place with the Mimir proxy); its Default is the skip state.
        const failNext = inner[c.Next] && inner[c.Next].Type === 'Choice' ? inner[c.Next].Default : c.Next;
        assert.equal(failNext, skip[name], `${name}.${taskName} Catch goes to ${c.Next}`);
        assert.ok(c.Assign && c.Assign.assetError, `${name}.${taskName} Catch does not record the error`);
      }
      // The first task runs before $mimirItemId is assigned, so its Catch sets it.
      const first = inner[states[name].ItemProcessor.StartAt];
      assert.ok(first.Catch[0].Assign.mimirItemId, `${name} first-task Catch does not set mimirItemId`);
    }
  });

  it('continues to the next step when a Map still fails', () => {
    const next = (s) => s.Catch.find((x) => x.ErrorEquals.includes('States.ALL')).Next;
    assert.equal(next(states.TranscribeAssets), 'ClassifyAssets');
    assert.equal(next(states.ClassifyAssets), 'NeedEmbeddings');
    assert.equal(next(states.EnsureEmbeddings), 'InvokeRoughCutAgent');
  });

  it('passes transcribe results to the invoke Lambda instead of merging in JSONata', () => {
    const payload = states.InvokeRoughCutAgent.Arguments.Payload;
    assert.equal(payload.storyContext, '{% $storyContext %}');
    assert.match(payload.transcribeResults, /\$transcribeResults/);
  });

  it('puts the 60-minute timeout in the deployed definition', () => {
    // StateMachine's `timeout` prop is dropped for DefinitionBody.fromString.
    assert.equal(machine.TimeoutSeconds, 3600);
    // The agent callback wait stays inside the overall timeout.
    assert.ok(states.InvokeRoughCutAgent.TimeoutSeconds < machine.TimeoutSeconds);
  });

  it('puts the 15-minute timeout in the story-research definition', () => {
    const research = definitions.find((d) => d.States && d.States.GenerateResearch);
    assert.ok(research, 'story-research state machine not found');
    assert.equal(research.TimeoutSeconds, 900);
  });

  // Each poll loop: the counter starts at 0 before the loop, goes up by one per
  // poll, and the Choice leaves the loop for the skip state at the cap.
  const loops = [
    { map: 'TranscribeAssets', start: 'StartTranscribeJob', wait: 'WaitForTranscribe', poll: 'PollTranscribeStatus',
      choice: 'TranscribeStatusChoice', counter: 'transcribePolls', skip: 'SkipFailedAsset', error: 'transcribeError' },
    { map: 'EnsureEmbeddings', start: 'StartEmbedding', wait: 'WaitForEmbedGen', poll: 'PollEmbeddingStatus',
      choice: 'EmbedStatusChoice', counter: 'embedPolls', skip: 'EmbedFailed', error: 'assetError' },
  ];
  for (const l of loops) {
    it(`caps the ${l.map} poll loop`, () => {
      const inner = states[l.map].ItemProcessor.States;
      assert.equal(inner[l.start].Assign[l.counter], 0, `${l.start} does not reset ${l.counter}`);
      assert.equal(inner[l.start].Next, l.wait);
      assert.equal(inner[l.poll].Assign[l.counter], `{% $${l.counter} + 1 %}`);
      assert.match(inner[l.poll].Assign[l.error], /PollLimit/, `${l.poll} does not record the cap as the error`);

      const choice = inner[l.choice];
      const cap = (cond) => {
        const m = cond.match(new RegExp(`\\$${l.counter} (<|>=) (\\d+)`));
        return m && { op: m[1], n: Number(m[2]) };
      };
      // Every way back into the loop is bounded by the counter...
      const back = choice.Choices.filter((c) => c.Next === l.wait);
      for (const c of back) assert.equal(cap(c.Condition)?.op, '<', `unbounded loop-back: ${c.Condition}`);
      if (choice.Default === l.wait) {
        const exit = choice.Choices.find((c) => cap(c.Condition)?.op === '>=');
        assert.ok(exit, `${l.choice} Default loops with no cap rule`);
        assert.equal(exit.Next, l.skip);
      } else {
        assert.equal(choice.Default, l.skip);
      }
      // ...and the cap keeps the loop well inside the 60-minute timeout. A
      // JSONata Seconds (first wait differs) counts at its largest value.
      const { n } = cap(choice.Choices.find((c) => cap(c.Condition)).Condition);
      const s = inner[l.wait].Seconds;
      const secs = typeof s === 'number' ? s : Math.max(...s.match(/\d+/g).map(Number));
      assert.ok(n * secs <= 1800, `${l.map} cap is ${n * secs}s`);
    });
  }

  it('carries the failing state and error into HandleFailure, through WriteFailureNote', () => {
    for (const name of ['GatherStoryContext', 'InvokeRoughCutAgent']) {
      const c = states[name].Catch.find((x) => x.Next === 'WriteFailureNote');
      assert.ok(c, `${name} does not catch into WriteFailureNote`);
      assert.match(c.Assign.errorMessage, new RegExp(`'${name}: '`));
      assert.match(c.Assign.errorMessage, /\$states\.errorOutput\.Error/);
      assert.equal(c.Assign.failedState, name);
      assert.match(c.Assign.failureError, /\$states\.errorOutput\.Error/);
    }
    assert.equal(states.HandleFailure.Error, 'RoughCutPipelineError');
    assert.match(states.HandleFailure.Cause, /\$errorMessage/);
  });

  // #77: the failure note is best effort and cannot change the outcome.
  it('writes the failure note through story-context-handler, then always fails with the original error', () => {
    const note = states.WriteFailureNote;
    assert.equal(note.Type, 'Task');
    assert.equal(note.Resource, 'arn:aws:states:::lambda:invoke');
    assert.equal(note.Arguments.FunctionName, states.GatherStoryContext.Arguments.FunctionName,
      'same Lambda (and so the same Saga access) as GatherStoryContext');
    const p = note.Arguments.Payload;
    assert.equal(p.action, 'roughCutFailureNote');
    // The Saga secret ARNs ride in the payload, not only in the Lambda's env.
    assert.ok(p.sagaApiKeySecretArn, 'payload carries the Saga key secret ARN');
    assert.ok(p.sagaApiUrlSecretArn, 'payload carries the Saga URL secret ARN');
    assert.match(p.executionName, /\$states\.context\.Execution\.Name/);
    assert.match(p.storyId, /\$states\.context\.Execution\.Input\.storyId/);
    assert.match(p.error, /\$failureError/);
    assert.equal(note.Next, 'HandleFailure');
    assert.deepEqual(note.Catch, [{ ErrorEquals: ['States.ALL'], Next: 'HandleFailure' }],
      'a failed note goes on to HandleFailure without touching $errorMessage');
    assert.ok(!note.Assign, 'the note task assigns no variables');
    assert.ok(note.TimeoutSeconds <= 60);
  });
});

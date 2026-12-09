// Run with: npx cdk synth --quiet && node --test test/reframe-custom-mimir-not-ready.test.js
//
// Synth assertions on RCGetMimirDetails, the first ReframeCustom state (#25):
//  - it asks mimir-details-handler to require a rendition and retries on
//    MimirItemNotReady for about 75 s (5 s, backoff 2, 4 attempts);
//  - after the retries it still fails the run through RCMimirDetailsFailed;
//  - sourceVideoUri comes from the handler's highRes-else-proxy field, not
//    mimirDetails.highRes alone;
//  - the other states on mimir-details-handler do not set requireRendition, so
//    an item with no renditions yet still returns normally there.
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

// Every Task state in a definition, including those nested in Map and Parallel.
function allStates(states, out = {}) {
  for (const [name, s] of Object.entries(states)) {
    out[name] = s;
    if (s.ItemProcessor) allStates(s.ItemProcessor.States, out);
    if (s.Iterator) allStates(s.Iterator.States, out);
    for (const b of s.Branches || []) allStates(b.States, out);
  }
  return out;
}

let definitions;
let rc;

before(() => {
  assert.ok(fs.existsSync(TEMPLATE), `${TEMPLATE} not found: run \`npx cdk synth --quiet\` first`);
  const template = JSON.parse(fs.readFileSync(TEMPLATE, 'utf-8'));
  definitions = Object.values(template.Resources)
    .filter((r) => r.Type === 'AWS::StepFunctions::StateMachine')
    .map((r) => JSON.parse(renderDefinition(r.Properties)));
  rc = definitions.find((d) => d.States && d.States.RCGetMimirDetails);
  assert.ok(rc, 'ReframeCustom state machine (RCGetMimirDetails) not found');
});

describe('ReframeCustom Mimir lookup on not-ready items (synth)', () => {
  it('RCGetMimirDetails requires a rendition', () => {
    assert.equal(rc.States.RCGetMimirDetails.Parameters.Payload.requireRendition, true);
  });

  it('RCGetMimirDetails retries MimirItemNotReady for about 75 s', () => {
    const retry = rc.States.RCGetMimirDetails.Retry;
    assert.ok(Array.isArray(retry), 'RCGetMimirDetails has a Retry');
    const notReady = retry.find((r) => r.ErrorEquals.includes('MimirItemNotReady'));
    assert.ok(notReady, 'a retrier matches MimirItemNotReady');
    assert.deepEqual(notReady.ErrorEquals, ['MimirItemNotReady']);
    assert.equal(notReady.IntervalSeconds, 5);
    assert.equal(notReady.BackoffRate, 2);
    assert.equal(notReady.MaxAttempts, 4);
  });

  it('RCGetMimirDetails still fails the run through RCMimirDetailsFailed after retries', () => {
    const catches = rc.States.RCGetMimirDetails.Catch;
    assert.equal(catches.length, 1);
    assert.deepEqual(catches[0].ErrorEquals, ['States.ALL']);
    assert.equal(catches[0].Next, 'RCMimirDetailsFailed');
    assert.equal(rc.States.RCMimirDetailsFailed.Type, 'Fail');
    assert.equal(rc.States.RCMimirDetailsFailed.Error, 'ReframeCustom.MimirDetailsFailed');
  });

  it('sourceVideoUri comes from the handler (highRes, else proxy)', () => {
    assert.equal(rc.States.RCGetMimirDetails.ResultSelector['sourceVideoUri.$'], '$.Payload.sourceVideoUri');
  });

  it('no other state sets requireRendition', () => {
    const others = [];
    for (const d of definitions) {
      for (const [name, s] of Object.entries(allStates(d.States || {}))) {
        if (name === 'RCGetMimirDetails') continue;
        const payload = (s.Parameters && s.Parameters.Payload) || (s.Arguments && s.Arguments.Payload);
        if (payload && Object.prototype.hasOwnProperty.call(payload, 'requireRendition')) others.push(name);
      }
    }
    assert.deepEqual(others, []);
  });
});

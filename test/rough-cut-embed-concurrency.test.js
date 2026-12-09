// Run with: npx cdk synth --quiet && node --test test/rough-cut-embed-concurrency.test.js
//
// RoughCutEmbedConcurrency sets the rough cut's EnsureEmbeddings Map
// MaxConcurrency (default 10). Bedrock allows 30 concurrent Nova 2 Multimodal
// Embeddings async jobs per account and Region, so the stack rejects values
// outside 1-30 before it builds anything. The per-clip embedding tasks retry
// Bedrock and Lambda throttling with backoff instead of skipping the clip.
// The bad-value cases construct InfrastructureStack in-process (ts-node), so
// they need no cdk.out, no AWS credentials and no ffmpeg layer.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const cdk = require('aws-cdk-lib');
const { InfrastructureStack } = require('../lib/infrastructure-stack');

describe('InfrastructureStack synth', () => {
  for (const bad of ['0', '31', '2.5', 'ten', '-1']) {
    it(`rejects RoughCutEmbedConcurrency ${JSON.stringify(bad)}`, () => {
      const app = new cdk.App({ context: { roughCutEmbedConcurrency: bad } });
      assert.throws(
        () => new InfrastructureStack(app, 'EmbedConcurrencyTestStack', {
          productName: 'Mimir Saga AI', acronym: 'MSAI',
          env: { account: '123456789012', region: 'us-east-1' },
        }),
        /RoughCutEmbedConcurrency .* must be an integer from 1 to 30/);
    });
  }
});

// Needs `npx cdk synth --quiet` first (skipped otherwise). Set CDK_OUT to use
// another cloud assembly, e.g. one synthesized with
// -c roughCutEmbedConcurrency=7, and EXPECT_ROUGH_CUT_EMBED_CONCURRENCY=7.
describe('synthesized rough-cut state machine', () => {
  const template = path.join(process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out'), 'MSAI-CoreStack.template.json');
  const expected = Number(process.env.EXPECT_ROUGH_CUT_EMBED_CONCURRENCY || 10);
  const skip = fs.existsSync(template) ? false : `${template} not found: run \`npx cdk synth --quiet\` first`;
  const inner = () => {
    // The definition comes from state-machines/rough-cut-timeline.asl.json;
    // its ${Placeholder}s are filled from DefinitionSubstitutions (MaxConcurrency
    // is a bare number placeholder), other tokens become 'TOKEN'.
    const render = ({ DefinitionString: def, DefinitionSubstitutions: subs = {} }) => {
      let s = typeof def === 'string' ? def
        : def['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : 'TOKEN')).join('');
      for (const [k, v] of Object.entries(subs)) s = s.split(`\${${k}}`).join(typeof v === 'string' ? v : 'TOKEN');
      return s;
    };
    const machine = Object.values(JSON.parse(fs.readFileSync(template, 'utf-8')).Resources)
      .filter((r) => r.Type === 'AWS::StepFunctions::StateMachine')
      .map((r) => JSON.parse(render(r.Properties)))
      .find((d) => d.States && d.States.InvokeRoughCutAgent);
    assert.ok(machine, 'rough-cut state machine not found');
    return machine.States;
  };

  it(`EnsureEmbeddings MaxConcurrency is ${expected}`, { skip }, () => {
    assert.equal(inner().EnsureEmbeddings.MaxConcurrency, expected);
  });

  it('waits 35 s before the first embedding poll, then 30 s', { skip }, () => {
    const wait = inner().EnsureEmbeddings.ItemProcessor.States.WaitForEmbedGen;
    assert.equal(wait.Seconds, '{% $embedPolls = 0 ? 35 : 30 %}');
  });

  it('retries throttling with backoff on the Bedrock and store tasks', { skip }, () => {
    const states = inner().EnsureEmbeddings.ItemProcessor.States;
    for (const name of ['StartEmbedding', 'PollEmbeddingStatus', 'StoreNewEmbeddings']) {
      const r = states[name].Retry.find((x) => x.ErrorEquals.includes('ThrottlingException'));
      assert.ok(r, `${name} does not retry ThrottlingException`);
      for (const e of ['ServiceQuotaExceededException', 'TooManyRequestsException', 'Lambda.TooManyRequestsException']) {
        assert.ok(r.ErrorEquals.includes(e), `${name} does not retry ${e}`);
      }
      assert.ok(r.MaxAttempts >= 5 && r.BackoffRate > 1, `${name} throttle retry has no backoff`);
      assert.ok(states[name].Catch.some((c) => c.Next === 'EmbedFailed'), `${name} lost its EmbedFailed Catch`);
    }
  });
});

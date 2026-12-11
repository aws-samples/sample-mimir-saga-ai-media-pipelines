// Run with: npx cdk synth --quiet && node --test test/agent-model.test.js
//
// AgentModelId picks the Bedrock model the Rough Cut agent plans with:
// Claude Sonnet 4.6 (default), Claude Sonnet 5.5, Claude Haiku 5.5 or Amazon
// Ergo 1.0, the same values as the deploy pipeline's dropdown and the Terraform
// validation. The default keeps today's profile name
// (msai-rough-cut-agent-model); any other model gets a profile named after it,
// so a switch creates a new profile instead of replacing one under the same
// name. The bad-value case constructs AgentCoreStack in-process (ts-node).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const cdk = require('aws-cdk-lib');
const { AGENT_MODEL_IDS, DEFAULT_AGENT_MODEL_ID, resolveAgentModelId, agentModelProfileSuffix } = require('../lib/agent-model');
const { AgentCoreStack } = require('../lib/agentcore-stack');

const root = path.join(__dirname, '..');
const SONNET46 = 'us.anthropic.claude-sonnet-4-6';
const ALL = [SONNET46, 'us.anthropic.claude-sonnet-5-5', 'us.anthropic.claude-haiku-5-5', 'us.amazon.ergo-1.0', 'us.anthropic.claude-opus-5-5'];

describe('resolveAgentModelId', () => {
  it('defaults to Claude Sonnet 4.6', () => {
    assert.equal(DEFAULT_AGENT_MODEL_ID, SONNET46);
    for (const raw of [undefined, null, '', '  ']) assert.equal(resolveAgentModelId(raw), SONNET46);
  });

  it('accepts exactly the five models', () => {
    assert.deepEqual([...AGENT_MODEL_IDS], ALL);
    assert.equal(resolveAgentModelId(' us.amazon.ergo-1.0 '), 'us.amazon.ergo-1.0');
    for (const bad of ['amazon.ergo-1.0', 'global.amazon.ergo-1.0', 'anthropic.claude-sonnet-4-6', 'us.amazon.nova-pro-v1:0']) {
      assert.throws(() => resolveAgentModelId(bad), /AgentModelId .* must be one of/, bad);
    }
  });

  it('names the profile after the model, except the default', () => {
    assert.deepEqual(ALL.map(agentModelProfileSuffix), ['', '-sonnet-5-5', '-haiku-5-5', '-ergo-1-0', '-opus-5-5']);
  });

  it('is offered with the same values by the deploy pipeline and Terraform', () => {
    const yaml = fs.readFileSync(path.join(root, 'scripts', 'deploy-pipeline.yaml'), 'utf-8');
    const block = yaml.match(/^  AgentModelId:\n([\s\S]*?)\n\n/m)[1];
    assert.match(block, new RegExp(`^    Default: '${SONNET46}'$`, 'm'));
    assert.deepEqual([...block.matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1]), ALL);
    const tf = fs.readFileSync(path.join(root, 'terraform', 'modules', 'pipeline', 'variables_orch.tf'), 'utf-8');
    const v = tf.match(/^variable "agent_model_id" \{\n([\s\S]*?)\n\}/m)[1];
    assert.match(v, new RegExp(`default\\s+= "${SONNET46}"`));
    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(v, new RegExp(`contains\\(\\[${ALL.map((m) => `"${escapeRe(m)}"`).join(', ')}\\], var\\.agent_model_id\\)`));
  });
});

describe('AgentCoreStack synth', () => {
  it('rejects an AgentModelId outside the five models', () => {
    const app = new cdk.App({ context: { agentModelId: 'us.anthropic.claude-opus-5' } });
    assert.throws(
      () => new AgentCoreStack(app, 'AgentModelTestStack', {
        productName: 'Mimir Saga AI', acronym: 'MSAI',
        env: { account: '123456789012', region: 'us-east-1' },
      }),
      /AgentModelId .* must be one of/);
  });
});

// Needs `npx cdk synth --quiet` first (skipped otherwise). Set CDK_OUT to use
// another cloud assembly, e.g. one synthesized with
// -c agentModelId=us.amazon.ergo-1.0, and EXPECT_AGENT_MODEL_ID to it.
describe('synthesized agent model', () => {
  const file = path.join(process.env.CDK_OUT || path.join(root, 'cdk.out'), 'MSAI-AgentCoreStack.template.json');
  const expected = process.env.EXPECT_AGENT_MODEL_ID || SONNET46;
  const skip = fs.existsSync(file) ? false : `${file} not found: run \`npx cdk synth --quiet\` first`;
  const resources = () => Object.values(JSON.parse(fs.readFileSync(file, 'utf-8')).Resources);
  const runtime = () => resources().find((r) => r.Type === 'AWS::BedrockAgentCore::Runtime'
    && r.Properties.EnvironmentVariables && 'AGENT_MODEL_ID' in r.Properties.EnvironmentVariables);

  it(`the rough-cut agent runs ${expected}`, { skip }, () => {
    assert.equal(runtime().Properties.EnvironmentVariables.AGENT_MODEL_ID, expected);
  });

  it(`the rough-cut workflow has one agent-model profile wrapping ${expected}`, { skip }, () => {
    const profiles = resources().filter((r) => r.Type === 'AWS::Bedrock::ApplicationInferenceProfile');
    const agent = profiles.filter((r) => r.Properties.InferenceProfileName.startsWith('msai-rough-cut-agent-model'));
    assert.equal(agent.length, 1);
    assert.equal(agent[0].Properties.InferenceProfileName, `msai-rough-cut-agent-model${agentModelProfileSuffix(expected)}`);
    assert.ok(JSON.stringify(agent[0].Properties.ModelSource.CopyFrom).endsWith(`:inference-profile/${expected}"]]}`));
    // The Nova Pro fallback profile stays.
    assert.ok(profiles.some((r) => r.Properties.InferenceProfileName === 'msai-rough-cut-nova-pro'));
  });
});

// Run with: npx cdk synth --quiet && node --test test/headline-model.test.js
//
// HeadlineModelId picks the Bedrock model that writes the Reframe + Graphics
// overlay lines (classify-category-handler, CLASSIFY_MODEL_ID): Nova Pro
// (default), Nova 2 Lite, GPT-6.2 Sol or Claude Haiku 5.5, the same values as
// the deploy pipeline's dropdown and the Terraform validation. With inference
// profiles on, the two workflows that call it (reframe-graphics,
// reframe-custom) each get a profile named after the chosen model. The
// bad-value case constructs InfrastructureStack in-process (ts-node).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const cdk = require('aws-cdk-lib');
const { HEADLINE_MODEL_IDS, DEFAULT_HEADLINE_MODEL_ID, resolveHeadlineModelId } = require('../lib/headline-model');
const { DEFAULT_VIDEO_MODEL_ID } = require('../lib/video-model');
const { profileConsumers } = require('../lib/cost-allocation');
const { InfrastructureStack } = require('../lib/infrastructure-stack');

const root = path.join(__dirname, '..');
const map = JSON.parse(fs.readFileSync(path.join(root, 'cost-allocation', 'workflows.json'), 'utf-8'));
const PRO = 'us.amazon.nova-pro-v1:0';
const ALL = [PRO, 'us.amazon.nova-2-lite-v1:0', 'us.openai.gpt-6.2-sol', 'us.anthropic.claude-haiku-5-5'];
const SLUG = {
  'us.amazon.nova-pro-v1:0': 'nova-pro',
  'us.amazon.nova-2-lite-v1:0': 'nova-2-lite',
  'us.openai.gpt-6.2-sol': 'gpt-6-2-sol',
  'us.anthropic.claude-haiku-5-5': 'haiku-5-5',
};
const CLASSIFY = 'lambda:classify-category-handler';
const WORKFLOWS = ['reframe-graphics', 'reframe-custom'];

describe('resolveHeadlineModelId', () => {
  it('defaults to Nova Pro', () => {
    assert.equal(DEFAULT_HEADLINE_MODEL_ID, PRO);
    for (const raw of [undefined, null, '', '  ']) assert.equal(resolveHeadlineModelId(raw), PRO);
  });

  it('accepts exactly the four models', () => {
    assert.deepEqual([...HEADLINE_MODEL_IDS], ALL);
    assert.equal(resolveHeadlineModelId(' us.openai.gpt-6.2-sol '), 'us.openai.gpt-6.2-sol');
    for (const bad of ['openai.gpt-6.2-sol', 'global.openai.gpt-6.2-sol', 'us.openai.gpt-6.1-sol', 'us.amazon.nova-lite-v1:0']) {
      assert.throws(() => resolveHeadlineModelId(bad), /HeadlineModelId .* must be one of/, bad);
    }
  });

  it('is offered with the same values by the deploy pipeline, parameters.example.json and Terraform', () => {
    const yaml = fs.readFileSync(path.join(root, 'scripts', 'deploy-pipeline.yaml'), 'utf-8');
    const block = yaml.match(/^  HeadlineModelId:\n([\s\S]*?)\n\n/m)[1];
    assert.ok(block.split('\n').includes(`    Default: '${PRO}'`));
    assert.deepEqual([...block.matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1]), ALL);
    const example = JSON.parse(fs.readFileSync(path.join(root, 'parameters.example.json'), 'utf-8'));
    assert.equal(example.find((p) => p.ParameterKey === 'HeadlineModelId').ParameterValue, PRO);
    const tf = fs.readFileSync(path.join(root, 'terraform', 'modules', 'pipeline', 'variables.tf'), 'utf-8');
    const v = tf.match(/^variable "headline_model_id" \{\n([\s\S]*?)\n\}/m)[1];
    assert.ok(v.includes(`default     = "${PRO}"`));
    assert.ok(v.includes(`contains([${ALL.map((m) => `"${m}"`).join(', ')}], var.headline_model_id)`));
  });
});

describe('workflows.json headline profiles', () => {
  it('gives classify-category-handler exactly one profile per workflow for each headline model', () => {
    for (const model of ALL) {
      for (const wf of WORKFLOWS) {
        const hits = Object.entries(map.bedrockProfiles.profiles)
          .filter(([, def]) => def.workflow === wf && profileConsumers(def, DEFAULT_VIDEO_MODEL_ID, model).includes(CLASSIFY));
        assert.deepEqual(hits.map(([k, def]) => [k, def.model]), [[`${wf}-${SLUG[model]}`, model]], `${wf} ${model}`);
      }
    }
  });
});

describe('InfrastructureStack synth', () => {
  it('rejects a HeadlineModelId outside the four models', () => {
    const app = new cdk.App({ context: { headlineModelId: 'us.openai.gpt-6.1-sol' } });
    assert.throws(
      () => new InfrastructureStack(app, 'HeadlineModelTestStack', {
        productName: 'Mimir Saga AI', acronym: 'MSAI',
        env: { account: '123456789012', region: 'us-east-1' },
      }),
      /HeadlineModelId .* must be one of/);
  });
});

// Needs `npx cdk synth --quiet` first (skipped otherwise). Set CDK_OUT to use
// another cloud assembly, e.g. one synthesized with
// -c headlineModelId=us.openai.gpt-6.2-sol, and EXPECT_HEADLINE_MODEL_ID to it.
describe('synthesized headline model', () => {
  const file = path.join(process.env.CDK_OUT || path.join(root, 'cdk.out'), 'MSAI-CoreStack.template.json');
  const expected = process.env.EXPECT_HEADLINE_MODEL_ID || PRO;
  const skip = fs.existsSync(file) ? false : `${file} not found: run \`npx cdk synth --quiet\` first`;
  const resources = () => Object.values(JSON.parse(fs.readFileSync(file, 'utf-8')).Resources);
  const fn = (key) => resources().find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.FunctionName === `msai-${key}`);
  // BEDROCK_INFERENCE_PROFILES is a Fn::Join of literal JSON and profile ARNs.
  const profilesEnv = (r) => {
    const v = r.Properties.Environment.Variables.BEDROCK_INFERENCE_PROFILES;
    return JSON.parse(v['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : `arn:${p['Fn::GetAtt'][0]}`)).join(''));
  };

  it(`classify-category-handler calls ${expected} through a profile per workflow wrapping it`, { skip }, () => {
    const classify = fn('classify-category-handler');
    assert.equal(classify.Properties.Environment.Variables.CLASSIFY_MODEL_ID, expected);
    assert.equal(fn('story-research-handler').Properties.Environment.Variables.BEDROCK_MODEL_ID, PRO);
    const env = profilesEnv(classify);
    const profiles = resources().filter((r) => r.Type === 'AWS::Bedrock::ApplicationInferenceProfile');
    for (const wf of WORKFLOWS) {
      assert.deepEqual(Object.keys(env[wf]), [expected], wf);
      const p = profiles.find((r) => r.Properties.InferenceProfileName === `msai-${wf}-${SLUG[expected]}`);
      assert.ok(p, `${wf}-${SLUG[expected]}`);
      assert.ok(JSON.stringify(p.Properties.ModelSource.CopyFrom).endsWith(`:inference-profile/${expected}"]]}`), wf);
    }
    // No profile for a headline model that is not chosen.
    const names = profiles.map((r) => r.Properties.InferenceProfileName);
    for (const other of ALL.filter((m) => m !== expected && m !== PRO && m !== 'us.amazon.nova-2-lite-v1:0')) {
      assert.equal(names.filter((n) => n.endsWith(`-${SLUG[other]}`)).length, 0, other);
    }
  });
});

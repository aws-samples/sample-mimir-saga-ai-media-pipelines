// Run with: npx cdk synth --quiet && node --test test/video-model.test.js
//
// VideoModelId picks the Bedrock model of the calls that send video or images
// (Summarize, Chapterize, Reframe Custom scene analysis): Nova Pro (default)
// or Nova 2 Lite, the same two values as the deploy pipeline's dropdown and
// the Terraform validation. The text-only calls stay on Nova Pro. With
// inference profiles on, each of those workflows gets a profile that wraps the
// chosen model, named after it, so switching models creates a new profile
// instead of replacing one under the same name. The bad-value case constructs
// InfrastructureStack in-process (ts-node): validation runs first.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const cdk = require('aws-cdk-lib');
const { VIDEO_MODEL_IDS, DEFAULT_VIDEO_MODEL_ID, resolveVideoModelId } = require('../lib/video-model');
const { profileConsumers } = require('../lib/cost-allocation');
const { InfrastructureStack } = require('../lib/infrastructure-stack');

const root = path.join(__dirname, '..');
const map = JSON.parse(fs.readFileSync(path.join(root, 'cost-allocation', 'workflows.json'), 'utf-8'));
const PRO = 'us.amazon.nova-pro-v1:0';
const LITE = 'us.amazon.nova-2-lite-v1:0';
const VIDEO_LAMBDAS = {
  'summarizer-handler-infra': ['SUMMARIZER_MODEL_ID', 'summarize'],
  'chapterize-handler': ['CHAPTERIZE_MODEL_ID', 'chapterize'],
  'reframe-custom-scene-analysis-handler': ['NOVA_MODEL_ID', 'reframe-custom'],
};
const TEXT_LAMBDAS = { 'story-research-handler': 'BEDROCK_MODEL_ID', 'classify-category-handler': 'CLASSIFY_MODEL_ID' };

describe('resolveVideoModelId', () => {
  it('defaults to Nova Pro', () => {
    assert.equal(DEFAULT_VIDEO_MODEL_ID, PRO);
    for (const raw of [undefined, null, '', '  ']) assert.equal(resolveVideoModelId(raw), PRO);
  });

  it('accepts exactly Nova Pro and Nova 2 Lite', () => {
    assert.deepEqual([...VIDEO_MODEL_IDS], [PRO, LITE]);
    assert.equal(resolveVideoModelId(` ${LITE} `), LITE);
    for (const bad of ['amazon.nova-2-lite-v1:0', 'global.amazon.nova-2-lite-v1:0', 'us.amazon.nova-lite-v1:0', 'nova-pro']) {
      assert.throws(() => resolveVideoModelId(bad), /VideoModelId .* must be one of/, bad);
    }
  });

  it('is offered with the same values by the deploy pipeline and Terraform', () => {
    const yaml = fs.readFileSync(path.join(root, 'scripts', 'deploy-pipeline.yaml'), 'utf-8');
    const block = yaml.match(/^  VideoModelId:\n([\s\S]*?)\n\n/m)[1];
    assert.match(block, new RegExp(`^    Default: '${PRO}'$`, 'm'));
    assert.match(block, new RegExp(`^    AllowedValues: \\['${PRO}', '${LITE}'\\]$`, 'm'));
    const tf = fs.readFileSync(path.join(root, 'terraform', 'modules', 'pipeline', 'variables.tf'), 'utf-8');
    const v = tf.match(/^variable "video_model_id" \{\n([\s\S]*?)\n\}/m)[1];
    assert.match(v, new RegExp(`default\\s+= "${PRO}"`));
    assert.match(v, new RegExp(`contains\\(\\["${PRO}", "${LITE}"\\], var\\.video_model_id\\)`));
  });
});

describe('workflows.json video profiles', () => {
  it('has a profile per video workflow and model, and no consumer twice per workflow', () => {
    for (const model of VIDEO_MODEL_IDS) {
      const seen = new Set();
      for (const def of Object.values(map.bedrockProfiles.profiles)) {
        for (const c of profileConsumers(def, model, PRO)) {
          const k = `${def.workflow}|${c}|${def.model === 'agent-model' ? 'agent' : def.model}`;
          assert.ok(!seen.has(k), k);
          seen.add(k);
        }
      }
      for (const [fn, [, wf]] of Object.entries(VIDEO_LAMBDAS)) assert.ok(seen.has(`${wf}|lambda:${fn}|${model}`), `${wf} ${fn} ${model}`);
    }
  });
});

describe('InfrastructureStack synth', () => {
  it('rejects a VideoModelId outside the two models', () => {
    const app = new cdk.App({ context: { videoModelId: 'us.amazon.nova-lite-v1:0' } });
    assert.throws(
      () => new InfrastructureStack(app, 'VideoModelTestStack', {
        productName: 'Mimir Saga AI', acronym: 'MSAI',
        env: { account: '123456789012', region: 'us-east-1' },
      }),
      /VideoModelId .* must be one of/);
  });
});

// Needs `npx cdk synth --quiet` first (skipped otherwise). Set CDK_OUT to use
// another cloud assembly, e.g. one synthesized with
// -c videoModelId=us.amazon.nova-2-lite-v1:0, and EXPECT_VIDEO_MODEL_ID to it.
describe('synthesized video model', () => {
  const file = path.join(process.env.CDK_OUT || path.join(root, 'cdk.out'), 'MSAI-CoreStack.template.json');
  const expected = process.env.EXPECT_VIDEO_MODEL_ID || PRO;
  const skip = fs.existsSync(file) ? false : `${file} not found: run \`npx cdk synth --quiet\` first`;
  const resources = () => Object.values(JSON.parse(fs.readFileSync(file, 'utf-8')).Resources);
  const fn = (key) => resources().find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.FunctionName === `msai-${key}`);
  // BEDROCK_INFERENCE_PROFILES is a Fn::Join of literal JSON and profile ARNs.
  const profilesEnv = (r) => {
    const v = r.Properties.Environment.Variables.BEDROCK_INFERENCE_PROFILES;
    return JSON.parse(v['Fn::Join'][1].map((p) => (typeof p === 'string' ? p : `arn:${p['Fn::GetAtt'][0]}`)).join(''));
  };

  it(`the video calls use ${expected}, the text calls Nova Pro`, { skip }, () => {
    for (const [key, [env]] of Object.entries(VIDEO_LAMBDAS)) assert.equal(fn(key).Properties.Environment.Variables[env], expected, key);
    for (const [key, env] of Object.entries(TEXT_LAMBDAS)) assert.equal(fn(key).Properties.Environment.Variables[env], PRO, key);
  });

  it(`each video workflow calls ${expected} through its own profile wrapping it`, { skip }, () => {
    const profiles = resources().filter((r) => r.Type === 'AWS::Bedrock::ApplicationInferenceProfile');
    const slug = expected === PRO ? 'nova-pro' : 'nova-2-lite';
    for (const [key, [, wf]] of Object.entries(VIDEO_LAMBDAS)) {
      const env = profilesEnv(fn(key));
      assert.deepEqual(Object.keys(env[wf]), [expected], key);
      const p = profiles.find((r) => r.Properties.InferenceProfileName === `msai-${wf}-${slug}`);
      assert.ok(p, `${wf}-${slug}`);
      assert.ok(JSON.stringify(p.Properties.ModelSource.CopyFrom).endsWith(`:inference-profile/${expected}"]]}`), wf);
    }
    // Graphics classification keeps Nova Pro in the reframe-custom workflow.
    assert.deepEqual(Object.keys(profilesEnv(fn('classify-category-handler'))['reframe-custom']), [PRO]);
    // Nothing else is made for the model that is not chosen: no Nova 2 Lite
    // profile at all with Nova Pro, and with Nova 2 Lite only the text calls'
    // Nova Pro profiles.
    const names = profiles.map((r) => r.Properties.InferenceProfileName).sort();
    assert.deepEqual(names.filter((n) => /-nova-2-lite$/.test(n)).length, expected === LITE ? 3 : 0);
    if (expected === LITE) {
      assert.deepEqual(names.filter((n) => /-nova-pro$/.test(n)),
        ['msai-reframe-custom-nova-pro', 'msai-reframe-graphics-nova-pro', 'msai-story-research-nova-pro']);
    }
  });
});

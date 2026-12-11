// Run with: node --test test/cost-allocation.test.js   (after `npx cdk synth --quiet`)
//
// Cost allocation tags (README "Cost allocation"):
// - costAllocationTags is parsed and validated against the AWS tag rules.
// - The deployment tags reach taggable resources, including the AgentCore
//   resources declared as plain CfnResource, and the workflow tag can be off.
// - cost-allocation/workflows.json names only workflows it lists and only
//   resources the app creates, and the synthesized app tags every Lambda,
//   state machine, bucket, table, agent runtime and inference profile.
// - The helper copies in lambda/ and agents/ are identical.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const cdk = require('aws-cdk-lib');
const s3 = require('aws-cdk-lib/aws-s3');
const {
  parseCostAllocationTags, resolveWorkflowTagKey, applyCostAllocationTags, createInferenceProfiles, loadWorkflowMap,
  DEFAULT_WORKFLOW_TAG_KEY, profileConsumers,
} = require('../lib/cost-allocation');
const { DEFAULT_VIDEO_MODEL_ID } = require('../lib/video-model');
const { DEFAULT_HEADLINE_MODEL_ID } = require('../lib/headline-model');

const root = path.join(__dirname, '..');
const map = loadWorkflowMap();
const KEY = DEFAULT_WORKFLOW_TAG_KEY;

describe('parseCostAllocationTags', () => {
  it('is empty when unset or blank', () => {
    for (const raw of [undefined, null, '', '  ']) assert.deepEqual(parseCostAllocationTags(raw), {});
  });

  it('accepts a JSON object, its JSON string and k=v,k2=v2', () => {
    const want = { CostCenter: '1234', Team: 'news room' };
    assert.deepEqual(parseCostAllocationTags(want), want);
    assert.deepEqual(parseCostAllocationTags(JSON.stringify(want)), want);
    assert.deepEqual(parseCostAllocationTags('CostCenter=1234, Team=news room'), want);
    assert.deepEqual(parseCostAllocationTags('Env='), { Env: '' });
  });

  it('rejects the aws: prefix, bad characters, bad lengths, duplicates and too many tags', () => {
    assert.throws(() => parseCostAllocationTags('aws:foo=1'), /aws: prefix/);
    assert.throws(() => parseCostAllocationTags('AWS:Foo=1'), /aws: prefix/);
    assert.throws(() => parseCostAllocationTags({ 'a*b': '1' }), /may contain only/);
    assert.throws(() => parseCostAllocationTags({ k: 'v;' }), /may contain only/);
    assert.throws(() => parseCostAllocationTags({ ['k'.repeat(129)]: '1' }), /1-128/);
    assert.throws(() => parseCostAllocationTags({ k: 'v'.repeat(257) }), /256/);
    assert.throws(() => parseCostAllocationTags('a=1,a=2'), /twice/);
    assert.throws(() => parseCostAllocationTags('novalue'), /key=value/);
    assert.throws(() => parseCostAllocationTags('{not json'), /not valid JSON/);
    assert.throws(() => parseCostAllocationTags('[]'), /key=value/);
    const many = Object.fromEntries(Array.from({ length: 49 }, (_, i) => [`k${i}`, 'v']));
    assert.throws(() => parseCostAllocationTags(many), /at most 48/);
  });
});

describe('resolveWorkflowTagKey', () => {
  it('defaults to MimirSagaWorkflow; "" or none turns it off', () => {
    assert.equal(resolveWorkflowTagKey(undefined), 'MimirSagaWorkflow');
    assert.equal(resolveWorkflowTagKey(''), '');
    assert.equal(resolveWorkflowTagKey('none'), '');
    assert.equal(resolveWorkflowTagKey('Workflow'), 'Workflow');
    assert.throws(() => resolveWorkflowTagKey('aws:x'), /aws: prefix/);
  });
});

function tinyApp(context) {
  const app = new cdk.App({ context });
  const stack = new cdk.Stack(app, 'MSAI-CoreStack', { env: { account: '123456789012', region: 'us-east-1' } });
  new s3.CfnBucket(stack, 'Feeds', { bucketName: `msai-saga-feeds-processed-${cdk.Aws.ACCOUNT_ID}` });
  new cdk.CfnResource(stack, 'Runtime', { type: 'AWS::BedrockAgentCore::Runtime', properties: { AgentRuntimeName: 'msai_rough_cut_agent' } });
  const profiles = createInferenceProfiles(stack, 'msai', 'lambda', '');
  applyCostAllocationTags(app, 'msai');
  const t = app.synth().getStackByName('MSAI-CoreStack').template;
  const byType = (type) => Object.values(t.Resources).filter((r) => r.Type === type);
  return { byType, profiles };
}

describe('applyCostAllocationTags (in-process)', () => {
  it('puts the deployment tags and the workflow tag on L1 and plain CfnResource AgentCore resources', () => {
    const { byType } = tinyApp({ costAllocationTags: 'CostCenter=1234' });
    const bucket = byType('AWS::S3::Bucket')[0];
    assert.deepEqual(bucket.Properties.Tags, [{ Key: 'CostCenter', Value: '1234' }, { Key: KEY, Value: 'saga-feeds' }]);
    const runtime = byType('AWS::BedrockAgentCore::Runtime')[0];
    assert.deepEqual(runtime.Properties.Tags, { CostCenter: '1234', [KEY]: 'rough-cut' });
    const profiles = byType('AWS::Bedrock::ApplicationInferenceProfile');
    assert.ok(profiles.length > 0);
    for (const p of profiles) assert.ok(p.Properties.Tags.some((x) => x.Key === 'CostCenter'));
  });

  it('adds no Tags to plain CfnResources when there are no deployment tags and the workflow tag is off', () => {
    const { byType } = tinyApp({ workflowTagKey: '' });
    assert.equal(byType('AWS::BedrockAgentCore::Runtime')[0].Properties.Tags, undefined);
    assert.equal(byType('AWS::S3::Bucket')[0].Properties.Tags, undefined);
  });

  it('creates no inference profiles and no env vars with enableBedrockInferenceProfiles=false', () => {
    const { byType, profiles } = tinyApp({ enableBedrockInferenceProfiles: 'false' });
    assert.equal(byType('AWS::Bedrock::ApplicationInferenceProfile').length, 0);
    assert.deepEqual(profiles.envFor('lambda:summarizer-handler-infra'), {});
  });
});

describe('cost-allocation/workflows.json', () => {
  const values = [
    ...Object.values(map.stacks), ...Object.values(map.agents),
    ...Object.values(map.resources).flatMap((m) => Object.values(m)),
    ...Object.values(map.bedrockProfiles.profiles).map((p) => p.workflow),
  ];
  it('uses only the workflows it lists', () => {
    for (const v of values) assert.ok(map.workflows.includes(v), `unknown workflow ${v}`);
    assert.ok(map.workflows.includes(map.default));
  });

  it('every costWorkflow a state machine passes is a listed workflow', () => {
    const dir = path.join(root, 'state-machines');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.asl.json'))) {
      for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/"costWorkflow":\s*"([^"]*)"/g)) {
        assert.ok(map.workflows.includes(m[1]), `${f}: costWorkflow ${m[1]}`);
      }
    }
  });
});

describe('helper copies', () => {
  const same = (paths) => {
    const [first, ...rest] = paths.map((p) => fs.readFileSync(path.join(root, p), 'utf8'));
    rest.forEach((c, i) => assert.equal(c, first, `${paths[i + 1]} differs from ${paths[0]}`));
  };
  it('lambda/*/cost-allocation.js are identical', () => {
    same(fs.readdirSync(path.join(root, 'lambda')).map((d) => `lambda/${d}/cost-allocation.js`).filter((p) => fs.existsSync(path.join(root, p))));
  });
  it('agents/*/cost_allocation.py are identical', () => {
    same(['agents/rough-cut-agent/cost_allocation.py', 'agents/xml-processor-agent/cost_allocation.py']);
  });
});

describe('lambda cost-allocation.js', () => {
  const { bedrockModelId, jobTags, costWorkflow } = require('../lambda/summarizer-handler/cost-allocation.js');
  const ARN = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/x1';
  const env = { BEDROCK_INFERENCE_PROFILES: JSON.stringify({ summarize: { 'm1': ARN } }), COST_WORKFLOW: 'summarize' };

  it('routes a model through its workflow profile, else keeps the model id', () => {
    assert.equal(bedrockModelId('m1', undefined, env), ARN);
    assert.equal(bedrockModelId('m1', 'summarize', env), ARN);
    assert.equal(bedrockModelId('m2', 'summarize', env), 'm2', 'a model with no profile');
    assert.equal(bedrockModelId('m1', 'chapterize', env), 'm1', 'another workflow');
    assert.equal(bedrockModelId('m1', undefined, {}), 'm1', 'profiles off');
    assert.equal(bedrockModelId('m1', undefined, { BEDROCK_INFERENCE_PROFILES: '{bad', COST_WORKFLOW: 'summarize' }), 'm1');
  });

  it('builds job tags from the deployment tags and the workflow', () => {
    const e = { COST_ALLOCATION_TAGS: '{"CostCenter":"1"}', WORKFLOW_TAG_KEY: KEY, COST_WORKFLOW: 'shared' };
    assert.deepEqual(jobTags(costWorkflow({ costWorkflow: 'summarize' }, e), e), { CostCenter: '1', [KEY]: 'summarize' });
    assert.deepEqual(jobTags(costWorkflow({}, e), e), { CostCenter: '1', [KEY]: 'shared' });
    assert.deepEqual(jobTags(costWorkflow({ costWorkflow: 'bad;value' }, e), e), { CostCenter: '1', [KEY]: 'shared' });
    assert.deepEqual(jobTags('summarize', { WORKFLOW_TAG_KEY: '' }), {});
  });
});

describe('synthesized app (cdk.out)', () => {
  const dir = path.join(root, 'cdk.out');
  const templates = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.endsWith('.template.json')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
    : [];
  const resources = templates.flatMap((t) => Object.values(t.Resources));
  const tagOf = (r) => {
    const t = r.Properties && (r.Properties.Tags || r.Properties.UserPoolTags);
    if (Array.isArray(t)) return (t.find((x) => x.Key === KEY) || {}).Value;
    return t ? t[KEY] : undefined;
  };

  it('has templates to check (run npx cdk synth --quiet first)', () => {
    assert.ok(templates.length >= 4);
  });

  it('tags every named Lambda, state machine, bucket, table, secret, agent runtime and inference profile with a workflow', () => {
    const types = ['AWS::Lambda::Function', 'AWS::StepFunctions::StateMachine', 'AWS::S3::Bucket', 'AWS::DynamoDB::Table',
      'AWS::SecretsManager::Secret', 'AWS::BedrockAgentCore::Runtime', 'AWS::BedrockAgentCore::Memory',
      'AWS::Bedrock::ApplicationInferenceProfile', 'AWS::S3Vectors::VectorBucket', 'AWS::S3Vectors::Index'];
    for (const r of resources.filter((x) => types.includes(x.Type))) {
      // CDK's own custom resource provider Lambdas (no FunctionName) are not taggable from the app.
      if (r.Type === 'AWS::Lambda::Function' && !r.Properties.FunctionName && !r.Properties.Tags) continue;
      assert.ok(map.workflows.includes(tagOf(r)), `${r.Type} ${JSON.stringify(r.Properties.FunctionName || r.Properties.StateMachineName || '')} has workflow ${tagOf(r)}`);
    }
  });

  it('every workflows.json Lambda and state machine key exists in the app', () => {
    const fn = new Set(resources.filter((r) => r.Type === 'AWS::Lambda::Function' && typeof r.Properties.FunctionName === 'string')
      .map((r) => r.Properties.FunctionName.replace(/^msai-/, '')));
    for (const k of Object.keys(map.resources.lambda)) assert.ok(fn.has(k), `lambda ${k}`);
    // An unnamed state machine is keyed by its construct id, as scripts/tf-parity.js does.
    const kebab = (x) => x.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
    const sm = new Set(resources.filter((r) => r.Type === 'AWS::StepFunctions::StateMachine').map((r) => (r.Properties.StateMachineName
      ? String(r.Properties.StateMachineName).replace(/^msai-/, '')
      : kebab(r.Metadata['aws:cdk:path'].split('/').filter((x) => x !== 'Resource').pop()))));
    for (const k of Object.keys(map.resources.sfn)) assert.ok(sm.has(k), `state machine ${k}`);
  });

  it('creates one inference profile per profile entry with consumers and passes them to their consumers', () => {
    const profiles = resources.filter((r) => r.Type === 'AWS::Bedrock::ApplicationInferenceProfile');
    // The default synth: video and headline model Nova Pro, so the other
    // models' entries have no consumer.
    const used = Object.keys(map.bedrockProfiles.profiles).filter((k) => profileConsumers(map.bedrockProfiles.profiles[k], DEFAULT_VIDEO_MODEL_ID, DEFAULT_HEADLINE_MODEL_ID).length);
    assert.deepEqual(profiles.map((r) => r.Properties.InferenceProfileName.replace(/^msai-/, '')).sort(), used.sort());
    // CloudFormation early validation patterns of AWS::Bedrock::ApplicationInferenceProfile.
    for (const p of profiles) {
      assert.match(p.Properties.Description, /^([0-9a-zA-Z:.][ _-]?)+$/, p.Properties.Description);
      assert.match(p.Properties.InferenceProfileName, /^([0-9a-zA-Z][ _-]?)+$/, p.Properties.InferenceProfileName);
    }
    for (const key of ['summarizer-handler-infra', 'chapterize-handler', 'story-research-handler', 'classify-category-handler', 'reframe-custom-scene-analysis-handler']) {
      const f = resources.find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.FunctionName === `msai-${key}`);
      assert.ok(f.Properties.Environment.Variables.BEDROCK_INFERENCE_PROFILES, key);
      assert.ok(f.Properties.Environment.Variables.COST_WORKFLOW, key);
    }
    const rc = resources.find((r) => r.Type === 'AWS::BedrockAgentCore::Runtime' && r.Properties.AgentRuntimeName === 'msai_rough_cut_agent');
    assert.ok(rc.Properties.EnvironmentVariables.BEDROCK_INFERENCE_PROFILES);
  });

  it('gives the job-starting Lambdas the job tag env vars and TagResource', () => {
    for (const key of ['transcribe-handler', 'vertical-reframe-handler', 'reframe-custom-mediaconvert-handler']) {
      const f = resources.find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.FunctionName === `msai-${key}`);
      const v = f.Properties.Environment.Variables;
      assert.equal(v.WORKFLOW_TAG_KEY, KEY, key);
      assert.equal(typeof v.COST_ALLOCATION_TAGS, 'string', key);
      assert.ok(v.COST_WORKFLOW, key);
    }
    const actions = JSON.stringify(resources.filter((r) => r.Type === 'AWS::IAM::Policy').map((r) => r.Properties.PolicyDocument));
    assert.ok(actions.includes('mediaconvert:TagResource'));
    assert.ok(actions.includes('transcribe:TagResource'));
  });
});

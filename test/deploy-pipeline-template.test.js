// Run with: node --test test/deploy-pipeline-template.test.js
//
// scripts/deploy-pipeline.yaml (the one-click pipeline) must expose every
// deploy setting the CDK app reads, with the app's default, and must hand each
// one to the build: a CodeBuild environment variable that the buildspec's
// first-build seeding writes into parameters.json. Values kept in existing
// secrets (*SecretArn) must reach the build only as secret references and
// never be written to parameters.json. There is no YAML parser in the root
// dependencies, so the template is read with patterns that rely on its
// two-space layout, and the buildspec's node scripts are run as they are.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const template = fs.readFileSync(path.join(root, 'scripts', 'deploy-pipeline.yaml'), 'utf-8');
const example = JSON.parse(fs.readFileSync(path.join(root, 'parameters.example.json'), 'utf-8'));
const exampleValues = Object.fromEntries(example.map((p) => [p.ParameterKey, p.ParameterValue]));

const section = (name) => template.match(new RegExp(`^${name}:\\n([\\s\\S]*?)^\\S`, 'm'))[1];
const blocks = (text) => Object.fromEntries(text.split(/^(?=  [A-Za-z]\w*:\n)/m)
  .map((b) => [b.match(/^  ([A-Za-z]\w*):\n/), b]).filter(([m]) => m).map(([m, b]) => [m[1], b]));

// Template parameters: name -> { Type, Default, AllowedPattern, block }.
const params = {};
for (const [name, block] of Object.entries(blocks(section('Parameters')))) {
  const field = (f) => {
    const m = block.match(new RegExp(`^    ${f}: (.*)$`, 'm'));
    return m ? m[1].trim().replace(/^'(.*)'$/, '$1') : undefined;
  };
  params[name] = { Type: field('Type'), Default: field('Default'), AllowedPattern: field('AllowedPattern'), block };
}
const pattern = (name) => new RegExp(params[name].AllowedPattern.replace(/\\\\/g, '\\'));

// Plain CodeBuild environment variables: template parameter -> env name. The
// API key secrets the stack creates (<Key>Secret) count for their parameter;
// a SECRETS_MANAGER reference to an existing secret ARN does not (its ARN
// reaches the build as a plain MSAI_*_SECRET_ARN variable).
const envFromParam = {};
for (const m of template.matchAll(/- Name: (MSAI_\w+)\n(?:\s+Type: (\w+)\n)?\s+Value: !Ref (\w+)/g)) {
  const [, env, type, ref] = m;
  if (type === 'SECRETS_MANAGER' && ref.endsWith('SecretArn')) continue;
  envFromParam[ref.replace(/^(\w+ApiKey)Secret$/, '$1')] = env;
}

// Settings deploy-pipeline.yaml passes through cdk.json, not parameters.json.
const CDK_JSON_SETTINGS = { productName: 'ProductName', visibilityGroupMap: 'VisibilityGroupMap' };

// Every context key bin/ and lib/ read, with tryGetContext('<key>') or as an
// existing-secret setting (lib/constructs/api-secrets.ts).
function contextKeys() {
  const keys = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.ts')) {
        const src = fs.readFileSync(p, 'utf-8');
        for (const m of src.matchAll(/tryGetContext\('(\w+)'\)/g)) keys.add(m[1]);
        for (const m of src.matchAll(/'(\w+SecretArn)'/g)) keys.add(m[1]);
      }
    }
  };
  walk(path.join(root, 'bin'));
  walk(path.join(root, 'lib'));
  return [...keys];
}

const toParamKey = (ctx) => CDK_JSON_SETTINGS[ctx] || ctx.charAt(0).toUpperCase() + ctx.slice(1);

// CDK (and Terraform) settings deliberately left off the pipeline stack.
// embeddingsFilterFieldKey: leave blank; set it in the SSM config (or with
// MSAI_PARAM_OVERRIDES) only when the pipeline logs ask for it.
const NOT_ON_STACK = ['embeddingsFilterFieldKey'];

// The buildspec's node -e script whose body contains `marker`.
function buildspecScript(marker) {
  const at = template.indexOf(marker);
  assert.ok(at > 0, marker);
  const start = template.lastIndexOf('node -e "\n', at) + 'node -e "\n'.length;
  const end = template.indexOf('\n', template.indexOf('"\n', at));
  return template.slice(start, template.lastIndexOf('"', end)) + '\n';
}
const SEED = 'const values = {';
const PIN = 'const pins = [';

// Runs a buildspec script in `dir` (holding parameters.json); returns its stdout.
const run = (dir, marker, env) => execFileSync(process.execPath, ['-e', buildspecScript(marker)],
  { cwd: dir, env: { PATH: process.env.PATH, ...env } }).toString();
const readParams = (dir) => Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, 'parameters.json'), 'utf-8'))
  .map((p) => [p.ParameterKey, p.ParameterValue]));

// First build: seed parameters.json from parameters.example.json, then apply
// the per-build step (pins and MSAI_PARAM_OVERRIDES), as the buildspec does.
function firstBuild(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-seed-'));
  fs.copyFileSync(path.join(root, 'parameters.example.json'), path.join(dir, 'parameters.json'));
  run(dir, SEED, env);
  run(dir, PIN, env);
  return dir;
}
function withBuild(env, fn) {
  const dir = firstBuild(env);
  try { return fn(dir, readParams(dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Build environment as CloudFormation would set it, from template defaults
// plus `overrides` (keyed by template parameter). `resolved` stands for the
// values CodeBuild reads from secrets at build start.
function buildEnv(overrides = {}, resolved = {}) {
  const env = {};
  for (const [param, name] of Object.entries(envFromParam)) {
    env[name] = String(overrides[param] ?? params[param].Default ?? '');
  }
  return { ...env, ...resolved };
}

const ARNS = {
  MimirApiKeySecretArn: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-mimir-api-key-AbCdEf',
  SagaApiKeySecretArn: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-key-GhIjKl',
  SagaApiUrlSecretArn: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-url-MnOpQr',
  SecretsKmsKeyArns: 'arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555',
};
// What CodeBuild resolves from the existing secrets.
const RESOLVED = { MSAI_MIMIR_API_KEY: 'resolved-mimir-key-value', MSAI_SAGA_API_KEY: 'resolved-saga-key-value', MSAI_SAGA_API_URL: 'https://resolved-saga-url.example/v1' };

describe('deploy-pipeline.yaml parameters', () => {
  it('has a parameter for every setting the CDK app reads', () => {
    const missing = contextKeys().filter((k) => !NOT_ON_STACK.includes(k)).map(toParamKey).filter((k) => !params[k]);
    assert.deepEqual(missing, []);
  });

  it('leaves EmbeddingsFilterFieldKey off the stack and out of the build', () => {
    assert.ok(!params.EmbeddingsFilterFieldKey);
    assert.doesNotMatch(template, /EmbeddingsFilterFieldKey|EMBEDDINGS_FILTER_FIELD_KEY/);
  });

  it('has a parameter for every parameters.example.json key', () => {
    assert.deepEqual(Object.keys(exampleValues).filter((k) => !params[k]), []);
  });

  it('defaults each parameters.example.json setting to the example value', () => {
    for (const [key, value] of Object.entries(exampleValues)) {
      assert.equal(params[key].Default ?? '', value, key);
    }
  });

  it('passes every non-source parameter to the build as an MSAI_ variable', () => {
    const notPassed = Object.keys(params).filter((p) => !envFromParam[p]
      && !['RepoUrl', 'GitBranch', 'GitHubTokenSecretName'].includes(p));
    assert.deepEqual(notPassed, []);
  });

  it('keeps the API keys out of plain parameters and plain variables', () => {
    for (const key of ['MimirApiKey', 'SagaApiKey']) {
      assert.match(params[key].block, /^    NoEcho: true$/m, key);
      assert.match(template, new RegExp(`Type: SECRETS_MANAGER\\n\\s+Value: !Ref ${key}Secret\\n`), key);
      assert.doesNotMatch(template, new RegExp(`- Name: \\w+\\n\\s+Value: !Ref ${key}\\n`), key);
    }
  });

  it('accepts a blank or complete secret ARN, and blank or comma-separated KMS key ARNs', () => {
    for (const p of ['MimirApiKeySecretArn', 'SagaApiKeySecretArn', 'SagaApiUrlSecretArn']) {
      assert.ok(pattern(p).test(''), p);
      assert.ok(pattern(p).test(ARNS[p]), p);
      assert.ok(!pattern(p).test('existing-mimir-api-key'), p);
      assert.ok(!pattern(p).test('arn:aws:kms:us-east-1:123456789012:key/abc'), p);
    }
    const kms = pattern('SecretsKmsKeyArns');
    assert.ok(kms.test(''));
    assert.ok(kms.test(`${ARNS.SecretsKmsKeyArns},${ARNS.SecretsKmsKeyArns.replace('1111', '9999')}`));
    assert.ok(!kms.test(`${ARNS.SecretsKmsKeyArns}, ${ARNS.SecretsKmsKeyArns}`), 'a space would break !Split');
    assert.ok(!kms.test(ARNS.MimirApiKeySecretArn));
  });
});

describe('deploy-pipeline.yaml existing secrets', () => {
  const rules = blocks(section('Rules'));

  it('refuses a value and an existing secret for the same setting', () => {
    for (const [value, arn] of [['MimirApiKey', 'MimirApiKeySecretArn'], ['SagaApiKey', 'SagaApiKeySecretArn']]) {
      const rule = Object.values(rules).find((r) => r.includes(`!Ref ${value}, ''`) && r.includes(`!Ref ${arn}, ''`));
      assert.ok(rule, `${value}/${arn} rule`);
      assert.match(rule, /- Assert: !Or\n\s+- !Equals \[!Ref \w+, ''\]\n\s+- !Equals \[!Ref \w+, ''\]/);
    }
    assert.match(rules.SagaApiUrlOrSecretArn, /RuleCondition: !Equals \[!Ref SagaApiUrlSecretArn, ''\]/);
    assert.match(rules.SagaApiUrlOrSecretArn, /Assert: !Not \[!Equals \[!Ref SagaApiUrl, ''\]\]/);
    assert.match(rules.SagaApiUrlNotBoth, /RuleCondition: !Not \[!Equals \[!Ref SagaApiUrlSecretArn, ''\]\]/);
    assert.match(rules.SagaApiUrlNotBoth, /Assert: !Equals \[!Ref SagaApiUrl, ''\]/);
  });

  it('creates a key secret only from a pasted value', () => {
    assert.match(template, /^  MimirApiKeySecret:\n    Type: AWS::SecretsManager::Secret\n    Condition: HasMimirApiKey$/m);
    assert.match(template, /^  SagaApiKeySecret:\n    Type: AWS::SecretsManager::Secret\n    Condition: HasSagaApiKey$/m);
    assert.equal((template.match(/Type: AWS::SecretsManager::Secret$/gm) || []).length, 2);
  });

  it('points the build at each existing secret by its ARN', () => {
    for (const [env, arn] of [['MSAI_MIMIR_API_KEY', 'MimirApiKeySecretArn'], ['MSAI_SAGA_API_KEY', 'SagaApiKeySecretArn'], ['MSAI_SAGA_API_URL', 'SagaApiUrlSecretArn']]) {
      assert.match(template, new RegExp(`- Name: ${env}\\n\\s+Type: SECRETS_MANAGER\\n\\s+Value: !Ref ${arn}\\n`), env);
    }
  });

  it('grants the build role exactly the given ARNs and kms:Decrypt through Secrets Manager', () => {
    const policy = template.slice(template.indexOf('PolicyName: ReadApiKeySecrets'), template.indexOf('    Metadata:\n      cdk_nag:'));
    for (const arn of ['MimirApiKeySecretArn', 'SagaApiKeySecretArn', 'SagaApiUrlSecretArn']) {
      assert.match(policy, new RegExp(`!If \\[Has${arn}, !Ref ${arn}, !Ref AWS::NoValue\\]`), arn);
    }
    assert.match(policy, /Action: kms:Decrypt\n\s+Resource: !Split \[',', !Ref SecretsKmsKeyArns\]\n\s+Condition:\n\s+StringEquals:\n\s+kms:ViaService: !Sub secretsmanager\.\$\{AWS::Region\}\.\$\{AWS::URLSuffix\}/);
    assert.match(template, /HasExistingSecretKms: !And\n\s+- !Condition HasExistingSecret\n\s+- !Not \[!Equals \[!Ref SecretsKmsKeyArns, ''\]\]/);
  });
});

describe('deploy-pipeline.yaml buildspec', () => {
  it('first build writes every parameters.example.json setting from its build variable', () => {
    const overrides = {};
    for (const key of Object.keys(exampleValues)) overrides[key] = /SecretArn$|KmsKeyArns$/.test(key) ? '' : `sentinel-${key}`;
    overrides.RoughCutEmbedConcurrency = '7';
    withBuild(buildEnv(overrides), (dir, values) => {
      for (const key of Object.keys(exampleValues)) assert.equal(values[key], overrides[key], key);
    });
  });

  it('first build with the template defaults writes the parameters.example.json values', () => {
    withBuild(buildEnv({ MimirApiKey: 'k', SagaApiKey: 'k', SagaApiUrl: 'https://saga.example/v1' }), (dir, values) => {
      for (const [key, value] of Object.entries(exampleValues)) {
        if (['MimirApiKey', 'SagaApiKey', 'SagaApiUrl'].includes(key)) continue;
        assert.equal(values[key], value, key);
      }
    });
  });

  it('with existing secrets, writes their ARNs and no copy of their values', () => {
    withBuild(buildEnv(ARNS, RESOLVED), (dir, values) => {
      for (const [key, arn] of Object.entries(ARNS)) assert.equal(values[key], arn, key);
      for (const key of ['MimirApiKey', 'SagaApiKey', 'SagaApiUrl']) assert.equal(values[key], '', key);
      const file = fs.readFileSync(path.join(dir, 'parameters.json'), 'utf-8');
      for (const v of Object.values(RESOLVED)) assert.ok(!file.includes(v), 'a resolved secret value reached parameters.json');
    });
  });

  it('a later build pins the existing secret ARNs and clears the copies a stored config holds', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-pin-'));
    try {
      // Config saved in SSM by an earlier build that still had pasted values.
      const saved = example.map((p) => ({ ...p, ParameterValue: { MimirApiKey: 'old-key', SagaApiKey: 'old-key', SagaApiUrl: 'https://old.example/v1' }[p.ParameterKey] ?? p.ParameterValue }));
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(saved));
      const out = run(dir, PIN, { ...buildEnv(ARNS, RESOLVED), MSAI_PARAM_OVERRIDES: '{"SummaryFieldName":"ai_summary"}' });
      const values = readParams(dir);
      for (const [key, arn] of Object.entries(ARNS)) assert.equal(values[key], arn, key);
      for (const key of ['MimirApiKey', 'SagaApiKey', 'SagaApiUrl']) assert.equal(values[key], '', key);
      assert.equal(values.SummaryFieldName, 'ai_summary', 'MSAI_PARAM_OVERRIDES still applies');
      for (const v of ['old-key', ...Object.values(RESOLVED)]) assert.ok(!out.includes(v), 'a secret value was logged');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a later build without existing secrets changes nothing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-pin-'));
    try {
      fs.copyFileSync(path.join(root, 'parameters.example.json'), path.join(dir, 'parameters.json'));
      const before = fs.readFileSync(path.join(dir, 'parameters.json'), 'utf-8');
      const out = run(dir, PIN, { ...buildEnv(), MSAI_PARAM_OVERRIDES: '{}' });
      assert.match(out, /No overrides to apply/);
      assert.equal(fs.readFileSync(path.join(dir, 'parameters.json'), 'utf-8'), before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('seeds the cost allocation settings, and a blank tag list is one the app accepts', () => {
    // parameters.example.json gets CostAllocationTags, WorkflowTagKey and
    // EnableBedrockInferenceProfiles with the cost allocation change
    // (lib/cost-allocation.ts); add them where it has not, so the seeding is
    // tested either way.
    const COST = { CostAllocationTags: '', WorkflowTagKey: 'MimirSagaWorkflow', EnableBedrockInferenceProfiles: 'true' };
    const seed = (env, entries) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-cost-'));
      try {
        fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(entries));
        run(dir, SEED, env);
        run(dir, PIN, env);
        return readParams(dir);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };
    const withCost = [...example, ...Object.entries(COST).filter(([k]) => !(k in exampleValues))
      .map(([k, v]) => ({ ParameterKey: k, ParameterValue: v }))];
    const keys = { MimirApiKey: 'k', SagaApiKey: 'k', SagaApiUrl: 'https://saga.example/v1' };

    assert.equal(params.CostAllocationTags.Type, 'String');
    assert.equal(params.WorkflowTagKey.Type, 'String');
    assert.equal(params.CostAllocationTags.AllowedPattern, undefined, 'validation is the app\'s');
    assert.equal(params.WorkflowTagKey.AllowedPattern, undefined, 'validation is the app\'s');
    assert.equal(envFromParam.CostAllocationTags, 'MSAI_COST_ALLOCATION_TAGS');
    assert.equal(envFromParam.WorkflowTagKey, 'MSAI_WORKFLOW_TAG_KEY');
    assert.equal(params.EnableBedrockInferenceProfiles.Type, 'String');
    assert.equal(params.EnableBedrockInferenceProfiles.Default, 'true');
    assert.match(params.EnableBedrockInferenceProfiles.block, /^    AllowedValues: \['true', 'false'\]$/m);
    assert.equal(envFromParam.EnableBedrockInferenceProfiles, 'MSAI_ENABLE_BEDROCK_INFERENCE_PROFILES');

    const defaults = seed(buildEnv(keys), withCost);
    assert.equal(defaults.CostAllocationTags, '');
    assert.equal(defaults.WorkflowTagKey, 'MimirSagaWorkflow');
    assert.equal(defaults.EnableBedrockInferenceProfiles, 'true');

    const set = seed(buildEnv({ ...keys, CostAllocationTags: 'CostCenter=1234,Team=news', WorkflowTagKey: 'none', EnableBedrockInferenceProfiles: 'false' }), withCost);
    assert.equal(set.CostAllocationTags, 'CostCenter=1234,Team=news');
    assert.equal(set.WorkflowTagKey, 'none');
    assert.equal(set.EnableBedrockInferenceProfiles, 'false');

    const json = '{"CostCenter":"1234"}';
    const overridden = seed({ ...buildEnv({ ...keys, CostAllocationTags: 'CostCenter=1' }), MSAI_PARAM_OVERRIDES: JSON.stringify({ CostAllocationTags: json }) }, withCost);
    assert.equal(overridden.CostAllocationTags, json, 'MSAI_PARAM_OVERRIDES still wins');

    // Without the keys in the config (an app without cost allocation), the
    // seeding adds none, so the settings are not passed to it.
    const without = seed(buildEnv({ ...keys, CostAllocationTags: 'CostCenter=1234' }), example.filter((p) => !(p.ParameterKey in COST)));
    for (const k of Object.keys(COST)) assert.ok(!(k in without), k);

    const lib = path.join(root, 'lib', 'cost-allocation.ts');
    if (fs.existsSync(lib)) {
      require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
      const { parseCostAllocationTags, resolveWorkflowTagKey, costAllocationSettings } = require(lib);
      assert.deepEqual(parseCostAllocationTags(defaults.CostAllocationTags), {});
      assert.equal(resolveWorkflowTagKey(defaults.WorkflowTagKey), 'MimirSagaWorkflow');
      assert.deepEqual(parseCostAllocationTags(set.CostAllocationTags), { CostCenter: '1234', Team: 'news' });
      assert.equal(resolveWorkflowTagKey(set.WorkflowTagKey), '');
      const profiles = (v) => costAllocationSettings({ node: { tryGetContext: (k) => (k === 'enableBedrockInferenceProfiles' ? v : undefined) } }).inferenceProfiles;
      assert.equal(profiles(defaults.EnableBedrockInferenceProfiles), true);
      assert.equal(profiles(set.EnableBedrockInferenceProfiles), false);
    }
  });

  it('EnableSagaFeeds=false makes deploy.sh skip SagaFeedsStack', () => {
    const deploySh = fs.readFileSync(path.join(root, 'deploy.sh'), 'utf-8');
    const expr = deploySh.match(/^ENABLE_SAGA_FEEDS=\$\(node -p "(.*)" 2>\/dev\/null/m)[1];
    withBuild(buildEnv({ EnableSagaFeeds: 'false' }), (dir) => {
      // The buildspec's cdk.json step sets only productName / visibilityGroupMap.
      fs.writeFileSync(path.join(dir, 'cdk.json'), JSON.stringify({ context: { productName: 'Mimir Saga AI' } }));
      assert.equal(execFileSync(process.execPath, ['-p', expr], { cwd: dir }).toString().trim(), 'false');
      assert.match(deploySh, /if \[ "\$ENABLE_SAGA_FEEDS" = "false" \]/);
    });
  });
});

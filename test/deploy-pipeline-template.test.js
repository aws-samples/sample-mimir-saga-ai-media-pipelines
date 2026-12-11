// Run with: node --test test/deploy-pipeline-template.test.js
//
// scripts/deploy-pipeline.yaml (the one-click pipeline) must expose every
// deploy setting the CDK app reads, with the app's default, and must hand each
// one to the build: a CodeBuild environment variable that the buildspec's
// first-build seeding writes into parameters.json. Values kept in existing
// secrets (*SecretArn) must reach the build only as secret references and
// never be written to parameters.json. There is no YAML parser in the root
// dependencies, so the template is read with patterns that rely on its
// two-space layout. The buildspec's steps after the clone are repo scripts
// (scripts/pipeline/), run here from a test dir as the build runs them from
// the clone; shell steps run in bash with aws and curl as shell functions.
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

// The repo scripts the buildspec runs after the clone.
const PIPELINE = path.join(root, 'scripts', 'pipeline');
const SEED = 'seed-params.js';
const PIN = 'apply-params.js';
const SSM_CONFIG = 'ssm-config.js';
// Puts scripts/pipeline/ into `dir`, as the clone has it.
const withPipelineScripts = (dir) => fs.cpSync(PIPELINE, path.join(dir, 'scripts', 'pipeline'), { recursive: true });

// aws and curl as shell functions, so no real AWS CLI or network call can run
// whatever PATH holds. Every aws call is logged to $PROJECT_DIR/aws-calls.log.
// For a name ending in -2 the files below take a -2 suffix (saved-2.json):
// get-parameter answers with saved.json, or the error in saved.err, or
// ParameterNotFound; put-parameter fails with the error in put.err, or keeps
// the file it is given as got.json.
const AWS_STUB = [
  'aws() { echo "$*" >> "$PROJECT_DIR/aws-calls.log"; local a n= f= prev= s='
  + '; for a in "$@"; do [ "$prev" = --name ] && n=$a; case "$a" in file://*) f=${a#file://};; esac; prev=$a; done',
  '  case "$n" in *-2) s=-2;; esac',
  '  case "$1 $2" in',
  '  "ssm get-parameter")',
  '    if [ -f "$PROJECT_DIR/saved$s.err" ]; then cat "$PROJECT_DIR/saved$s.err" >&2; return 254; fi',
  '    if [ -f "$PROJECT_DIR/saved$s.json" ]; then cat "$PROJECT_DIR/saved$s.json"; return; fi',
  '    echo "An error occurred (ParameterNotFound) when calling the GetParameter operation: Parameter $n not found." >&2; return 254;;',
  '  "ssm put-parameter")',
  '    if [ -f "$PROJECT_DIR/put$s.err" ]; then cat "$PROJECT_DIR/put$s.err" >&2; return 254; fi',
  '    cat "$f" > "$PROJECT_DIR/got$s.json";;',
  '  *) return 1;; esac; }',
  'curl() { return 1; }',
].join('\n');

// Runs a pipeline script in `dir` (holding parameters.json); returns its
// stdout. The build runs in the repo clone, so parameters.example.json is
// there; copy the repo's unless the test wrote its own. TMPDIR is `dir`, so
// the first-build marker of config-diff.js stays in the test's own dir.
const run = (dir, script, env) => {
  const ex = path.join(dir, 'parameters.example.json');
  if (!fs.existsSync(ex)) fs.copyFileSync(path.join(root, 'parameters.example.json'), ex);
  return execFileSync(process.execPath, [path.join(PIPELINE, script)],
    { cwd: dir, env: { PATH: process.env.PATH, TMPDIR: dir, ...env } }).toString();
};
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

  it('accepts blank or comma-separated S3 bucket ARNs (with IAM wildcards) as SourceMediaBucketArns', () => {
    const media = pattern('SourceMediaBucketArns');
    for (const ok of ['', 'arn:aws:s3:::example-upload-*', 'arn:aws:s3:::example-upload-*,arn:aws:s3:::media.archive-?', 'arn:aws-us-gov:s3:::media']) {
      assert.ok(media.test(ok), ok);
    }
    for (const bad of ['example-upload-*', 'arn:aws:s3:::example-upload-*/*', 'arn:aws:s3:::a, arn:aws:s3:::b', 'arn:aws:s3:::Upper', ARNS.SecretsKmsKeyArns]) {
      assert.ok(!media.test(bad), bad);
    }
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

  // A NoEcho key kept with UsePreviousValue reads as '' in Rules, so the
  // not-both Rules let it through on an update; the conditions must let the
  // ARN win instead (live change set pr92-rules-check, F5).
  it('lets the ARN win over a kept pasted key', () => {
    for (const [value, arn] of [['MimirApiKey', 'MimirApiKeySecretArn'], ['SagaApiKey', 'SagaApiKeySecretArn']]) {
      assert.match(template, new RegExp(`^  Has${value}: !And \\[!Not \\[!Equals \\[!Ref ${value}, ''\\]\\], !Equals \\[!Ref ${arn}, ''\\]\\]$`, 'm'), `Has${value}`);
      // Seed copy only on Has<value>, build variable: seed copy first, else the ARN.
      assert.match(template, new RegExp(`- !If\\n\\s+- Has${value}\\n\\s+- Name: (MSAI_\\w+)\\n\\s+Type: SECRETS_MANAGER\\n\\s+Value: !Ref ${value}Secret\\n\\s+- !If\\n\\s+- Has${arn}\\n\\s+- Name: \\1\\n\\s+Type: SECRETS_MANAGER\\n\\s+Value: !Ref ${arn}\\n\\s+- !Ref AWS::NoValue\\n`), `${value} build variable`);
      assert.match(template, new RegExp(`!If \\[Has${value}, !Ref ${value}Secret, !Ref AWS::NoValue\\]`), `${value} policy`);
      // Nothing else references the seed copy outside its condition.
      const refs = template.match(new RegExp(`!Ref ${value}Secret\\b`, 'g')) || [];
      assert.equal(refs.length, 3, `${value}Secret refs: env var, policy, output`);
    }
    assert.match(template, /^  MimirApiKeySecretArn:\n    Condition: HasMimirApiKey\n/m);
    assert.match(template, /^  SagaApiKeySecretArn:\n    Condition: HasSagaApiKey\n/m);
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

  it('never keeps a value next to its ARN, whatever set the ARN (SSM edit or override)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-pin-'));
    try {
      // The ARNs reached the saved config by an SSM edit, not the stack, and
      // an override pastes a key next to one of them.
      const saved = example.map((p) => ({ ...p, ParameterValue: { ...ARNS, MimirApiKey: 'old-key', SagaApiUrl: 'https://old.example/v1' }[p.ParameterKey] ?? p.ParameterValue }));
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(saved));
      const out = run(dir, PIN, { ...buildEnv(), MSAI_PARAM_OVERRIDES: '{"SagaApiKey":"override-key"}' });
      const values = readParams(dir);
      for (const key of ['MimirApiKeySecretArn', 'SagaApiKeySecretArn', 'SagaApiUrlSecretArn']) assert.equal(values[key], ARNS[key], key);
      for (const key of ['MimirApiKey', 'SagaApiKey', 'SagaApiUrl']) assert.equal(values[key], '', key);
      assert.match(out, /Clearing MimirApiKey \(read from MimirApiKeySecretArn\)/);
      for (const v of ['old-key', 'override-key']) assert.ok(!out.includes(v), 'a secret value was logged');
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

  it('the shared table (scripts/pipeline/stack-params.js) has every example key and names each parameter\'s build variable', () => {
    const { STACK_PARAMS: table } = require(path.join(PIPELINE, 'stack-params.js'));
    assert.deepEqual(Object.keys(table).sort(), Object.keys(exampleValues).sort());
    for (const [key, [envName]] of Object.entries(table)) assert.equal(envName, envFromParam[key], key);
  });

  // A later build on a config saved by an older release: keys only, as SSM
  // holds it, without the keys `drop` names (or with the values `set` gives).
  const laterBuild = (env, { drop = [], set = {} } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-later-'));
    try {
      const saved = example.filter((p) => !drop.includes(p.ParameterKey))
        .map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue: set[ParameterKey] ?? ParameterValue }));
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(saved));
      const out = run(dir, PIN, { MSAI_PARAM_OVERRIDES: '{}', ...env });
      return { out, values: readParams(dir) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const BUCKETS = 'arn:aws:s3:::example-upload-*,arn:aws:s3:::example-proxy-*';
  const LITE = 'us.amazon.nova-2-lite-v1:0';
  const HAIKU = 'us.anthropic.claude-haiku-5-5';

  it('a later build adds a key the saved config lacks from its stack parameter (v1.3.3 config, v1.4.0 stack)', () => {
    const drop = ['SourceMediaBucketArns', 'VideoModelId', 'AgentModelId'];
    const { out, values } = laterBuild(buildEnv({ SourceMediaBucketArns: BUCKETS, VideoModelId: LITE, AgentModelId: HAIKU }), { drop });
    assert.equal(values.SourceMediaBucketArns, BUCKETS);
    assert.equal(values.VideoModelId, LITE);
    assert.equal(values.AgentModelId, HAIKU);
    for (const key of drop) assert.match(out, new RegExp(`^Adding parameter \\(stack, new key\\): ${key}$`, 'm'));
    // The "Adding parameter" lines name the key only; the config diff shows
    // the (non-secret) value.
    assert.match(out, /^Config diff \(restored from SSM -> this build\): 3 added, 0 changed, 0 removed$/m);
    assert.ok(out.split('\n').includes(`  added   SourceMediaBucketArns = ${BUCKETS} [stack, new key]`), out);
    // Every other key is as saved.
    for (const [key, value] of Object.entries(exampleValues)) if (!drop.includes(key)) assert.equal(values[key], value, key);
  });

  it('a later build adds a missing key at the stack default, and none whose stack variable is blank', () => {
    const { values, out } = laterBuild(buildEnv(), { drop: ['SourceMediaBucketArns', 'VideoModelId'] });
    assert.equal(values.VideoModelId, params.VideoModelId.Default);
    assert.ok(!('SourceMediaBucketArns' in values), 'blank on the stack: left to the app default');
    assert.doesNotMatch(out, /SourceMediaBucketArns/);
  });

  it('a later build never changes a key the saved config has', () => {
    const set = { SourceMediaBucketArns: 'arn:aws:s3:::operator-fix-*', VideoModelId: LITE, AgentModelId: '', SummaryFieldName: 'operator_summary' };
    const { values, out } = laterBuild(buildEnv({ SourceMediaBucketArns: BUCKETS, VideoModelId: params.VideoModelId.Default, AgentModelId: HAIKU, SummaryFieldName: 'stack_summary' }), { set });
    for (const [key, value] of Object.entries(set)) assert.equal(values[key], value, key);
    assert.match(out, /No overrides to apply/);
  });

  it('MSAI_PARAM_OVERRIDES still wins over a key added from the stack', () => {
    const { values } = laterBuild({ ...buildEnv({ SourceMediaBucketArns: BUCKETS }), MSAI_PARAM_OVERRIDES: JSON.stringify({ SourceMediaBucketArns: 'arn:aws:s3:::override-*' }) },
      { drop: ['SourceMediaBucketArns'] });
    assert.equal(values.SourceMediaBucketArns, 'arn:aws:s3:::override-*');
  });

  it('a later build adds no key the app does not know (not in parameters.example.json)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-later-'));
    try {
      const older = example.filter((p) => p.ParameterKey !== 'AgentModelId');
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(older));
      fs.writeFileSync(path.join(dir, 'parameters.example.json'), JSON.stringify(older));
      run(dir, PIN, { ...buildEnv({ AgentModelId: HAIKU }), MSAI_PARAM_OVERRIDES: '{}' });
      assert.ok(!('AgentModelId' in readParams(dir)));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a later build adds missing key and URL values without logging them, and none next to an existing secret', () => {
    const pasted = { MSAI_MIMIR_API_KEY: 'pasted-mimir-key-value', MSAI_SAGA_API_KEY: 'pasted-saga-key-value', MSAI_SAGA_API_URL: 'https://pasted-saga-url.example/v1' };
    const drop = ['MimirApiKey', 'SagaApiKey', 'SagaApiUrl'];
    const added = laterBuild({ ...buildEnv(), ...pasted }, { drop });
    assert.equal(added.values.MimirApiKey, pasted.MSAI_MIMIR_API_KEY);
    assert.equal(added.values.SagaApiKey, pasted.MSAI_SAGA_API_KEY);
    assert.equal(added.values.SagaApiUrl, pasted.MSAI_SAGA_API_URL);
    for (const v of Object.values(pasted)) assert.ok(!added.out.includes(v), 'a secret value was logged');

    // The saved config reads them from existing secrets: no copy is added.
    const kept = laterBuild({ ...buildEnv(), ...pasted }, { drop, set: ARNS });
    for (const key of drop) assert.ok(!(key in kept.values), key);
    // The stack names the existing secrets: the build resolves their values, none is copied.
    const pinned = laterBuild(buildEnv(ARNS, RESOLVED), { drop: [...drop, 'MimirApiKeySecretArn'] });
    for (const key of drop) assert.ok(!(key in pinned.values), key);
    assert.equal(pinned.values.MimirApiKeySecretArn, ARNS.MimirApiKeySecretArn);
    for (const v of Object.values(RESOLVED)) assert.ok(!pinned.out.includes(v), 'a secret value was logged');
  });

  // Field IDs are made up; real ones are unique per Mimir tenant.
  it('the Mimir field IDs (blank) and content type values (raw, 02_social_post) are labelled, grouped, passed to the build, seeded and added to an older config', () => {
    const FIELDS = {
      MimirContentTypeFieldId: ['', 'MSAI_MIMIR_CONTENT_TYPE_FIELD_ID', '11111111-aaaa-4bbb-8ccc-000000000001'],
      MimirClipTypeFieldId: ['', 'MSAI_MIMIR_CLIP_TYPE_FIELD_ID', '22222222-aaaa-4bbb-8ccc-000000000002'],
      MimirRawContentTypeValue: ['raw', 'MSAI_MIMIR_RAW_CONTENT_TYPE_VALUE', 'Camera_Original'],
      MimirSocialPostContentTypeValue: ['02_social_post', 'MSAI_MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE', 'social'],
    };
    assert.match(section('Metadata'), new RegExp(`^          - SummaryFieldName\\n${Object.keys(FIELDS).map((k) => `          - ${k}\\n`).join('')}`, 'm'));
    const set = {};
    for (const [key, [dflt, env, value]] of Object.entries(FIELDS)) {
      assert.equal(params[key].Type, 'String', key);
      assert.equal(params[key].Default ?? '', dflt, key);
      assert.equal(exampleValues[key], dflt, key);
      assert.match(section('Metadata'), new RegExp(`^      ${key}:\\n        default: "`, 'm'), key);
      assert.equal(envFromParam[key], env, key);
      set[key] = value;
    }
    withBuild(buildEnv(set), (dir, values) => { for (const key of Object.keys(FIELDS)) assert.equal(values[key], set[key], key); });
    withBuild(buildEnv(), (dir, values) => { for (const [key, [dflt]] of Object.entries(FIELDS)) assert.equal(values[key], dflt, key); });
    // A config saved by an older release lacks all four: the stack values are
    // added, blank field IDs are not (the app reads a missing key as blank).
    const drop = Object.keys(FIELDS);
    const older = laterBuild(buildEnv(), { drop });
    assert.ok(!('MimirContentTypeFieldId' in older.values) && !('MimirClipTypeFieldId' in older.values));
    assert.equal(older.values.MimirRawContentTypeValue, 'raw');
    assert.equal(older.values.MimirSocialPostContentTypeValue, '02_social_post');
    const fromStack = laterBuild(buildEnv(set), { drop });
    for (const key of drop) assert.equal(fromStack.values[key], set[key], key);
    // MSAI_PARAM_OVERRIDES sets the IDs on a config that holds them blank.
    const overridden = laterBuild({ ...buildEnv(), MSAI_PARAM_OVERRIDES: JSON.stringify({ MimirContentTypeFieldId: set.MimirContentTypeFieldId, MimirClipTypeFieldId: set.MimirClipTypeFieldId }) });
    assert.equal(overridden.values.MimirContentTypeFieldId, set.MimirContentTypeFieldId);
    assert.equal(overridden.values.MimirClipTypeFieldId, set.MimirClipTypeFieldId);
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
        // First build: parameters.json is a copy of the app's example.
        fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(entries));
        fs.writeFileSync(path.join(dir, 'parameters.example.json'), JSON.stringify(entries));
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

describe('deploy-pipeline.yaml ManageAccountSettings', () => {
  it('is a true/false stack parameter in a group, passed to the build and seeded', () => {
    assert.equal(params.ManageAccountSettings.Type, 'String');
    assert.equal(params.ManageAccountSettings.Default, 'true');
    assert.match(params.ManageAccountSettings.block, /^    AllowedValues: \['true', 'false'\]$/m);
    assert.match(section('Metadata'), /^          - ManageAccountSettings$/m);
    assert.equal(envFromParam.ManageAccountSettings, 'MSAI_MANAGE_ACCOUNT_SETTINGS');
    withBuild(buildEnv({ ManageAccountSettings: 'false' }), (dir, values) => assert.equal(values.ManageAccountSettings, 'false'));
    withBuild(buildEnv(), (dir, values) => assert.equal(values.ManageAccountSettings, 'true'));
  });

  it('VideoModelId is a dropdown of Nova Pro (default) and Nova 2 Lite, labelled, grouped, passed to the build and seeded', () => {
    const PRO = 'us.amazon.nova-pro-v1:0';
    const LITE = 'us.amazon.nova-2-lite-v1:0';
    assert.equal(params.VideoModelId.Type, 'String');
    assert.equal(params.VideoModelId.Default, PRO);
    assert.equal(exampleValues.VideoModelId, PRO);
    assert.match(params.VideoModelId.block, new RegExp(`^    AllowedValues: \\['${PRO}', '${LITE}'\\]$`, 'm'));
    assert.match(section('Metadata'), /^          - VideoModelId$/m);
    assert.match(section('Metadata'), /^      VideoModelId:\n        default: "Video Model \(Summarize, Chapterize, Reframe Custom\)"$/m);
    assert.equal(envFromParam.VideoModelId, 'MSAI_VIDEO_MODEL_ID');
    withBuild(buildEnv({ VideoModelId: LITE }), (dir, values) => assert.equal(values.VideoModelId, LITE));
    withBuild(buildEnv(), (dir, values) => assert.equal(values.VideoModelId, PRO));
  });

  it('AgentModelId is a dropdown of the five agent models (Sonnet 4.6 default), labelled, grouped, passed to the build and seeded', () => {
    const SONNET46 = 'us.anthropic.claude-sonnet-4-6';
    const ERGO = 'us.amazon.ergo-1.0';
    assert.equal(params.AgentModelId.Type, 'String');
    assert.equal(params.AgentModelId.Default, SONNET46);
    assert.equal(exampleValues.AgentModelId, SONNET46);
    assert.deepEqual([...params.AgentModelId.block.matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1]),
      [SONNET46, 'us.anthropic.claude-sonnet-5-5', 'us.anthropic.claude-haiku-5-5', ERGO, 'us.anthropic.claude-opus-5-5']);
    assert.match(section('Metadata'), /^          - VideoModelId\n          - AgentModelId$/m);
    assert.match(section('Metadata'), /^      AgentModelId:\n        default: "Rough Cut Agent Model"$/m);
    assert.equal(envFromParam.AgentModelId, 'MSAI_AGENT_MODEL_ID');
    withBuild(buildEnv({ AgentModelId: ERGO }), (dir, values) => assert.equal(values.AgentModelId, ERGO));
    withBuild(buildEnv(), (dir, values) => assert.equal(values.AgentModelId, SONNET46));
  });

  it('HeadlineModelId is a dropdown of the four headline models (Nova Pro default), labelled, grouped, passed to the build and seeded', () => {
    const PRO = 'us.amazon.nova-pro-v1:0';
    const SOL = 'us.openai.gpt-6.2-sol';
    assert.equal(params.HeadlineModelId.Type, 'String');
    assert.equal(params.HeadlineModelId.Default, PRO);
    assert.equal(exampleValues.HeadlineModelId, PRO);
    assert.deepEqual([...params.HeadlineModelId.block.matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1]),
      [PRO, 'us.amazon.nova-2-lite-v1:0', SOL, 'us.anthropic.claude-haiku-5-5']);
    assert.match(section('Metadata'), /^          - AgentModelId\n          - HeadlineModelId$/m);
    assert.match(section('Metadata'), /^      HeadlineModelId:\n        default: "Headline Model \(Reframe \+ Graphics\)"$/m);
    assert.equal(envFromParam.HeadlineModelId, 'MSAI_HEADLINE_MODEL_ID');
    withBuild(buildEnv({ HeadlineModelId: SOL }), (dir, values) => assert.equal(values.HeadlineModelId, SOL));
    withBuild(buildEnv(), (dir, values) => assert.equal(values.HeadlineModelId, PRO));
  });

  it('ManageAccountSettings=false makes deploy.sh leave the MediaConvert queue alone', () => {
    const deploySh = fs.readFileSync(path.join(root, 'deploy.sh'), 'utf-8');
    const expr = deploySh.match(/^MANAGE_ACCOUNT_SETTINGS=\$\(node -p "(.*)" 2>\/dev\/null/m)[1];
    for (const [value, cdkContext, want] of [['false', {}, 'false'], ['true', {}, 'true'], ['true', { manageAccountSettings: 'false' }, 'false']]) {
      withBuild(buildEnv({ ManageAccountSettings: value }), (dir) => {
        fs.writeFileSync(path.join(dir, 'cdk.json'), JSON.stringify({ context: { productName: 'Mimir Saga AI', ...cdkContext } }));
        assert.equal(execFileSync(process.execPath, ['-p', expr], { cwd: dir }).toString().trim(), want);
      });
    }
    const gate = deploySh.indexOf('if [ "$MANAGE_ACCOUNT_SETTINGS" = "false" ]; then');
    assert.ok(gate > 0);
    assert.ok(deploySh.indexOf('aws mediaconvert update-queue') > gate, 'the queue update sits behind the gate');
    assert.equal((deploySh.match(/aws mediaconvert/g) || []).length, 3, 'no MediaConvert call outside the gate');
  });
});

// SSM config save. A Standard parameter holds 4096 characters: the saved
// config keeps keys and values only, compact, split across <name> and
// <name>-2 (scripts/pipeline/ssm-config.js), and a failed save fails the build.
describe('deploy-pipeline.yaml SSM config save', () => {
  const { PART_BUDGET, split } = require(path.join(PIPELINE, SSM_CONFIG));
  const compact = (entries, args = []) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-ssm-'));
    try {
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(entries, null, 2));
      return execFileSync(process.execPath, [path.join(PIPELINE, SSM_CONFIG), ...args], { cwd: dir }).toString();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  // A full config: every example key, with long ARNs, tags and keys. A saved config never holds a key or URL value next to
  // its existing secret ARN (apply-params.js clears it on every build, tested
  // below), and each ARN is longer than its value, so the worst case is the
  // three ARNs with the three values blank.
  const full = () => {
    const long = {
      MimirApiKey: '', SagaApiKey: '', SagaApiUrl: '',
      MimirApiKeySecretArn: `arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:${'m'.repeat(60)}-AbCdEf`,
      SagaApiKeySecretArn: `arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:${'s'.repeat(60)}-GhIjKl`,
      SagaApiUrlSecretArn: `arn:aws:secretsmanager:ap-southeast-2:123456789012:secret:${'u'.repeat(60)}-MnOpQr`,
      SecretsKmsKeyArns: Array(3).fill('arn:aws:kms:ap-southeast-2:123456789012:key/11111111-2222-3333-4444-555555555555').join(','),
      AlarmTopicArn: `arn:aws:sns:ap-southeast-2:123456789012:${'t'.repeat(80)}`,
      CostAllocationTags: Array(8).fill(0).map((_, i) => `CostCenterTag${i}=value-${'v'.repeat(20)}`).join(','),
      MimirAllowedIssuer: 'https://cognito-idp.ap-southeast-2.amazonaws.com/ap-southeast-2_AbCdEfGhI',
      MimirAllowedAudience: Array(3).fill('1a2b3c4d5e6f7g8h9i0j1k2l3m').join(','),
      MimirAllowedTenant: '11111111-2222-3333-4444-555555555555',
      EmbeddingsFilterValues: Array(5).fill('some-category-value').join(','),
      // Wildcards keep it short: one ARN per bucket would not fit in SSM.
      SourceMediaBucketArns: 'arn:aws:s3:::example-upload-*,arn:aws:s3:::media-archive-*-us-east-1',
    };
    return example.map((p) => ({ ...p, ParameterValue: long[p.ParameterKey] ?? (p.ParameterValue || 'x'.repeat(30)) }));
  };
  // Room for settings not added yet: each a long key name and a value the
  // length of an inference profile ARN.
  const FUTURE_KEYS = 8;
  const withFuture = (entries) => entries.concat(Array.from({ length: FUTURE_KEYS }, (_, i) => (
    { ParameterKey: `FutureSettingNumber${i}ModelIdentifier`, ParameterValue: 'x'.repeat(110), Description: 'd'.repeat(300) })));
  const keysAndValues = (entries) => entries.map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue }));
  const part = (entries, n) => compact(entries, [String(n)]);

  it('with no argument prints the whole config, keys and values only, compact (the v1.4.0 buildspec saves this)', () => {
    const entries = full();
    const saved = compact(entries);
    assert.deepEqual(JSON.parse(saved), keysAndValues(entries));
    assert.doesNotMatch(saved, /Description|\n/);
    assert.ok(JSON.stringify(example, null, 2).length > 4096, 'the example with Descriptions would not fit');
  });

  // Keys added to parameters.example.json after v1.4.0.
  const AFTER_V140 = ['HeadlineModelId'];

  it('a v1.4.0 worst-case config is all in part 1, as v1.4.0 saved it, and part 2 is empty', () => {
    const entries = full().filter((p) => !AFTER_V140.includes(p.ParameterKey));
    assert.equal(part(entries, 1), compact(entries));
    assert.equal(part(entries, 2), '[]');
    // 3663 characters in v1.4.0.
    assert.ok(compact(entries).length <= PART_BUDGET, `full config is ${compact(entries).length} characters`);
  });

  it('the current worst-case config splits across both parts, each within the budget', () => {
    const entries = full();
    const [one, two] = [part(entries, 1), part(entries, 2)];
    assert.ok(compact(entries).length > PART_BUDGET, 'the current worst case no longer fits one part');
    for (const s of [one, two]) assert.ok(s.length <= PART_BUDGET, `${s.length} characters`);
    assert.deepEqual(JSON.parse(one).concat(JSON.parse(two)), keysAndValues(entries));
    assert.ok(JSON.parse(two).length >= 1);
  });

  it(`splits a worst-case config with ${FUTURE_KEYS} more settings deterministically, each part 10% under 4096 characters`, () => {
    const entries = withFuture(full());
    const [one, two] = [part(entries, 1), part(entries, 2)];
    assert.ok(JSON.stringify(keysAndValues(entries)).length > 4096, 'the test config needs both parts');
    for (const [n, s] of [[1, one], [2, two]]) {
      assert.ok(s.length <= PART_BUDGET, `part ${n} is ${s.length} characters; the budget is ${PART_BUDGET}`);
      assert.doesNotMatch(s, /Description|\n/);
    }
    // Part 1 is a prefix in file order, so the restore (part 1, then the keys
    // of part 2 it lacks) gives back the config in its order.
    assert.deepEqual(JSON.parse(one).concat(JSON.parse(two)), keysAndValues(entries));
    assert.ok(JSON.parse(two).length >= 1);
    assert.equal(part(entries, 1), one, 'same config, same split');
    assert.equal(part(entries, 2), two, 'same config, same split');
    assert.deepEqual(split(keysAndValues(entries)).map((p) => JSON.stringify(p)), [one, two]);
  });

  it('exits 1 and prints nothing when a part is over 4096 characters, so no put-parameter runs', () => {
    const entries = withFuture(full()).concat(Array.from({ length: 40 }, (_, i) => ({ ParameterKey: `Extra${i}`, ParameterValue: 'y'.repeat(100) })));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-ssm-'));
    try {
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(entries));
      for (const args of [['2'], []]) {
        const r = require('node:child_process').spawnSync(process.execPath, [path.join(PIPELINE, SSM_CONFIG), ...args], { cwd: dir });
        assert.equal(r.status, 1);
        assert.equal(r.stdout.toString(), '');
        assert.match(r.stderr.toString(), /is \d+ characters; an SSM parameter holds 4096/);
      }
      const r = require('node:child_process').spawnSync(process.execPath, [path.join(PIPELINE, SSM_CONFIG), '3'], { cwd: dir });
      assert.equal(r.status, 1);
      assert.match(r.stderr.toString(), /unknown part 3/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a config saved before, with Descriptions, restores and saves without them', () => {
    const saved = compact(example);
    assert.doesNotMatch(saved, /Description/);
    assert.deepEqual(Object.fromEntries(JSON.parse(saved).map((p) => [p.ParameterKey, p.ParameterValue])), exampleValues);
  });

  // Both put-parameter steps, run as the buildspec runs them with aws as a
  // shell function (AWS_STUB).
  const saveBlocks = [...template.matchAll(/^( +)if ! node scripts\/pipeline\/ssm-config\.js [\s\S]*?^\1fi$/gm)].map((m) => m[0]);
  // failPut: '' fails the put of <name>, '-2' the put of <name>-2.
  const runSave = (block, { entries = example, failPut } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-save-'));
    try {
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(entries, null, 2));
      withPipelineScripts(dir);
      if (failPut !== undefined) fs.writeFileSync(path.join(dir, `put${failPut}.err`), 'An error occurred (ThrottlingException) when calling the PutParameter operation: Rate exceeded');
      // The buildspec writes the compact config to /tmp; keep the test's own copy in dir.
      const script = `${AWS_STUB}\n${block.replaceAll('/tmp/', '"$PROJECT_DIR"/')}\necho SAVED-OK`;
      const r = require('node:child_process').spawnSync('bash', ['-c', script], {
        cwd: dir, env: { PATH: process.env.PATH, PROJECT_DIR: dir, SSM_CONFIG_PARAM: '/MimirSagaReframer/DeploymentConfig/parameters' },
      });
      const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf-8') : '');
      return { status: r.status, out: r.stdout.toString() + r.stderr.toString(), got: read('got.json'), got2: read('got-2.json'), calls: read('aws-calls.log') };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  it('has a seeding save and a post_build save', () => {
    assert.equal(saveBlocks.length, 2);
    assert.doesNotMatch(template, /--value "\$\(cat parameters\.json\)" --overwrite \\\n/, 'no put-parameter of the raw file');
  });

  for (const [i, name] of [[0, 'seeding'], [1, 'post_build']]) {
    for (const failPut of ['', '-2']) {
      it(`${name}: a failed put-parameter of <name>${failPut} fails the build with a clear message`, () => {
        const r = runSave(saveBlocks[i], { failPut });
        assert.equal(r.status, 1, r.out);
        assert.match(r.out, /ERROR: could not (seed|save parameters\.json to) \/MimirSagaReframer\/DeploymentConfig\/parameters and \/MimirSagaReframer\/DeploymentConfig\/parameters-2\./);
        assert.doesNotMatch(r.out, /SAVED-OK/);
      });
    }

    it(`${name}: a part over 4096 characters fails the build before any put-parameter`, () => {
      const entries = example.concat(Array.from({ length: 60 }, (_, n) => ({ ParameterKey: `Extra${n}`, ParameterValue: 'y'.repeat(100) })));
      const r = runSave(saveBlocks[i], { entries });
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /part 2 is \d+ characters; an SSM parameter holds 4096/);
      assert.equal(r.calls, '');
    });

    it(`${name}: saves the compact config through file://, all in <name>, [] in <name>-2`, () => {
      const r = runSave(saveBlocks[i]);
      assert.equal(r.status, 0, r.out);
      assert.match(r.out, /SAVED-OK/);
      assert.deepEqual(JSON.parse(r.got), keysAndValues(example));
      assert.equal(r.got2, '[]');
      assert.match(r.calls, /^ssm put-parameter --name \/MimirSagaReframer\/DeploymentConfig\/parameters --type SecureString .*\nssm put-parameter --name \/MimirSagaReframer\/DeploymentConfig\/parameters-2 --type SecureString /);
    });

    it(`${name}: saves a config past the first part's budget across both`, () => {
      const entries = withFuture(full());
      const r = runSave(saveBlocks[i], { entries });
      assert.equal(r.status, 0, r.out);
      assert.deepEqual(JSON.parse(r.got).concat(JSON.parse(r.got2)), keysAndValues(entries));
      assert.ok(r.got.length <= PART_BUDGET && r.got2.length <= PART_BUDGET);
      assert.ok(JSON.parse(r.got2).length >= 1);
    });
  }

  it('post_build saves the config before the smoke tests, and skips them after a failed build', () => {
    const post = template.slice(template.indexOf('            post_build:'));
    assert.match(post, /if \[ "\$CODEBUILD_BUILD_SUCCEEDING" = "0" \]; then\n\s+echo "Build failed: skipping the Saga and Mimir API smoke tests"\n\s+else\n\s+bash scripts\/saga-smoke-test\.sh; SAGA_SMOKE=\$\?\n\s+bash scripts\/mimir-smoke-test\.sh && \[ "\$SAGA_SMOKE" = 0 \]\n/);
    assert.ok(post.indexOf('if ! node scripts/pipeline/ssm-config.js ') < post.indexOf('bash scripts/saga-smoke-test.sh'));
    assert.ok(post.indexOf('bash scripts/saga-smoke-test.sh') < post.indexOf('bash scripts/mimir-smoke-test.sh'));
  });

  // Runs the post_build commands in order, as CodeBuild does (stop at the first
  // failing one), with aws as a shell function and smoke tests stubbed by
  // their exit codes.
  const runPost = (sagaExit, mimirExit) => {
    const post = template.slice(template.indexOf('            post_build:'), template.indexOf('  BuildTriggerRole:'));
    const blocks = post.split(/^ {16}- \|\n/m).slice(1)
      .map((b) => b.split('\n').filter((l) => l.startsWith(' '.repeat(18)) || l === '').map((l) => l.slice(18)).join('\n'));
    assert.equal(blocks.length, 3);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-post-'));
    try {
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(example, null, 2));
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.writeFileSync(path.join(dir, 'scripts', 'saga-smoke-test.sh'), `echo SAGA-SMOKE-RAN; exit ${sagaExit}\n`);
      fs.writeFileSync(path.join(dir, 'scripts', 'mimir-smoke-test.sh'), `echo MIMIR-SMOKE-RAN; exit ${mimirExit}\n`);
      withPipelineScripts(dir);
      const run = blocks.map((b) => `( ${b.replaceAll('/tmp/', '"$PROJECT_DIR"/')}\n) || exit 1`).join('\n');
      const r = require('node:child_process').spawnSync('bash', ['-c', `${AWS_STUB}\n${run}\necho POST-OK`], {
        cwd: dir, env: { PATH: process.env.PATH, PROJECT_DIR: dir, CODEBUILD_BUILD_SUCCEEDING: '1', ACRONYM: 'MSAI', SSM_CONFIG_PARAM: '/MimirSagaReframer/DeploymentConfig/parameters' },
      });
      const out = r.stdout.toString() + r.stderr.toString();
      const got = JSON.parse(fs.readFileSync(path.join(dir, 'got.json'), 'utf-8'));
      return { status: r.status, out, got };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  for (const [saga, mimir] of [[1, 0], [0, 1], [1, 1]]) {
    it(`post_build: a failed smoke test (Saga exit ${saga}, Mimir exit ${mimir}) fails the build, runs both checks and still leaves the config saved`, () => {
      const r = runPost(saga, mimir);
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /Configuration saved to SSM[\s\S]*SAGA-SMOKE-RAN[\s\S]*MIMIR-SMOKE-RAN/);
      assert.doesNotMatch(r.out, /POST-OK|Deployment Complete/);
      assert.deepEqual(r.got, example.map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue })));
    });
  }

  it('post_build: both smoke tests passing completes the build', () => {
    const r = runPost(0, 0);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /SAGA-SMOKE-RAN[\s\S]*MIMIR-SMOKE-RAN[\s\S]*Deployment Complete[\s\S]*POST-OK/);
  });
});

// The README and the upgrade guide deploy the template with
// `--template-body file://deploy-pipeline.yaml`, which CloudFormation refuses
// above 51,200 bytes.
describe('deploy-pipeline.yaml size', () => {
  const LIMIT = 51200;
  const WARN_AT = 46000;
  it(`fits the ${LIMIT}-byte --template-body limit`, (t) => {
    const bytes = Buffer.byteLength(template, 'utf-8');
    assert.ok(bytes <= LIMIT, `scripts/deploy-pipeline.yaml is ${bytes} bytes; --template-body allows ${LIMIT}`);
    if (bytes > WARN_AT) t.diagnostic(`WARNING: scripts/deploy-pipeline.yaml is ${bytes} bytes, ${LIMIT - bytes} under the ${LIMIT}-byte limit`);
  });
});

// pre_build after the clone, run as CodeBuild runs it (stop at the first
// failing command) in a test dir standing in for the clone, with aws as a
// shell function: get-parameter answers with `saved` (or fails), and
// put-parameter keeps the file it is given.
describe('deploy-pipeline.yaml pre_build', () => {
  const pre = template.slice(template.indexOf('            pre_build:'), template.indexOf('            build:'));
  const commands = pre.split(/^ {16}- \|\n/m).slice(1)
    .map((b) => b.split('\n').filter((l) => l.startsWith(' '.repeat(18)) || l === '').map((l) => l.slice(18)).join('\n'));

  it('runs the repo scripts after the clone, in order', () => {
    assert.equal(commands.length, 4);
    assert.match(commands[0], /git clone --depth 1 --branch "\$GIT_BRANCH"/);
    const at = (s) => pre.indexOf(s);
    assert.ok(at('git clone') < at('node scripts/pipeline/seed-params.js'));
    assert.ok(at('node scripts/pipeline/seed-params.js') < at('node scripts/pipeline/ssm-config.js'));
    assert.ok(at('node scripts/pipeline/ssm-config.js') < at('node scripts/pipeline/apply-params.js'));
    for (const f of ['seed-params.js', 'ssm-config.js', 'apply-params.js']) assert.ok(fs.existsSync(path.join(PIPELINE, f)), f);
    assert.doesNotMatch(template, /STACK_PARAMS_JS|SSM_CONFIG_JS/);
  });

  // saved / saved2: what <name> / <name>-2 hold (absent: ParameterNotFound);
  // savedErr / saved2Err: the error get-parameter of <name> / <name>-2 answers with.
  const runPre = (env, { saved, saved2, savedErr, saved2Err, scripts = true } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-pre-'));
    try {
      fs.copyFileSync(path.join(root, 'parameters.example.json'), path.join(dir, 'parameters.example.json'));
      fs.writeFileSync(path.join(dir, 'cdk.json'), JSON.stringify({ context: {} }));
      if (scripts) withPipelineScripts(dir);
      if (saved) fs.writeFileSync(path.join(dir, 'saved.json'), JSON.stringify(saved));
      if (saved2) fs.writeFileSync(path.join(dir, 'saved-2.json'), JSON.stringify(saved2));
      if (savedErr) fs.writeFileSync(path.join(dir, 'saved.err'), savedErr);
      if (saved2Err) fs.writeFileSync(path.join(dir, 'saved-2.err'), saved2Err);
      const steps = commands.slice(1).map((b) => `( ${b.replaceAll('/tmp/', '"$PROJECT_DIR"/')}\n) || exit 1`).join('\n');
      const r = require('node:child_process').spawnSync('bash', ['-c', `${AWS_STUB}\n${steps}\necho PRE-OK`], {
        cwd: dir,
        env: { PATH: process.env.PATH, TMPDIR: dir, PROJECT_DIR: dir, GIT_BRANCH: 'v1.3.4', MSAI_PRODUCT_NAME: 'Mimir Saga AI', MSAI_PARAM_OVERRIDES: '{}', SSM_CONFIG_PARAM: '/MimirSagaAI/DeploymentConfig/parameters', ...env },
      });
      const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf-8') : '');
      return { status: r.status, out: r.stdout.toString() + r.stderr.toString(), params: read('parameters.json'), got: read('got.json'), got2: read('got-2.json'), calls: read('aws-calls.log') };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const keys = { MimirApiKey: 'pasted-mimir-key-value', SagaApiKey: 'pasted-saga-key-value', SagaApiUrl: 'https://saga.example/v1' };

  it('first build seeds parameters.json, saves the compact config to SSM, then applies the per-build step', () => {
    const r = runPre(buildEnv({ ...keys, VideoModelId: 'us.amazon.nova-2-lite-v1:0' }));
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /No SSM config found, seeding from CloudFormation parameters\nConfiguration seeded to SSM \(SecureString\)\nNo overrides to apply\nConfig diff \(first build, nothing saved before\): \d+ added, 0 changed, 0 removed\n( {2}added {3}.*\n)+PRE-OK/);
    const values = Object.fromEntries(JSON.parse(r.params).map((p) => [p.ParameterKey, p.ParameterValue]));
    assert.equal(values.VideoModelId, 'us.amazon.nova-2-lite-v1:0');
    assert.equal(values.MimirApiKey, keys.MimirApiKey);
    assert.deepEqual(JSON.parse(r.got), JSON.parse(r.params).map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue })));
    assert.equal(r.got2, '[]', '<name>-2 is created empty');
    for (const v of [keys.MimirApiKey, keys.SagaApiKey]) assert.ok(!r.out.includes(v), 'a key value was logged');
  });

  it('ParameterNotFound on <name> is a first build: it seeds both parts and prints no AWS error', () => {
    const r = runPre(buildEnv(keys));
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /^No SSM config found, seeding from CloudFormation parameters$/m);
    assert.doesNotMatch(r.out, /ParameterNotFound|Restored parameters\.json/);
    assert.match(r.calls, /^ssm get-parameter --name \/MimirSagaAI\/DeploymentConfig\/parameters --with-decryption /);
    assert.match(r.calls, /^ssm put-parameter --name \/MimirSagaAI\/DeploymentConfig\/parameters --type SecureString /m);
    assert.match(r.calls, /^ssm put-parameter --name \/MimirSagaAI\/DeploymentConfig\/parameters-2 --type SecureString /m);
    assert.notEqual(r.got, '');
    assert.equal(r.got2, '[]');
  });

  it('a read error on <name> other than ParameterNotFound fails the build before anything is applied or saved', () => {
    for (const savedErr of [
      'An error occurred (AccessDeniedException) when calling the GetParameter operation: not authorized to perform ssm:GetParameter',
      'An error occurred (ThrottlingException) when calling the GetParameter operation (reached max retries: 2): Rate exceeded',
    ]) {
      const r = runPre(buildEnv(keys), { saved: kv(example), savedErr });
      assert.equal(r.status, 1, r.out);
      assert.ok(r.out.includes(savedErr), r.out);
      assert.doesNotMatch(r.out, /Restored parameters\.json|No SSM config found|overrides|Config diff|Config unchanged/);
      assert.doesNotMatch(r.calls, /put-parameter|parameters-2/);
      assert.equal(r.params, '', 'parameters.json was not written');
      assert.equal(r.got, '');
      assert.equal(r.got2, '');
    }
  });

  it('first build without the API keys fails before seeding', () => {
    const r = runPre(buildEnv());
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /ERROR: First deploy requires MimirApiKey/);
    assert.equal(r.got, '');
  });

  it('a later build restores the saved config and adds a key it lacks from the stack', () => {
    const saved = example.filter((p) => p.ParameterKey !== 'AgentModelId').map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue }));
    const r = runPre(buildEnv({ ...keys, AgentModelId: 'us.anthropic.claude-haiku-5-5' }), { saved });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Restored parameters\.json from SSM\nAdding parameter \(stack, new key\): AgentModelId\nparameters\.json updated with overrides\nConfig diff \(restored from SSM -> this build\): 1 added, 0 changed, 0 removed\n {2}added {3}AgentModelId = us\.anthropic\.claude-haiku-5-5 \[stack, new key\]\nPRE-OK/);
    assert.doesNotMatch(r.calls, /put-parameter/, 'pre_build saves nothing on a later build; post_build does');
  });

  it('a branch without scripts/pipeline/ (older than this template) stops before reading SSM', () => {
    const r = runPre(buildEnv(keys), { scripts: false });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /ERROR: v1\.3\.4 has no scripts\/pipeline\/ \(added in v1\.4\.0\)\. Deploy it with the deploy-pipeline\.yaml of its own release\./);
    assert.equal(r.calls, '');
  });

  // Saved configs split across <name> and <name>-2 (scripts/pipeline/ssm-config.js).
  const kv = (entries) => entries.map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue }));
  const { split } = require(path.join(PIPELINE, SSM_CONFIG));
  const valuesOf = (json) => Object.fromEntries(JSON.parse(json).map((p) => [p.ParameterKey, p.ParameterValue]));

  it('a deployment saved before the split (only <name>, v1.3.4 or v1.4.0) restores as before, and saves <name> unchanged', () => {
    const saved = kv(example);
    const r = runPre(buildEnv(keys), { saved });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Restored parameters\.json from SSM\nNo overrides to apply\nConfig unchanged \(\d+ keys\)\nPRE-OK/);
    assert.doesNotMatch(r.out, /ParameterNotFound/, 'a missing <name>-2 is not reported');
    assert.match(r.calls, /^ssm get-parameter --name \/MimirSagaAI\/DeploymentConfig\/parameters-2 /m);
    assert.deepEqual(JSON.parse(r.params), saved);
    // The first save after the upgrade: <name> is what it held, <name>-2 is [].
    const [one, two] = split(kv(JSON.parse(r.params)));
    assert.equal(JSON.stringify(one), JSON.stringify(saved));
    assert.deepEqual(two, []);
  });

  it('restores both parts: adds the keys of <name>-2 that <name> lacks, a key in both keeps <name>\'s value, none is re-added from the stack', () => {
    const LITE = 'us.amazon.nova-2-lite-v1:0';
    const HAIKU = 'us.anthropic.claude-haiku-5-5';
    const saved = kv(example).filter((p) => p.ParameterKey !== 'AgentModelId').map((p) => (p.ParameterKey === 'VideoModelId' ? { ...p, ParameterValue: LITE } : p));
    const saved2 = [
      { ParameterKey: 'VideoModelId', ParameterValue: 'stale-copy-loses' },
      { ParameterKey: 'AgentModelId', ParameterValue: HAIKU },
      { ParameterKey: 'FutureSettingOne', ParameterValue: 'kept' },
    ];
    const r = runPre(buildEnv({ ...keys, AgentModelId: 'us.anthropic.claude-sonnet-5-5' }), { saved, saved2 });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Restored parameters\.json from SSM\nNo overrides to apply\nConfig unchanged \(\d+ keys\)\nPRE-OK/);
    const restored = JSON.parse(r.params);
    assert.deepEqual(restored.map((p) => p.ParameterKey), saved.map((p) => p.ParameterKey).concat(['AgentModelId', 'FutureSettingOne']));
    const values = valuesOf(r.params);
    assert.equal(values.VideoModelId, LITE);
    assert.equal(values.AgentModelId, HAIKU, 'the saved value, not the stack\'s');
    assert.equal(values.FutureSettingOne, 'kept');
  });

  it('a config saved in two parts restores to the config that was saved', () => {
    const entries = kv(example).concat(Array.from({ length: 20 }, (_, i) => ({ ParameterKey: `FutureSettingNumber${i}`, ParameterValue: `value-${i}-${'v'.repeat(80)}` })));
    const [one, two] = split(entries);
    assert.ok(two.length > 0, 'the test config needs both parts');
    const r = runPre(buildEnv(keys), { saved: one, saved2: two });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(JSON.parse(r.params), entries);
  });

  it('a value restored from one part next to its secret ARN from the other is cleared', () => {
    const ARN = 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-mimir-api-key-AbCdEf';
    const saved = kv(example).filter((p) => p.ParameterKey !== 'MimirApiKeySecretArn').map((p) => (p.ParameterKey === 'MimirApiKey' ? { ...p, ParameterValue: keys.MimirApiKey } : p));
    const r = runPre(buildEnv(keys), { saved, saved2: [{ ParameterKey: 'MimirApiKeySecretArn', ParameterValue: ARN }] });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /Clearing MimirApiKey \(read from MimirApiKeySecretArn\)/);
    const values = valuesOf(r.params);
    assert.equal(values.MimirApiKey, '');
    assert.equal(values.MimirApiKeySecretArn, ARN);
    assert.ok(!r.out.includes(keys.MimirApiKey), 'a key value was logged');
  });

  it('a read error on <name>-2 other than ParameterNotFound fails the build before anything is applied or saved', () => {
    const r = runPre(buildEnv(keys), {
      saved: kv(example),
      saved2Err: 'An error occurred (AccessDeniedException) when calling the GetParameter operation: not authorized to perform ssm:GetParameter',
    });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /AccessDeniedException/);
    assert.doesNotMatch(r.out, /Restored parameters\.json|No SSM config found|overrides/);
    assert.doesNotMatch(r.calls, /put-parameter/);
  });

  it('a <name>-2 that is not a JSON array of entries fails the build', () => {
    const r = runPre(buildEnv(keys), { saved: kv(example), saved2: 'not an array' });
    assert.equal(r.status, 1, r.out);
    assert.doesNotMatch(r.out, /Restored parameters\.json/);
  });
});

// The config diff apply-params.js prints last (scripts/pipeline/config-diff.js,
// issue #32): what the build changed against the config restored from SSM.
describe('config diff (scripts/pipeline/config-diff.js)', () => {
  const { diffLines, shown } = require(path.join(PIPELINE, 'config-diff.js'));
  const kvOf = (entries) => entries.map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue }));
  // A later build of `saved` (entries as SSM holds them); returns the log
  // lines and the final config.
  const later = (saved, env) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-diff-'));
    try {
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(saved));
      const out = run(dir, PIN, { MSAI_PARAM_OVERRIDES: '{}', ...env });
      return { out, lines: out.split('\n'), values: readParams(dir) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const ARN_SHOWN = shown(ARNS.MimirApiKeySecretArn);

  it('prints "Config unchanged" when the build changes nothing', () => {
    const { lines } = later(kvOf(example), buildEnv());
    assert.ok(lines.includes(`Config unchanged (${example.length} keys)`), lines.join('\n'));
    assert.ok(!lines.some((l) => l.startsWith('Config diff')));
  });

  it('a key added from the stack is "added" with its value and source', () => {
    const { lines } = later(kvOf(example).filter((p) => p.ParameterKey !== 'VideoModelId'), buildEnv({ VideoModelId: 'us.amazon.nova-2-lite-v1:0' }));
    assert.ok(lines.includes('Config diff (restored from SSM -> this build): 1 added, 0 changed, 0 removed'), lines.join('\n'));
    assert.ok(lines.includes('  added   VideoModelId = us.amazon.nova-2-lite-v1:0 [stack, new key]'), lines.join('\n'));
  });

  it('a value changed by MSAI_PARAM_OVERRIDES is "changed", old -> new', () => {
    const { lines } = later(kvOf(example), { ...buildEnv(), MSAI_PARAM_OVERRIDES: '{"SummaryFieldName":"ai_summary"}' });
    assert.ok(lines.includes('Config diff (restored from SSM -> this build): 0 added, 1 changed, 0 removed'), lines.join('\n'));
    assert.ok(lines.includes('  changed SummaryFieldName: description -> ai_summary [override]'), lines.join('\n'));
  });

  it('an ARN pinned from the stack, and the value it clears, never show the value', () => {
    const saved = kvOf(example).map((p) => (p.ParameterKey === 'MimirApiKey' ? { ...p, ParameterValue: 'old-mimir-key-value' } : p));
    const { out, lines, values } = later(saved, buildEnv({ MimirApiKeySecretArn: ARNS.MimirApiKeySecretArn }, { MSAI_MIMIR_API_KEY: 'resolved-mimir-key-value' }));
    assert.equal(values.MimirApiKey, '');
    assert.ok(lines.includes('Config diff (restored from SSM -> this build): 0 added, 2 changed, 0 removed'), out);
    assert.ok(lines.includes(`  changed MimirApiKeySecretArn: (empty) -> ${ARN_SHOWN} [ARN pin]`), out);
    assert.ok(lines.includes('  changed MimirApiKey: (cleared) [cleared next to ARN]'), out);
    for (const v of ['old-mimir-key-value', 'resolved-mimir-key-value']) assert.ok(!out.includes(v), 'a secret value was logged');
  });

  it('masks secrets: secret keys print (set), URL credentials and query strings are masked, long values cut', () => {
    const secrets = ['override-saga-key-value', 'override-saga-url-value', 'override-token-value', 'hunter2', 'sig=abc123'];
    const overrides = {
      SagaApiKey: secrets[0],
      SagaApiUrl: `https://${secrets[1]}.example/v1`,
      MimirWebhookToken: secrets[2],
      MimirAllowedIssuer: `https://user:${secrets[3]}@issuer.example/pool?${secrets[4]}`,
      CostAllocationTags: `CostCenter=${'1'.repeat(80)}`,
    };
    const { out, lines } = later(kvOf(example), { ...buildEnv(), MSAI_PARAM_OVERRIDES: JSON.stringify(overrides) });
    assert.ok(lines.includes('  changed SagaApiKey: (set) [override]'), out);
    assert.ok(lines.includes('  changed SagaApiUrl: (set) [override]'), out);
    assert.ok(lines.includes('  added   MimirWebhookToken = (set) [override]'), out);
    const diff = lines.slice(lines.findIndex((l) => l.startsWith('Config diff')));
    assert.ok(diff.includes('  changed MimirAllowedIssuer: (empty) -> https://***@issuer.example/pool?*** [override]'), out);
    for (const v of secrets) assert.ok(!diff.some((l) => l.includes(v)), `${v} in the config diff`);
    // The other log lines never show a value of a key that holds a secret.
    for (const v of secrets.slice(0, 3)) assert.ok(!out.includes(v), `${v} logged`);
    const tags = diff.find((l) => l.startsWith('  changed CostAllocationTags: '));
    assert.equal(tags, `  changed CostAllocationTags: (empty) -> CostCenter=${'1'.repeat(46)}... [override]`);
    assert.equal(shown('x'.repeat(60)), 'x'.repeat(60));
    assert.equal(shown('line one\nline two'), 'line one line two');
  });

  it('the Override lines mask values as the config diff does: no secret, URL credential or query string', () => {
    const secrets = ['override-saga-key-value', 'override-saga-url-value', 'override-token-value', 'hunter2', 'sig=abc123'];
    const saved = kvOf(example).concat([{ ParameterKey: 'MimirWebhookToken', ParameterValue: 'old-token-value' }]);
    const overrides = {
      SagaApiKey: secrets[0],
      SagaApiUrl: `https://${secrets[1]}.example/v1`,
      MimirWebhookToken: secrets[2],
      MimirAllowedIssuer: `https://user:${secrets[3]}@issuer.example/pool?${secrets[4]}`,
      CostAllocationTags: `CostCenter=${'1'.repeat(80)}`,
      SummaryFieldName: 'ai_summary',
    };
    const { out, lines } = later(saved, { ...buildEnv({ MimirApiKeySecretArn: ARNS.MimirApiKeySecretArn }), MSAI_PARAM_OVERRIDES: JSON.stringify(overrides) });
    const overrideLines = lines.filter((l) => l.startsWith('Override ('));
    assert.deepEqual(overrideLines, [
      'Override (stack): MimirApiKeySecretArn = (set)',
      'Override (JSON): SagaApiKey = (set)',
      'Override (JSON): SagaApiUrl = (set)',
      'Override (JSON): MimirWebhookToken = (set)',
      'Override (JSON): MimirAllowedIssuer = https://***@issuer.example/pool?***',
      `Override (JSON): CostAllocationTags = CostCenter=${'1'.repeat(46)}...`,
      'Override (JSON): SummaryFieldName = ai_summary',
    ], out);
    for (const v of [...secrets, 'old-token-value', ARNS.MimirApiKeySecretArn]) assert.ok(!overrideLines.some((l) => l.includes(v)), `${v} in an Override line`);
    for (const v of secrets) assert.ok(!out.includes(v), `${v} logged`);
  });

  it('a first build compares with nothing: every key "added", secrets as (set), marker removed', () => {
    const dir = firstBuild(buildEnv({ MimirApiKey: 'seed-mimir-key-value', SagaApiKey: 'seed-saga-key-value', SagaApiUrl: 'https://seed-saga.example/v1' }));
    try {
      assert.ok(!fs.existsSync(path.join(dir, 'msai-config-first-build')), 'the marker is removed once read');
      // A second build in the same place compares with what it restored.
      const out = run(dir, PIN, { ...buildEnv(), MSAI_PARAM_OVERRIDES: '{}' });
      assert.ok(out.split('\n').includes(`Config unchanged (${example.length} keys)`), out);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const lines = diffLines(null, kvOf(example).map((p) => (p.ParameterKey === 'MimirApiKey' ? { ...p, ParameterValue: 'seed-mimir-key-value' } : p)), {});
    assert.equal(lines[0], `Config diff (first build, nothing saved before): ${example.length} added, 0 changed, 0 removed`);
    assert.ok(lines.includes('  added   MimirApiKey = (set) [stack seed]'));
    assert.ok(lines.includes('  added   SummaryFieldName = description [stack seed]'));
    assert.ok(!lines.some((l) => l.includes('seed-mimir-key-value')));
  });

  it('the first build\'s log shows the seeded config, no secret value', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-diff-'));
    try {
      const env = buildEnv({ MimirApiKey: 'seed-mimir-key-value', SagaApiKey: 'seed-saga-key-value', SagaApiUrl: 'https://saga.example/seed-saga-url-value' });
      fs.copyFileSync(path.join(root, 'parameters.example.json'), path.join(dir, 'parameters.json'));
      run(dir, SEED, env);
      const out = run(dir, PIN, env);
      const lines = out.split('\n');
      assert.ok(lines.includes(`Config diff (first build, nothing saved before): ${example.length} added, 0 changed, 0 removed`), out);
      assert.ok(lines.includes('  added   SagaApiUrl = (set) [stack seed]'), out);
      for (const v of ['seed-mimir-key-value', 'seed-saga-key-value', 'seed-saga-url-value']) assert.ok(!out.includes(v), `${v} logged`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a "removed" key prints its old value, a removed secret only its name', () => {
    const before = [{ ParameterKey: 'OldSetting', ParameterValue: 'old' }, { ParameterKey: 'OldApiKey', ParameterValue: 'old-secret' }];
    assert.deepEqual(diffLines(before, [], {}), [
      'Config diff (restored from SSM -> this build): 0 added, 0 changed, 2 removed',
      '  removed OldSetting (was old) [unknown]',
      '  removed OldApiKey [unknown]',
    ]);
  });

  it('an error in the config diff is a warning: the step still applies the config and exits 0', () => {
    // 1. The diff fails while running (the first-build marker is a directory).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-diff-'));
    try {
      fs.writeFileSync(path.join(dir, 'parameters.json'), JSON.stringify(kvOf(example)));
      fs.mkdirSync(path.join(dir, 'msai-config-first-build'));
      const out = run(dir, PIN, { ...buildEnv(), MSAI_PARAM_OVERRIDES: '{"SummaryFieldName":"ai_summary"}' });
      assert.match(out, /^WARNING: config diff not printed \(\w+\); the build goes on$/m);
      assert.equal(readParams(dir).SummaryFieldName, 'ai_summary');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // 2. config-diff.js itself throws on load, in seed-params.js and
    // apply-params.js, as the clone runs them; the message is not logged.
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-pipeline-diff-'));
    try {
      withPipelineScripts(clone);
      fs.writeFileSync(path.join(clone, 'scripts', 'pipeline', 'config-diff.js'), "throw new Error('diff-error-detail');\n");
      fs.copyFileSync(path.join(root, 'parameters.example.json'), path.join(clone, 'parameters.example.json'));
      fs.copyFileSync(path.join(root, 'parameters.example.json'), path.join(clone, 'parameters.json'));
      const env = { PATH: process.env.PATH, TMPDIR: clone, ...buildEnv({ MimirApiKey: 'k1', SagaApiKey: 'k2' }), MSAI_PARAM_OVERRIDES: '{"SummaryFieldName":"ai_summary"}' };
      const node = (script) => execFileSync(process.execPath, [path.join('scripts', 'pipeline', script)], { cwd: clone, env }).toString();
      const seedOut = node(SEED);
      assert.match(seedOut, /^WARNING: config diff will compare with the seeded config \(Error\)$/m);
      const out = node(PIN);
      assert.match(out, /^parameters\.json updated with overrides\nWARNING: config diff not printed \(Error\); the build goes on$/m);
      // Without the masking helper the Override line shows no value at all.
      assert.match(out, /^Override \(JSON\): SummaryFieldName = \*\*\*$/m);
      assert.ok(!(seedOut + out).includes('diff-error-detail'));
      assert.equal(readParams(clone).SummaryFieldName, 'ai_summary');
    } finally {
      fs.rmSync(clone, { recursive: true, force: true });
    }
  });
});

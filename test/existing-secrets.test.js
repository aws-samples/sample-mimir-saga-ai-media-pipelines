// Run with: node --test test/existing-secrets.test.js, after
//   npx cdk synth --quiet -o cdk.out.existing-secrets \
//     -c mimirApiKeySecretArn=<MIMIR> -c sagaApiKeySecretArn=<SAGA_KEY> \
//     -c sagaApiUrlSecretArn=<SAGA_URL> -c secretsKmsKeyArns=<KMS>
// with the ARNs below (CI does this). Skipped when that directory is missing.
//
// With existing secrets the stacks create no Mimir key or Saga key/URL secret,
// every reader is granted exactly the given ARNs, and every role that reads one
// also gets kms:Decrypt on secretsKmsKeyArns through Secrets Manager only.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dir = process.env.CDK_OUT_EXISTING_SECRETS || path.join(root, 'cdk.out.existing-secrets');
const skip = fs.existsSync(path.join(dir, 'manifest.json')) ? false : `${dir} not found: synth it first (see the top of this file)`;

const ARNS = {
  mimir: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-mimir-api-key-AbCdEf',
  sagaKey: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-key-GhIjKl',
  sagaUrl: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-url-MnOpQr',
};
const KMS = 'arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555';

const load = (stack) => JSON.parse(fs.readFileSync(path.join(dir, `MSAI-${stack}.template.json`), 'utf-8')).Resources;
const ofType = (res, type) => Object.entries(res).filter(([, r]) => r.Type === type);
const statements = (res) => ofType(res, 'AWS::IAM::Policy').flatMap(([id, r]) => r.Properties.PolicyDocument.Statement.map((s) => ({ id, s })));
const actions = (s) => [].concat(s.Action);
const resources = (s) => [].concat(s.Resource);

// Each policy that reads a secret: { secrets it reads, whether it has the kms statement }.
function readers(res) {
  const byPolicy = {};
  for (const { id, s } of statements(res)) {
    const p = byPolicy[id] ||= { secrets: [], kms: false };
    if (actions(s).includes('secretsmanager:GetSecretValue')) p.secrets.push(...resources(s));
    if (actions(s).includes('kms:Decrypt') && resources(s).includes(KMS)) {
      assert.deepEqual(s.Condition, { StringEquals: { 'kms:ViaService': { 'Fn::Join': ['', ['secretsmanager.', { Ref: 'AWS::Region' }, '.', { Ref: 'AWS::URLSuffix' }]] } } }, id);
      assert.deepEqual(resources(s), [KMS], id);
      p.kms = true;
    }
  }
  return Object.entries(byPolicy).filter(([, p]) => p.secrets.length > 0 || p.kms);
}

describe('existing secrets (cdk.out.existing-secrets)', { skip }, () => {
  it('creates only the generated secrets', () => {
    const core = load('CoreStack');
    assert.deepEqual(ofType(core, 'AWS::SecretsManager::Secret').map(([id]) => id.replace(/[0-9A-F]{8}$/, '')).sort(), ['MimirWebhookToken', 'SagaActionsApiKey']);
    assert.deepEqual(ofType(load('SagaFeedsStack'), 'AWS::SecretsManager::Secret'), []);
  });

  it('points the SSM *-arn parameters and the Mimir registration at the given ARNs', () => {
    const core = load('CoreStack');
    const ssm = Object.fromEntries(ofType(core, 'AWS::SSM::Parameter').map(([, r]) => [r.Properties.Name, r.Properties.Value]));
    assert.equal(ssm['/MimirSagaAI/infrastructure/mimir-api-key-arn'], ARNS.mimir);
    assert.equal(ssm['/MimirSagaAI/infrastructure/saga-api-key-arn'], ARNS.sagaKey);
    assert.equal(ssm['/MimirSagaAI/infrastructure/saga-api-url-arn'], ARNS.sagaUrl);
    const reg = ofType(core, 'AWS::CloudFormation::CustomResource').map(([, r]) => r.Properties)
      .find((p) => p.MimirApiKeySecretArn !== undefined);
    assert.equal(reg.MimirApiKeySecretArn, ARNS.mimir);
  });

  it('gives every Lambda the given ARNs', () => {
    const given = new Set(Object.values(ARNS));
    for (const stack of ['CoreStack', 'SagaFeedsStack']) {
      for (const [id, r] of ofType(load(stack), 'AWS::Lambda::Function')) {
        const vars = (r.Properties.Environment || {}).Variables || {};
        for (const k of ['MIMIR_API_KEY_SECRET_ARN', 'SAGA_API_KEY_SECRET_ARN', 'SAGA_API_URL_SECRET_ARN']) {
          if (k in vars && typeof vars[k] === 'string') assert.ok(given.has(vars[k]), `${stack} ${id} ${k}`);
          if (k in vars && typeof vars[k] !== 'string' && stack === 'CoreStack') assert.fail(`${stack} ${id} ${k} is not a given ARN`);
        }
      }
    }
  });

  it('grants reads on exactly the given ARNs, each with kms:Decrypt', () => {
    const core = readers(load('CoreStack'));
    assert.ok(core.length >= 15, `only ${core.length} CoreStack readers`);
    const generated = (x) => typeof x !== 'string';
    for (const [id, p] of core) {
      const existing = p.secrets.filter((x) => !generated(x));
      for (const x of existing) assert.ok(Object.values(ARNS).includes(x), `${id} reads ${x}`);
      assert.equal(p.kms, existing.length > 0, `${id}: kms:Decrypt iff it reads an existing secret`);
    }
    const feeds = readers(load('SagaFeedsStack'));
    assert.ok(feeds.some(([, p]) => p.secrets.includes(ARNS.sagaKey) && p.secrets.includes(ARNS.sagaUrl) && p.kms), 'saga-feed-handler reads the given Saga pair');
    for (const [id, p] of feeds) assert.ok(p.kms, `${id}: kms:Decrypt`);
    const agent = readers(load('AgentCoreStack'));
    assert.equal(agent.filter(([, p]) => p.kms).length, 1, 'AgentCore shared role gets kms:Decrypt');
  });
});

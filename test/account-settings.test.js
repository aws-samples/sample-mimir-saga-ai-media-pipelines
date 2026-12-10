// Run with: node --test test/account-settings.test.js, after
//   npx cdk synth --quiet                      (cdk.out, the default)
//   npx cdk synth --quiet -o cdk.out.account-settings-off -c manageAccountSettings=false
// (CI does both). Each part is skipped when its directory is missing.
//
// The account-wide singletons (one per account and Region) are created only
// with manageAccountSettings true, as Terraform's manage_account_settings:
// Bedrock model invocation logging (bucket, /aws/bedrock/modelinvocations,
// role), X-Ray Transaction Search (/aws/spans/default, TransactionSearchAccess)
// and the API Gateway account CloudWatch role. With false, nothing else
// depends on them, and deleting the stack leaves the account's settings alone.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dirs = {
  on: process.env.CDK_OUT || path.join(root, 'cdk.out'),
  off: process.env.CDK_OUT_ACCOUNT_SETTINGS_OFF || path.join(root, 'cdk.out.account-settings-off'),
};
const skip = (dir) => (fs.existsSync(path.join(dir, 'manifest.json')) ? false : `${dir} not found: synth it first (see the top of this file)`);

const templates = (dir) => Object.fromEntries(fs.readdirSync(dir).filter((f) => /^MSAI-.*\.template\.json$/.test(f))
  .map((f) => [f.replace(/\.template\.json$/, ''), JSON.parse(fs.readFileSync(path.join(dir, f), 'utf-8'))]));
const all = (dir) => Object.values(templates(dir)).flatMap((t) => Object.entries(t.Resources));
const ofType = (res, type) => res.filter(([, r]) => r.Type === type);

// What each singleton looks like in a template.
const SINGLETONS = {
  'Bedrock log group': (res) => ofType(res, 'AWS::Logs::LogGroup').filter(([, r]) => r.Properties.LogGroupName === '/aws/bedrock/modelinvocations'),
  'X-Ray spans log group': (res) => ofType(res, 'AWS::Logs::LogGroup').filter(([, r]) => r.Properties.LogGroupName === '/aws/spans/default'),
  'Transaction Search resource policy': (res) => ofType(res, 'AWS::Logs::ResourcePolicy').filter(([, r]) => r.Properties.PolicyName === 'TransactionSearchAccess'),
  'API Gateway account': (res) => ofType(res, 'AWS::ApiGateway::Account'),
  'Bedrock logging bucket': (res) => ofType(res, 'AWS::S3::Bucket').filter(([id]) => id.startsWith('BedrockLoggingBucket')),
  'Bedrock logging role': (res) => ofType(res, 'AWS::IAM::Role').filter(([id]) => id.startsWith('BedrockLoggingRole')),
  'API Gateway CloudWatch role': (res) => ofType(res, 'AWS::IAM::Role').filter(([id]) => /CloudWatchRole[0-9A-F]{8}$/.test(id)),
};
const loggingConfig = (dir) => templates(dir)['MSAI-ObservabilityStack'].Resources.BedrockLoggingConfig;
const handlerCode = (dir) => Object.values(templates(dir)['MSAI-ObservabilityStack'].Resources)
  .find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.Code.ZipFile).Properties.Code.ZipFile;

describe('manageAccountSettings default (cdk.out)', { skip: skip(dirs.on) }, () => {
  it('creates each account-wide singleton', () => {
    const res = all(dirs.on);
    for (const [name, find] of Object.entries(SINGLETONS)) assert.ok(find(res).length >= 1, name);
  });

  it('configures Bedrock invocation logging with the stack\'s bucket, log group and role', () => {
    const props = loggingConfig(dirs.on).Properties;
    for (const k of ['BucketName', 'LogGroupName', 'RoleArn']) assert.ok(props[k], k);
  });
});

describe('manageAccountSettings=false (cdk.out.account-settings-off)', { skip: skip(dirs.off) }, () => {
  it('creates none of the account-wide singletons', () => {
    const res = all(dirs.off);
    for (const [name, find] of Object.entries(SINGLETONS)) assert.deepEqual(find(res).map(([id]) => id), [], name);
    assert.ok(Object.values(templates(dirs.off)).every((t) => !t.Outputs || !t.Outputs.LoggingBucketName), 'no Bedrock logging outputs');
  });

  it('still creates the AgentCore shared log group, and leaves Bedrock logging and X-Ray alone', () => {
    const cr = loggingConfig(dirs.off);
    assert.ok(cr, 'the custom resource still runs');
    for (const k of ['BucketName', 'LogGroupName', 'RoleArn']) assert.equal(cr.Properties[k], undefined, k);
    const code = handlerCode(dirs.off);
    assert.match(code, /manage = 'BucketName' in event\['ResourceProperties'\]/);
    assert.match(code, /if manage:\n\s+# Configure Bedrock logging\n\s+bedrock\.put_model_invocation_logging_configuration/);
    assert.match(code, /elif event\['RequestType'\] == 'Delete' and manage:/, 'a stack delete must not remove the account\'s Bedrock logging');
    const policies = ofType(Object.entries(templates(dirs.off)['MSAI-ObservabilityStack'].Resources), 'AWS::IAM::Policy');
    const actions = policies.flatMap(([, p]) => p.Properties.PolicyDocument.Statement.flatMap((s) => [].concat(s.Action)));
    assert.deepEqual(actions.filter((a) => /^(bedrock|xray|iam):/.test(a)), [], 'no Bedrock, X-Ray or PassRole permissions');
  });

  it('nothing references a skipped resource or the observability stack\'s exports', () => {
    for (const [name, t] of Object.entries(templates(dirs.off))) {
      const text = JSON.stringify(t);
      assert.doesNotMatch(text, /Fn::ImportValue[^}]*ObservabilityStack/, name);
      assert.doesNotMatch(text, /BedrockLoggingBucket|BedrockModelInvocationLogs|XRaySpansLogGroup|TransactionSearchResourcePolicy|CloudWatchRole[0-9A-F]{8}/, name);
    }
  });

  it('changes nothing else: same resources as the default apart from the singletons', () => {
    if (skip(dirs.on)) return;
    const ids = (dir) => new Set(all(dir).map(([id]) => id));
    const on = ids(dirs.on);
    const off = ids(dirs.off);
    assert.deepEqual([...off].filter((id) => !on.has(id)), [], 'added with false');
    const gone = [...on].filter((id) => !off.has(id));
    const singletonIds = new Set(Object.values(SINGLETONS).flatMap((find) => find(all(dirs.on)).map(([id]) => id)));
    // The bucket's own helpers (policy, auto-delete custom resource and provider) go with it.
    assert.deepEqual(gone.filter((id) => !singletonIds.has(id) && !/^(BedrockLoggingBucket|CustomS3AutoDeleteObjectsCustomResourceProvider)/.test(id)), []);
  });
});

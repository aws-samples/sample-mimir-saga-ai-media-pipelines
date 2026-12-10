// Run: node --test scripts/tf-parity.test.js (from the repo root). Offline: synthetic
// CloudFormation templates and `terraform show -json` documents; the last test also
// reads cdk.out when a synth has run (CI runs it after `npx cdk synth --quiet`).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { kebab, normalizeString, actionsFromPolicy, extractCdk, extractTf, compare, formatTable, failureMessage, mockMatches, main, UNKNOWN } = require('./tf-parity');

const ASL = {
  StartAt: 'Go',
  States: { Go: { Type: 'Task', Resource: 'arn:aws:states:::lambda:invoke', Parameters: { FunctionName: 'FN', 'Payload.$': '$' }, End: true } },
};

// Minimal CDK-shaped stack: one named Lambda with its role and default policy, one
// state machine invoking it, a bucket, a table, a secret, an SSM parameter, an API
// with one POST method, and one AgentCore runtime. Plus a CDK plumbing Lambda.
function cdkTemplates() {
  const asl = JSON.stringify(ASL).split('"FN"');
  return {
    'MSAI-CoreStack': {
      Resources: {
        FnRoleAAAA1111: { Type: 'AWS::IAM::Role', Properties: { ManagedPolicyArns: [{ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':iam::aws:policy/service-role/AWSLambdaBasicExecutionRole']] }] }, Metadata: { 'aws:cdk:path': 'MSAI-CoreStack/Fn/ServiceRole/Resource' } },
        FnRolePolicyBBBB2222: { Type: 'AWS::IAM::Policy', Properties: { Roles: [{ Ref: 'FnRoleAAAA1111' }], PolicyDocument: { Statement: [{ Effect: 'Allow', Action: ['s3:GetObject', 'S3:PutObject'], Resource: '*' }] } } },
        FnCCCC3333: { Type: 'AWS::Lambda::Function', Properties: { FunctionName: 'msai-summarizer-handler', Runtime: 'nodejs24.x', MemorySize: 512, Timeout: 60, Role: { 'Fn::GetAtt': ['FnRoleAAAA1111', 'Arn'] }, Environment: { Variables: { TABLE: { Ref: 'TableDDDD4444' }, BUCKET: 'x' } }, Layers: [{ Ref: 'Layer' }] } },
        PlumbingRoleEEEE5555: { Type: 'AWS::IAM::Role', Properties: {}, Metadata: { 'aws:cdk:path': 'MSAI-CoreStack/Custom::S3AutoDeleteObjectsCustomResourceProvider/Role' } },
        PlumbingFFFF6666: { Type: 'AWS::Lambda::Function', Properties: { Runtime: 'nodejs22.x', Role: { 'Fn::GetAtt': ['PlumbingRoleEEEE5555', 'Arn'] } } },
        SmRole11112222: { Type: 'AWS::IAM::Role', Properties: {} },
        SmPolicy33334444: { Type: 'AWS::IAM::Policy', Properties: { Roles: [{ Ref: 'SmRole11112222' }], PolicyDocument: { Statement: { Effect: 'Allow', Action: 'lambda:InvokeFunction', Resource: '*' } } } },
        Sm55556666: { Type: 'AWS::StepFunctions::StateMachine', Properties: { StateMachineName: 'msai-summarize-content', RoleArn: { 'Fn::GetAtt': ['SmRole11112222', 'Arn'] }, DefinitionString: { 'Fn::Join': ['', [asl[0], '"', { 'Fn::GetAtt': ['FnCCCC3333', 'Arn'] }, '"', asl[1]]] } } },
        Bucket77778888: { Type: 'AWS::S3::Bucket', Properties: { BucketName: { 'Fn::Join': ['', ['msai-media-analysis-', { Ref: 'AWS::AccountId' }, '-', { Ref: 'AWS::Region' }]] } } },
        TableDDDD4444: { Type: 'AWS::DynamoDB::Table', Properties: { TableName: 'msai-saga-feed-items', BillingMode: 'PAY_PER_REQUEST', KeySchema: [{ AttributeName: 'title', KeyType: 'HASH' }] } },
        MimirApiKey796A9903: { Type: 'AWS::SecretsManager::Secret', Properties: {}, Metadata: { 'aws:cdk:path': 'MSAI-CoreStack/MimirApiKey/Resource' } },
        Param99990000: { Type: 'AWS::SSM::Parameter', Properties: { Name: '/infrastructure/vector-bucket-name', Type: 'String' } },
        Api12121212: { Type: 'AWS::ApiGateway::RestApi', Properties: { Name: 'Mimir Custom Actions API' }, Metadata: { 'aws:cdk:path': 'MSAI-CoreStack/MimirCustomActionsApi/Resource' } },
        ApiActions3434: { Type: 'AWS::ApiGateway::Resource', Properties: { ParentId: { 'Fn::GetAtt': ['Api12121212', 'RootResourceId'] }, PathPart: 'actions', RestApiId: { Ref: 'Api12121212' } } },
        ApiSum5656: { Type: 'AWS::ApiGateway::Resource', Properties: { ParentId: { Ref: 'ApiActions3434' }, PathPart: 'summarizer', RestApiId: { Ref: 'Api12121212' } } },
        ApiPost7878: { Type: 'AWS::ApiGateway::Method', Properties: { HttpMethod: 'POST', ResourceId: { Ref: 'ApiSum5656' }, RestApiId: { Ref: 'Api12121212' } } },
      },
    },
    'MSAI-SagaFeedsStack': {
      Resources: {
        // Same logical id as in CoreStack: lookups must stay per stack.
        MimirApiKey796A9903: { Type: 'AWS::SecretsManager::Secret', Properties: {}, Metadata: { 'aws:cdk:path': 'MSAI-SagaFeedsStack/MimirApiKey/Resource' } },
      },
    },
    'MSAI-AgentCoreStack': {
      Resources: {
        Runtime1: { Type: 'AWS::BedrockAgentCore::Runtime', Properties: { AgentRuntimeName: 'rough_cut_agent', ProtocolConfiguration: 'HTTP', NetworkConfiguration: { NetworkMode: 'PUBLIC' }, EnvironmentVariables: { AGENTCORE_MEMORY_ARN: 'x' } } },
      },
    },
    'MSAI-McpGatewayStack': {
      Resources: {
        McpGatewayTarget: { Type: 'AWS::BedrockAgentCore::GatewayTarget', Properties: { GatewayIdentifier: 'gw', Name: 'MimirSagaMcpServer' } },
      },
    },
  };
}

// A Terraform plan for the same resources under prefix "msaitf", in a module call.
function tfPlan(over = {}) {
  const fnArn = 'arn:aws:lambda:us-east-1:111122223333:function:msaitf-summarizer-handler';
  const asl = JSON.stringify({ ...ASL, States: { Go: { ...ASL.States.Go, Parameters: { 'Payload.$': '$', FunctionName: fnArn } } } });
  const rc = (type, name, after, unknown = {}, index) => ({
    address: `module.pipeline.${type}.${name}${index ? `["${index}"]` : ''}`, mode: 'managed', type, index,
    change: { actions: ['create'], after, after_unknown: unknown },
  });
  return {
    format_version: '1.2',
    resource_changes: [
      rc('aws_lambda_function', 'this', { function_name: 'msaitf-summarizer-handler', runtime: 'nodejs24.x', memory_size: 512, timeout: 60, environment: [{ variables: { BUCKET: 'x' } }], layers: [], ...over.lambda }, { environment: [{ variables: { TABLE: true } }], layers: [true], role: true, arn: true }, 'summarizer-handler'),
      rc('aws_iam_role', 'lambda', { name: 'msaitf-summarizer-handler-role' }, { arn: true }, 'summarizer-handler'),
      rc('aws_iam_role_policy', 'lambda', { role: 'msaitf-summarizer-handler-role', policy: JSON.stringify({ Statement: [{ Effect: 'Allow', Action: ['s3:getobject', 's3:putobject'], Resource: '*' }] }) }, {}, 'summarizer-handler'),
      rc('aws_iam_role_policy_attachment', 'lambda_basic', { role: 'msaitf-summarizer-handler-role', policy_arn: 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole' }, {}, 'summarizer-handler'),
      rc('aws_iam_role', 'sfn', { name: 'msaitf-summarize-content-sfn-role' }, { arn: true }, 'summarize-content'),
      rc('aws_iam_role_policy', 'sfn', { role: 'msaitf-summarize-content-sfn-role', policy: JSON.stringify({ Statement: [{ Effect: 'Allow', Action: ['lambda:InvokeFunction', ...(over.extraSfnAction ? [over.extraSfnAction] : [])], Resource: '*' }] }) }, {}, 'summarize-content'),
      rc('aws_sfn_state_machine', 'this', { name: 'msaitf-summarize-content', type: 'STANDARD', definition: over.definition || asl }, {}, 'summarize-content'),
      rc('aws_s3_bucket', 'this', { bucket: 'msaitf-media-analysis-111122223333-us-east-1' }, {}, 'media-analysis'),
      rc('aws_dynamodb_table', 'this', { name: 'msaitf-saga-feed-items', hash_key: 'title', billing_mode: 'PAY_PER_REQUEST' }, {}, 'saga-feed-items'),
      rc('aws_secretsmanager_secret', 'this', { name: 'msaitf-mimir-api-key' }, { arn: true }, 'mimir-api-key'),
      rc('aws_secretsmanager_secret', 'this', { name: 'msaitf-saga-feeds-mimir-api-key' }, { arn: true }, 'saga-feeds-mimir-api-key'),
      rc('aws_ssm_parameter', 'this', { name: '/msaitf/infrastructure/vector-bucket-name', type: 'String' }, {}, 'vector-bucket-name'),
      rc('aws_api_gateway_rest_api', 'actions', { name: 'msaitf-mimir-custom-actions-api' }, { id: true }),
      rc('aws_api_gateway_method', 'post', { http_method: 'POST' }, { rest_api_id: true, resource_id: true }),
      rc('aws_bedrockagentcore_agent_runtime', 'this', { agent_runtime_name: 'msaitf_rough_cut_agent', protocol_configuration: [{ server_protocol: 'HTTP' }], network_configuration: [{ network_mode: 'PUBLIC' }], environment_variables: { AGENTCORE_MEMORY_ARN: 'y' } }, {}, 'rough-cut-agent'),
      rc('aws_bedrockagentcore_gateway_target', 'mcp_server', { name: over.targetName || 'MimirSagaMcpServer' }, {}, 0),
      ...(over.extra || []),
    ],
  };
}

const OPTS = { tfPrefix: 'msaitf', tfSsmPrefix: '/msaitf' };
const run = (plan, allow) => compare(extractCdk(cdkTemplates()).model, extractTf(plan, OPTS).model, allow);
const mismatches = (r) => r.rows.filter((x) => x.status === 'mismatch').map((x) => x.id);

test('helpers: kebab-case, normalization and IAM action extraction', () => {
  assert.equal(kebab('SagaFeedsIngestionStateMachine'), 'saga-feeds-ingestion-state-machine');
  assert.equal(kebab('rough_cut_agent'), 'rough-cut-agent');
  assert.equal(
    normalizeString('arn:aws:lambda:us-west-2:123456789012:function:msaitf-x', 'msaitf'),
    'arn:PARTITION:lambda:REGION:ACCOUNT:function:PFX-x',
  );
  assert.equal(normalizeString('"arn:aws:secretsmanager:us-east-1:123456789012:secret:msai-mimir-api-key-AbC123"', 'msai'), '"<<secret:mimir-api-key>>"');
  assert.deepEqual(actionsFromPolicy({ Statement: { Effect: 'Deny', Action: 'S3:DeleteBucket' } }), ['deny:s3:deletebucket']);
});

test('CDK model: named Lambdas only, role owners, per-stack logical ids, resolved definitions', () => {
  const { model, gaps } = extractCdk(cdkTemplates());
  assert.deepEqual(Object.keys(model.lambda), ['summarizer-handler']);
  assert.deepEqual(model.lambda['summarizer-handler'], { runtime: 'nodejs24.x', architecture: 'x86_64', memory: 512, timeout: 60, env_keys: ['BUCKET', 'TABLE'], layers: 1, workflow: null });
  assert.deepEqual(model.iam['lambda:summarizer-handler'], ['managed:AWSLambdaBasicExecutionRole', 's3:getobject', 's3:putobject']);
  assert.deepEqual(model.iam['sfn:summarize-content'], ['lambda:invokefunction']);
  assert.deepEqual(Object.keys(model.iam).sort(), ['lambda:summarizer-handler', 'sfn:summarize-content'], 'plumbing role is not compared');
  assert.deepEqual(Object.keys(model.secret).sort(), ['mimir-api-key', 'saga-feeds-mimir-api-key']);
  assert.equal(gaps.length, 1);
  assert.match(model.sfn['summarize-content'].definition, /arn:PARTITION:lambda:REGION:ACCOUNT:function:PFX-summarizer-handler/);
  assert.deepEqual(Object.keys(model.s3), ['media-analysis']);
  assert.deepEqual(model.api['mimir-custom-actions-api'], ['POST /actions/summarizer']);
});

test('matching plan: no mismatches; plan-only unknowns are reported, not failed', () => {
  const r = run(tfPlan());
  assert.deepEqual(mismatches(r), []);
  assert.equal(r.failed, false);
  // API methods cannot be placed in a plan: reported as unknown.
  assert.deepEqual(r.rows.filter((x) => x.status === 'unknown').map((x) => x.id), ['api:?', 'api:mimir-custom-actions-api']);
  assert.match(formatTable(r), /0 mismatch\(es\), 0 allowed, 2 unknown at plan/);
});

test('MCP gateway target name is compared verbatim, so tool names match CDK', () => {
  assert.deepEqual(extractCdk(cdkTemplates()).model.mcp_gateway, { 'mcp-server': { target_name: 'MimirSagaMcpServer' } });
  assert.deepEqual(mismatches(run(tfPlan())), []);
  // The prefixed name Terraform used before gives different tool names.
  assert.deepEqual(mismatches(run(tfPlan({ targetName: 'msaitf-mcp-server' }))), ['mcp_gateway:mcp-server:target_name']);
});

test('differences are reported per field and fail the run', () => {
  const r = run(tfPlan({ lambda: { memory_size: 1024 }, extraSfnAction: 's3:ListBucket', definition: JSON.stringify(ASL) }), { aliases: {}, ignore: ['api:*'], notes: {} });
  assert.ok(r.failed);
  const ids = mismatches(r);
  assert.ok(ids.includes('lambda:summarizer-handler:memory'));
  assert.ok(ids.includes('iam:sfn:summarize-content'));
  assert.ok(ids.includes('sfn:summarize-content:definition'));
});

test('missing and extra resources, aliases and allowlist entries', () => {
  const extra = [{ address: 'module.pipeline.aws_s3_bucket.extra', mode: 'managed', type: 'aws_s3_bucket', change: { actions: ['create'], after: { bucket: 'msaitf-extra-111122223333-us-east-1' }, after_unknown: {} } }];
  const r = run(tfPlan({ extra }), { aliases: {}, ignore: ['api:*'], notes: {} });
  assert.deepEqual(mismatches(r), ['s3:extra']);
  const aliased = run(tfPlan({ extra }), { aliases: { s3: { extra: 'media-analysis' } }, ignore: ['api:*'], notes: {} });
  // Two TF buckets now map to one CDK key: the later wins, nothing is reported missing.
  assert.deepEqual(mismatches(aliased), []);
  const allowed = run(tfPlan({ extra }), { aliases: {}, ignore: ['api:*', 's3:extra'], notes: { 's3:extra': 'TF-only bucket' } });
  assert.equal(allowed.failed, false);
  assert.equal(allowed.rows.find((x) => x.id === 's3:extra').note, 'TF-only bucket');
});

test('unknown IAM policy and definition at plan time are "unknown", not mismatches', () => {
  const plan = tfPlan();
  for (const c of plan.resource_changes) {
    if (c.type === 'aws_iam_role_policy') { delete c.change.after.policy; c.change.after_unknown.policy = true; }
    if (c.type === 'aws_sfn_state_machine') { delete c.change.after.definition; c.change.after_unknown.definition = true; }
  }
  const r = run(plan, { aliases: {}, ignore: ['api:*'], notes: {} });
  assert.equal(r.failed, false);
  assert.ok(r.rows.some((x) => x.id === 'iam:lambda:summarizer-handler' && x.status === 'unknown'));
  assert.ok(r.rows.some((x) => x.id === 'sfn:summarize-content:definition' && x.status === 'unknown'));
});

test('state input: API paths rebuilt from ids, roles mapped by ARN', () => {
  const state = {
    values: {
      root_module: {
        child_modules: [{
          resources: [
            { mode: 'managed', type: 'aws_api_gateway_rest_api', address: 'a', values: { id: 'api1', name: 'msaitf-mimir-custom-actions-api' } },
            { mode: 'managed', type: 'aws_api_gateway_resource', address: 'b', values: { id: 'r2', path: '/actions/summarizer' } },
            { mode: 'managed', type: 'aws_api_gateway_method', address: 'c', values: { rest_api_id: 'api1', resource_id: 'r2', http_method: 'POST' } },
            { mode: 'managed', type: 'aws_lambda_function', address: 'd', values: { function_name: 'msaitf-summarizer-handler', runtime: 'nodejs24.x', role: 'arn:aws:iam::111122223333:role/anything' } },
            { mode: 'managed', type: 'aws_iam_role', address: 'e', values: { name: 'anything', arn: 'arn:aws:iam::111122223333:role/anything' } },
          ],
        }],
      },
    },
  };
  const { model } = extractTf(state, OPTS);
  assert.deepEqual(model.api, { 'mimir-custom-actions-api': ['POST /actions/summarizer'] });
  assert.deepEqual(model.iam, { 'lambda:summarizer-handler': [] });
});

test('CLI: exit codes 0, 1 and 2, table and --json output', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-parity-'));
  const cdkOut = path.join(dir, 'cdk.out');
  fs.mkdirSync(cdkOut);
  for (const [name, tpl] of Object.entries(cdkTemplates())) fs.writeFileSync(path.join(cdkOut, `${name}.template.json`), JSON.stringify(tpl));
  const good = path.join(dir, 'plan.json');
  const bad = path.join(dir, 'bad.json');
  const allow = path.join(dir, 'allow.json');
  fs.writeFileSync(good, JSON.stringify(tfPlan()));
  fs.writeFileSync(bad, JSON.stringify(tfPlan({ lambda: { timeout: 900 } })));
  fs.writeFileSync(allow, JSON.stringify({ ignore: ['api:*'] }));
  const sink = () => { const s = { text: '', write: (t) => { s.text += t; } }; return s; };
  const base = ['--cdk-out', cdkOut, '--tf-prefix', 'msaitf', '--tf-ssm-prefix', '/msaitf', '--allowlist', allow];
  assert.equal(main([...base, '--tf-json', good], sink()), 0);
  const o = sink();
  assert.equal(main([...base, '--tf-json', bad], o), 1);
  assert.match(o.text, /mismatch\s+lambda:summarizer-handler:timeout/);
  const j = sink();
  main([...base, '--tf-json', bad, '--json'], j);
  assert.equal(JSON.parse(j.text).failed, true);
  assert.equal(main(['--cdk-out', cdkOut], sink()), 2);
  assert.equal(main(['--cdk-out', path.join(dir, 'nope'), '--tf-json', good], sink()), 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

const CDK_OUT = process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out');
test('synthesized app: every state machine definition resolves without leftover tokens', { skip: !fs.existsSync(path.join(CDK_OUT, 'MSAI-CoreStack.template.json')) && 'no cdk.out: run npx cdk synth --quiet' }, () => {
  const templates = Object.fromEntries(
    fs.readdirSync(CDK_OUT).filter((f) => f.endsWith('.template.json')).map((f) => [f.replace(/\.template\.json$/, ''), JSON.parse(fs.readFileSync(path.join(CDK_OUT, f), 'utf-8'))]),
  );
  const { model } = extractCdk(templates);
  assert.ok(Object.keys(model.lambda).length >= 30, 'named Lambdas found');
  assert.ok(Object.keys(model.sfn).length >= 10, 'state machines found');
  for (const [k, v] of Object.entries(model.sfn)) {
    assert.doesNotMatch(v.definition, /<<(ref|getatt|fn)/, `${k} has an unresolved reference`);
  }
  assert.ok(UNKNOWN);
});

test('naming: AgentCore "_" names, service roles and the shipped allowlist', () => {
  const rc = (type, after) => ({ address: `x.${type}`, mode: 'managed', type, change: { actions: ['create'], after, after_unknown: {} } });
  const { model } = extractTf({
    resource_changes: [
      rc('aws_bedrockagentcore_agent_runtime', { agent_runtime_name: 'msaitf_xml_processor_agent' }),
      rc('aws_iam_role', { name: 'msaitf-transcribe-service-role' }),
      rc('aws_iam_role', { name: 'msaitf-summarize-content-sfn' }),
      rc('aws_sfn_state_machine', { name: 'msaitf-summarize-content', definition: '{}' }),
    ],
  }, OPTS);
  assert.deepEqual(Object.keys(model.agentcore), ['xml-processor-agent']);
  assert.deepEqual(Object.keys(model.iam).sort(), ['role:transcribe-service-role', 'sfn:summarize-content']);
  const allow = require('./tf-parity').loadAllowlist(path.join(__dirname, '..', 'terraform', 'tests', 'parity-allowlist.json'));
  for (const id of allow.ignore) assert.ok(allow.notes[id], `allowlist entry ${id} needs a note`);
});

test('plan-time unknowns: whole env maps, unplaced inline policies and secret versions are not mismatches', () => {
  const plan = tfPlan();
  const byIndex = (type, index) => plan.resource_changes.find((c) => c.type === type && c.index === index);
  // Lambda env map unknown as a whole (any value depends on a resource not created yet).
  const fn = byIndex('aws_lambda_function', 'summarizer-handler');
  fn.change.after.environment = [{}];
  fn.change.after_unknown.environment = [{ variables: true }];
  // Inline policy whose role reference is unknown: cannot be placed.
  const pol = byIndex('aws_iam_role_policy', 'summarizer-handler');
  delete pol.change.after.role;
  pol.change.after_unknown.role = true;
  pol.change.after_unknown.policy = true;
  delete pol.change.after.policy;
  // A generated secret's version whose secret_id is unknown: matched by resource name.
  plan.resource_changes.push({
    address: 'module.pipeline.aws_secretsmanager_secret_version.mimir_webhook_token', mode: 'managed', type: 'aws_secretsmanager_secret_version',
    change: { actions: ['create'], after: { secret_string_wo_version: 1 }, after_unknown: { secret_id: true } },
  });
  plan.resource_changes.push({
    address: 'module.pipeline.aws_secretsmanager_secret.this["mimir-webhook-token"]', mode: 'managed', type: 'aws_secretsmanager_secret', index: 'mimir-webhook-token',
    change: { actions: ['create'], after: { name: 'msaitf-mimir-webhook-token' }, after_unknown: { arn: true } },
  });
  const tf = extractTf(plan, OPTS).model;
  assert.equal(tf.lambda['summarizer-handler'].env_keys, UNKNOWN);
  assert.equal(tf.iam['lambda:summarizer-handler'], UNKNOWN);
  assert.equal(tf.secret['mimir-webhook-token'].generated, true);
  assert.equal(tf.secret['mimir-api-key'].generated, undefined, 'a secret without a version is not generated');
});

test('secret ARNs inside a JSONata expression normalize to the secret key', () => {
  const cdk = normalizeString("{% $merge([$states.input, {'k': 'arn:aws:secretsmanager:us-east-1:123456789012:secret:MimirApiKey796A9903'}]) %}", 'msai');
  const tf = normalizeString("{% $merge([$states.input, {'k': 'arn:aws:secretsmanager:us-east-1:123456789012:secret:msaitf-mimir-api-key-Xy12Zq'}]) %}", 'msaitf');
  assert.match(tf, /<<secret:mimir-api-key>>/);
  assert.doesNotMatch(tf, /Xy12Zq/);
  assert.ok(cdk.includes('<<secret:'), cdk);
});

// A plan from `terraform test` with mock_provider "aws": every role, function and
// API shares one mock ARN or id (tests/mocks/aws.tfmock.hcl), so roles are
// placed by name, API methods by their for_each key and definitions with
// --mocked-plan matching (scripts/tf-drift-check.sh).
function mockedPlan(over = {}) {
  const p = tfPlan(over);
  const mock = 'arn:aws:lambda:us-east-1:123456789012:function:mock';
  const rcs = p.resource_changes.filter((r) => !/api_gateway/.test(r.type));
  for (const r of rcs) {
    if (r.type === 'aws_lambda_function') { r.change.after.role = 'arn:aws:iam::123456789012:role/mock-role'; delete r.change.after_unknown.role; }
    if (r.type === 'aws_iam_role') { r.change.after.arn = 'arn:aws:iam::123456789012:role/mock-role'; r.change.after.id = r.change.after.name; r.change.after_unknown = {}; }
    if (r.type === 'aws_sfn_state_machine') r.change.after.definition = r.change.after.definition.replace(/arn:aws:lambda:[^"]+/, mock);
  }
  const rc = (type, index, after) => ({ address: `module.pipeline.${type}.this["${index}"]`, mode: 'managed', type, index, change: { actions: ['create'], after, after_unknown: {} } });
  const method = over.apiMethod || 'POST';
  rcs.push(
    rc('aws_api_gateway_rest_api', 'mimir-custom-actions-api', { id: 'mockapi123', name: 'Mimir Custom Actions API' }),
    rc('aws_api_gateway_rest_api', 'webhooks', { id: 'mockapi123', name: 'Other API' }),
    rc('aws_api_gateway_method', `mimir-custom-actions-api:/actions/summarizer:${method}`, { http_method: method, rest_api_id: 'mockapi123' }),
  );
  return { ...p, resource_changes: rcs };
}
const mockedRun = (plan, allow = {}) => {
  const cdk = extractCdk(cdkTemplates()).model;
  const tf = extractTf(plan, { ...OPTS, mockedPlan: true }).model;
  return compare(cdk, tf, { aliases: {}, ignore: ['api:other-api'], notes: {}, mockedPlan: true, ...allow });
};

test('mocked plan: shared mock ARNs place roles, API methods and definitions with no mismatch', () => {
  const r = mockedRun(mockedPlan());
  assert.deepEqual(mismatches(r), []);
  assert.deepEqual(r.rows.filter((x) => x.status === 'unknown'), []);
  // Without --mocked-plan the mock Lambda ARN in the definition is a difference.
  const plain = compare(extractCdk(cdkTemplates()).model, extractTf(mockedPlan(), OPTS).model, { aliases: {}, ignore: ['api:*'], notes: {} });
  assert.ok(mismatches(plain).includes('sfn:summarize-content:definition'));
});

test('mocked plan: a mock ARN matches only an ARN of its kind, not other text', () => {
  const cdk = '{"R":"arn:PARTITION:lambda:REGION:ACCOUNT:function:PFX-summarizer-handler","T":1}';
  assert.equal(mockMatches(cdk, '{"R":"arn:PARTITION:lambda:REGION:ACCOUNT:function:mock","T":1}'), true);
  assert.equal(mockMatches(cdk, '{"R":"arn:PARTITION:lambda:REGION:ACCOUNT:function:mock","T":2}'), false);
  assert.equal(mockMatches(cdk, '{"R":"arn:PARTITION:states:REGION:ACCOUNT:stateMachine:mock","T":1}'), false);
});

test('drift: a CDK-only env var or IAM action fails with a message naming the resource', () => {
  // The Terraform side lacks what CDK has: env var TABLE, IAM action s3:putobject.
  const plan = mockedPlan();
  const fn = plan.resource_changes.find((r) => r.type === 'aws_lambda_function');
  delete fn.change.after_unknown.environment;
  const pol = plan.resource_changes.find((r) => r.type === 'aws_iam_role_policy' && r.index === 'summarizer-handler');
  pol.change.after.policy = JSON.stringify({ Statement: [{ Effect: 'Allow', Action: ['s3:getobject'], Resource: '*' }] });
  const r = mockedRun(plan);
  assert.deepEqual(mismatches(r).sort(), ['iam:lambda:summarizer-handler', 'lambda:summarizer-handler:env_keys']);
  const msg = failureMessage(r);
  assert.match(msg, /^DRIFT: 2 CDK\/Terraform difference\(s\) outside the allowlist:$/m);
  assert.match(msg, /^ {2}lambda:summarizer-handler:env_keys: cdk=BUCKET,TABLE terraform=BUCKET$/m);
  assert.match(msg, /^ {2}iam:lambda:summarizer-handler: cdk=missing in tf: s3:putobject terraform=\(none\)$/m);
  assert.match(msg, /lib\/ \(CDK\) and terraform\/modules\//);
  assert.match(msg, /parity-allowlist\.json/);
  // An allowlist entry makes the same difference pass, and the message goes away.
  const ok = mockedRun(plan, { ignore: ['api:other-api', 'iam:lambda:summarizer-handler', 'lambda:summarizer-handler:env_keys'] });
  assert.equal(ok.failed, false);
  assert.equal(failureMessage(ok), '');
});

test('CLI --fail-on-unknown: an unknown value fails the run unless its id is allowlisted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-parity-'));
  const cdkOut = path.join(dir, 'cdk.out');
  fs.mkdirSync(cdkOut);
  for (const [name, tpl] of Object.entries(cdkTemplates())) fs.writeFileSync(path.join(cdkOut, `${name}.template.json`), JSON.stringify(tpl));
  const plan = path.join(dir, 'plan.json');
  const p = tfPlan();
  const sm = p.resource_changes.find((r) => r.type === 'aws_sfn_state_machine');
  sm.change.after_unknown = { definition: true };
  fs.writeFileSync(plan, JSON.stringify(p));
  const allow = path.join(dir, 'allow.json');
  fs.writeFileSync(allow, JSON.stringify({ ignore: ['api:*'] }));
  const out = () => { const s = { text: '', write: (t) => { s.text += t; } }; return s; };
  const base = ['--cdk-out', cdkOut, '--tf-json', plan, '--tf-prefix', 'msaitf', '--tf-ssm-prefix', '/msaitf', '--allowlist', allow];
  assert.equal(main(base, out()), 0);
  const o = out();
  assert.equal(main([...base, '--fail-on-unknown', '--fail-on-mismatch'], o), 1);
  assert.match(o.text, /^UNKNOWN: [^\n]*\n {2}sfn:summarize-content:definition$/m);
  fs.writeFileSync(allow, JSON.stringify({ ignore: ['api:*', 'sfn:summarize-content:definition'] }));
  assert.equal(main([...base, '--fail-on-unknown'], out()), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('workflow tag and Bedrock inference profiles are compared per resource', () => {
  const cdk = {
    'MSAI-CoreStack': {
      Resources: {
        Fn1: { Type: 'AWS::Lambda::Function', Properties: { FunctionName: 'msai-summarizer-handler', Runtime: 'nodejs24.x', Tags: [{ Key: 'MimirSagaWorkflow', Value: 'summarize' }, { Key: 'CostCenter', Value: '1' }] } },
        Prof1: { Type: 'AWS::Bedrock::ApplicationInferenceProfile', Properties: {
          InferenceProfileName: 'msai-summarize-nova-pro',
          ModelSource: { CopyFrom: { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':bedrock:', { Ref: 'AWS::Region' }, ':', { Ref: 'AWS::AccountId' }, ':inference-profile/us.amazon.nova-pro-v1:0']] } },
          Tags: [{ Key: 'MimirSagaWorkflow', Value: 'summarize' }],
        } },
      },
    },
  };
  const plan = (fnWf, profWf, model = 'us.amazon.nova-pro-v1:0') => ({
    resource_changes: [
      { mode: 'managed', type: 'aws_lambda_function', address: 'f', change: { actions: ['create'], after: { function_name: 'msaitf-summarizer-handler', runtime: 'nodejs24.x', tags: { MimirSagaWorkflow: fnWf } }, after_unknown: {} } },
      { mode: 'managed', type: 'aws_bedrock_inference_profile', address: 'p', change: { actions: ['create'], after: { name: 'msaitf-summarize-nova-pro', model_source: [{ copy_from: `arn:aws:bedrock:us-east-1:123456789012:inference-profile/${model}` }], tags: { MimirSagaWorkflow: profWf } }, after_unknown: {} } },
    ],
  });
  const cmp = (p) => compare(extractCdk(cdk).model, extractTf(p, { tfPrefix: 'msaitf' }).model).rows.filter((x) => x.status === 'mismatch').map((x) => x.id);
  assert.deepEqual(cmp(plan('summarize', 'summarize')), []);
  assert.deepEqual(cmp(plan('shared', 'summarize')), ['lambda:summarizer-handler:workflow']);
  assert.deepEqual(cmp(plan('summarize', 'chapterize', 'us.amazon.nova-lite-v1:0')), ['bedrock_profile:summarize-nova-pro:copy_from', 'bedrock_profile:summarize-nova-pro:workflow']);
});

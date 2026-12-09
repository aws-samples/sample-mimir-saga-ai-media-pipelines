// Run: node --test (from this directory, after `npm ci` at the repo root).
// The handler's two callers: a CloudFormation custom resource (CDK) and a
// Terraform aws_lambda_invocation with lifecycle_scope = "CRUD"; plus
// ActionSuffix. No network: Secrets Manager, Mimir (fetch) and the
// CloudFormation response (https) are mocked.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const https = require('https');
const { EventEmitter } = require('events');
const { SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');

const SECRETS = { 'arn:mimir': 'FAKE-MIMIR-KEY', 'arn:token': 'FAKE-TOKEN-' + 'x'.repeat(50) };
SecretsManagerClient.prototype.send = async (cmd) => ({ SecretString: SECRETS[cmd.input.SecretId] });

const MIMIR = 'https://mimir.example.test';
const API = 'https://abc123.execute-api.us-east-1.amazonaws.com/prod/';

let mimir;   // { actions: [...], webhooks: [...] } returned by the GETs
let calls;   // every Mimir request
let mimirUp;
global.fetch = async (url, opts) => {
  if (!mimirUp) throw new Error('connect ECONNREFUSED');
  const path = url.slice(MIMIR.length);
  calls.push({ method: opts.method, path, body: opts.body ? JSON.parse(opts.body) : null });
  let data = {};
  if (opts.method === 'GET' && path.endsWith('/webhooks')) data = mimir.webhooks;
  else if (opts.method === 'GET' && path.endsWith('/customActions')) data = mimir.actions;
  else if (opts.method === 'POST') data = { id: 'new-id' };
  return { status: 200, ok: true, text: async () => JSON.stringify(data) };
};

let cfnBodies;
https.request = (options, cb) => {
  const req = new EventEmitter();
  req.write = (b) => cfnBodies.push(JSON.parse(b));
  req.end = () => cb({ statusCode: 200 });
  return req;
};

beforeEach(() => {
  calls = [];
  cfnBodies = [];
  mimirUp = true;
  mimir = { actions: [], webhooks: [] };
  for (const level of ['log', 'warn', 'error', 'info']) console[level] = () => {};
});

const mod = require('./index');

const props = (extra = {}) => ({
  MimirApiKeySecretArn: 'arn:mimir',
  WebhookTokenSecretArn: 'arn:token',
  MimirBaseUrl: MIMIR,
  ActionsApiUrl: 'https://def456.execute-api.us-east-1.amazonaws.com/prod/actions/',
  WebhookApiUrl: API,
  EmbeddingsFilter: '',
  EmbeddingsWebhookEnabled: 'true',
  ...extra,
});
const tfEvent = (action, extra) => ({ ...props(extra), tf: { action, prev_input: null } });
const cfnEvent = (RequestType, extra) => ({
  RequestType,
  ResponseURL: 'https://cfn.example.test/response',
  StackId: 'stack', RequestId: 'req', LogicalResourceId: 'MimirIntegrationsRegistration',
  ResourceProperties: props(extra),
});
const posts = (kind) => calls.filter((c) => c.method === 'POST' && c.path.endsWith(`/${kind}`));
const deletes = () => calls.filter((c) => c.method === 'DELETE').map((c) => c.path.split('/').pop());

test('terraform create: registers and returns the result without a CloudFormation response', async () => {
  const result = await mod.handler(tfEvent('create'), {});
  assert.strictEqual(cfnBodies.length, 0);
  assert.strictEqual(result.status, 'ok');
  assert.strictEqual(result.operation, 'Create');
  assert.deepStrictEqual(result.warnings, []);
  assert.strictEqual(result.CustomActions.length, 7);
  assert.ok(result.CustomActions.every((a) => a.operation === 'created'));
  assert.deepStrictEqual(posts('webhooks').map((c) => c.body.label), ['Embed Video Content']);
  assert.ok(!JSON.stringify(result).includes(SECRETS['arn:token']), 'no secret in the result');
});

test('terraform update maps to Update', async () => {
  mimir.actions = [{ id: 'a1', externalId: 'summarizer' }];
  const result = await mod.handler(tfEvent('update'), {});
  assert.strictEqual(result.operation, 'Update');
  assert.strictEqual(result.CustomActions.find((a) => a.action === 'summarizer').operation, 'updated');
});

test('terraform delete removes only our actions and webhooks', async () => {
  mimir.actions = [{ id: 'a1', externalId: 'summarizer' }, { id: 'x1', externalId: 'someone-else' }];
  mimir.webhooks = [{ id: 'w1', label: 'Embed Video Content' }, { id: 'w2', label: 'Other' }];
  const result = await mod.handler(tfEvent('delete'), {});
  assert.strictEqual(result.status, 'ok');
  assert.strictEqual(result.operation, 'Delete');
  assert.deepStrictEqual(deletes(), ['a1', 'w1']);
  assert.strictEqual(cfnBodies.length, 0);
});

test('terraform: an error is a warning, not a failure', async () => {
  mimirUp = false;
  const result = await mod.handler(tfEvent('create'), {});
  assert.strictEqual(result.status, 'warning');
  assert.strictEqual(result.warnings.length, 1);
  assert.match(result.warnings[0], /ECONNREFUSED/);
});

test('terraform: an unknown action is a warning and touches nothing', async () => {
  const result = await mod.handler(tfEvent('read'), {});
  assert.strictEqual(result.status, 'warning');
  assert.strictEqual(calls.length, 0);
});

test('cloudformation path is unchanged: SUCCESS with Data, and SUCCESS with Warning on error', async () => {
  assert.strictEqual(await mod.handler(cfnEvent('Create'), {}), undefined);
  assert.strictEqual(cfnBodies.length, 1);
  assert.strictEqual(cfnBodies[0].Status, 'SUCCESS');
  assert.strictEqual(cfnBodies[0].Reason, 'Mimir integrations registered');
  assert.strictEqual(cfnBodies[0].PhysicalResourceId, 'mimir-integrations-registration');
  assert.strictEqual(JSON.parse(cfnBodies[0].Data.CustomActions).length, 7);

  mimirUp = false;
  await mod.handler(cfnEvent('Update'), {});
  assert.strictEqual(cfnBodies[1].Status, 'SUCCESS');
  assert.match(cfnBodies[1].Reason, /^Warning: .*ECONNREFUSED/);

  mimirUp = true;
  await mod.handler(cfnEvent('Delete'), {});
  assert.strictEqual(cfnBodies[2].Reason, 'Mimir integrations removed');
});

test('ActionSuffix is appended to externalIds, labels and embed webhook labels', async () => {
  const result = await mod.handler(tfEvent('create', {
    ActionSuffix: 'tf',
    EmbeddingsFilter: JSON.stringify({ field: 'station', values: ['A'] }),
  }), {});
  assert.strictEqual(result.status, 'ok');
  const actions = posts('customActions').map((c) => c.body);
  assert.ok(actions.every((a) => a.externalId.endsWith('-tf')));
  assert.ok(actions.some((a) => a.externalId === 'summarizer-tf' && a.label === 'Summarize (tf)'));
  assert.deepStrictEqual(posts('webhooks').map((c) => c.body.label), ['Embed Video Content (tf) [station=A]']);
});

test('ActionSuffix keeps two deployments apart in the same tenant', async () => {
  // The CDK deployment's actions and webhooks must survive the suffixed one's
  // register (stale-webhook cleanup) and delete.
  mimir.actions = [{ id: 'cdk-a', externalId: 'summarizer' }, { id: 'tf-a', externalId: 'summarizer-tf' }];
  mimir.webhooks = [
    { id: 'cdk-w', label: 'Embed Video Content' },
    { id: 'cdk-wf', label: 'Embed Video Content [station=A]' },
    { id: 'tf-w', label: 'Embed Video Content (tf)' },
  ];
  await mod.handler(tfEvent('update', { ActionSuffix: 'tf' }), {});
  assert.ok(!deletes().some((id) => id.startsWith('cdk-')));
  assert.ok(!calls.some((c) => c.method === 'PUT' && c.path.endsWith('/cdk-a')));

  calls = [];
  await mod.handler(tfEvent('delete', { ActionSuffix: 'tf' }), {});
  assert.deepStrictEqual(deletes(), ['tf-a', 'tf-w']);

  calls = [];
  await mod.handler(cfnEvent('Delete'), {});
  assert.deepStrictEqual(deletes(), ['cdk-a', 'cdk-w', 'cdk-wf']);
});

test('parseActionSuffix rejects unsafe values', () => {
  assert.strictEqual(mod.parseActionSuffix(undefined), '');
  assert.strictEqual(mod.parseActionSuffix(' tf-2 '), 'tf-2');
  for (const bad of ['TF', 'a b', '-x', 'x/y', 'x'.repeat(33)]) {
    assert.throws(() => mod.parseActionSuffix(bad), /ActionSuffix/, bad);
  }
});

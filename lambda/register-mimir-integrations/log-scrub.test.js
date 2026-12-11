// Run: node --test (from this directory, after `npm ci` at the repo root).
// Log lines never carry a pre-signed URL's query (X-Amz-*): the CloudFormation
// ResponseURL is pre-signed, so the event dump keeps host and path only, while
// the response still goes to the full URL. No network: Secrets Manager, Mimir
// (fetch) and the CloudFormation response (https) are mocked.
const { test } = require('node:test');
const assert = require('node:assert');
const https = require('https');
const util = require('node:util');
const { EventEmitter } = require('events');
const { SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');

SecretsManagerClient.prototype.send = async () => ({ SecretString: 'FAKE-MIMIR-KEY' });
global.fetch = async () => ({ status: 200, ok: true, text: async () => '[]' });

const cfnPaths = [];
https.request = (options, cb) => {
  cfnPaths.push(`${options.hostname}${options.path}`);
  const req = new EventEmitter();
  req.write = () => {};
  req.end = () => cb({ statusCode: 200 });
  return req;
};

const logs = [];
for (const k of ['log', 'info', 'warn', 'error']) {
  console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: null }))).join(' '));
}

const mod = require('./index');

test('the CloudFormation event is logged without the ResponseURL signature', async () => {
  const query = 'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc';
  await mod.handler({
    RequestType: 'Delete',
    ResponseURL: `https://cloudformation-custom-resource-response-useast1.s3.amazonaws.com/arn%3Astack/req?${query}`,
    StackId: 'stack', RequestId: 'req', LogicalResourceId: 'MimirIntegrationsRegistration',
    ResourceProperties: { MimirApiKeySecretArn: 'arn:mimir', MimirBaseUrl: 'https://mimir.example.test' },
  }, {});
  assert.deepStrictEqual(cfnPaths, [`cloudformation-custom-resource-response-useast1.s3.amazonaws.com/arn%3Astack/req?${query}`]);
  const text = logs.join('\n');
  assert.ok(text.includes('arn%3Astack/req?<query omitted>'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

// Run with: node --test scripts/sync-api-key-secrets.test.js
//
// A secret given by ARN (MimirApiKeySecretArn, SagaApiKeySecretArn,
// SagaApiUrlSecretArn) is the customer's own: sync-api-key-secrets.js must not
// write to it, whether the ARN is in parameters.json or in cdk.json context.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { SECRETS, ownedSecrets } = require('./sync-api-key-secrets');

const outputs = (list) => list.map((s) => s.output);
const arn = 'arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-AbCdEf';

describe('sync-api-key-secrets ownedSecrets', () => {
  it('owns all three secrets when no existing secret is given', () => {
    assert.deepEqual(outputs(ownedSecrets({ MimirApiKey: 'k' }, {})), outputs(SECRETS));
    assert.deepEqual(outputs(ownedSecrets({ MimirApiKeySecretArn: '' }, { mimirApiKeySecretArn: '  ' })), outputs(SECRETS));
  });

  it('skips each secret given by ARN in parameters.json', () => {
    assert.deepEqual(outputs(ownedSecrets({ MimirApiKeySecretArn: arn }, {})), ['SagaApiKeyArn', 'SagaApiUrlArn']);
    assert.deepEqual(outputs(ownedSecrets({ SagaApiKeySecretArn: arn, SagaApiUrlSecretArn: arn }, {})), ['MimirApiKeyArn']);
  });

  it('skips a secret given by ARN in cdk.json context, which wins over parameters.json', () => {
    assert.deepEqual(outputs(ownedSecrets({}, { sagaApiUrlSecretArn: arn })), ['MimirApiKeyArn', 'SagaApiKeyArn']);
    assert.deepEqual(outputs(ownedSecrets({ SagaApiUrlSecretArn: arn }, { sagaApiUrlSecretArn: '' })), outputs(SECRETS));
  });
});

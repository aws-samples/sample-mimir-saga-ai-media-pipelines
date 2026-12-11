// Run with: node --test   (from lambda/saga-action-handler)
//
// Log lines never carry a pre-signed URL's query (X-Amz-*): the request dump
// keeps host and path only. The SDK clients are in-process fakes (the API key
// does not match, so no execution starts); nothing touches AWS or Saga.
const { it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const util = require('node:util');

const fakes = {
  '@aws-sdk/client-sfn': {
    SFNClient: class { async send() { return { executionArn: 'arn:fake:execution:1' }; } },
    StartExecutionCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { return { SecretString: 'FAKE-ACTIONS-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const signed = (u) => `${u}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc`;
const CONTENT = signed('https://saga-content-x.s3.us-east-1.amazonaws.com/story-1/content.json');

const logs = [];
const levels = ['log', 'info', 'warn', 'error'];
const saved = levels.map((k) => [k, console[k]]);
let handler;

before(() => {
  for (const k of levels) console[k] = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : util.inspect(x, { depth: null }))).join(' '));
  ({ handler } = require('./index.js'));
});

after(() => {
  for (const [k, f] of saved) console[k] = f;
  Module._load = originalLoad;
});

it('logs the Saga request without pre-signed query strings', async () => {
  await handler({
    path: '/saga/rough-cut',
    headers: { 'x-api-key': 'wrong-key' },
    body: JSON.stringify({ event: 'customAction', story: { mId: 'story-1', mTitle: 'Story', contentUrl: CONTENT } }),
  });
  const text = logs.join('\n');
  assert.ok(text.includes('Saga action request:'), text);
  assert.ok(text.includes('https://saga-content-x.s3.us-east-1.amazonaws.com/story-1/content.json?<query omitted>'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

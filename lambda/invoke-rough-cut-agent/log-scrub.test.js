// Run with: node --test   (from lambda/invoke-rough-cut-agent)
//
// Log lines never carry a pre-signed URL's query (X-Amz-*): the event dump
// keeps host and path only, while the payload sent to the agent keeps the full
// URLs. AWS SDK clients are in-process fakes, so nothing touches AWS.
const { it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const util = require('node:util');

const invokes = [];
const fakes = {
  '@aws-sdk/client-bedrock-agentcore': {
    BedrockAgentCoreClient: class { async send(cmd) { invokes.push(cmd.input); return {}; } },
    InvokeAgentRuntimeCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-sfn': {
    SFNClient: class { async send() { return {}; } },
    SendTaskFailureCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-ssm': {
    SSMClient: class { async send() { return { Parameter: { Value: 'arn:fake:runtime/rough-cut' } }; } },
    GetParameterCommand: class { constructor(input) { this.input = input; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const signed = (u) => `${u}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc`;
const PROXY = signed('https://example-proxy-x.s3.us-east-1.amazonaws.com/item-1/proxy.mp4');
const TRANSCRIPT = signed('https://mimir-transcripts-x.s3.amazonaws.com/item-1/timed.json');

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

it('logs the event without pre-signed query strings and forwards the full URLs', async () => {
  await handler({
    TaskToken: 'tt', storyId: 's1', roughCutType: 'vo',
    storyContext: { story: {}, assets: [{ mimirItemId: 'item-1', proxyUrl: PROXY, timedTranscriptUrl: TRANSCRIPT }] },
  });
  assert.equal(invokes.length, 1);
  const payload = Buffer.from(invokes[0].payload).toString('utf-8');
  assert.ok(payload.includes(JSON.stringify(PROXY)) && payload.includes(JSON.stringify(TRANSCRIPT)), 'the agent still gets the full URLs');
  const text = logs.join('\n');
  assert.ok(text.includes('https://mimir-transcripts-x.s3.amazonaws.com/item-1/timed.json?<query omitted>'), text);
  assert.ok(!text.includes('X-Amz-'), text);
});

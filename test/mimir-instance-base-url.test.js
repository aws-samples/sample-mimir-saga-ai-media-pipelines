// Run with: npx cdk synth --quiet && node --test test/mimir-instance-base-url.test.js
//
// Every Lambda and AgentCore runtime that calls the Mimir API takes its base
// URL from one place: lib/mimir-api-base.ts, fed by MimirInstance.
// - The helper builds https://<instance>.mjoll.no, keeps us when the instance
//   is blank, and rejects a value that is not a plain hostname label.
// - The handlers that used to build the host from an argument nobody passed
//   (always us) now call MIMIR_API_BASE, and still call us when it is unset.
// - The synthesized templates set the same MIMIR_API_BASE on every
//   Mimir-calling function and the same MimirBaseUrl on the registration.
// The template checks read cdk.out (set CDK_OUT for another assembly) and
// expect https://us.mjoll.no; to check another instance, synth with
// `-c mimirInstance=eu -o <dir>` and run with CDK_OUT=<dir>
// EXPECTED_MIMIR_API_BASE=https://eu.mjoll.no.
// Secrets Manager and S3 are in-process fakes and fetch is stubbed, so
// nothing touches AWS or Mimir.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const { mimirApiBase } = require('../lib/mimir-api-base.ts');

describe('mimirApiBase (lib/mimir-api-base.ts)', () => {
  it('builds the host from the instance', () => {
    assert.equal(mimirApiBase('eu'), 'https://eu.mjoll.no');
    assert.equal(mimirApiBase('example-2'), 'https://example-2.mjoll.no');
  });

  it('keeps us when the instance is blank', () => {
    for (const v of [undefined, null, '', '  ']) assert.equal(mimirApiBase(v), 'https://us.mjoll.no');
  });

  it('trims and lowercases the instance', () => {
    assert.equal(mimirApiBase(' EU '), 'https://eu.mjoll.no');
  });

  it('rejects an instance that is not a plain hostname label', () => {
    for (const v of ['x@other.example/', 'eu.other.example', 'eu/', 'eu:443', 'e u', 'eu_1', '-eu', 'eu-', 'é', 'a'.repeat(64)]) {
      assert.throws(() => mimirApiBase(v), /MimirInstance must be/, JSON.stringify(v));
    }
  });

  it('lets MIMIR_API_BASE override the instance, https host only', () => {
    assert.equal(mimirApiBase('eu', 'https://mimir.example.test/'), 'https://mimir.example.test');
    assert.equal(mimirApiBase('eu', '  '), 'https://eu.mjoll.no');
    for (const v of ['http://mimir.example.test', 'https://mimir.example.test/api', 'https://user@mimir.example.test']) {
      assert.throws(() => mimirApiBase('us', v), /MIMIR_API_BASE must be/, v);
    }
  });
});

// ---- Handlers -------------------------------------------------------------

const fakes = {
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { return { SecretString: 'FAKE-MIMIR-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': {
    S3Client: class { async send() { return { ContentLength: 1 }; } },
    HeadObjectCommand: class { constructor(input) { this.input = input; } },
    GetObjectCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/s3-request-presigner': { getSignedUrl: async () => 'https://media.example.com/signed.mp4' },
};

const HANDLERS = {
  'mimir-details-handler': { id: 'item-1', mimirApiKey: 'k' },
  'mimir-logging-handler': { itemId: 'item-1', mimirApiKey: 'k', chapters: [{ title: 'One', startTime: 0, endTime: 1 }] },
  'item-change-webhook': { body: JSON.stringify({ event: 'item_changed', item: { id: 'item-1', title: 'Clip', doesItemHaveMedia: false } }) },
  'item-create-webhook': {
    item: { id: 'item-2' },
    titleExtraction: { extractedTitle: 'Clip' },
    sagaLookup: { Item: { mimirItemId: { S: 'item-1' }, slugline: { S: 'Clip' } } },
  },
  'mimir-asset-handler': {
    feedData: { actualMp4Key: 'in/clip.mp4', destinationBucket: 'bucket', title: 'Clip' },
    mappedFeedData: { provider: 'example', slugline: 'Clip' },
  },
};

let originalLoad;
let originalFetch;
let originalConsole;
let urls;

before(() => {
  originalLoad = Module._load;
  Module._load = function (request, ...rest) {
    return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
  };
  originalFetch = global.fetch;
  global.fetch = async (url) => {
    urls.push(String(url));
    return { ok: false, status: 500, statusText: 'stub', json: async () => ({}), text: async () => '' };
  };
  originalConsole = { log: console.log, error: console.error, warn: console.warn };
  process.env.MIMIR_API_KEY_SECRET_ARN = 'arn:fake:secret:mimir';
});

after(() => {
  Module._load = originalLoad;
  global.fetch = originalFetch;
  Object.assign(console, originalConsole);
  delete process.env.MIMIR_API_BASE;
});

// Loads a fresh copy of the handler with MIMIR_API_BASE set (or unset), runs
// it until it fails on the stubbed 500, and returns the Mimir URLs it called.
async function mimirCallsOf(dir, base) {
  const file = require.resolve(path.join(__dirname, '..', 'lambda', dir, 'index.js'));
  delete require.cache[file];
  if (base === undefined) delete process.env.MIMIR_API_BASE;
  else process.env.MIMIR_API_BASE = base;
  urls = [];
  const { handler } = require(file);
  console.log = console.error = console.warn = () => {};
  try {
    await handler(structuredClone(HANDLERS[dir]));
  } catch { /* the stubbed 500 */ } finally {
    Object.assign(console, originalConsole);
  }
  return urls.map((u) => new URL(u).origin);
}

describe('Mimir-calling handlers follow MIMIR_API_BASE', () => {
  for (const dir of Object.keys(HANDLERS)) {
    it(`${dir}: a non-us instance calls that host, unset stays us`, async () => {
      const eu = await mimirCallsOf(dir, 'https://eu.mjoll.no');
      assert.ok(eu.length > 0, 'handler made no Mimir call');
      assert.deepEqual([...new Set(eu)], ['https://eu.mjoll.no']);
      const dflt = await mimirCallsOf(dir, undefined);
      assert.ok(dflt.length > 0, 'handler made no Mimir call');
      assert.deepEqual([...new Set(dflt)], ['https://us.mjoll.no']);
    });
  }
});

// ---- Synthesized templates --------------------------------------------------

const CDK_OUT = process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out');
const EXPECTED = process.env.EXPECTED_MIMIR_API_BASE || 'https://us.mjoll.no';

// Every function whose code calls the Mimir REST API.
const MIMIR_FUNCTIONS = {
  'MSAI-CoreStack': [
    'msai-mimir-details-handler-infra', 'msai-mimir-asset-handler-infra', 'msai-summarizer-handler-infra',
    'msai-mimir-update-handler-infra', 'msai-chapterize-handler', 'msai-mimir-logging-handler',
    'msai-transcribe-handler', 'msai-item-change-webhook', 'msai-item-create-webhook',
    'msai-story-context-handler', 'msai-classify-clip-handler', 'msai-story-research-handler',
    'msai-vertical-reframe-handler',
  ],
  'MSAI-SagaFeedsStack': ['msai-mimir-asset-handler', 'msai-mimir-details-handler', 'msai-update-mimir-title'],
};
const MIMIR_RUNTIMES = ['msai_rough_cut_agent', 'msai_mimir_mcp_server'];

function resourcesOf(stack) {
  const file = path.join(CDK_OUT, `${stack}.template.json`);
  assert.ok(fs.existsSync(file), `${file} not found: run \`npx cdk synth --quiet\` first`);
  return Object.values(JSON.parse(fs.readFileSync(file, 'utf-8')).Resources);
}

describe(`templates: Mimir base URL is ${EXPECTED} everywhere (synth)`, () => {
  for (const [stack, names] of Object.entries(MIMIR_FUNCTIONS)) {
    it(`${stack}: every Mimir-calling function has MIMIR_API_BASE`, () => {
      const fns = resourcesOf(stack).filter((r) => r.Type === 'AWS::Lambda::Function');
      for (const name of names) {
        const fn = fns.find((r) => r.Properties.FunctionName === name);
        assert.ok(fn, `${name} not found`);
        assert.equal(fn.Properties.Environment?.Variables?.MIMIR_API_BASE, EXPECTED, name);
      }
      // No function carries a different Mimir host.
      for (const fn of fns) {
        const v = fn.Properties.Environment?.Variables?.MIMIR_API_BASE;
        if (v !== undefined) assert.equal(v, EXPECTED, fn.Properties.FunctionName);
      }
    });
  }

  it('MSAI-CoreStack: the integrations registration uses the same MimirBaseUrl', () => {
    const cr = resourcesOf('MSAI-CoreStack').filter((r) => r.Properties?.MimirBaseUrl !== undefined);
    assert.equal(cr.length, 1);
    assert.equal(cr[0].Properties.MimirBaseUrl, EXPECTED);
  });

  it('MSAI-AgentCoreStack: Mimir-calling runtimes have MIMIR_API_BASE', () => {
    const runtimes = resourcesOf('MSAI-AgentCoreStack').filter((r) => r.Type === 'AWS::BedrockAgentCore::Runtime');
    for (const name of MIMIR_RUNTIMES) {
      const rt = runtimes.find((r) => r.Properties.AgentRuntimeName === name);
      assert.ok(rt, `${name} not found`);
      assert.equal(rt.Properties.EnvironmentVariables?.MIMIR_API_BASE, EXPECTED, name);
    }
  });
});

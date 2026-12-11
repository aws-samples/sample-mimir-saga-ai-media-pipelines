// Run with: npm ci && node --test   (from lambda/vertical-reframe-handler)
//
// - Every action throws on a real error (a failed Mimir create or upload, a
//   MediaConvert error, an unknown action), so the state machine's catch marks
//   the item or aspect ratio failed. It used to return {status: 'error'},
//   which nothing read.
// - A finished upload whose relation, add-to-story or metadata write failed,
//   or whose original item could not be read, still returns status complete,
//   with one `warnings` entry per failed step. A clean upload has no
//   `warnings` key.
// MediaConvert, S3 and Secrets Manager are in-process fakes and fetch is
// stubbed per request, so nothing touches AWS or Mimir.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let createJob;
const fakes = {
  '@aws-sdk/client-mediaconvert': {
    MediaConvertClient: class { async send(cmd) { return createJob(cmd); } },
    CreateJobCommand: class { constructor(input) { this.input = input; } },
    GetJobCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { return { SecretString: 'FAKE-MIMIR-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': {
    S3Client: class { async send() { return { ContentLength: 1234, Body: 'BYTES' }; } },
    PutObjectCommand: class { constructor(input) { this.input = input; } },
    HeadObjectCommand: class { constructor(input) { this.input = input; } },
    GetObjectCommand: class { constructor(input) { this.input = input; } },
    CopyObjectCommand: class { constructor(input) { this.input = input; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const ITEM_ID = '00000000-0000-4000-8000-000000000004';
const NEW_ID = '00000000-0000-4000-8000-0000000000aa';
const STORY_ID = '00000000-0000-4000-8000-0000000000bb';
const upload = () => ({
  action: 'upload', itemId: ITEM_ID, storyId: STORY_ID, mimirApiKey: 'k',
  outputUri: 's3://out-bucket/item/composited/clip_9-16.mp4', aspectRatio: '9:16', title: 'Clip',
});

// Status per step; 200 unless a test overrides it.
let status;
const respond = (code, body = {}) => ({
  ok: code >= 200 && code < 300, status: code, statusText: `status ${code}`,
  json: async () => body, text: async () => 'nope',
});
function route(url, method) {
  if (url.startsWith('https://signed.example/')) return ['signedPut', {}];
  if (method === 'GET' && url.endsWith(`/items/${ITEM_ID}`)) return ['original', { metadata: { formId: 'default', formData: { default_title: 'Clip' } } }];
  if (method === 'POST' && url.endsWith('/api/v1/items')) return ['create', { id: NEW_ID }];
  if (method === 'PUT' && url.endsWith(`/items/${NEW_ID}/upload`)) return ['lock', { uploadSignedUrl: 'https://signed.example/put' }];
  if (method === 'POST' && url.includes('/relations/related')) return ['relation', {}];
  if (method === 'POST' && url.endsWith(`/stories/${STORY_ID}/items`)) return ['story', {}];
  if (method === 'PATCH' && url.endsWith(`/itemMetadata/${NEW_ID}`)) return ['metadata', {}];
  throw new Error(`unexpected request ${method} ${url}`);
}

let handler;
const originalFetch = global.fetch;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);

before(() => {
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  status = {};
  global.fetch = async (url, init = {}) => {
    const [step, body] = route(String(url), init.method || 'GET');
    return respond(status[step] ?? 200, body);
  };
});
after(() => {
  global.fetch = originalFetch;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

describe('vertical-reframe-handler upload', () => {
  it('returns status complete and no warnings key when every step works', async () => {
    const out = await handler(upload());
    assert.equal(out.status, 'complete');
    assert.equal(out.newItemId, NEW_ID);
    assert.equal(out.warnings, undefined);
  });

  it('returns warnings for a failed add-to-story and metadata write, still complete', async () => {
    status.story = 403;
    status.metadata = 500;
    const out = await handler(upload());
    assert.equal(out.status, 'complete');
    assert.deepEqual(out.warnings, [
      `add to story ${STORY_ID} failed: 403`,
      'metadata write failed: 500 status 500',
    ]);
  });

  it('returns warnings for a failed relation and original item read', async () => {
    status.relation = 409;
    status.original = 404;
    const out = await handler(upload());
    assert.equal(out.status, 'complete');
    assert.deepEqual(out.warnings, [
      'original item fetch failed: 404 status 404',
      `relation to ${ITEM_ID} failed: 409`,
    ]);
  });

  it('throws when the Mimir item cannot be created', async () => {
    status.create = 500;
    await assert.rejects(handler(upload()), /Mimir create item failed: 500/);
  });

  it('throws when the upload to Mimir fails', async () => {
    status.signedPut = 503;
    await assert.rejects(handler(upload()), /Upload to Mimir failed: 503/);
  });
});

describe('vertical-reframe-handler other actions', () => {
  it('throws a MediaConvert error from start instead of returning status error', async () => {
    createJob = () => { throw Object.assign(new Error('Invalid aspect ratio'), { name: 'BadRequestException' }); };
    const ev = {
      action: 'start', aspectRatio: '9:16',
      itemDetails: { id: ITEM_ID, itemType: 'video', mimirDetails: { storage: { s3: { uri: 's3://src/a.mp4' } } } },
    };
    await assert.rejects(handler(ev), { name: 'BadRequestException' });
  });

  for (const [action, extra] of [['start', {}], ['start', { fullCanvas: true }], ['start-overlay-only', {}]]) {
    it(`${action}${extra.fullCanvas ? ' (full canvas)' : ''}: an unsupported aspect ratio throws UnsupportedAspectRatio and starts no job`, async () => {
      let jobs = 0;
      createJob = () => { jobs += 1; return { Job: { Id: 'job-1', Status: 'SUBMITTED' } }; };
      const ev = {
        action, aspectRatio: '2:3', ...extra,
        itemDetails: { id: ITEM_ID, itemType: 'video', mimirDetails: { storage: { s3: { uri: 's3://src/a.mp4' } } } },
        itemId: ITEM_ID, croppedVideoUri: 's3://out/a.mp4', overlayS3Uri: 's3://out/o.mov',
      };
      await assert.rejects(handler(ev), (err) => {
        assert.equal(err.name, 'UnsupportedAspectRatio');
        assert.match(err.message, /"2:3" is not supported\. Supported: 9:16, 1:1, 4:5, 16:9/);
        return true;
      });
      assert.equal(jobs, 0);
    });
  }

  it('throws for an unknown action', async () => {
    await assert.rejects(handler({ action: 'nope' }), /Unknown action: nope/);
  });

  it('still returns skipped for a non-video item', async () => {
    const out = await handler({ action: 'start', itemDetails: { id: ITEM_ID, itemType: 'audio' } });
    assert.equal(out.status, 'skipped');
  });

  it('logs the event without pre-signed query strings', async () => {
    const lines = [];
    console.log = (...a) => { lines.push(a.map(String).join(' ')); };
    try {
      await handler({ action: 'start', itemDetails: {
        id: ITEM_ID, itemType: 'audio',
        proxyUrl: 'https://b-1.s3.us-east-1.amazonaws.com/i/proxy_1.mp4?X-Amz-Signature=abc',
        highResUrl: 'https://b-2.s3.amazonaws.com/o.mov?X-Amz-Security-Token=t',
      } });
    } finally {
      console.log = () => {};
    }
    assert.ok(lines.some((l) => l.includes('proxy_1.mp4?<query omitted>')), lines.join('\n'));
    assert.ok(lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));
  });
});

describe('vertical-reframe-handler cost allocation tags', () => {
  const keys = ['COST_ALLOCATION_TAGS', 'WORKFLOW_TAG_KEY', 'COST_WORKFLOW'];
  const saved = {};
  beforeEach(() => { for (const k of keys) saved[k] = process.env[k]; });
  const restore = () => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
  const startEvent = (extra = {}) => ({
    action: 'start', aspectRatio: '9:16', ...extra,
    itemDetails: { id: ITEM_ID, itemType: 'video', mimirDetails: { storage: { s3: { uri: 's3://src/a.mp4' } } } },
  });

  it('tags the smart-crop and overlay jobs with the deployment tags and the calling workflow', async () => {
    process.env.COST_ALLOCATION_TAGS = JSON.stringify({ CostCenter: 'msai-test' });
    process.env.WORKFLOW_TAG_KEY = 'MimirSagaWorkflow';
    process.env.COST_WORKFLOW = 'shared';
    const jobs = [];
    createJob = (cmd) => { jobs.push(cmd.input); return { Job: { Id: 'job-1', Status: 'SUBMITTED' } }; };
    await handler(startEvent({ costWorkflow: 'reframe-graphics' }));
    await handler({ action: 'start-overlay-only', costWorkflow: 'reframe-graphics', aspectRatio: '9:16', itemId: ITEM_ID, croppedVideoUri: 's3://out/a.mp4', overlayS3Uri: 's3://out/o.mov' });
    restore();
    assert.equal(jobs.length, 2);
    for (const j of jobs) assert.deepEqual(j.Tags, { CostCenter: 'msai-test', MimirSagaWorkflow: 'reframe-graphics' });
  });

  it('sends no Tags when cost allocation is not configured', async () => {
    for (const k of keys) delete process.env[k];
    let input;
    createJob = (cmd) => { input = cmd.input; return { Job: { Id: 'job-1', Status: 'SUBMITTED' } }; };
    await handler(startEvent({ costWorkflow: 'vertical-reframe' }));
    restore();
    assert.equal(input.Tags, undefined);
  });
});

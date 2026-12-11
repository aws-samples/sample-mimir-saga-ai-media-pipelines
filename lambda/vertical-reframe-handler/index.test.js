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
// Every S3 command sent, and the answer to each (default: an object exists).
let s3Calls = [];
let s3Send = () => ({ ContentLength: 1234, Body: 'BYTES' });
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
    S3Client: class { async send(cmd) { s3Calls.push(cmd); return s3Send(cmd); } },
    PutObjectCommand: class { constructor(input) { this.input = input; this.name = 'PutObject'; } },
    HeadObjectCommand: class { constructor(input) { this.input = input; this.name = 'HeadObject'; } },
    GetObjectCommand: class { constructor(input) { this.input = input; this.name = 'GetObject'; } },
    CopyObjectCommand: class { constructor(input) { this.input = input; this.name = 'CopyObject'; } },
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
// The original item Mimir returns, Mimir's upload location list, and the
// request bodies sent per step.
let originalItem;
let uploadLocations;
let sent;
const respond = (code, body = {}) => ({
  ok: code >= 200 && code < 300, status: code, statusText: `status ${code}`,
  json: async () => body, text: async () => 'nope',
  arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
});
function route(url, method) {
  if (url.startsWith('https://signed.example/')) return ['signedPut', {}];
  if (/^https:\/\/[^/]*amazonaws\.com\//.test(url) || url.startsWith('https://cdn.example/')) return ['video', {}];
  if (method === 'GET' && url.endsWith('/config/api/v1/config/uploadLocations')) return ['locations', uploadLocations];
  if (method === 'GET' && url.endsWith(`/items/${ITEM_ID}`)) return ['original', originalItem];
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
  sent = {};
  s3Calls = [];
  s3Send = () => ({ ContentLength: 1234, Body: 'BYTES' });
  originalItem = { metadata: { formId: 'default', formData: { default_title: 'Clip' } } };
  uploadLocations = [];
  global.fetch = async (url, init = {}) => {
    const [step, body] = route(String(url), init.method || 'GET');
    const json = (init.headers || {})['Content-Type'] === 'application/json';
    (sent[step] = sent[step] || []).push(json ? JSON.parse(init.body) : null);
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

// The content type field ID is unique per Mimir tenant (made-up IDs here).
describe('vertical-reframe-handler upload: social-post content type tag', () => {
  const FIELD = '11111111-aaaa-4bbb-8ccc-000000000001';
  const KEYS = ['MIMIR_CONTENT_TYPE_FIELD_ID', 'MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE'];
  const saved = {};
  let logs;
  beforeEach(() => {
    for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    logs = [];
    console.log = (...a) => logs.push(a.join(' '));
    originalItem = { metadata: { formId: 'default', formData: { default_title: 'Clip', [FIELD]: 'Raw', station: 'x' } } };
  });
  after(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    console.log = () => {};
  });
  const written = () => sent.metadata[0].metadataDelta.formData;

  it('blank MIMIR_CONTENT_TYPE_FIELD_ID: copies the metadata, no tag, logs why', async () => {
    const out = await handler(upload());
    assert.equal(out.status, 'complete');
    assert.equal(written()[FIELD], 'Raw', 'the source value is kept');
    assert.equal(written().station, 'x');
    assert.ok(logs.includes('Skipping the social-post content type tag: MimirContentTypeFieldId not set'), logs.join('\n'));
  });

  it('set: writes 02_social_post (the default value) into that field', async () => {
    process.env.MIMIR_CONTENT_TYPE_FIELD_ID = FIELD;
    await handler(upload());
    assert.equal(written()[FIELD], '02_social_post');
    assert.equal(written().station, 'x');
    assert.ok(!logs.some((l) => l.startsWith('Skipping the social-post')));
  });

  it('honours a custom MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE', async () => {
    process.env.MIMIR_CONTENT_TYPE_FIELD_ID = FIELD;
    process.env.MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE = 'social_clip';
    await handler(upload());
    assert.equal(written()[FIELD], 'social_clip');
    assert.ok(!logs.some((l) => l.includes('FAKE-MIMIR-KEY')));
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

describe('vertical-reframe-handler start: reading the original in place', () => {
  const HIGHRES = 'https://example-upload-stna-1234-us-east-1.s3.us-east-1.amazonaws.com/upload/News%20Clips/STNA/Clip_1.mp4?X-Amz-Signature=sig&X-Amz-Credential=cred';
  const PROXY = 'https://example-proxy-stna-1234-us-east-1.s3.us-east-1.amazonaws.com/proxy/p_1.mp4?X-Amz-Signature=sig';
  const saved = {};
  beforeEach(() => {
    saved.b = process.env.SOURCE_MEDIA_BUCKETS;
    saved.s = process.env.VIDEO_STAGING_BUCKET;
    process.env.SOURCE_MEDIA_BUCKETS = JSON.stringify(['example-upload-*']);
    createJob = (cmd) => { jobs.push(cmd.input); return { Job: { Id: 'job-1', Status: 'SUBMITTED' } }; };
    jobs = [];
  });
  after(() => { if (saved.b === undefined) delete process.env.SOURCE_MEDIA_BUCKETS; else process.env.SOURCE_MEDIA_BUCKETS = saved.b; });
  let jobs = [];
  const start = (mimirDetails, extra = {}) => handler({
    action: 'start', aspectRatio: '1:1', ...extra,
    itemDetails: { id: ITEM_ID, itemType: 'video' },
    mimirDetails: { originalFileName: 'Clip_1.mp4', ...mimirDetails },
  });
  const names = () => s3Calls.map((c) => c.name);
  const fileInput = () => jobs[0].Settings.Inputs[0].FileInput;

  it('reads a listed original in place: FileInput is s3://bucket/key, nothing downloaded or written', async () => {
    const out = await start({ highRes: HIGHRES, proxy: PROXY });
    assert.equal(out.videoSource, 'direct-s3');
    assert.equal(fileInput(), 's3://example-upload-stna-1234-us-east-1/upload/News Clips/STNA/Clip_1.mp4');
    assert.deepEqual(names(), ['HeadObject']);
    assert.deepEqual(s3Calls[0].input, { Bucket: 'example-upload-stna-1234-us-east-1', Key: 'upload/News Clips/STNA/Clip_1.mp4' });
    assert.equal(sent.video, undefined, 'no download');
    const destination = jobs[0].Settings.OutputGroups[0].OutputGroupSettings.FileGroupSettings.Destination;
    assert.ok(!destination.includes('example-upload-'), 'output stays in our bucket');
  });

  it('blank SOURCE_MEDIA_BUCKETS: downloads the highRes and stages it, no HeadObject (as before)', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '[]';
    const out = await start({ highRes: HIGHRES, proxy: PROXY });
    assert.equal(out.videoSource, 'staged-from-highres');
    assert.deepEqual(names(), ['PutObject']);
    assert.equal(sent.video.length, 1);
    assert.match(fileInput(), /\/vertical-reframe\/input\//);
  });

  it('an unlisted bucket is downloaded, with no HeadObject', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = JSON.stringify(['media-archive']);
    const out = await start({ highRes: HIGHRES });
    assert.equal(out.videoSource, 'staged-from-highres');
    assert.deepEqual(names(), ['PutObject']);
  });

  it('HeadObject 403 falls back to the download', async () => {
    s3Send = (cmd) => {
      if (cmd.name === 'HeadObject') throw Object.assign(new Error('Forbidden'), { name: '403' });
      return {};
    };
    const out = await start({ highRes: HIGHRES });
    assert.equal(out.videoSource, 'staged-from-highres');
    assert.deepEqual(names(), ['HeadObject', 'PutObject']);
    assert.equal(sent.video.length, 1);
  });

  it('forceStage (the state machine retry) downloads without trying the original', async () => {
    const out = await start({ highRes: HIGHRES }, { forceStage: true });
    assert.equal(out.videoSource, 'staged-from-highres');
    assert.deepEqual(names(), ['PutObject']);
  });

  it('never swaps an existing highRes for an in-place proxy', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = JSON.stringify(['example-upload-*', 'example-proxy-*']);
    const out = await start({ highRes: 'https://cdn.example/clip.mp4?token=t', proxy: PROXY });
    assert.equal(out.videoSource, 'staged-from-highres');
    assert.deepEqual(names(), ['PutObject']);
  });

  it('with no highRes yet, a listed proxy is read in place', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = JSON.stringify(['example-proxy-*']);
    const out = await start({ proxy: PROXY });
    assert.equal(out.videoSource, 'direct-s3');
    assert.equal(fileInput(), 's3://example-proxy-stna-1234-us-east-1/proxy/p_1.mp4');
  });

  it('a format MediaConvert does not read is downloaded', async () => {
    const out = await start({ highRes: HIGHRES.replace('Clip_1.mp4', 'Clip_1.r3d') });
    assert.equal(out.videoSource, 'staged-from-highres');
    assert.deepEqual(names(), ['PutObject']);
  });

  it('an item with no highRes or proxy (a live recording) fails with a clear error', async () => {
    await assert.rejects(start({}), /Mimir item .* has no video file to reframe \(no highRes or proxy URL/);
  });

  it('poll echoes videoSource for the retry check', async () => {
    createJob = () => ({ Job: { Id: 'job-1', Status: 'ERROR', ErrorMessage: 'Access denied' } });
    const out = await handler({ action: 'poll', jobId: 'job-1', id: ITEM_ID, title: 't', outputUri: 's3://o/x.mp4', aspectRatio: '1:1', videoSource: 'direct-s3' });
    assert.equal(out.status, 'ERROR');
    assert.equal(out.videoSource, 'direct-s3');
  });

  it('logs no pre-signed query strings on either path', async () => {
    const lines = [];
    console.log = (...a) => { lines.push(a.map(String).join(' ')); };
    try {
      await start({ highRes: HIGHRES });
      s3Send = (cmd) => { if (cmd.name === 'HeadObject') throw Object.assign(new Error('x'), { name: 'AccessDenied' }); return {}; };
      await start({ highRes: HIGHRES });
    } finally {
      console.log = () => {};
    }
    assert.ok(lines.some((l) => l.includes('source: direct-s3')), lines.join('\n'));
    assert.ok(lines.some((l) => l.includes('source: staged-from-highres')), lines.join('\n'));
    assert.ok(lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));
  });
});

describe('vertical-reframe-handler upload: folder and upload location of the original', () => {
  // Made-up buckets and ids. The list entries carry a fake accessKey, as
  // Mimir's do, to prove it is never logged.
  const UP_A = 'example-upload-stna-1234-us-east-1';
  const LIVE_A = 'example-proxy-stna-1234-us-east-1';
  const LOC_A = { id: '11111111-1111-4111-8111-111111111111', sourceBucket: UP_A, sourceKeyPrefix: 'upload/', isDisabled: false, accessKey: 'AKIA-NEVER-LOGGED' };
  const LOC_B = { id: '22222222-2222-4222-8222-222222222222', sourceBucket: 'example-upload-stnb-5678-us-east-1', sourceKeyPrefix: 'upload/', isDisabled: false };
  const lock = () => sent.lock[0];
  const create = () => sent.create[0];
  const saved = {};
  beforeEach(() => {
    saved.b = process.env.SOURCE_MEDIA_BUCKETS;
    process.env.SOURCE_MEDIA_BUCKETS = JSON.stringify(['example-upload-*', 'example-proxy-*']);
  });
  after(() => { if (saved.b === undefined) delete process.env.SOURCE_MEDIA_BUCKETS; else process.env.SOURCE_MEDIA_BUCKETS = saved.b; });
  const capture = async (kind, fn) => {
    const lines = [];
    console[kind] = (...a) => { lines.push(a.map(String).join(' ')); };
    try { await fn(); } finally { console[kind] = () => {}; }
    return lines;
  };

  it('uses a valid ingestSourceStorageId and the original folders; never sends a non-existent uploadLocationId', async () => {
    originalItem = { ...originalItem, ingestSourceS3Bucket: UP_A, ingestSourceKey: 'upload/x.mp4', ingestSourceStorageId: LOC_A.id, uploadLocationId: LOC_B.id, folderParents: ['folder-1'] };
    uploadLocations = [LOC_B, LOC_A];
    const out = await handler(upload());
    assert.equal(lock().uploadLocationId, LOC_A.id);
    assert.deepEqual(create().folderParents, ['folder-1']);
    assert.equal(create().uploadLocationId, undefined, 'not in the create-item body');
    assert.equal(out.uploadLocationRule, 'ingest-source-storage');
    assert.equal(sent.relation.length, 1, 'still related to the original');
  });

  it('sends contentType in the lock body: video/mp4, or the video type S3 has', async () => {
    await handler(upload());
    assert.equal(lock().contentType, 'video/mp4');
    assert.equal(lock().fileName, 'clip_9-16.mp4');
    assert.equal(lock().fileSize, 1234);
    sent = {};
    s3Send = () => ({ ContentLength: 1234, ContentType: 'video/quicktime', Body: 'BYTES' });
    await handler(upload());
    assert.equal(lock().contentType, 'video/quicktime');
    sent = {};
    s3Send = () => ({ ContentLength: 1234, ContentType: 'binary/octet-stream', Body: 'BYTES' });
    await handler(upload());
    assert.equal(lock().contentType, 'video/mp4');
  });

  it("matches the original's bucket exactly (rule 2)", async () => {
    originalItem = { ...originalItem, ingestSourceS3Bucket: UP_A };
    uploadLocations = [LOC_B, LOC_A];
    const out = await handler(upload());
    assert.equal(lock().uploadLocationId, LOC_A.id);
    assert.equal(out.uploadLocationRule, 'station-bucket');
    assert.equal(create().folderParents, undefined, 'no folders on the original: none sent');
  });

  it('a live recording matches the upload location of its station by the inferred key (rule 3)', async () => {
    originalItem = { ...originalItem, generatedContentLocation: { generatedMediaLocationId: `${LIVE_A}/feeds/` } };
    uploadLocations = [LOC_B, LOC_A];
    const out = await handler(upload());
    assert.equal(lock().uploadLocationId, LOC_A.id);
    assert.equal(out.uploadLocationRule, 'station-key');
  });

  it('a station with zero or several upload locations fails before the item is created, keeping the staged output', async () => {
    originalItem = { ...originalItem, generatedContentLocation: { generatedMediaLocationId: `${LIVE_A}/feeds/` } };
    for (const list of [[LOC_B], [LOC_A, { ...LOC_A, id: '33333333-3333-4333-8333-333333333333' }]]) {
      sent = {};
      s3Calls = [];
      uploadLocations = list;
      await assert.rejects(handler(upload()), (e) => e.name === 'UploadLocationError'
        && /^No unambiguous Mimir upload location for station stna-1234-us-east-1 \(matches: [02]\)/.test(e.message));
      assert.equal(sent.create, undefined, 'no Mimir item');
      assert.equal(sent.lock, undefined);
      assert.deepEqual(s3Calls, [], 'the staged output is not touched');
    }
  });

  it("default with a warning: unknown bucket naming, blank SOURCE_MEDIA_BUCKETS, list 403, no bucket, unreadable original", async () => {
    const cases = [
      ['no station key', () => { originalItem = { ...originalItem, ingestSourceS3Bucket: 'media-archive' }; uploadLocations = [LOC_A]; }, /gives the bucket no station key/],
      ['blank setting', () => { process.env.SOURCE_MEDIA_BUCKETS = '[]'; originalItem = { ...originalItem, ingestSourceS3Bucket: LIVE_A }; uploadLocations = [LOC_A]; }, /no station key/],
      ['list 403', () => { status.locations = 403; originalItem = { ...originalItem, ingestSourceS3Bucket: UP_A }; }, /could not be read \(HTTP 403\)/],
      ['no bucket', () => {}, /no ingestSourceS3Bucket or generatedContentLocation/],
      ['original 404', () => { status.original = 404; }, /original item could not be read/],
    ];
    const base = originalItem;
    for (const [name, setup, why] of cases) {
      sent = {};
      status = {};
      originalItem = base;
      setup();
      let out;
      const warns = await capture('warn', async () => { out = await handler(upload()); });
      assert.equal(lock().uploadLocationId, undefined, name);
      assert.equal(out.uploadLocationRule, 'default', name);
      assert.ok(warns.some((l) => l.startsWith('Upload location rule: default') && why.test(l) && l.includes("Mimir's default upload location is used")), `${name}: ${warns.join('\n')}`);
    }
  });

  it("uses the highRes URL's key over a composite ingestSourceKey, logs its source, not the signature", async () => {
    const other = { ...LOC_A, id: '44444444-4444-4444-8444-444444444444', sourceKeyPrefix: 'other/', accessKey: undefined };
    originalItem = {
      ...originalItem, ingestSourceS3Bucket: UP_A, ingestSourceStorageId: LOC_A.id,
      ingestSourceKey: `${UP_A}_upload/clip_2024_final.mov_exampletenant`,
      highRes: `https://${UP_A}.s3.us-east-1.amazonaws.com/upload/clip_2024_final.mov?X-Amz-Signature=EXAMPLESIG`,
    };
    uploadLocations = [other, LOC_A];
    let out;
    const lines = await capture('log', async () => { out = await handler(upload()); });
    assert.equal(lock().uploadLocationId, LOC_A.id);
    assert.equal(out.uploadLocationRule, 'ingest-source-storage');
    assert.ok(lines.includes('Original object key for the upload location rules: upload/clip_2024_final.mov (from highres-url)'), lines.join('\n'));
    assert.ok(lines.every((l) => !l.includes('EXAMPLESIG')), lines.join('\n'));
  });

  it('logs the rule but never the upload location list (access keys) or the signed upload URL', async () => {
    originalItem = { ...originalItem, ingestSourceS3Bucket: UP_A };
    uploadLocations = [LOC_A];
    const lines = await capture('log', () => handler(upload()));
    assert.ok(lines.some((l) => l.includes('Upload location rule: station-bucket')), lines.join('\n'));
    assert.ok(lines.every((l) => !l.includes('AKIA') && !l.includes('signed.example')), lines.join('\n'));
  });
});

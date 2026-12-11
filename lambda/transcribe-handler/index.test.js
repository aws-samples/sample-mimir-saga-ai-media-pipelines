const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { S3Client, ListObjectsV2Command, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const { TranscribeClient, GetTranscriptionJobCommand } = require('@aws-sdk/client-transcribe');

// We mock the S3Client.send and TranscribeClient.send methods
let originalS3Send;
let originalTranscribeSend;
let mockSendFn;
let mockTranscribeSendFn;

beforeEach(() => {
  process.env.VIDEO_STAGING_BUCKET = 'test-staging-bucket';
  originalS3Send = S3Client.prototype.send;
  originalTranscribeSend = TranscribeClient.prototype.send;
  S3Client.prototype.send = async function (command) {
    return mockSendFn(command);
  };
  TranscribeClient.prototype.send = async function (command) {
    return mockTranscribeSendFn(command);
  };
});

afterEach(() => {
  S3Client.prototype.send = originalS3Send;
  TranscribeClient.prototype.send = originalTranscribeSend;
  delete process.env.VIDEO_STAGING_BUCKET;
});

describe('check-video action', () => {
  it('returns exists: true with s3Uri when video is found', async () => {
    mockSendFn = (command) => {
      assert.ok(command instanceof ListObjectsV2Command);
      assert.strictEqual(command.input.Bucket, 'test-staging-bucket');
      assert.strictEqual(command.input.Prefix, 'videos/item-123/');
      assert.strictEqual(command.input.MaxKeys, 1);
      return {
        Contents: [{ Key: 'videos/item-123/1719500000000.mp4' }],
      };
    };

    // Re-require to pick up the mocked send
    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({ action: 'check-video', itemId: 'item-123' });
    assert.deepStrictEqual(result, {
      exists: true,
      s3Uri: 's3://test-staging-bucket/videos/item-123/1719500000000.mp4',
    });
  });

  it('returns exists: false when no video is found', async () => {
    mockSendFn = (command) => {
      assert.ok(command instanceof ListObjectsV2Command);
      return { Contents: [] };
    };

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({ action: 'check-video', itemId: 'item-456' });
    assert.deepStrictEqual(result, { exists: false });
  });

  it('returns exists: false when Contents is undefined', async () => {
    mockSendFn = () => ({});

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({ action: 'check-video', itemId: 'item-789' });
    assert.deepStrictEqual(result, { exists: false });
  });

  it('throws when itemId is missing', async () => {
    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    await assert.rejects(
      () => handler({ action: 'check-video' }),
      { message: 'itemId is required' }
    );
  });

  it('throws when VIDEO_STAGING_BUCKET is not set', async () => {
    delete process.env.VIDEO_STAGING_BUCKET;

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    await assert.rejects(
      () => handler({ action: 'check-video', itemId: 'item-123' }),
      { message: 'VIDEO_STAGING_BUCKET environment variable is not set' }
    );
  });

  it('throws on unknown action', async () => {
    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    await assert.rejects(
      () => handler({ action: 'unknown-action' }),
      { message: 'Unknown action: unknown-action' }
    );
  });
});

describe('convertTranscribeOutput', () => {
  it('converts a simple two-sentence transcript', () => {
    delete require.cache[require.resolve('./index')];
    const { convertTranscribeOutput } = require('./index');

    const rawOutput = {
      results: {
        transcripts: [{ transcript: 'Hello world. Goodbye world.' }],
        items: [
          { type: 'pronunciation', alternatives: [{ content: 'Hello' }], start_time: '0.0', end_time: '0.5' },
          { type: 'pronunciation', alternatives: [{ content: 'world' }], start_time: '0.6', end_time: '1.0' },
          { type: 'punctuation', alternatives: [{ content: '.' }] },
          { type: 'pronunciation', alternatives: [{ content: 'Goodbye' }], start_time: '1.5', end_time: '2.0' },
          { type: 'pronunciation', alternatives: [{ content: 'world' }], start_time: '2.1', end_time: '2.5' },
          { type: 'punctuation', alternatives: [{ content: '.' }] },
        ],
      },
    };

    const result = convertTranscribeOutput(rawOutput);

    assert.strictEqual(result.fullTranscript, 'Hello world. Goodbye world.');
    assert.strictEqual(result.sentences.length, 2);

    assert.strictEqual(result.sentences[0].text, 'Hello world.');
    assert.strictEqual(result.sentences[0].startTime, 0.0);
    assert.strictEqual(result.sentences[0].endTime, 1.0);
    assert.strictEqual(result.sentences[0].words.length, 2);
    assert.strictEqual(result.sentences[0].words[1].word, 'world.');

    assert.strictEqual(result.sentences[1].text, 'Goodbye world.');
    assert.strictEqual(result.sentences[1].startTime, 1.5);
    assert.strictEqual(result.sentences[1].endTime, 2.5);
  });

  it('handles non-sentence-ending punctuation without breaking sentence', () => {
    delete require.cache[require.resolve('./index')];
    const { convertTranscribeOutput } = require('./index');

    const rawOutput = {
      results: {
        transcripts: [{ transcript: 'Well, hello there.' }],
        items: [
          { type: 'pronunciation', alternatives: [{ content: 'Well' }], start_time: '0.0', end_time: '0.3' },
          { type: 'punctuation', alternatives: [{ content: ',' }] },
          { type: 'pronunciation', alternatives: [{ content: 'hello' }], start_time: '0.5', end_time: '0.8' },
          { type: 'pronunciation', alternatives: [{ content: 'there' }], start_time: '0.9', end_time: '1.2' },
          { type: 'punctuation', alternatives: [{ content: '.' }] },
        ],
      },
    };

    const result = convertTranscribeOutput(rawOutput);

    assert.strictEqual(result.sentences.length, 1);
    assert.strictEqual(result.sentences[0].text, 'Well, hello there.');
    assert.strictEqual(result.sentences[0].words[0].word, 'Well,');
    assert.strictEqual(result.sentences[0].words.length, 3);
  });

  it('finalizes remaining words when no sentence-ending punctuation at end', () => {
    delete require.cache[require.resolve('./index')];
    const { convertTranscribeOutput } = require('./index');

    const rawOutput = {
      results: {
        transcripts: [{ transcript: 'Hello world' }],
        items: [
          { type: 'pronunciation', alternatives: [{ content: 'Hello' }], start_time: '0.0', end_time: '0.5' },
          { type: 'pronunciation', alternatives: [{ content: 'world' }], start_time: '0.6', end_time: '1.0' },
        ],
      },
    };

    const result = convertTranscribeOutput(rawOutput);

    assert.strictEqual(result.sentences.length, 1);
    assert.strictEqual(result.sentences[0].text, 'Hello world');
    assert.strictEqual(result.sentences[0].startTime, 0.0);
    assert.strictEqual(result.sentences[0].endTime, 1.0);
  });

  it('handles question marks and exclamation marks as sentence enders', () => {
    delete require.cache[require.resolve('./index')];
    const { convertTranscribeOutput } = require('./index');

    const rawOutput = {
      results: {
        transcripts: [{ transcript: 'Really? Yes!' }],
        items: [
          { type: 'pronunciation', alternatives: [{ content: 'Really' }], start_time: '0.0', end_time: '0.5' },
          { type: 'punctuation', alternatives: [{ content: '?' }] },
          { type: 'pronunciation', alternatives: [{ content: 'Yes' }], start_time: '1.0', end_time: '1.3' },
          { type: 'punctuation', alternatives: [{ content: '!' }] },
        ],
      },
    };

    const result = convertTranscribeOutput(rawOutput);

    assert.strictEqual(result.sentences.length, 2);
    assert.strictEqual(result.sentences[0].text, 'Really?');
    assert.strictEqual(result.sentences[1].text, 'Yes!');
  });

  it('handles empty items array', () => {
    delete require.cache[require.resolve('./index')];
    const { convertTranscribeOutput } = require('./index');

    const rawOutput = {
      results: {
        transcripts: [{ transcript: '' }],
        items: [],
      },
    };

    const result = convertTranscribeOutput(rawOutput);

    assert.strictEqual(result.fullTranscript, '');
    assert.strictEqual(result.sentences.length, 0);
  });
});

describe('poll-transcribe action', () => {
  it('returns IN_PROGRESS when job is still running', async () => {
    mockTranscribeSendFn = (command) => {
      assert.ok(command instanceof GetTranscriptionJobCommand);
      assert.strictEqual(command.input.TranscriptionJobName, 'transcript-item-123-1719500000000');
      return {
        TranscriptionJob: {
          TranscriptionJobStatus: 'IN_PROGRESS',
        },
      };
    };

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({
      action: 'poll-transcribe',
      itemId: 'item-123',
      jobName: 'transcript-item-123-1719500000000',
    });

    assert.deepStrictEqual(result, { status: 'IN_PROGRESS' });
  });

  it('returns IN_PROGRESS when job is queued', async () => {
    mockTranscribeSendFn = () => ({ TranscriptionJob: { TranscriptionJobStatus: 'QUEUED' } });

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({ action: 'poll-transcribe', itemId: 'item-123', jobName: 'job-1' });
    assert.deepStrictEqual(result, { status: 'IN_PROGRESS' });
  });

  it('returns FAILED with error reason when job fails', async () => {
    mockTranscribeSendFn = (command) => ({
      TranscriptionJob: {
        TranscriptionJobStatus: 'FAILED',
        FailureReason: 'Audio quality too low',
      },
    });

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({
      action: 'poll-transcribe',
      itemId: 'item-123',
      jobName: 'transcript-item-123-1719500000000',
    });

    assert.deepStrictEqual(result, {
      status: 'FAILED',
      error: 'Transcription job failed: Audio quality too low',
    });
  });

  it('returns FAILED with default reason when FailureReason is missing', async () => {
    mockTranscribeSendFn = () => ({
      TranscriptionJob: {
        TranscriptionJobStatus: 'FAILED',
      },
    });

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({
      action: 'poll-transcribe',
      itemId: 'item-123',
      jobName: 'transcript-item-123-1719500000000',
    });

    assert.deepStrictEqual(result, {
      status: 'FAILED',
      error: 'Transcription job failed: Unknown reason',
    });
  });

  it('reads raw output, converts, writes transcript, and returns COMPLETED on success', async () => {
    const rawTranscribeOutput = {
      results: {
        transcripts: [{ transcript: 'Hello world.' }],
        items: [
          { type: 'pronunciation', alternatives: [{ content: 'Hello' }], start_time: '0.0', end_time: '0.5' },
          { type: 'pronunciation', alternatives: [{ content: 'world' }], start_time: '0.6', end_time: '1.0' },
          { type: 'punctuation', alternatives: [{ content: '.' }] },
        ],
      },
    };

    mockTranscribeSendFn = () => ({
      TranscriptionJob: {
        TranscriptionJobStatus: 'COMPLETED',
      },
    });

    let putObjectCalled = false;
    mockSendFn = (command) => {
      if (command instanceof GetObjectCommand) {
        assert.strictEqual(command.input.Bucket, 'test-staging-bucket');
        assert.strictEqual(command.input.Key, 'transcripts/item-123/raw-output.json');
        return {
          Body: {
            transformToString: async () => JSON.stringify(rawTranscribeOutput),
          },
        };
      }
      if (command instanceof PutObjectCommand) {
        putObjectCalled = true;
        assert.strictEqual(command.input.Bucket, 'test-staging-bucket');
        assert.strictEqual(command.input.Key, 'transcripts/item-123/transcript.json');
        assert.strictEqual(command.input.ContentType, 'application/json');
        const body = JSON.parse(command.input.Body);
        assert.strictEqual(body.fullTranscript, 'Hello world.');
        assert.strictEqual(body.sentences.length, 1);
        assert.strictEqual(body.sentences[0].text, 'Hello world.');
        return {};
      }
      throw new Error(`Unexpected command: ${command.constructor.name}`);
    };

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    const result = await handler({
      action: 'poll-transcribe',
      itemId: 'item-123',
      jobName: 'transcript-item-123-1719500000000',
    });

    assert.deepStrictEqual(result, {
      status: 'COMPLETED',
      transcriptS3Uri: 's3://test-staging-bucket/transcripts/item-123/transcript.json',
    });
    assert.ok(putObjectCalled, 'PutObjectCommand should have been called');
  });

  it('throws when itemId is missing', async () => {
    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    await assert.rejects(
      () => handler({ action: 'poll-transcribe', jobName: 'some-job' }),
      { message: 'itemId is required' }
    );
  });

  it('throws when jobName is missing', async () => {
    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    await assert.rejects(
      () => handler({ action: 'poll-transcribe', itemId: 'item-123' }),
      { message: 'jobName is required' }
    );
  });

  it('throws when VIDEO_STAGING_BUCKET is not set', async () => {
    delete process.env.VIDEO_STAGING_BUCKET;

    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');

    await assert.rejects(
      () => handler({ action: 'poll-transcribe', itemId: 'item-123', jobName: 'some-job' }),
      { message: 'VIDEO_STAGING_BUCKET environment variable is not set' }
    );
  });
});

describe('start-transcribe cost allocation tags', () => {
  const { StartTranscriptionJobCommand } = require('@aws-sdk/client-transcribe');
  const keys = ['COST_ALLOCATION_TAGS', 'WORKFLOW_TAG_KEY', 'COST_WORKFLOW'];
  const saved = {};
  beforeEach(() => { for (const k of keys) saved[k] = process.env[k]; });
  afterEach(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

  async function start(event) {
    let sent;
    mockTranscribeSendFn = (command) => { assert.ok(command instanceof StartTranscriptionJobCommand); sent = command.input; return {}; };
    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');
    await handler({ action: 'start-transcribe', itemId: 'item-1', s3Uri: 's3://b/videos/item-1/a.mp4', ...event });
    return sent;
  }

  it('tags the job with the deployment tags and the calling workflow', async () => {
    process.env.COST_ALLOCATION_TAGS = JSON.stringify({ CostCenter: 'msai-test' });
    process.env.WORKFLOW_TAG_KEY = 'MimirSagaWorkflow';
    process.env.COST_WORKFLOW = 'shared';
    const input = await start({ costWorkflow: 'summarize' });
    assert.deepStrictEqual(input.Tags, [
      { Key: 'CostCenter', Value: 'msai-test' },
      { Key: 'MimirSagaWorkflow', Value: 'summarize' },
    ]);
  });

  it("uses the function's own workflow when the event names none", async () => {
    process.env.COST_ALLOCATION_TAGS = '{}';
    process.env.WORKFLOW_TAG_KEY = 'MimirSagaWorkflow';
    process.env.COST_WORKFLOW = 'shared';
    const input = await start({});
    assert.deepStrictEqual(input.Tags, [{ Key: 'MimirSagaWorkflow', Value: 'shared' }]);
  });

  it('sends no Tags when cost allocation is not configured', async () => {
    for (const k of keys) delete process.env[k];
    const input = await start({ costWorkflow: 'summarize' });
    assert.strictEqual(input.Tags, undefined);
  });
});

// check-access decides whether Amazon Transcribe reads the original in place
// (Summarize/Chapterize Transcribe fallback). Blank SOURCE_MEDIA_BUCKETS keeps
// the plain HeadObject; set, it adds the bucket list and Transcribe's limits.
describe('check-access action', () => {
  const { HeadObjectCommand } = require('@aws-sdk/client-s3');
  let heads;
  let headResult;
  let logs;
  async function check(s3Uri, proxyUrl) {
    heads = [];
    logs = [];
    mockSendFn = (command) => {
      assert.ok(command instanceof HeadObjectCommand);
      heads.push(command.input);
      const r = typeof headResult === 'function' ? headResult(command.input) : headResult;
      if (r instanceof Error) throw r;
      return r;
    };
    delete require.cache[require.resolve('./index')];
    const { handler } = require('./index');
    const log = console.log;
    console.log = (...a) => { logs.push(a.join(' ')); };
    try {
      return await handler({ action: 'check-access', s3Uri, proxyUrl });
    } finally {
      console.log = log;
    }
  }
  const PROXY = 'https://example-proxy-stnb-5678-us-east-1.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc';
  beforeEach(() => { headResult = { ContentLength: 5e8 }; });
  afterEach(() => { delete process.env.SOURCE_MEDIA_BUCKETS; });

  it('blank: HeadObject only, as before (a .mov or a 3 GB object is accessible)', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '[]';
    headResult = { ContentLength: 3e9 };
    assert.deepStrictEqual(await check('s3://any-bucket/a/clip.mov'), { accessible: true, s3Uri: 's3://any-bucket/a/clip.mov' });
    assert.deepStrictEqual(heads, [{ Bucket: 'any-bucket', Key: 'a/clip.mov' }]);
  });

  it('blank: a proxy URL is ignored (HeadObject on the original only, no source)', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '[]';
    assert.deepStrictEqual(await check('s3://any-bucket/a/clip.mp4', PROXY), { accessible: true, s3Uri: 's3://any-bucket/a/clip.mp4' });
    assert.deepStrictEqual(heads, [{ Bucket: 'any-bucket', Key: 'a/clip.mp4' }]);
  });

  it('set: the proxy in a listed bucket is read in place first, and the log has no signature', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*","example-proxy-*"]';
    assert.deepStrictEqual(await check('s3://example-upload-a/clip.mp4', PROXY),
      { accessible: true, s3Uri: 's3://example-proxy-stnb-5678-us-east-1/item-1/proxy_1.mp4', source: 'proxy-in-place' });
    assert.deepStrictEqual(heads, [{ Bucket: 'example-proxy-stnb-5678-us-east-1', Key: 'item-1/proxy_1.mp4' }]);
    assert.ok(logs.length > 0);
    assert.ok(logs.every((l) => !l.includes('X-Amz-')), logs.join('\n'));
  });

  it('set: an unusable proxy (unlisted, not S3, HeadObject fails) falls back to the original', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*","example-proxy-*"]';
    const original = { accessible: true, s3Uri: 's3://example-upload-a/clip.mp4', source: 'direct-s3' };
    assert.deepStrictEqual(await check('s3://example-upload-a/clip.mp4', 'https://other.s3.us-east-1.amazonaws.com/p.mp4?X-Amz-Signature=x'), original);
    assert.deepStrictEqual(heads, [{ Bucket: 'example-upload-a', Key: 'clip.mp4' }]);
    assert.deepStrictEqual(await check('s3://example-upload-a/clip.mp4', 'https://d111.cloudfront.net/p.mp4?Signature=x'), original);
    assert.equal(heads.length, 1);
    headResult = ({ Bucket }) => (Bucket.startsWith('example-proxy') ? Object.assign(new Error('denied'), { name: 'Forbidden' }) : { ContentLength: 5e8 });
    assert.deepStrictEqual(await check('s3://example-upload-a/clip.mp4', PROXY), original);
    assert.deepStrictEqual(heads.map((h) => h.Bucket), ['example-proxy-stnb-5678-us-east-1', 'example-upload-a']);
    assert.ok(logs.every((l) => !l.includes('X-Amz-')), logs.join('\n'));
  });

  it('set: a listed .mp4 within 2 GB is read in place', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]';
    assert.deepStrictEqual(await check('s3://example-upload-a/clip.mp4'),
      { accessible: true, s3Uri: 's3://example-upload-a/clip.mp4', source: 'direct-s3' });
  });

  it('set: an unlisted bucket or a .mov gets no HeadObject; over 2 GB is not read in place', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]';
    assert.equal((await check('s3://other/clip.mp4')).accessible, false);
    assert.equal(heads.length, 0);
    assert.equal((await check('s3://example-upload-a/clip.mov')).accessible, false);
    assert.equal(heads.length, 0);
    headResult = { ContentLength: 2e9 + 1 };
    assert.equal((await check('s3://example-upload-a/clip.mp4')).accessible, false);
    headResult = Object.assign(new Error('denied'), { name: 'Forbidden' });
    assert.deepStrictEqual(await check('s3://example-upload-a/clip.mp4'),
      { accessible: false, reason: 'proxy: no Mimir proxy yet; original: HeadObject failed (Forbidden)' });
  });
});

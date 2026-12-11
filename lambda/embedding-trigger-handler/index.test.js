// Run with: node --test   (from lambda/embedding-trigger-handler)
//
// check-access decides whether the Rough Cut EnsureEmbeddings step reads the
// original in place; start sends the video format to Nova embeddings and
// always writes the output to the staging bucket. The AWS SDK modules are
// in-process fakes, so nothing reaches AWS.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let sent;
let headResult;
class Command { constructor(input) { this.input = input; } }
const fakes = {
  '@aws-sdk/client-bedrock-runtime': {
    BedrockRuntimeClient: class { async send(cmd) { sent.push(cmd); return { invocationArn: 'arn:test:invocation' }; } },
    StartAsyncInvokeCommand: class extends Command {},
    GetAsyncInvokeCommand: class extends Command {},
  },
  '@aws-sdk/client-s3': {
    S3Client: class {
      async send(cmd) {
        sent.push(cmd);
        if (headResult instanceof Error) throw headResult;
        return headResult;
      }
    },
    HeadObjectCommand: class extends Command {},
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const originalLog = console.log;
let handler;

before(() => {
  process.env.VIDEO_STAGING_BUCKET = 'test-staging-bucket';
  console.log = () => {};
  ({ handler } = require('./index.js'));
});

after(() => {
  console.log = originalLog;
  Module._load = originalLoad;
  delete process.env.VIDEO_STAGING_BUCKET;
  delete process.env.SOURCE_MEDIA_BUCKETS;
});

beforeEach(() => {
  sent = [];
  headResult = { ContentLength: 141e6 };
  process.env.SOURCE_MEDIA_BUCKETS = '[]';
});

describe('check-access', () => {
  it('blank: HeadObject only, as before (any bucket, any size)', async () => {
    headResult = { ContentLength: 3e9 };
    assert.deepEqual(await handler({ action: 'check-access', s3Uri: 's3://any/clip.mxf' }), { accessible: true, s3Uri: 's3://any/clip.mxf' });
    assert.equal(sent.length, 1);
  });

  it('set: a listed .mov within 2 GB is read in place and carries its format', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["mimir-upload-*"]';
    assert.deepEqual(await handler({ action: 'check-access', s3Uri: 's3://mimir-upload-a/x/clip.mov' }),
      { accessible: true, s3Uri: 's3://mimir-upload-a/x/clip.mov', source: 'direct-s3', format: 'mov' });
  });

  it('set: unlisted bucket and .mxf get no HeadObject; over 2 GB or a failed HeadObject is not in place', async () => {
    process.env.SOURCE_MEDIA_BUCKETS = '["mimir-upload-*"]';
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://other/clip.mov' })).accessible, false);
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://mimir-upload-a/clip.mxf' })).accessible, false);
    assert.equal(sent.length, 0);
    headResult = { ContentLength: 2e9 + 1 };
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://mimir-upload-a/clip.mov' })).accessible, false);
    headResult = Object.assign(new Error('denied'), { name: 'Forbidden' });
    assert.equal((await handler({ action: 'check-access', s3Uri: 's3://mimir-upload-a/clip.mov' })).accessible, false);
  });
});

describe('start', () => {
  const videoOf = (cmd) => cmd.input.modelInput.segmentedEmbeddingParams.video;

  it('sends mp4 for the staged proxy and writes output to the staging bucket only', async () => {
    await handler({ action: 'start', s3Uri: 's3://test-staging-bucket/videos/i/1.mp4', itemId: 'i' });
    assert.equal(videoOf(sent[0]).format, 'mp4');
    assert.equal(sent[0].input.outputDataConfig.s3OutputDataConfig.s3Uri, 's3://test-staging-bucket/embeddings/i/');
  });

  it('sends the original\'s format when it is one Nova reads, else mp4', async () => {
    await handler({ action: 'start', s3Uri: 's3://mimir-upload-a/clip.mov', itemId: 'i', format: 'mov', source: 'direct-s3' });
    await handler({ action: 'start', s3Uri: 's3://mimir-upload-a/clip.mov', itemId: 'i', format: 'mxf' });
    assert.equal(videoOf(sent[0]).format, 'mov');
    assert.equal(videoOf(sent[0]).source.s3Location.uri, 's3://mimir-upload-a/clip.mov');
    assert.equal(sent[0].input.outputDataConfig.s3OutputDataConfig.s3Uri, 's3://test-staging-bucket/embeddings/i/');
    assert.equal(videoOf(sent[1]).format, 'mp4');
  });
});

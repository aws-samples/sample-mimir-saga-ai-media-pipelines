// Run with: node --test   (from lambda/reframe-custom-mediaconvert-handler)
//
// A scene encode reads the Mimir original in place when start-rekognition
// found it readable (inPlaceVideoUri), else the staged copy, and says which in
// videoSource; the state machine retries a direct-s3 job that ends ERROR once
// without inPlaceVideoUri. MediaConvert is an in-process fake.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let jobs;
let status;
const fakes = {
  '@aws-sdk/client-mediaconvert': {
    MediaConvertClient: class {
      async send(cmd) {
        if (cmd.kind === 'describe') return { Endpoints: [{ Url: 'https://mc.example' }] };
        if (cmd.kind === 'get') return { Job: { Id: cmd.input.Id, Status: status, ErrorMessage: status === 'ERROR' ? 'Failed to read input' : undefined } };
        jobs.push(cmd.input);
        return { Job: { Id: `job-${jobs.length}`, Status: 'SUBMITTED' } };
      }
    },
    CreateJobCommand: class { constructor(input) { this.input = input; this.kind = 'create'; } },
    GetJobCommand: class { constructor(input) { this.input = input; this.kind = 'get'; } },
    DescribeEndpointsCommand: class { constructor(input) { this.input = input; this.kind = 'describe'; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const STAGED = 's3://staging-bucket/reframe-custom/item/1/source.mp4';
const ORIGINAL = 's3://example-upload-stna-1234-us-east-1/upload/News Clips/STNA/Clip_1.mp4';
const scene = (extra = {}) => ({
  action: 'start', itemId: 'item', sceneIndex: 0, startMs: 0, endMs: 4000, decision: 'CROP',
  representativeX: 960, representativeY: 540, sourceVideoUri: STAGED,
  sourceWidth: 1920, sourceHeight: 1080, sourceRotation: 0, overlayS3Uri: 's3://out/o.mov',
  baseFilename: 'Clip_1', executionTimestamp: 1, ...extra,
});

let handler;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);
before(() => {
  process.env.OUTPUT_BUCKET = 'reframed-bucket';
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => { jobs = []; status = 'COMPLETE'; });
after(() => {
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

describe('reframe-custom-mediaconvert-handler start', () => {
  for (const decision of ['CROP', 'TILE']) {
    it(`${decision}: reads the original in place when inPlaceVideoUri is set`, async () => {
      const out = await handler(scene({ decision, inPlaceVideoUri: ORIGINAL }));
      assert.equal(out.videoSource, 'direct-s3');
      assert.equal(jobs[0].Settings.Inputs[0].FileInput, ORIGINAL);
      assert.match(jobs[0].Settings.OutputGroups[0].OutputGroupSettings.FileGroupSettings.Destination, /^s3:\/\/reframed-bucket\//);
    });
  }

  it("blank inPlaceVideoUri (SourceMediaBucketArns blank, or the retry): encodes the staged copy, as before", async () => {
    for (const ev of [scene({ inPlaceVideoUri: '' }), scene()]) {
      jobs = [];
      const out = await handler(ev);
      assert.equal(out.videoSource, 'staged-copy');
      assert.equal(jobs[0].Settings.Inputs[0].FileInput, STAGED);
    }
  });

  it('ignores an inPlaceVideoUri that is not an s3:// URI', async () => {
    const out = await handler(scene({ inPlaceVideoUri: 'https://example-upload-x.s3.amazonaws.com/a.mp4?X-Amz-Signature=s' }));
    assert.equal(out.videoSource, 'staged-copy');
    assert.equal(jobs[0].Settings.Inputs[0].FileInput, STAGED);
  });

  it('a failed in-place job is retried once by the state machine: the retry call has no inPlaceVideoUri and reads the staged copy', async () => {
    const first = await handler(scene({ inPlaceVideoUri: ORIGINAL }));
    status = 'ERROR';
    const poll = await handler({ action: 'poll', jobId: first.jobId, sceneIndex: 0, expectedOutputUri: first.expectedOutputUri });
    assert.equal(poll.status, 'ERROR');
    const retry = await handler(scene());
    assert.equal(retry.videoSource, 'staged-copy');
    assert.equal(jobs.length, 2);
    assert.equal(jobs[1].Settings.Inputs[0].FileInput, STAGED);
  });
});

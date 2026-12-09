// Run with: node --test test/reframe-custom-source-size.test.js
//
// Reframe Custom crop maths: every 9:16 crop rectangle must fit the real source
// frame with even values (MediaConvert rejects anything else), for 720p, 1080p,
// 4K, vertical and odd-sized sources, and for subjects at the frame edges.
// Also covers the stitch handler's empty-list guard. AWS SDK clients are
// replaced with in-process fakes, so no credentials or network are needed.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const LAMBDA = path.join(__dirname, '..', 'lambda');
const { cropRect, sourceDimensions } = require(path.join(LAMBDA, 'reframe-custom-mediaconvert-handler', 'crop.js'));

const createdJobs = [];
let getJobResult;
const s3Sends = [];

const fakes = {
  '@aws-sdk/client-mediaconvert': {
    MediaConvertClient: class {
      async send(cmd) {
        if (cmd.kind === 'DescribeEndpoints') return { Endpoints: [{ Url: 'https://mc.example.invalid' }] };
        if (cmd.kind === 'CreateJob') { createdJobs.push(cmd.input); return { Job: { Id: 'job-1', Status: 'SUBMITTED' } }; }
        if (cmd.kind === 'GetJob') return getJobResult;
        throw new Error(`unexpected command ${cmd.kind}`);
      }
    },
    DescribeEndpointsCommand: class { constructor(input) { this.kind = 'DescribeEndpoints'; this.input = input; } },
    CreateJobCommand: class { constructor(input) { this.kind = 'CreateJob'; this.input = input; } },
    GetJobCommand: class { constructor(input) { this.kind = 'GetJob'; this.input = input; } },
  },
  '@aws-sdk/client-s3': Object.fromEntries(
    ['GetObjectCommand', 'PutObjectCommand', 'HeadObjectCommand', 'DeleteObjectsCommand', 'ListObjectsV2Command']
      .map((n) => [n, class { constructor(input) { this.input = input; } }])
      .concat([['S3Client', class { async send(cmd) { s3Sends.push(cmd); throw new Error('S3 must not be called'); } }]])),
  '@aws-sdk/client-rekognition': {
    RekognitionClient: class {},
    StartSegmentDetectionCommand: class {},
    GetSegmentDetectionCommand: class {},
  },
};

const originalLoad = Module._load;
before(() => {
  Module._load = function load(request, ...rest) {
    if (fakes[request]) return fakes[request];
    return originalLoad.call(this, request, ...rest);
  };
});
after(() => { Module._load = originalLoad; });

// Every rectangle: even, inside the frame, and 9:16 to within rounding.
function assertValid(rect, w, h) {
  for (const k of ['x', 'y', 'width', 'height']) {
    assert.ok(Number.isInteger(rect[k]) && rect[k] % 2 === 0, `${k}=${rect[k]} must be an even integer (${w}x${h})`);
  }
  assert.ok(rect.x >= 0 && rect.y >= 0, `offsets must be >= 0 (${w}x${h}: ${JSON.stringify(rect)})`);
  assert.ok(rect.x + rect.width <= w, `crop overruns width (${w}x${h}: ${JSON.stringify(rect)})`);
  assert.ok(rect.y + rect.height <= h, `crop overruns height (${w}x${h}: ${JSON.stringify(rect)})`);
  assert.ok(Math.abs(rect.width * 16 - rect.height * 9) <= 2 * 16, `not 9:16 (${w}x${h}: ${JSON.stringify(rect)})`);
}

describe('cropRect', () => {
  const sizes = {
    '720p': [1280, 720, { width: 406, height: 720 }],
    '1080p': [1920, 1080, { width: 608, height: 1080 }],
    '4K UHD': [3840, 2160, { width: 1216, height: 2160 }],
    'vertical 1080x1920': [1080, 1920, { width: 1080, height: 1920 }],
    'vertical 720x1280': [720, 1280, { width: 720, height: 1280 }],
    'tall phone 1080x2340': [1080, 2340, { width: 1080, height: 1920 }],
    'square 1080x1080': [1080, 1080, { width: 608, height: 1080 }],
    'odd 1279x719': [1279, 719, { width: 404, height: 718 }],
  };

  for (const [name, [w, h, size]] of Object.entries(sizes)) {
    it(`${name}: 9:16 size, even and inside the frame at any subject position`, () => {
      const centred = cropRect(w, h, 5000, 5000);
      assert.equal(centred.width, size.width);
      assert.equal(centred.height, size.height);
      for (const nx of [0, 1, 2500, 5000, 7777, 9999, 10000, -50, 12000, undefined, NaN]) {
        for (const ny of [0, 5000, 10000, undefined]) assertValid(cropRect(w, h, nx, ny), w, h);
      }
    });
  }

  it('clamps subjects at the left and right edges to the frame', () => {
    assert.equal(cropRect(1280, 720, 0, 5000).x, 0);
    assert.equal(cropRect(1280, 720, 10000, 5000).x, 1280 - 406);
    assert.equal(cropRect(3840, 2160, 10000, 5000).x, 3840 - 1216);
    assert.equal(cropRect(1279, 719, 10000, 5000).x, 874); // 874 + 404 = 1278 <= 1279
  });

  it('clamps subjects at the top and bottom edges of a tall source', () => {
    assert.equal(cropRect(1080, 2340, 5000, 0).y, 0);
    assert.equal(cropRect(1080, 2340, 5000, 10000).y, 2340 - 1920);
    assert.equal(cropRect(1080, 2340, 5000, 5000).y, 210);
  });

  it('centres on the subject and rounds the offset to even', () => {
    // 1080p, subject at 50%: 960 - 304 = 656
    assert.equal(cropRect(1920, 1080, 5000, 5000).x, 656);
    // 720p, subject at 33.33%: 426.6 - 203 = 223.6 -> 224
    assert.equal(cropRect(1280, 720, 3333, 5000).x, 224);
  });

  it('centres the crop when EI gave no coordinate', () => {
    assert.deepEqual(cropRect(1280, 720, undefined, undefined), cropRect(1280, 720, 5000, 5000));
  });

  it('keeps the old 1080p result (608 wide, full height)', () => {
    // The previous handler hardcoded 608x1080 at y=0 for 1920x1080 sources.
    for (const nx of [0, 2500, 5000, 10000]) {
      const r = cropRect(1920, 1080, nx, 5000);
      assert.equal(r.width, 608); assert.equal(r.height, 1080); assert.equal(r.y, 0);
    }
  });
});

describe('sourceDimensions', () => {
  it('accepts integer dimensions', () => {
    assert.deepEqual(sourceDimensions({ sourceWidth: 1280, sourceHeight: 720 }), { width: 1280, height: 720 });
  });
  it('throws a readable error when the size is missing', () => {
    for (const ev of [{}, { sourceWidth: null, sourceHeight: null }, { sourceWidth: 0, sourceHeight: 720 }, { sourceWidth: 'x', sourceHeight: 720 }]) {
      assert.throws(() => sourceDimensions(ev), /Source video dimensions unknown/);
    }
  });
  it('the tile handler ships an identical copy of crop.js', () => {
    const read = (dir) => fs.readFileSync(path.join(LAMBDA, dir, 'crop.js'), 'utf-8');
    assert.equal(read('reframe-custom-tile-handler'), read('reframe-custom-mediaconvert-handler'));
  });
});

describe('reframe-custom-mediaconvert-handler', () => {
  let handler;
  before(() => {
    process.env.OUTPUT_BUCKET = 'test-output-bucket';
    process.env.MEDIACONVERT_ROLE_ARN = 'arn:aws:iam::123456789012:role/test';
    ({ handler } = require(path.join(LAMBDA, 'reframe-custom-mediaconvert-handler', 'index.js')));
  });

  const scene = (extra) => ({
    action: 'start', itemId: 'item-1', sceneIndex: 0, decision: 'CROP', startMs: 0, endMs: 5000,
    sourceVideoUri: 's3://staging/item-1/source.mp4', executionTimestamp: 1, ...extra,
  });

  it('builds the crop from the real 1280x720 frame (the live failure)', async () => {
    createdJobs.length = 0;
    // The live run sent 608x1080 at x=668 for a 1280x720 source, outside the frame.
    await handler(scene({ representativeX: 6500, representativeY: 5000, sourceWidth: 1280, sourceHeight: 720, sourceRotation: 0 }));
    const out = createdJobs[0].Settings.OutputGroups[0].Outputs[0].VideoDescription;
    assert.deepEqual(out.Crop, { X: 630, Y: 0, Width: 406, Height: 720 });
    assert.deepEqual(createdJobs[0].Settings.Inputs[0].VideoSelector, {});
    assertValid({ x: out.Crop.X, y: out.Crop.Y, width: out.Crop.Width, height: out.Crop.Height }, 1280, 720);
  });

  it('crops 4K and vertical sources inside the frame', async () => {
    for (const [w, h] of [[3840, 2160], [1080, 1920], [1080, 2340]]) {
      createdJobs.length = 0;
      await handler(scene({ representativeX: 10000, representativeY: 10000, sourceWidth: w, sourceHeight: h }));
      const c = createdJobs[0].Settings.OutputGroups[0].Outputs[0].VideoDescription.Crop;
      assertValid({ x: c.X, y: c.Y, width: c.Width, height: c.Height }, w, h);
    }
  });

  it('asks MediaConvert to apply rotation metadata for rotated sources', async () => {
    createdJobs.length = 0;
    await handler(scene({ representativeX: 5000, representativeY: 5000, sourceWidth: 1080, sourceHeight: 1920, sourceRotation: -90 }));
    assert.deepEqual(createdJobs[0].Settings.Inputs[0].VideoSelector, { Rotate: 'AUTO' });
  });

  it('refuses to submit a job when the source size is unknown', async () => {
    createdJobs.length = 0;
    await assert.rejects(handler(scene({ representativeX: 5000, representativeY: 5000, sourceWidth: null, sourceHeight: null })), /Source video dimensions unknown/);
    assert.equal(createdJobs.length, 0);
  });

  it('poll always returns an error message for a failed job', async () => {
    getJobResult = { Job: { Status: 'ERROR', ErrorMessage: 'Your Cropping selection is outside the bounds' } };
    let r = await handler({ action: 'poll', jobId: 'job-1', sceneIndex: 0, expectedOutputUri: 's3://b/k.mp4' });
    assert.equal(r.status, 'ERROR');
    assert.match(r.errorMessage, /outside the bounds/);
    getJobResult = { Job: { Status: 'CANCELED' } };
    r = await handler({ action: 'poll', jobId: 'job-1', sceneIndex: 0, expectedOutputUri: 's3://b/k.mp4' });
    assert.match(r.errorMessage, /ended CANCELED/);
    getJobResult = { Job: { Status: 'PROGRESSING' } };
    r = await handler({ action: 'poll', jobId: 'job-1', sceneIndex: 0, expectedOutputUri: 's3://b/k.mp4' });
    assert.equal(r.errorMessage, null);
  });
});

describe('reframe-custom-cmaf-handler displayedSize', () => {
  let displayedSize;
  before(() => { ({ displayedSize } = require(path.join(LAMBDA, 'reframe-custom-cmaf-handler', 'index.js'))); });

  it('reports the coded size when there is no rotation', () => {
    assert.deepEqual(displayedSize({ width: 1280, height: 720 }), { sourceWidth: 1280, sourceHeight: 720, sourceRotation: 0 });
  });
  it('swaps width and height for a 90 degree display matrix or rotate tag', () => {
    assert.deepEqual(displayedSize({ width: 1920, height: 1080, side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }] }),
      { sourceWidth: 1080, sourceHeight: 1920, sourceRotation: -90 });
    assert.deepEqual(displayedSize({ width: 1920, height: 1080, tags: { rotate: '90' } }),
      { sourceWidth: 1080, sourceHeight: 1920, sourceRotation: 90 });
    assert.deepEqual(displayedSize({ width: 1920, height: 1080, tags: { rotate: '180' } }),
      { sourceWidth: 1920, sourceHeight: 1080, sourceRotation: 180 });
  });
  it('returns null when ffprobe gave no size', () => {
    assert.deepEqual(displayedSize({}), { sourceWidth: null, sourceHeight: null, sourceRotation: 0 });
  });
});

describe('reframe-custom-stitch-handler', () => {
  let handler;
  before(() => {
    process.env.OUTPUT_BUCKET = 'test-output-bucket';
    ({ handler } = require(path.join(LAMBDA, 'reframe-custom-stitch-handler', 'index.js')));
  });

  it('refuses an empty or missing scene list before touching S3 or FFmpeg', async () => {
    for (const sceneOutputUris of [[], undefined, null]) {
      await assert.rejects(
        handler({ action: 'start', itemId: 'item-1', baseFilename: 'clip', sceneOutputUris }),
        (err) => err.name === 'NoScenesToStitch' && /sceneOutputUris is empty/.test(err.message));
    }
    assert.equal(s3Sends.length, 0);
  });
});

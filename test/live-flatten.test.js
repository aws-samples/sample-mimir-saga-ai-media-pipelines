// Run with: npx cdk synth --quiet && node --test test/live-flatten.test.js
//
// Segmented live recordings (a Mimir live recording kept only as MPEG-TS
// segments <rendition>.NNNNNN.ts, no proxy, no highRes) get a video Nova can
// read: lambda/live-flatten-handler joins each 15-minute window of segments
// into one MP4 (ffmpeg -c copy) in staging under live-flat/, and Summarize and
// Chapterize read the windows (lambda/*/live-windows.js). Checks:
//  - the window math, segment names, cache keys, transcript slices and the
//    chapter merge (live-windows.js), and that the three copies are identical;
//  - the handler's plan and flatten actions against an in-process S3 fake and
//    a stubbed ffmpeg runner: segment naming and numbering, webproxy then
//    highres, cache hit, ffmpeg failure, the window cap, and what is logged;
//  - the live branch of the four Summarize / Chapterize state machine files
//    (every other item goes to the model step as before);
//  - the synthesized template: the Lambda, its role and grants, and the
//    state machine wiring. That part needs `npx cdk synth --quiet` first.
// Needs no AWS credentials; nothing reaches AWS. A local ffmpeg smoke test on
// synthetic TS runs when FFMPEG_SMOKE names an ffmpeg binary.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const SM_DIR = path.join(ROOT, 'state-machines');
const CDK_OUT = process.env.CDK_OUT || path.join(ROOT, 'cdk.out');
const TEMPLATE = path.join(CDK_OUT, 'MSAI-CoreStack.template.json');
const HANDLER_DIR = path.join(ROOT, 'lambda', 'live-flatten-handler');
const lw = require(path.join(HANDLER_DIR, 'live-windows.js'));

const ITEM_ID = '00000000-0000-4000-8000-0000000000aa';
const MEDIA_BUCKET = 'example-proxy-stna-1234-us-east-1';
const PREFIX = `feeds/${ITEM_ID}/`;
const SEG_MS = 2002;

describe('live-windows.js', () => {
  it('segment names are <rendition>.<6-digit zero-padded number>.ts', () => {
    assert.equal(lw.segmentName('webproxy', 0), 'webproxy.000000.ts');
    assert.equal(lw.segmentName('highres', 7702), 'highres.007702.ts');
    assert.equal(lw.segmentName('webproxy', 123456), 'webproxy.123456.ts');
  });

  it('segment length from media.segmentDuration (a fraction in seconds, or a number)', () => {
    assert.equal(lw.segmentDurationMs({ segmentDuration: { numerator: 2002, denominator: 1000 } }), 2002);
    assert.equal(lw.segmentDurationMs({ segmentDuration: { numerator: 120120, denominator: 60000 } }), 2002);
    assert.equal(lw.segmentDurationMs({ segmentDuration: 2.002 }), 2002);
    for (const bad of [undefined, {}, { segmentDuration: { numerator: 1, denominator: 0 } }, { segmentDuration: 'x' }, { segmentDuration: -2 }]) {
      assert.equal(lw.segmentDurationMs(bad), 0);
    }
  });

  it('segment location from generatedContentLocation.generatedMediaLocationId + item id', () => {
    const item = { generatedContentLocation: { generatedMediaLocationId: `${MEDIA_BUCKET}/feeds/` } };
    assert.deepEqual(lw.liveSegmentLocation(item, ITEM_ID), { bucket: MEDIA_BUCKET, prefix: PREFIX });
    assert.deepEqual(lw.liveSegmentLocation({ generatedContentLocation: `s3://${MEDIA_BUCKET}/feeds` }, ITEM_ID), { bucket: MEDIA_BUCKET, prefix: PREFIX });
    assert.deepEqual(lw.liveSegmentLocation({ generatedContentLocation: { generatedMediaLocationId: MEDIA_BUCKET } }, ITEM_ID), { bucket: MEDIA_BUCKET, prefix: `${ITEM_ID}/` });
    for (const bad of [{}, { generatedContentLocation: {} }, { generatedContentLocation: { generatedMediaLocationId: 'Bad_Bucket/x/' } }, { generatedContentLocation: { generatedMediaLocationId: '  ' } }]) {
      assert.equal(lw.liveSegmentLocation(bad, ITEM_ID), null);
    }
    assert.equal(lw.liveSegmentLocation({ generatedContentLocation: { generatedMediaLocationId: `${MEDIA_BUCKET}/feeds/` } }, ''), null);
  });

  it('BOARD MEETING 2 (7703 segments of 2.002 s): 17 windows of 449 segments, the 70-segment tail joins the last', () => {
    const p = lw.planWindows({ segmentCount: 7703, segDurMs: SEG_MS });
    assert.equal(p.tooLong, false);
    assert.equal(p.segmentsPerWindow, 449, 'floor(900 s / 2.002 s)');
    assert.equal(p.durationMs, Math.round(7703 * SEG_MS));
    assert.equal(p.windows.length, 17);
    assert.deepEqual(p.windows[0], { index: 0, startSeg: 0, endSeg: 449, startMs: 0, endMs: Math.round(449 * SEG_MS) });
    assert.deepEqual(p.windows[16], { index: 16, startSeg: 16 * 449, endSeg: 7703, startMs: Math.round(16 * 449 * SEG_MS), endMs: p.durationMs });
    for (let i = 1; i < p.windows.length; i++) {
      assert.equal(p.windows[i].startSeg, p.windows[i - 1].endSeg, 'contiguous');
      assert.equal(p.windows[i].startMs, p.windows[i - 1].endMs, 'gapless in time');
    }
    // Longest window: 449 + 70 segments, about 17.3 min; at 350 KB a webproxy
    // segment that is about 180 MB, at 1 MB highres about 520 MB (< 1 GB).
    assert.ok(Math.max(...p.windows.map((w) => w.endSeg - w.startSeg)) * 1e6 < 1e9);
  });

  it('a tail of at least a quarter window is its own window', () => {
    const p = lw.planWindows({ segmentCount: 449 + 113, segDurMs: SEG_MS });
    assert.deepEqual(p.windows.map((w) => [w.startSeg, w.endSeg]), [[0, 449], [449, 562]]);
  });

  it('up to one window: one window (the normal video path)', () => {
    for (const n of [1, 300, 449]) {
      const p = lw.planWindows({ segmentCount: n, segDurMs: SEG_MS });
      assert.equal(p.windows.length, 1, String(n));
      assert.equal(p.windows[0].endSeg, n);
    }
  });

  it('the cap: 24 windows (about 6 h) plan; more is tooLong with no windows', () => {
    const per = 449;
    assert.equal(lw.LIVE_MAX_WINDOWS, 24);
    assert.equal(lw.planWindows({ segmentCount: 24 * per, segDurMs: SEG_MS }).windows.length, 24);
    const over = lw.planWindows({ segmentCount: 24 * per + 200, segDurMs: SEG_MS });
    assert.equal(over.tooLong, true);
    assert.deepEqual(over.windows, []);
    assert.equal(over.windowCount, 25);
    // A smaller cap or window, as a deployment constant would set them.
    assert.equal(lw.planWindows({ segmentCount: 7703, segDurMs: SEG_MS, maxWindows: 10 }).tooLong, true);
    assert.equal(lw.planWindows({ segmentCount: 7703, segDurMs: SEG_MS, windowSeconds: 1800 }).windows.length, 9);
  });

  it('refuses a plan without segment count or duration', () => {
    assert.throws(() => lw.planWindows({ segmentCount: 0, segDurMs: SEG_MS }), { name: 'LiveNoSegmentInfo' });
    assert.throws(() => lw.planWindows({ segmentCount: 10, segDurMs: 0 }), { name: 'LiveNoSegmentInfo' });
  });

  it('cache key: live-flat/<itemId>/<startSeg>-<endSeg>.mp4, the same for the same window', () => {
    const w = { startSeg: 449, endSeg: 898 };
    assert.equal(lw.flatKey(ITEM_ID, w), `live-flat/${ITEM_ID}/000449-000898.mp4`);
    assert.equal(lw.flatKey(ITEM_ID, { ...w, index: 9 }), lw.flatKey(ITEM_ID, w));
  });

  it('transcript slice: segments starting in the window, times from the window start', () => {
    const segs = [{ startMs: 0, text: 'a' }, { startMs: 899999, text: 'b' }, { startMs: 900000, text: 'c' }, { startMs: 905000, text: 'd' }, { startMs: 1800000, text: 'e' }];
    assert.equal(lw.transcriptSlice(segs, { startMs: 900000, endMs: 1800000 }), '[00:00:00] c\n[00:00:05] d');
    assert.equal(lw.transcriptSlice(segs, { startMs: 0, endMs: 900000 }), '[00:00:00] a\n[00:14:59] b');
    assert.equal(lw.transcriptSlice(null, { startMs: 0, endMs: 1 }), '');
  });

  it('window chapters are offset to recording time; starts outside the window are dropped', () => {
    const w = { startMs: 900000, endMs: 1800000 };
    assert.deepEqual(lw.offsetWindowChapters([{ startMs: 600000, title: ' B ' }, { startMs: 0, title: 'A' }, { startMs: 900000, title: 'X' }, { startMs: -1, title: 'Y' }, { title: 'Z' }, null], w),
      [{ startMs: 900000, title: 'A' }, { startMs: 1500000, title: 'B' }]);
  });

  it('merged chapters: ordered, gapless from 0 to the duration, repeats across a boundary merged, short ones folded', () => {
    const lists = [
      [{ startMs: 1000, title: 'Opening' }, { startMs: 600000, title: 'Zoning' }],
      [{ startMs: 900000, title: 'Zoning' }, { startMs: 1200000, title: 'Budget' }],
      [{ startMs: 1800000, title: 'Budget' }, { startMs: 2000000, title: 'Adjourn' }, { startMs: 3000000, title: 'Past the end' }],
    ];
    assert.deepEqual(lw.mergeWindowChapters(lists, 2700000), [
      { startMs: 0, endMs: 600000, title: 'Opening' },
      { startMs: 600000, endMs: 1200000, title: 'Zoning' },
      { startMs: 1200000, endMs: 2000000, title: 'Budget' },
      { startMs: 2000000, endMs: 2700000, title: 'Adjourn' },
    ]);
    // A 2 s chapter (B) is folded into the one before.
    const tiny = lw.mergeWindowChapters([[{ startMs: 0, title: 'A' }, { startMs: 10000, title: 'B' }, { startMs: 12000, title: 'C' }]], 60000);
    assert.deepEqual(tiny.map((c) => [c.startMs, c.endMs, c.title]), [[0, 12000, 'A'], [12000, 60000, 'C']]);
    assert.deepEqual(lw.mergeWindowChapters([[], []], 1000), []);
    assert.deepEqual(lw.mergeWindowChapters([[{ startMs: 2000, title: 'Only' }]], 60000), [{ startMs: 0, endMs: 60000, title: 'Only' }]);
  });

  it('liveFlatState reads what the state machine left on the item', () => {
    const w = (i) => ({ index: i, key: `k${i}`, bucket: 'stg', startMs: i, endMs: i + 1 });
    const plan = (n) => ({ status: 'windows', windowCount: n, durationMs: 5, windows: [] });
    assert.equal(lw.liveFlatState({ id: 'x' }), null);
    assert.deepEqual(lw.liveFlatState({ livePlan: plan(1), liveWindows: [w(0)] }),
      { mode: 'single', durationMs: 5, location: { bucket: 'stg', key: 'k0', source: 'live-flat', format: 'mp4' } });
    assert.deepEqual(lw.liveFlatState({ livePlan: plan(2), liveWindows: [w(1), w(0)] }).windows.map((x) => x.index), [0, 1]);
    assert.equal(lw.liveFlatState({ livePlan: { status: 'transcript-only', reason: 'LiveTooLong', detail: 'd' } }).reason, 'LiveTooLong');
    assert.equal(lw.liveFlatState({ livePlanError: { Error: 'E', Cause: 'C' } }).reason, 'LiveFlattenFailed');
    assert.equal(lw.liveFlatState({ livePlan: plan(2), liveWindowsError: { Error: 'E' } }).reason, 'LiveFlattenFailed');
    assert.match(lw.liveFlatState({ livePlan: plan(2), liveWindows: [w(0)] }).detail, /1 of 2/);
  });

  it('the three live-windows.js copies and the source-media.js copy are identical', () => {
    const read = (d, f) => fs.readFileSync(path.join(ROOT, 'lambda', d, f), 'utf8');
    for (const d of ['summarizer-handler', 'chapterize-handler']) assert.equal(read(d, 'live-windows.js'), read('live-flatten-handler', 'live-windows.js'), d);
    assert.equal(read('live-flatten-handler', 'source-media.js'), read('summarizer-handler', 'source-media.js'));
  });
});

// --- The handler, with an in-process S3 fake and a stubbed ffmpeg runner -----
describe('live-flatten-handler', () => {
  const originalLoad = Module._load;
  let objects; // 'bucket/key' -> Buffer
  let calls;
  let lines;
  let ffmpegCalls;
  let ffmpegResult;
  let handler;
  let deps;
  const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);
  const saved = { SOURCE_MEDIA_BUCKETS: process.env.SOURCE_MEDIA_BUCKETS, VIDEO_STAGING_BUCKET: process.env.VIDEO_STAGING_BUCKET, TMPDIR: process.env.TMPDIR, FFMPEG_PATH: process.env.FFMPEG_PATH };
  const tmp = fs.mkdtempSync(path.join(process.env.KIROCREW_SCRATCH || os.tmpdir(), 'live-flatten-test-'));
  const missing = (status) => Object.assign(new Error(status === 403 ? 'Access Denied' : 'NotFound'), { name: status === 403 ? 'AccessDenied' : 'NotFound', $metadata: { httpStatusCode: status } });

  before(() => {
    process.env.VIDEO_STAGING_BUCKET = 'staging-bucket';
    process.env.TMPDIR = tmp;
    // Read at module load, like the Lambda's environment (the smoke test only).
    if (process.env.FFMPEG_SMOKE) process.env.FFMPEG_PATH = process.env.FFMPEG_SMOKE;
    class Cmd { constructor(input) { this.input = input; } }
    const fake = {
      S3Client: class {
        async send(cmd) {
          const { Bucket, Key } = cmd.input;
          const id = `${Bucket}/${Key}`;
          calls.push([cmd.constructor.name, Bucket, Key]);
          if (cmd.constructor.name === 'PutObjectCommand') {
            const chunks = [];
            for await (const c of cmd.input.Body) chunks.push(c);
            objects.set(id, Buffer.concat(chunks));
            return {};
          }
          // No ListBucket: a missing key answers 403, as it would in AWS.
          if (!objects.has(id)) throw missing(Bucket === 'staging-bucket' ? 404 : 403);
          const b = objects.get(id);
          if (cmd.constructor.name === 'HeadObjectCommand') return { ContentLength: b.length };
          return { Body: { transformToByteArray: async () => new Uint8Array(b) } };
        }
      },
      GetObjectCommand: class GetObjectCommand extends Cmd {},
      HeadObjectCommand: class HeadObjectCommand extends Cmd {},
      PutObjectCommand: class PutObjectCommand extends Cmd {},
    };
    Module._load = function (request, ...rest) {
      return request === '@aws-sdk/client-s3' ? fake : originalLoad.call(this, request, ...rest);
    };
    const mod = require(path.join(HANDLER_DIR, 'index.js'));
    handler = mod.handler;
    deps = mod.deps;
  });
  beforeEach(() => {
    process.env.SOURCE_MEDIA_BUCKETS = '["example-proxy-*"]';
    objects = new Map();
    calls = [];
    ffmpegCalls = [];
    ffmpegResult = { code: 0, stderr: '' };
    // Stub runner: records the args and the joined TS it got, writes an "MP4".
    deps.runFfmpeg = async (args) => {
      const input = args[args.indexOf('-i') + 1];
      ffmpegCalls.push({ args, input: fs.readFileSync(input) });
      if (ffmpegResult.code === 0) fs.writeFileSync(args[args.length - 1], Buffer.from('MP4:' + fs.readFileSync(input).length));
      return ffmpegResult;
    };
    lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  });
  const restoreConsole = () => { for (const [k, f] of quiet) console[k] = f; };
  after(() => {
    restoreConsole();
    Module._load = originalLoad;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const segments = (rendition, from, to, base = 0) => {
    for (let n = from; n < to; n++) objects.set(`${MEDIA_BUCKET}/${PREFIX}${lw.segmentName(rendition, n + base)}`, Buffer.from(`[${rendition}${n + base}]`));
  };
  const details = (media = { segmentCount: 7703, segmentDuration: { numerator: 2002, denominator: 1000 } }) => ({
    id: ITEM_ID, itemType: 'video', proxyUrl: null,
    mimirDetails: { id: ITEM_ID, liveRecording: { state: 'finished' }, proxy: null, media,
      generatedContentLocation: { generatedMediaLocationId: `${MEDIA_BUCKET}/feeds/` } },
  });
  const logged = () => lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  const assertNoUrls = () => assert.ok(lines.every((l) => !/https?:\/\/|X-Amz-/.test(l)), lines.join('\n'));

  it('plan: 17 windows, segments numbered from 0, found with HeadObject only (no list)', async () => {
    segments('webproxy', 0, 1);
    const out = await handler({ action: 'plan', itemDetails: details() });
    assert.equal(out.status, 'windows');
    assert.deepEqual({ ...out, windows: out.windows.length }, {
      status: 'windows', itemId: ITEM_ID, bucket: MEDIA_BUCKET, prefix: PREFIX, segmentBase: 0, segmentCount: 7703,
      segmentDurationMs: SEG_MS, durationMs: Math.round(7703 * SEG_MS), windowCount: 17, windows: 17 });
    assert.deepEqual(calls.map((c) => c[0]), ['HeadObjectCommand']);
    assertNoUrls();
  });

  it('plan: segments numbered from 1 when 000000 is missing; highres alone is enough', async () => {
    segments('highres', 0, 1, 1);
    const out = await handler({ action: 'plan', itemDetails: details() });
    assert.equal(out.segmentBase, 1);
    assert.deepEqual(calls.map((c) => c[2].split('/').pop()), ['webproxy.000000.ts', 'webproxy.000001.ts', 'highres.000000.ts', 'highres.000001.ts']);
  });

  for (const [name, setup, reason] of [
    ['no segments at all', () => {}, 'LiveSegmentsMissing'],
    ['SourceMediaBucketArns blank (the role has no grant)', () => { process.env.SOURCE_MEDIA_BUCKETS = '[]'; }, 'LiveBucketNotListed'],
    ['the segment bucket is not listed', () => { process.env.SOURCE_MEDIA_BUCKETS = '["example-upload-*"]'; }, 'LiveBucketNotListed'],
  ]) {
    it(`plan: ${name} -> transcript-only (${reason})`, async () => {
      setup();
      const out = await handler({ action: 'plan', itemDetails: details() });
      assert.equal(out.status, 'transcript-only');
      assert.equal(out.reason, reason);
      assert.ok(logged().some((l) => l.step === 'plan' && l.reason === reason));
      if (reason === 'LiveBucketNotListed') assert.equal(calls.length, 0, 'no S3 call');
    });
  }

  it('plan: over the 24-window cap -> transcript-only (LiveTooLong), no S3 call', async () => {
    const out = await handler({ action: 'plan', itemDetails: details({ segmentCount: 7703 * 2, segmentDuration: 2.002 }) });
    assert.equal(out.status, 'transcript-only');
    assert.equal(out.reason, 'LiveTooLong');
    assert.match(out.detail, /35 windows of 900 s, over the cap of 24/);
    assert.equal(calls.length, 0);
  });

  it('plan: no segment duration or location -> transcript-only with the reason', async () => {
    assert.equal((await handler({ action: 'plan', itemDetails: details({ segmentCount: 7703 }) })).reason, 'LiveNoSegmentInfo');
    const d = details();
    delete d.mimirDetails.generatedContentLocation;
    assert.equal((await handler({ action: 'plan', itemDetails: d })).reason, 'LiveNoSegmentLocation');
  });

  const window1 = { index: 1, startSeg: 449, endSeg: 898, startMs: Math.round(449 * SEG_MS), endMs: Math.round(898 * SEG_MS) };
  const flatten = (extra = {}) => handler({ action: 'flatten', itemId: ITEM_ID, bucket: MEDIA_BUCKET, prefix: PREFIX, segmentBase: 0, window: window1, ...extra });
  const key1 = `live-flat/${ITEM_ID}/000449-000898.mp4`;

  it('flatten: joins the window\'s webproxy segments in order, remuxes with -c copy, writes live-flat/<id>/<start>-<end>.mp4', async () => {
    segments('webproxy', 449, 898);
    segments('highres', 449, 898);
    const out = await flatten();
    assert.deepEqual(out, { index: 1, startMs: window1.startMs, endMs: window1.endMs, bucket: 'staging-bucket', key: key1, format: 'mp4',
      bytes: objects.get(`staging-bucket/${key1}`).length, rendition: 'webproxy', cacheHit: false });
    const gets = calls.filter((c) => c[0] === 'GetObjectCommand');
    assert.equal(gets.length, 449);
    assert.deepEqual([gets[0][2], gets[448][2]], [`${PREFIX}webproxy.000449.ts`, `${PREFIX}webproxy.000897.ts`]);
    assert.ok(gets.every((c) => c[1] === MEDIA_BUCKET));
    assert.equal(ffmpegCalls.length, 1);
    const expected = Array.from({ length: 449 }, (_, i) => `[webproxy${449 + i}]`).join('');
    assert.equal(ffmpegCalls[0].input.toString(), expected, 'the segments, byte for byte, in order');
    const args = ffmpegCalls[0].args.join(' ');
    for (const a of ['-c copy', '-bsf:a aac_adtstoasc', '-movflags +faststart', '-map 0:v:0', '-map 0:a:0?', '-f mp4']) assert.ok(args.includes(a), a);
    assert.ok(!/-c:v (?!copy)|libx264|-crf/.test(args), 'no re-encode');
    const puts = calls.filter((c) => c[0] === 'PutObjectCommand');
    assert.deepEqual(puts.map((c) => [c[1], c[2]]), [['staging-bucket', key1]], 'one write, to staging only');
    const log = logged().find((l) => l.step === 'flatten');
    assert.deepEqual({ ...log, ms: 0 }, { action: 'live-flatten', step: 'flatten', itemId: ITEM_ID, window: 1, segments: '000449-000897', rendition: 'webproxy',
      bytesIn: expected.length, bytesOut: out.bytes, ffmpegExit: 0, cacheHit: false, ms: 0 });
    assertNoUrls();
    assert.deepEqual(fs.readdirSync(tmp), [], 'the work files are removed');
  });

  it('flatten: segment numbers start at segmentBase', async () => {
    segments('webproxy', 449, 898, 1);
    await flatten({ segmentBase: 1 });
    const gets = calls.filter((c) => c[0] === 'GetObjectCommand');
    assert.deepEqual([gets[0][2], gets[448][2]], [`${PREFIX}webproxy.000450.ts`, `${PREFIX}webproxy.000898.ts`]);
  });

  it('flatten: an existing MP4 for the window is reused (cache hit): no segment read, no ffmpeg, no write', async () => {
    objects.set(`staging-bucket/${key1}`, Buffer.from('cached-mp4'));
    const out = await flatten();
    assert.equal(out.cacheHit, true);
    assert.equal(out.bytes, 10);
    assert.equal(out.key, key1);
    assert.deepEqual(calls.map((c) => c[0]), ['HeadObjectCommand']);
    assert.equal(ffmpegCalls.length, 0);
    assert.ok(logged().some((l) => l.cacheHit === true && l.window === 1));
  });

  it('flatten: a missing webproxy segment -> the highres rendition for the whole window', async () => {
    segments('webproxy', 449, 898);
    objects.delete(`${MEDIA_BUCKET}/${PREFIX}webproxy.000600.ts`);
    segments('highres', 449, 898);
    const out = await flatten();
    assert.equal(out.rendition, 'highres');
    assert.equal(ffmpegCalls[0].input.toString(), Array.from({ length: 449 }, (_, i) => `[highres${449 + i}]`).join(''));
    assert.ok(lines.some((l) => l.includes('"missingSegment":"webproxy.000600.ts"')));
  });

  it('flatten: segments missing in both renditions -> LiveSegmentsMissing, nothing written', async () => {
    segments('webproxy', 449, 500);
    await assert.rejects(flatten(), { name: 'LiveSegmentsMissing', message: /window 1: segments 000449-000897 missing/ });
    assert.equal(calls.filter((c) => c[0] === 'PutObjectCommand').length, 0);
    assert.equal(ffmpegCalls.length, 0);
  });

  it('flatten: ffmpeg failure -> LiveFlattenFailed with the exit and the stderr tail, nothing written (the item goes transcript-only)', async () => {
    segments('webproxy', 449, 898);
    ffmpegResult = { code: 1, stderr: 'line1\nline2\nInvalid data found when processing input\n' };
    await assert.rejects(flatten(), { name: 'LiveFlattenFailed', message: /ffmpeg exit 1: .*Invalid data found/ });
    assert.equal(calls.filter((c) => c[0] === 'PutObjectCommand').length, 0);
    assert.ok(logged().some((l) => l.ffmpegExit === 1));
    assert.deepEqual(fs.readdirSync(tmp), []);
  });

  it('flatten: a non-missing S3 error is thrown as is (the Map catch sends the item transcript-only)', async () => {
    segments('webproxy', 449, 898);
    const realSend = Object.getPrototypeOf(deps.s3).send;
    deps.s3.send = async (cmd) => {
      if (cmd.constructor.name === 'GetObjectCommand') throw Object.assign(new Error('slow down'), { name: 'SlowDown', $metadata: { httpStatusCode: 503 } });
      return realSend.call(deps.s3, cmd);
    };
    try {
      await assert.rejects(flatten(), { name: 'SlowDown' });
    } finally {
      delete deps.s3.send;
    }
  });

  it('rejects an unknown action or a flatten without its inputs', async () => {
    await assert.rejects(handler({ action: 'nope' }), { name: 'LiveFlattenBadInput' });
    await assert.rejects(handler({ action: 'flatten', itemId: ITEM_ID }), { name: 'LiveFlattenBadInput' });
  });

  it('local ffmpeg smoke test on synthetic TS (set FFMPEG_SMOKE to an ffmpeg binary)', { skip: !process.env.FFMPEG_SMOKE && 'FFMPEG_SMOKE not set' }, async () => {
    restoreConsole();
    const { execFileSync } = require('node:child_process');
    const bin = process.env.FFMPEG_SMOKE;
    const dir = fs.mkdtempSync(path.join(tmp, 'smoke-'));
    // Three 2 s H.264 + AAC MPEG-TS segments, as a live recorder writes them.
    execFileSync(bin, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30000/1001', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', '6', '-c:v', 'libx264', '-g', '60', '-c:a', 'aac', '-f', 'segment', '-segment_time', '2', '-segment_format', 'mpegts', path.join(dir, 'webproxy.%06d.ts')]);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.ts'))) objects.set(`${MEDIA_BUCKET}/${PREFIX}${f}`, fs.readFileSync(path.join(dir, f)));
    const segCount = fs.readdirSync(dir).filter((x) => x.endsWith('.ts')).length;
    deps.runFfmpeg = require(path.join(HANDLER_DIR, 'index.js')).runFfmpeg;
    const out = await handler({ action: 'flatten', itemId: ITEM_ID, bucket: MEDIA_BUCKET, prefix: PREFIX, segmentBase: 0,
      window: { index: 0, startSeg: 0, endSeg: segCount, startMs: 0, endMs: segCount * 2000 } });
    const mp4 = path.join(dir, 'out.mp4');
    fs.writeFileSync(mp4, objects.get(`staging-bucket/${out.key}`));
    const probe = JSON.parse(execFileSync(bin.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'format=format_name,duration:stream=codec_name', '-of', 'json', mp4]).toString());
    assert.match(probe.format.format_name, /mp4/);
    assert.deepEqual(probe.streams.map((s) => s.codec_name).sort(), ['aac', 'h264']);
    assert.ok(Math.abs(Number(probe.format.duration) - 6) < 0.5, `duration ${probe.format.duration}`);
    // +faststart: the moov box comes before mdat.
    const buf = fs.readFileSync(mp4);
    assert.ok(buf.indexOf('moov') < buf.indexOf('mdat'), 'moov before mdat');
    console.log(`smoke: ${segCount} segments -> ${buf.length} bytes MP4, ${probe.format.duration} s, streams ${probe.streams.map((s) => s.codec_name).join('+')}`);
  });
});

// --- The state machine files ------------------------------------------------
const MISSING = Symbol('missing');
function get(input, p) {
  let v = input;
  for (const k of p.replace(/^\$\.?/, '').split('.').filter(Boolean)) {
    if (v === null || typeof v !== 'object' || !(k in v)) return MISSING;
    v = v[k];
  }
  return v;
}
function rule(r, input) {
  if (r.And) return r.And.every((x) => rule(x, input));
  if (r.Or) return r.Or.some((x) => rule(x, input));
  if (r.Not) return !rule(r.Not, input);
  const v = get(input, r.Variable);
  if ('IsPresent' in r) return (v !== MISSING) === r.IsPresent;
  if (v === MISSING) throw new Error(`States.Runtime: Invalid path '${r.Variable}'`);
  if ('IsNull' in r) return (v === null) === r.IsNull;
  if ('IsNumeric' in r) return (typeof v === 'number') === r.IsNumeric;
  if ('NumericGreaterThan' in r) return typeof v === 'number' && v > r.NumericGreaterThan;
  if ('StringEquals' in r) return v === r.StringEquals;
  throw new Error(`operator not modelled: ${JSON.stringify(r)}`);
}
const next = (state, input) => (state.Choices.find((c) => rule(c, input)) || { Next: state.Default }).Next;

const SFX = { summarize: 'Summarizer', chapterize: 'Chapterize' };
const MACHINES = [
  { files: ['summarize-content', 'summarize-content.no-transcribe-fallback'], kind: 'summarize', map: 'ProcessItemsSummarizer', content: 'SummarizeContent',
    handlerArn: '${SummarizerHandlerArn}', windowTask: 'SummarizeLiveWindow', staged: 'VideoStagedForTranscript' },
  { files: ['chapterize-content', 'chapterize-content.no-transcribe-fallback'], kind: 'chapterize', map: 'ProcessItemsChapterize', content: 'ChapterizeContent',
    handlerArn: '${ChapterizeHandlerArn}', windowTask: 'ChapterizeLiveWindow', staged: 'VideoStagedForChapters' },
];
const readFile = (k) => JSON.parse(fs.readFileSync(path.join(SM_DIR, `${k}.asl.json`), 'utf8'));
const LIVE = { id: ITEM_ID, liveRecording: { state: 'finished' }, proxy: null, media: { segmentCount: 7703 } };
const item = (mimirDetails) => ({ id: ITEM_ID, itemType: 'video', mimirDetails });

function assertLiveBranch(def, m, label) {
  const st = def.States[m.map].ItemProcessor.States;
  const s = SFX[m.kind];
  const choice = st[`LiveRecordingChoice${s}`];
  const plan = st[`PlanLiveWindows${s}`];
  const planChoice = st[`LivePlanChoice${s}`];
  const map = st[`FlattenLiveWindows${s}`];
  assert.ok(choice && plan && planChoice && map, `${label}: live branch states`);

  // Only live recordings without a flat file take the branch.
  assert.equal(choice.Default, m.content);
  assert.equal(next(choice, item(LIVE)), `PlanLiveWindows${s}`);
  for (const other of [{ ...LIVE, proxy: 'https://p.example/x.mp4' }, { ...LIVE, highRes: 'https://h.example/x.mp4' }, { ...LIVE, media: { segmentCount: 0 } },
    { ...LIVE, liveRecording: null }, { id: 'n', proxy: 'https://p.example/x.mp4' }, { id: 'n2', proxy: null }]) {
    assert.equal(next(choice, item(other)), m.content, `${label}: ${JSON.stringify(other)}`);
  }
  if (st[m.staged]) assert.deepEqual(choice.Choices[0].And, st[m.staged].Choices[1].And, `${label}: same rule as ${m.staged}`);

  // Plan: the flatten Lambda, result kept beside the item; a failure goes on to the model step.
  assert.equal(plan.Type, 'Task');
  assert.equal(plan.Resource, '${LiveFlattenHandlerArn}');
  assert.deepEqual(plan.Parameters, { action: 'plan', 'itemDetails.$': '$' });
  assert.equal(plan.ResultPath, '$.livePlan');
  assert.equal(plan.Next, `LivePlanChoice${s}`);
  assert.deepEqual(plan.Catch, [{ ErrorEquals: ['States.ALL'], ResultPath: '$.livePlanError', Next: m.content }]);
  assert.ok(plan.Retry.some((r) => r.ErrorEquals.includes('Lambda.ServiceException')));
  assert.equal(next(planChoice, { livePlan: { status: 'windows' } }), `FlattenLiveWindows${s}`);
  assert.equal(next(planChoice, { livePlan: { status: 'transcript-only' } }), m.content);

  // The Map over the windows.
  assert.equal(map.Type, 'Map');
  assert.equal(map.ItemsPath, '$.livePlan.windows');
  assert.equal(map.MaxConcurrency, 4);
  assert.deepEqual(map.ItemSelector, { 'window.$': '$$.Map.Item.Value', 'itemDetails.$': '$' });
  assert.equal(map.ResultPath, '$.liveWindows');
  assert.equal(map.Next, m.content);
  assert.deepEqual(map.Catch, [{ ErrorEquals: ['States.ALL'], ResultPath: '$.liveWindowsError', Next: m.content }]);
  const inner = map.ItemProcessor.States;
  const flat = inner[map.ItemProcessor.StartAt];
  assert.equal(flat.Resource, '${LiveFlattenHandlerArn}');
  assert.deepEqual(flat.Parameters, { action: 'flatten', 'itemId.$': '$.itemDetails.id', 'bucket.$': '$.itemDetails.livePlan.bucket',
    'prefix.$': '$.itemDetails.livePlan.prefix', 'segmentBase.$': '$.itemDetails.livePlan.segmentBase', 'window.$': '$.window' });
  assert.equal(flat.ResultPath, '$.flat');
  const count = inner[flat.Next];
  assert.equal(next(count, { itemDetails: { livePlan: { windowCount: 1 } } }), `LiveWindowFlattened${s}`, 'one window: flatten only');
  assert.equal(next(count, { itemDetails: { livePlan: { windowCount: 17 } } }), m.windowTask, 'several: a model call per window');
  assert.deepEqual(inner[`LiveWindowFlattened${s}`], { Type: 'Pass', OutputPath: '$.flat', End: true });
  const w = inner[m.windowTask];
  assert.equal(w.Parameters.FunctionName, m.handlerArn);
  assert.deepEqual(w.Parameters.Payload, { 'itemDetails.$': '$.itemDetails', 'liveWindow.$': '$.flat', 'windowCount.$': '$.itemDetails.livePlan.windowCount' });
  assert.equal(w.OutputPath, '$.Payload');
  assert.ok(w.Retry.some((r) => r.ErrorEquals.includes('ThrottlingException') && r.MaxAttempts >= 3), `${label}: Bedrock throttling retried`);
  assert.ok(Object.values(inner).every((x) => x.Type !== 'Fail'));

  // Room in the 3600 s run: up to 24 windows, 4 at a time, each one flatten
  // (about a minute) and one model call, and no waits. The
  // no-transcribe-fallback variants moved from 900 s to 3600 s for it.
  assert.equal(def.TimeoutSeconds, 3600);
}

describe('live branch (state-machines/*.asl.json)', () => {
  for (const m of MACHINES) {
    for (const f of m.files) it(f, () => assertLiveBranch(readFile(f), m, f));
  }

  it('every way a live item with a transcript reaches the model step goes through the live check', () => {
    for (const m of MACHINES) {
      const st = readFile(m.files[0]).States[m.map].ItemProcessor.States;
      const s = SFX[m.kind];
      const into = Object.entries(st).flatMap(([n, x]) => [...(x.Choices || []).map((c) => [n, c.Next]), [n, x.Next], [n, x.Default]])
        .filter(([, t]) => t === `LiveRecordingChoice${s}`).map(([n]) => n).sort();
      const want = m.kind === 'summarize' ? ['HasMimirTranscript', 'MimirTranscriptionChoice'] : ['HasMimirTranscriptChapterize', 'MimirTranscriptionChoiceChapters'];
      assert.deepEqual(into, want, m.files[0]);
      assert.equal(st[m.staged].Choices[1].Next, `PlanLiveWindows${s}`);
      const nt = readFile(m.files[1]).States[m.map].ItemProcessor.States;
      assert.equal(nt[m.kind === 'summarize' ? 'GetMimirDetailsSummarizer' : 'GetMimirDetailsChapterize'].Next, `LiveRecordingChoice${s}`);
    }
  });

  it('substitutions.json names the flatten Lambda for the four files', () => {
    const subs = JSON.parse(fs.readFileSync(path.join(SM_DIR, 'substitutions.json'), 'utf8'));
    for (const m of MACHINES) for (const f of m.files) assert.deepEqual(subs[f].LiveFlattenHandlerArn, { kind: 'lambda', key: 'live-flatten-handler', attribute: 'arn' }, f);
  });
});

// --- The synthesized template -----------------------------------------------
describe('live flatten (synth)', () => {
  const skip = fs.existsSync(TEMPLATE) ? false : `${TEMPLATE} not found: run \`npx cdk synth --quiet\` first`;
  let t;
  let fn;
  let roleId;
  before(() => {
    if (skip) return;
    t = JSON.parse(fs.readFileSync(TEMPLATE, 'utf8'));
    fn = Object.entries(t.Resources).find(([, r]) => r.Type === 'AWS::Lambda::Function' && r.Properties.FunctionName === 'msai-live-flatten-handler');
    roleId = fn && fn[1].Properties.Role['Fn::GetAtt'][0];
  });
  const statements = () => Object.values(t.Resources)
    .filter((r) => r.Type === 'AWS::IAM::Policy' && r.Properties.Roles.some((ref) => ref.Ref === roleId))
    .flatMap((r) => r.Properties.PolicyDocument.Statement);

  it('the Lambda: ffmpeg layer, 15 min, 2 GB memory, 4 GB /tmp, staging bucket and bucket patterns', { skip }, () => {
    assert.ok(fn, 'msai-live-flatten-handler');
    const p = fn[1].Properties;
    assert.equal(p.Timeout, 900);
    assert.equal(p.MemorySize, 2048);
    assert.equal(p.EphemeralStorage.Size, 4096);
    assert.equal(p.Layers.length, 1);
    const layer = t.Resources[p.Layers[0].Ref];
    assert.equal(layer.Properties.LayerName, 'ffmpeg-static');
    assert.equal(p.Environment.Variables.FFMPEG_PATH, '/opt/bin/ffmpeg');
    assert.ok(p.Environment.Variables.VIDEO_STAGING_BUCKET);
    assert.ok('SOURCE_MEDIA_BUCKETS' in p.Environment.Variables);
  });

  it('the role: fixed name, ARN output, S3 only GetObject+PutObject on staging live-flat/* (plus the media buckets when set)', { skip }, () => {
    assert.equal(t.Resources[roleId].Properties.RoleName, 'msai-live-flatten-handler');
    assert.deepEqual(t.Outputs.LiveFlattenHandlerRoleArn.Value, { 'Fn::GetAtt': [roleId, 'Arn'] });
    const s3 = statements().filter((s) => [s.Action].flat().some((a) => a.startsWith('s3:')));
    const staging = s3.filter((s) => s.Action !== 's3:GetObject');
    assert.equal(staging.length, 1);
    assert.deepEqual([staging[0].Action].flat().sort(), ['s3:GetObject', 's3:PutObject']);
    const res = JSON.stringify(staging[0].Resource);
    assert.ok(res.endsWith('/live-flat/*"]]}') || res.includes('/live-flat/*'), res);
    assert.ok(!res.includes('"*"'));
    // Nothing else: no list, no delete, no other bucket.
    assert.ok(statements().every((s) => ![s.Action].flat().some((a) => /s3:(List|Delete|\*)/.test(a))));
    assert.ok(statements().every((s) => ![s.Action].flat().some((a) => a.startsWith('bedrock:'))));
  });

  it('the Summarize and Chapterize state machines may invoke it and get its ARN', { skip }, () => {
    const fnId = fn[0];
    for (const name of ['msai-summarize-content', 'msai-chapterize-content']) {
      const [, sm] = Object.entries(t.Resources).find(([, r]) => r.Type === 'AWS::StepFunctions::StateMachine' && r.Properties.StateMachineName === name);
      assert.deepEqual(sm.Properties.DefinitionSubstitutions.LiveFlattenHandlerArn, { 'Fn::GetAtt': [fnId, 'Arn'] }, name);
      const smRole = sm.Properties.RoleArn['Fn::GetAtt'][0];
      const st = Object.values(t.Resources).filter((r) => r.Type === 'AWS::IAM::Policy' && r.Properties.Roles.some((ref) => ref.Ref === smRole))
        .flatMap((r) => r.Properties.PolicyDocument.Statement);
      assert.ok(st.some((s) => s.Action === 'lambda:InvokeFunction' && JSON.stringify(s.Resource).includes(fnId)), name);
    }
  });
});

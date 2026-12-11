// Run with: npm ci && node --test   (from lambda/chapterize-handler)
//
// The handler throws on every real error, so the state machine's catch marks
// the item failed instead of the run ending SUCCEEDED with no chapters. Zero
// chapters (an unparseable reply, or every chapter outside the video) is an
// error: ChapterizeNoChapters.
// Bedrock, S3 and Secrets Manager are in-process fakes and fetch is stubbed,
// so nothing touches AWS or Mimir.
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let converse;
let sentCommands = [];
let s3Commands = [];
const fakes = {
  '@aws-sdk/client-bedrock-runtime': {
    BedrockRuntimeClient: class { async send(cmd) { sentCommands.push(cmd); return converse(); } },
    ConverseCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-secrets-manager': {
    SecretsManagerClient: class { async send() { return { SecretString: 'FAKE-MIMIR-KEY' }; } },
    GetSecretValueCommand: class { constructor(input) { this.input = input; } },
  },
  '@aws-sdk/client-s3': {
    // HeadObject succeeds (a 141 MB original), so a listed original is read in place.
    S3Client: class { async send(cmd) { s3Commands.push(cmd); return cmd.constructor.name === 'HeadObjectCommand' ? { ContentLength: 141 * 1024 * 1024 } : {}; } },
    PutObjectCommand: class PutObjectCommand { constructor(input) { this.input = input; } },
    HeadObjectCommand: class HeadObjectCommand { constructor(input) { this.input = input; } },
    GetObjectCommand: class GetObjectCommand { constructor(input) { this.input = input; } },
  },
};
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const ITEM_ID = '00000000-0000-4000-8000-000000000002';
const event = (durationMs = 60000) => ({
  mimirApiKey: 'FAKE-MIMIR-KEY',
  itemDetails: {
    id: ITEM_ID, title: 'Clip', itemType: 'video',
    ingestSourceS3Bucket: 'src-bucket', ingestSourceFullPath: 'clips/a.mp4',
    mimirDetails: { technicalMetadata: { formData: { technical_media_duration: durationMs } } },
  },
});
const reply = (text) => () => ({ output: { message: { content: [{ text }] } } });

let handler;
const originalFetch = global.fetch;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);

const PROXY_URL = 'https://proxy.example/clip.mp4';
const savedSourceMediaBuckets = process.env.SOURCE_MEDIA_BUCKETS;

before(() => {
  // Read at module load, like the deployed Lambda's environment.
  process.env.SOURCE_MEDIA_BUCKETS = '["src-*"]';
  process.env.VIDEO_STAGING_BUCKET = 'staging-bucket';
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  sentCommands = [];
  s3Commands = [];
  global.fetch = async (url) => (String(url) === PROXY_URL
    ? { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) }
    : { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) });
});
after(() => {
  global.fetch = originalFetch;
  if (savedSourceMediaBuckets === undefined) delete process.env.SOURCE_MEDIA_BUCKETS;
  else process.env.SOURCE_MEDIA_BUCKETS = savedSourceMediaBuckets;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

describe('chapterize-handler errors', () => {
  it('rethrows a Bedrock error instead of returning an empty chapter list', async () => {
    converse = () => { throw Object.assign(new Error('model timed out'), { name: 'ModelTimeoutException' }); };
    await assert.rejects(handler(event()), { name: 'ModelTimeoutException' });
  });

  it('throws ChapterizeNoChapters for a reply with no chapters JSON', async () => {
    converse = reply('I could not watch this video.');
    await assert.rejects(handler(event()), { name: 'ChapterizeNoChapters', message: new RegExp(ITEM_ID) });
  });

  it('throws ChapterizeNoChapters for an empty chapters array', async () => {
    converse = reply('{"chapters": []}');
    await assert.rejects(handler(event()), { name: 'ChapterizeNoChapters' });
  });

  it('throws ChapterizeNoChapters when every chapter is outside the video', async () => {
    converse = reply('{"chapters": [{"startMs": 90000, "endMs": 95000, "title": "Late"}]}');
    await assert.rejects(handler(event(60000)), { name: 'ChapterizeNoChapters', message: /outside/ });
  });
});

describe('chapterize-handler results', () => {
  it('returns the parsed chapters', async () => {
    converse = reply('{"chapters": [{"startMs": 0, "endMs": 30000, "title": "Opening"}, {"startMs": 30000, "endMs": 60000, "title": "Interview"}]}');
    const out = await handler(event(60000));
    assert.equal(out.id, ITEM_ID);
    assert.deepEqual(out.chapters.map((c) => c.title), ['Opening', 'Interview']);
    assert.equal(out.mode, 'video');
    assert.ok(sentCommands[0].input.messages[0].content[0].video, 'a normal item still sends its video');
    assert.equal(out.error, undefined);
  });
});

// A finished NDI live recording, shaped like the Mimir item 'COUNCIL MEETING 2'
// (4 h 17 min, 7703 MPEG-TS segments, no proxy, no highRes, no ingest source)
// with a Trint transcript in Mimir. Fake ids and URLs only.
const LIVE_ID = '00000000-0000-4000-8000-0000000000aa';
const LIVE_DURATION_MS = (4 * 60 + 17) * 60 * 1000;
const TRANSCRIPT_URL = 'https://transcripts.example/live/timed.json?X-Amz-Signature=fake-signature';
function liveItem({ transcript = true, durationMs = LIVE_DURATION_MS } = {}) {
  const technicalMetadata = durationMs ? { formData: { technical_media_duration: durationMs } } : undefined;
  const mimirDetails = {
    id: LIVE_ID, title: 'COUNCIL MEETING 2', itemType: 'video', itemState: 'resources_deleted', mediaType: 'video/mp2t',
    liveRecording: { state: 'finished' }, media: { segmentCount: 7703 },
    generatedContentLocation: 'example-media-bucket/feeds/', proxy: null,
    transcriptionEnabled: true, transcriptionState: transcript ? 'complete' : 'none', technicalMetadata,
  };
  if (transcript) mimirDetails.timedTranscriptUrl = TRANSCRIPT_URL;
  return { id: LIVE_ID, title: 'COUNCIL MEETING 2', itemType: 'video', proxyUrl: null, highRes: undefined, highResUrl: undefined,
    sourceVideoUri: '', ingestSourceS3Bucket: '', ingestSourceFullPath: '', videoDurationMs: durationMs, mimirDetails };
}
// A Mimir timed transcript ({ "0": { content, startTime, endTime } }, ms): a
// sentence (one segment) every 12 words, `words` words over `durationMs`.
function timedTranscript(words, durationMs) {
  const step = durationMs / words;
  const out = {};
  for (let i = 0; i < words; i++) {
    out[i] = { content: `w${i}${i % 12 === 11 ? '.' : ''}`, startTime: Math.round(i * step), endTime: Math.round(i * step + step * 0.8) };
  }
  return out;
}
const segStart = (k, words, durationMs) => Math.round(12 * k * (durationMs / words));
function assertGapless(chapters, durationMs) {
  assert.ok(chapters.length > 0);
  assert.equal(chapters[0].startMs, 0, 'first chapter starts at 0');
  for (let i = 1; i < chapters.length; i++) {
    assert.equal(chapters[i].startMs, chapters[i - 1].endMs, `chapter ${i} starts where ${i - 1} ends`);
    assert.ok(chapters[i].startMs > chapters[i - 1].startMs, 'ordered');
  }
  assert.equal(chapters[chapters.length - 1].endMs, durationMs, 'last chapter ends at the duration');
}

describe('chapterize-handler transcript-only (live recording without a flat file)', () => {
  let lines;
  let transcriptDoc;
  const prompt = (cmd) => cmd.input.messages[0].content[0].text;
  beforeEach(() => {
    transcriptDoc = timedTranscript(600, 10 * 60 * 1000);
    global.fetch = async (url) => {
      if (String(url) === TRANSCRIPT_URL) return { ok: true, status: 200, json: async () => transcriptDoc };
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
    };
    lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  });
  const loud = () => { for (const k of ['log', 'warn', 'error']) console[k] = () => {}; };

  it('the 4 h 17 min item: chapters at segment starts, ordered, gapless, within the duration', async () => {
    const WORDS = 36000;
    transcriptDoc = timedTranscript(WORDS, LIVE_DURATION_MS);
    // Unordered, a duplicate, an index past the end and a repeated title.
    converse = reply(JSON.stringify({ chapters: [
      { startSegment: 1500, title: 'Budget Hearing' },
      { startSegment: 0, title: 'Call to Order' },
      { startSegment: 400, title: 'Public Comment' },
      { startSegment: 400, title: 'Duplicate' },
      { startSegment: 2100, title: 'Budget Hearing' },
      { startSegment: 99999, title: 'Out of range' },
      { startSegment: 2800, title: 'Adjournment' },
    ] }));
    try {
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem() });
      assert.equal(out.mode, 'transcript-only');
      assert.equal(out.modeReason, 'NoVideoFile');
      assert.equal(out.videoSource, 'none');
      assert.equal(out.durationMs, LIVE_DURATION_MS);
      assert.equal(out.durationSource, 'technicalMetadata');
      assert.equal(out.transcriptParts, 1, 'a 4 h transcript fits one call');
      assert.deepEqual(out.chapters.map((c) => c.title), ['Call to Order', 'Public Comment', 'Budget Hearing', 'Adjournment']);
      assert.deepEqual(out.chapters.map((c) => c.startMs), [0, segStart(400, WORDS, LIVE_DURATION_MS), segStart(1500, WORDS, LIVE_DURATION_MS), segStart(2800, WORDS, LIVE_DURATION_MS)]);
      assertGapless(out.chapters, LIVE_DURATION_MS);
      assert.equal(sentCommands.length, 1);
      assert.ok(sentCommands[0].input.messages[0].content.every((c) => !c.video), 'no video sent');
      assert.match(prompt(sentCommands[0]), /\[0\] 00:00:00 w0 /);
      assert.match(prompt(sentCommands[0]), /\[2999\] 04:16:\d\d /);
      assert.match(prompt(sentCommands[0]), /recording is 04:17:00 long/);
      assert.match(prompt(sentCommands[0]), /roughly 40 chapters/);
      assert.equal(s3Commands.length, 0, 'no HeadObject, no staging');
      assert.ok(lines.some((l) => l.includes('segmented live recording, no flat file (7703 segments, no proxy or highRes)')));
      assert.ok(lines.some((l) => l.includes('"mode":"transcript-only"')));
      assert.ok(lines.every((l) => !l.includes('fake-signature')), 'no pre-signed URL query logged');
    } finally { loud(); }
  });

  it('with no duration in Mimir, the last transcript segment ends the last chapter', async () => {
    converse = reply('{"chapters": [{"startSegment": 0, "title": "Opening"}, {"startSegment": 25, "title": "Second"}]}');
    try {
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem({ durationMs: 0 }) });
      assert.equal(out.durationSource, 'transcript');
      assertGapless(out.chapters, out.durationMs);
      assert.equal(out.durationMs, Math.max(...Object.values(transcriptDoc).map((w) => w.endTime)));
    } finally { loud(); }
  });

  it('a transcript over the per-call limit is chaptered part by part; the parts join gapless', async () => {
    const { chapterizeTranscriptOnly } = require('./index.js');
    const segments = Array.from({ length: 300 }, (_, i) => ({ startMs: i * 10000, endMs: i * 10000 + 9000, text: `sentence ${i} ${'x'.repeat(40)}` }));
    converse = () => {
      const text = prompt(sentCommands[sentCommands.length - 1]);
      const [, from, to] = /segments (\d+) to (\d+)/.exec(text).map(Number);
      // The model names the middle of each part only; the part start is added.
      return { output: { message: { content: [{ text: JSON.stringify({ chapters: [{ startSegment: Math.floor((from + to) / 2), title: `Topic ${from}` }] }) }] } } };
    };
    try {
      const out = await chapterizeTranscriptOnly({ itemDetails: { id: LIVE_ID, mimirDetails: {} }, segments, modelId: 'm', reason: 'NoVideoFile', maxChars: 4000 });
      assert.ok(out.transcriptParts >= 4, `${out.transcriptParts} parts`);
      assert.equal(sentCommands.length, out.transcriptParts);
      assertGapless(out.chapters, 299 * 10000 + 9000);
      // Each part opens a chapter at its first segment, carrying the part's title.
      assert.equal(out.chapters.length, out.transcriptParts);
    } finally { loud(); }
  });

  it('fails with NoVideoFile naming the case when there is no transcript, with the Summarize text', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    try {
      await assert.rejects(handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem({ transcript: false }) }), {
        name: 'NoVideoFile',
        message: `Mimir item ${LIVE_ID} is a segmented live recording, no flat file (7703 segments, no proxy or highRes) and has no transcript; generate a proxy or transcript in Mimir and retry`,
      });
      assert.equal(sentCommands.length, 0);
    } finally { loud(); }
  });

  it('fails with NoVideoFile when the transcript has no timestamps', async () => {
    transcriptDoc = { fullTranscript: 'Words with no times.' };
    converse = () => { throw new Error('Bedrock must not be called'); };
    try {
      await assert.rejects(handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem() }), {
        name: 'NoVideoFile', message: /no flat file .* and has a transcript with no timestamps; generate a proxy or transcript/,
      });
    } finally { loud(); }
  });

  it('throws ChapterizeNoChapters for a transcript-only reply with no usable chapters', async () => {
    converse = reply('{"chapters": [{"startSegment": 99999, "title": "Nowhere"}]}');
    try {
      await assert.rejects(handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem() }), { name: 'ChapterizeNoChapters', message: /transcript-only/ });
    } finally { loud(); }
  });
});

describe('transcript-only.js chaptersFromPicks', () => {
  const { chaptersFromPicks, MIN_CHAPTER_MS } = require('./transcript-only');
  const segs = [0, 2000, 60000, 61000, 120000].map((s) => ({ startMs: s, endMs: s + 900, text: 't' }));
  it('merges a chapter under MIN_CHAPTER_MS into the one before', () => {
    const out = chaptersFromPicks([{ startSegment: 0, title: 'A' }, { startSegment: 2, title: 'B' }, { startSegment: 3, title: 'C' }, { startSegment: 4, title: 'D' }], segs, 180000);
    assert.ok(61000 - 60000 < MIN_CHAPTER_MS);
    // B (60 s to 61 s) goes into A.
    assert.deepEqual(out, [{ startMs: 0, endMs: 61000, title: 'A' }, { startMs: 61000, endMs: 120000, title: 'C' }, { startMs: 120000, endMs: 180000, title: 'D' }]);
  });
  it('a too-short first chapter is folded into the next, which then starts at 0', () => {
    const out = chaptersFromPicks([{ startSegment: 0, title: 'A' }, { startSegment: 1, title: 'B' }], segs, 180000);
    assert.deepEqual(out, [{ startMs: 0, endMs: 180000, title: 'B' }]);
  });
  it('drops starts at or after the duration and names untitled chapters', () => {
    const out = chaptersFromPicks([{ startSegment: 0 }, { startSegment: 4, title: 'Late' }], segs, 100000);
    assert.deepEqual(out, [{ startMs: 0, endMs: 100000, title: 'Chapter 1' }]);
  });
});

describe('chapterize-handler video source (SourceMediaBucketArns)', () => {
  const CHAPTERS = '{"chapters": [{"startMs": 0, "endMs": 60000, "title": "Opening"}]}';
  const withSource = (bucket, key) => {
    const e = event(60000);
    Object.assign(e.itemDetails, { ingestSourceS3Bucket: bucket, ingestSourceFullPath: key, proxyUrl: PROXY_URL });
    return e;
  };
  const heads = () => s3Commands.filter((c) => c.constructor.name === 'HeadObjectCommand');
  const uriOf = (cmd) => cmd.input.messages[0].content[0].video.source.s3Location.uri;

  it('reads a listed original in place', async () => {
    converse = reply(CHAPTERS);
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'direct-s3');
    assert.equal(uriOf(sentCommands[0]), 's3://src-bucket/clips/a.mov');
    assert.equal(sentCommands[0].input.messages[0].content[0].video.format, 'mov');
  });

  it('skips the HeadObject for a bucket no pattern matches and stages the proxy', async () => {
    converse = reply(CHAPTERS);
    const out = await handler(withSource('mimir-upload-wrgb-7473-us-east-1', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(heads().length, 0);
    assert.match(uriOf(sentCommands[0]), /^s3:\/\/staging-bucket\/chapterize\//);
  });

  it('retries once with the staged proxy when Bedrock rejects the original', async () => {
    let calls = 0;
    converse = () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Access denied to the S3 object'), { name: 'AccessDeniedException' });
      return { output: { message: { content: [{ text: CHAPTERS }] } } };
    };
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(out.chapters.length, 1);
    assert.deepEqual(sentCommands.map(uriOf).map((u) => u.split('/')[2]), ['src-bucket', 'staging-bucket']);
  });

  it('reads the proxy in place first; a Bedrock rejection is retried once with the staged proxy; no signature is logged', async () => {
    const S3_PROXY = 'https://src-proxy.s3.us-east-1.amazonaws.com/item-2/proxy_1.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc';
    const lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
    global.fetch = async (url) => (String(url) === S3_PROXY
      ? { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) }
      : { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) });
    try {
      converse = reply(CHAPTERS);
      const e = withSource('src-bucket', 'clips/a.mov');
      e.itemDetails.proxyUrl = S3_PROXY;
      const first = await handler(e);
      assert.equal(first.videoSource, 'proxy-in-place');
      assert.equal(uriOf(sentCommands[0]), 's3://src-proxy/item-2/proxy_1.mp4');
      assert.deepEqual(heads().map((c) => c.input.Bucket), ['src-proxy']);

      sentCommands = [];
      s3Commands = [];
      let calls = 0;
      converse = () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error('Unable to read'), { name: 'ValidationException' });
        return { output: { message: { content: [{ text: CHAPTERS }] } } };
      };
      const retried = await handler(e);
      assert.equal(retried.videoSource, 'staged-from-proxy');
      assert.deepEqual(sentCommands.map(uriOf).map((u) => u.split('/')[2]), ['src-proxy', 'staging-bucket']);
      assert.deepEqual(heads().map((c) => c.input.Bucket), ['src-proxy'], 'the retry never tries the original');
      assert.deepEqual(s3Commands.filter((c) => c.constructor.name === 'PutObjectCommand').map((c) => c.input.Bucket), ['staging-bucket']);
      assert.ok(lines.length > 0 && lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));
    } finally {
      for (const k of ['log', 'warn', 'error']) console[k] = () => {};
    }
  });
});

// The state machine's live branch (test/live-flatten.test.js) leaves livePlan
// and liveWindows (or livePlanError / liveWindowsError) on the item.
describe('chapterize-handler live windows (segmented live recording flattened to MP4)', () => {
  let lines;
  let transcriptDoc;
  const WIN = 15 * 60 * 1000;
  const flatKey = (i) => `live-flat/${LIVE_ID}/${String(i * 449).padStart(6, '0')}-${String((i + 1) * 449).padStart(6, '0')}.mp4`;
  const win = (i, extra = {}) => ({ index: i, startMs: i * WIN, endMs: (i + 1) * WIN, bucket: 'staging-bucket', key: flatKey(i), format: 'mp4', rendition: 'webproxy', cacheHit: false, ...extra });
  const plan = (n) => ({ status: 'windows', windowCount: n, durationMs: n * WIN, windows: Array.from({ length: n }, (_, i) => win(i)) });
  // A live item with no Mimir duration, so the duration comes from the segments.
  const withLive = (extra) => ({ ...liveItem({ durationMs: 0 }), ...extra });
  beforeEach(() => {
    transcriptDoc = timedTranscript(900, 3 * WIN);
    global.fetch = async (url) => {
      if (String(url) === TRANSCRIPT_URL) return { ok: true, status: 200, json: async () => transcriptDoc };
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
    };
    lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  });
  const done = () => {
    for (const k of ['log', 'warn', 'error']) console[k] = () => {};
    assert.ok(lines.every((l) => !l.includes('fake-signature')), 'no pre-signed URL query logged');
  };

  it('one window: its MP4 on the normal video path, duration from the segments', async () => {
    try {
      converse = reply(JSON.stringify({ chapters: [{ startMs: 0, endMs: 400000, title: 'Opening' }, { startMs: 400000, endMs: 900000, title: 'Vote' }] }));
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(1), liveWindows: [win(0)] }) });
      assert.equal(out.mode, 'video');
      assert.equal(out.videoSource, 'live-flat');
      assert.equal(out.liveWindows, 1);
      assert.deepEqual(out.chapters.map((c) => [c.startMs, c.endMs]), [[0, 400000], [400000, WIN]]);
      assert.equal(sentCommands[0].input.messages[0].content[0].video.source.s3Location.uri, `s3://staging-bucket/${flatKey(0)}`);
      assert.match(sentCommands[0].input.messages[0].content.at(-1).text, /All timestamps must be within 0 to 900000 milliseconds/);
      assert.equal(s3Commands.length, 0);
    } finally { done(); }
  });

  it('a window step: chapters from the window MP4 and slice, offset to recording time, out-of-window starts dropped', async () => {
    try {
      converse = reply(JSON.stringify({ chapters: [{ startMs: 300000, title: 'Budget' }, { startMs: 0, title: 'Zoning (cont.)' }, { startMs: 950000, title: 'Past the end' }, { startMs: -5, title: 'Negative' }] }));
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(3) }), liveWindow: win(1), windowCount: 3 });
      assert.deepEqual(out.chapters, [{ startMs: WIN, title: 'Zoning (cont.)' }, { startMs: WIN + 300000, title: 'Budget' }]);
      assert.equal(out.index, 1);
      assert.equal(out.key, flatKey(1));
      const content = sentCommands[0].input.messages[0].content;
      assert.equal(content[0].video.source.s3Location.uri, `s3://staging-bucket/${flatKey(1)}`);
      assert.match(content[1].text, /\[00:00:00\] w300 /);
      assert.match(content[2].text, /window 2 of 3 .*It is 900\.0 seconds long.*within 0 to 900000 milliseconds/s);
      assert.match(content[2].text, /roughly 3 chapters/);
    } finally { done(); }
  });

  it('several windows: merged, ordered, gapless to the end, a topic over a window boundary kept as one chapter; no model call', async () => {
    try {
      converse = () => { throw new Error('Bedrock must not be called'); };
      const windows = [
        win(2, { chapters: [{ startMs: 2 * WIN, title: 'Budget' }, { startMs: 2 * WIN + 600000, title: 'Adjournment' }] }),
        win(0, { chapters: [{ startMs: 0, title: 'Call to Order' }, { startMs: 500000, title: 'Zoning' }] }),
        win(1, { chapters: [{ startMs: WIN + 1000, title: 'Zoning' }, { startMs: WIN + 398000, title: 'Tiny' }, { startMs: WIN + 400000, title: 'Budget' }] }),
      ];
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(3), liveWindows: windows }) });
      assert.equal(out.mode, 'video-windows');
      assert.equal(out.videoSource, 'live-flat');
      assert.equal(out.liveWindows, 3);
      assert.equal(out.durationMs, 3 * WIN);
      assert.deepEqual(out.chapters.map((c) => c.title), ['Call to Order', 'Zoning', 'Budget', 'Adjournment']);
      assertGapless(out.chapters, 3 * WIN);
      assert.equal(out.chapters[2].startMs, WIN + 400000, 'the 2 s "Tiny" chapter is merged into the one before');
      assert.equal(sentCommands.length, 0);
    } finally { done(); }
  });

  it('several windows with no chapters at all: ChapterizeNoChapters', async () => {
    try {
      await assert.rejects(handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(2), liveWindows: [win(0, { chapters: [] }), win(1, { chapters: [] })] }) }), { name: 'ChapterizeNoChapters' });
    } finally { done(); }
  });

  it('a failed window step: transcript-only chapters with modeReason LiveFlattenFailed', async () => {
    try {
      converse = reply(JSON.stringify({ chapters: [{ startSegment: 0, title: 'Opening' }, { startSegment: 40, title: 'Votes' }] }));
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(3), liveWindowsError: { Error: 'LiveSegmentsMissing', Cause: 'window 2: segments missing' } }) });
      assert.equal(out.mode, 'transcript-only');
      assert.equal(out.modeReason, 'LiveFlattenFailed');
      assert.match(out.modeDetail, /LiveSegmentsMissing/);
      assert.ok(sentCommands[0].input.messages[0].content.every((c) => !c.video));
      assertGapless(out.chapters, out.durationMs);
    } finally { done(); }
  });

  it('too long for the window cap: transcript-only with modeReason LiveTooLong', async () => {
    try {
      converse = reply(JSON.stringify({ chapters: [{ startSegment: 0, title: 'Opening' }] }));
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: { status: 'transcript-only', reason: 'LiveTooLong', detail: '30 windows' } }) });
      assert.equal(out.modeReason, 'LiveTooLong');
      assert.equal(out.modeDetail, '30 windows');
    } finally { done(); }
  });
});

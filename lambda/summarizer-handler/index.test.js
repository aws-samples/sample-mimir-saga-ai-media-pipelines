// Run with: npm ci && node --test   (from lambda/summarizer-handler)
//
// The handler throws on every real error, so the state machine's catch marks
// the item failed and UpdateMimirWithSummary never runs. It never returns an
// error text or a placeholder as `summary`: that text would be PATCHed into
// the item's description. An empty model reply is an error (SummaryEmpty).
// A non-video item returns status skipped and no summary.
// Bedrock, S3 and Secrets Manager are in-process fakes and fetch is stubbed,
// so nothing touches AWS or Mimir. The stub also records every request, which
// proves the handler itself never writes to Mimir.
const { describe, it, before, beforeEach, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

let converse; // () => response, or throws
let sentCommands = [];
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
    // HeadObject succeeds by default (headObject below), so the video is read
    // in place (no staging).
    S3Client: class { async send(cmd) { s3Commands.push(cmd); return cmd.constructor.name === 'HeadObjectCommand' ? headObject(cmd) : {}; } },
    PutObjectCommand: class PutObjectCommand { constructor(input) { this.input = input; } },
    HeadObjectCommand: class HeadObjectCommand { constructor(input) { this.input = input; } },
    GetObjectCommand: class GetObjectCommand { constructor(input) { this.input = input; } },
  },
};
let s3Commands = [];
let headObject = () => ({ ContentLength: 141 * 1024 * 1024 });
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  return Object.prototype.hasOwnProperty.call(fakes, request) ? fakes[request] : originalLoad.call(this, request, ...rest);
};

const ITEM_ID = '00000000-0000-4000-8000-000000000001';
const event = (itemType = 'video') => ({
  mimirApiKey: 'FAKE-MIMIR-KEY',
  itemDetails: { id: ITEM_ID, title: 'Clip', itemType, ingestSourceS3Bucket: 'src-bucket', ingestSourceFullPath: 'clips/a.mp4' },
});
const reply = (text) => () => ({ output: { message: { content: text === undefined ? [] : [{ text }] } } });

let handler;
let requests;
const originalFetch = global.fetch;
const quiet = ['log', 'warn', 'error'].map((k) => [k, console[k]]);

const PROXY_URL = 'https://proxy.example/clip.mp4';
const savedSourceMediaBuckets = process.env.SOURCE_MEDIA_BUCKETS;

before(() => {
  // Read at module load, like the deployed Lambda's environment.
  process.env.SOURCE_MEDIA_BUCKETS = '["src-*","example-upload-*"]';
  process.env.VIDEO_STAGING_BUCKET = 'staging-bucket';
  handler = require('./index.js').handler;
  for (const [k] of quiet) console[k] = () => {};
});
beforeEach(() => {
  requests = [];
  s3Commands = [];
  sentCommands = [];
  headObject = () => ({ ContentLength: 141 * 1024 * 1024 });
  // No transcript in Mimir; the proxy URL serves a few bytes of video.
  global.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method || 'GET' });
    if (String(url) === PROXY_URL) return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) };
    return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
  };
});
after(() => {
  global.fetch = originalFetch;
  if (savedSourceMediaBuckets === undefined) delete process.env.SOURCE_MEDIA_BUCKETS;
  else process.env.SOURCE_MEDIA_BUCKETS = savedSourceMediaBuckets;
  for (const [k, f] of quiet) console[k] = f;
  Module._load = originalLoad;
});

function assertNoMimirWrite() {
  assert.deepEqual(requests.filter((r) => r.method !== 'GET'), [], 'the handler sends no write to Mimir');
}

describe('summarizer-handler errors', () => {
  it('rethrows a Bedrock error instead of returning it as the summary', async () => {
    converse = () => { throw Object.assign(new Error('ThrottlingException: slow down'), { name: 'ThrottlingException' }); };
    await assert.rejects(handler(event()), { name: 'ThrottlingException', message: /slow down/ });
    assertNoMimirWrite();
  });

  it('throws SummaryEmpty when the model returns no text', async () => {
    converse = reply(undefined);
    await assert.rejects(handler(event()), { name: 'SummaryEmpty', message: new RegExp(ITEM_ID) });
    assertNoMimirWrite();
  });

  it('throws SummaryEmpty when the model returns only whitespace', async () => {
    converse = reply('   \n ');
    await assert.rejects(handler(event()), { name: 'SummaryEmpty' });
  });

  it('throws NoVideoFile when the video cannot be located and there is no transcript', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    const e = event();
    e.itemDetails.ingestSourceS3Bucket = '';
    await assert.rejects(handler(e), {
      name: 'NoVideoFile',
      message: `Mimir item ${ITEM_ID} has no video file (no proxy or highRes URL and no readable original) and no transcript; generate a proxy or transcript in Mimir and retry`,
    });
    assert.equal(sentCommands.length, 0);
  });
});

describe('summarizer-handler results', () => {
  it('returns the trimmed model text as the summary', async () => {
    converse = reply('  A reporter talks to residents.  ');
    const out = await handler(event());
    assert.equal(out.summary, 'A reporter talks to residents.');
    assert.equal(out.id, ITEM_ID);
    assert.equal(out.mode, 'video');
    assert.equal(out.error, undefined);
    assertNoMimirWrite();
    assert.ok(sentCommands[0].input.messages[0].content[0].video, 'a normal item still sends its video');
  });

  it('asks for plain text, since the summary is written to a Mimir metadata field', async () => {
    // Nova 2 Lite (VideoModelId) answers in Markdown unless told not to.
    sentCommands = [];
    converse = reply('Summary.');
    await handler(event());
    const texts = sentCommands[0].input.messages[0].content.filter((c) => c.text).map((c) => c.text);
    assert.match(texts[texts.length - 1], /plain text .*no Markdown/);
  });

  it('returns status skipped and no summary for a non-video item', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    const out = await handler(event('audio'));
    assert.equal(out.status, 'skipped');
    assert.equal(out.summary, undefined, 'no text that could be written to the description');
  });
});

describe('summarizer-handler video source (SourceMediaBucketArns)', () => {
  const withSource = (bucket, key) => {
    const e = event();
    Object.assign(e.itemDetails, { ingestSourceS3Bucket: bucket, ingestSourceFullPath: key, proxyUrl: PROXY_URL });
    return e;
  };
  const heads = () => s3Commands.filter((c) => c.constructor.name === 'HeadObjectCommand');
  const puts = () => s3Commands.filter((c) => c.constructor.name === 'PutObjectCommand');
  const videoOf = (cmd) => cmd.input.messages[0].content[0].video;

  it('reads a listed original in place, with its own format', async () => {
    converse = reply('Summary.');
    const out = await handler(withSource('example-upload-stna-1234-us-east-1', 'clips/a.mov'));
    assert.equal(out.videoSource, 'direct-s3');
    assert.equal(heads().length, 1);
    assert.equal(puts().length, 0);
    assert.deepEqual(videoOf(sentCommands[0]), { format: 'mov', source: { s3Location: { uri: 's3://example-upload-stna-1234-us-east-1/clips/a.mov' } } });
  });

  it('skips the HeadObject for a bucket no pattern matches and stages the proxy', async () => {
    converse = reply('Summary.');
    const out = await handler(withSource('other-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(heads().length, 0, 'no HeadObject, so no 403');
    assert.equal(puts().length, 1);
    assert.match(videoOf(sentCommands[0]).source.s3Location.uri, /^s3:\/\/staging-bucket\/summarizer\//);
    assert.equal(videoOf(sentCommands[0]).format, 'mp4');
  });

  it('stages the proxy when HeadObject is denied', async () => {
    headObject = () => { throw Object.assign(new Error('Forbidden'), { name: 'Unknown', $metadata: { httpStatusCode: 403 } }); };
    converse = reply('Summary.');
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(heads().length, 1);
  });

  it("stages the proxy for an original over Nova's 1 GB S3 limit", async () => {
    headObject = () => ({ ContentLength: 1e9 + 1 });
    converse = reply('Summary.');
    const out = await handler(withSource('src-bucket', 'clips/big.mov'));
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(sentCommands.length, 1);
  });

  it('reads an original of exactly 1 GB in place', async () => {
    headObject = () => ({ ContentLength: 1e9 });
    converse = reply('Summary.');
    const out = await handler(withSource('src-bucket', 'clips/a.mp4'));
    assert.equal(out.videoSource, 'direct-s3');
  });

  it('retries once with the staged proxy when Bedrock rejects the original', async () => {
    let calls = 0;
    converse = () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Unsupported video format'), { name: 'ValidationException' });
      return { output: { message: { content: [{ text: 'Summary from proxy.' }] } } };
    };
    const out = await handler(withSource('src-bucket', 'clips/a.mov'));
    assert.equal(out.summary, 'Summary from proxy.');
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(sentCommands.length, 2);
    assert.equal(videoOf(sentCommands[0]).source.s3Location.uri, 's3://src-bucket/clips/a.mov');
    assert.match(videoOf(sentCommands[1]).source.s3Location.uri, /^s3:\/\/staging-bucket\/summarizer\//);
    assertNoMimirWrite();
  });
});

describe('summarizer-handler proxy first (SourceMediaBucketArns lists the proxy bucket)', () => {
  const S3_PROXY = 'https://example-proxy-stnb-5678-us-east-1.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2Fx&X-Amz-Signature=abc';
  const PROXY_URI = 's3://example-proxy-stnb-5678-us-east-1/item-1/proxy_1.mp4';
  const ORIGINAL = { ingestSourceS3Bucket: 'example-upload-stna-1234-us-east-1', ingestSourceFullPath: 'clips/a.mov' };
  const withProxy = () => {
    const e = event();
    Object.assign(e.itemDetails, ORIGINAL, { proxyUrl: S3_PROXY, mimirDetails: { proxy: S3_PROXY } });
    return e;
  };
  const heads = () => s3Commands.filter((c) => c.constructor.name === 'HeadObjectCommand').map((c) => c.input.Bucket);
  const puts = () => s3Commands.filter((c) => c.constructor.name === 'PutObjectCommand');
  const videoOf = (cmd) => cmd.input.messages[0].content[0].video;
  const denyProxy = (cmd) => {
    if (cmd.input.Bucket.startsWith('example-proxy')) throw Object.assign(new Error('Forbidden'), { name: 'Forbidden' });
    return { ContentLength: 141e6 };
  };
  let proxyHandler;
  let lines;
  const load = (patterns) => {
    const saved = process.env.SOURCE_MEDIA_BUCKETS;
    process.env.SOURCE_MEDIA_BUCKETS = patterns;
    delete require.cache[require.resolve('./index.js')];
    const h = require('./index.js').handler;
    process.env.SOURCE_MEDIA_BUCKETS = saved;
    delete require.cache[require.resolve('./index.js')];
    return h;
  };
  before(() => { proxyHandler = load('["src-*","example-upload-*","example-proxy-*"]'); });
  beforeEach(() => {
    const serve = global.fetch;
    global.fetch = async (url, init) => (String(url) === S3_PROXY
      ? (requests.push({ url: String(url), method: 'GET' }), { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) })
      : serve(url, init));
    lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  });
  afterEach(() => { for (const k of ['log', 'warn', 'error']) console[k] = () => {}; });
  const noSignatureLogged = () => assert.ok(lines.length > 0 && lines.every((l) => !l.includes('X-Amz-')), lines.join('\n'));

  it('reads the proxy in place first: no download, no staging write, the original is not touched', async () => {
    converse = reply('Summary.');
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'proxy-in-place');
    assert.deepEqual(heads(), ['example-proxy-stnb-5678-us-east-1']);
    assert.equal(puts().length, 0);
    assert.deepEqual(requests.filter((r) => r.url === S3_PROXY), []);
    assert.deepEqual(videoOf(sentCommands[0]), { format: 'mp4', source: { s3Location: { uri: PROXY_URI } } });
    noSignatureLogged();
  });

  it('falls back to the original when the proxy HeadObject fails', async () => {
    headObject = denyProxy;
    converse = reply('Summary.');
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'direct-s3');
    assert.deepEqual(heads(), ['example-proxy-stnb-5678-us-east-1', 'example-upload-stna-1234-us-east-1']);
    assert.equal(videoOf(sentCommands[0]).source.s3Location.uri, 's3://example-upload-stna-1234-us-east-1/clips/a.mov');
    noSignatureLogged();
  });

  it('stages the proxy when neither is readable', async () => {
    headObject = () => { throw Object.assign(new Error('Forbidden'), { name: 'Forbidden' }); };
    converse = reply('Summary.');
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(puts().length, 1);
    assert.equal(puts()[0].input.Bucket, 'staging-bucket');
    noSignatureLogged();
  });

  it('retries a Bedrock rejection of the proxy in place once with the staged proxy, never the original', async () => {
    let calls = 0;
    converse = () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Unable to read'), { name: 'ValidationException' });
      return { output: { message: { content: [{ text: 'Summary from staged proxy.' }] } } };
    };
    const out = await proxyHandler(withProxy());
    assert.equal(out.videoSource, 'staged-from-proxy');
    assert.equal(sentCommands.length, 2);
    assert.equal(videoOf(sentCommands[0]).source.s3Location.uri, PROXY_URI);
    assert.match(videoOf(sentCommands[1]).source.s3Location.uri, /^s3:\/\/staging-bucket\/summarizer\//);
    assert.deepEqual(heads(), ['example-proxy-stnb-5678-us-east-1'], 'no HeadObject on the original');
    assert.deepEqual(puts().map((c) => c.input.Bucket), ['staging-bucket'], 'the only write is to staging');
    assertNoMimirWrite();
    noSignatureLogged();
  });

  it('blank SourceMediaBucketArns: the S3 proxy URL is ignored and the original gets its HeadObject, as before', async () => {
    const blankHandler = load('[]');
    converse = reply('Summary.');
    const out = await blankHandler(withProxy());
    assert.equal(out.videoSource, 'direct-s3');
    assert.deepEqual(heads(), ['example-upload-stna-1234-us-east-1']);
    noSignatureLogged();
  });
});

// A finished NDI live recording, shaped like the Mimir item 'BOARD MEETING 2'
// (4 h 17 min, 7703 MPEG-TS segments, no proxy, no highRes, no ingest source)
// with a Trint transcript in Mimir. Fake ids and URLs only.
const LIVE_ID = '00000000-0000-4000-8000-0000000000aa';
const LIVE_DURATION_MS = (4 * 60 + 17) * 60 * 1000;
const TRANSCRIPT_URL = 'https://transcripts.example/live/timed.json?X-Amz-Signature=fake-signature';
function liveItem({ transcript = true, durationMs = LIVE_DURATION_MS } = {}) {
  const mimirDetails = {
    id: LIVE_ID, title: 'BOARD MEETING 2', itemType: 'video', itemState: 'resources_deleted', mediaType: 'video/mp2t',
    liveRecording: { state: 'finished' }, media: { segmentCount: 7703 },
    generatedContentLocation: 'example-media-bucket/feeds/', proxy: null,
    transcriptionEnabled: true, transcriptionState: transcript ? 'complete' : 'none',
    technicalMetadata: { formData: { technical_media_duration: durationMs } },
  };
  if (transcript) mimirDetails.timedTranscriptUrl = TRANSCRIPT_URL;
  // What mimir-details-handler hands the state machine for it.
  return { id: LIVE_ID, title: 'BOARD MEETING 2', itemType: 'video', proxyUrl: null, highRes: undefined, highResUrl: undefined,
    sourceVideoUri: '', ingestSourceS3Bucket: '', ingestSourceFullPath: '', videoDurationMs: durationMs, mimirDetails };
}
// A Mimir timed transcript: { "0": { content, startTime, endTime } }, times in
// ms, a sentence every 12 words, `words` words spread over `durationMs`.
function timedTranscript(words, durationMs) {
  const step = durationMs / words;
  const out = {};
  for (let i = 0; i < words; i++) {
    out[i] = { content: `w${i}${i % 12 === 11 ? '.' : ''}`, startTime: Math.round(i * step), endTime: Math.round(i * step + step * 0.8) };
  }
  return out;
}

describe('summarizer-handler transcript-only (live recording without a flat file)', () => {
  let lines;
  let transcriptDoc;
  const puts = () => s3Commands.filter((c) => c.constructor.name === 'PutObjectCommand');
  const heads = () => s3Commands.filter((c) => c.constructor.name === 'HeadObjectCommand');
  const texts = (cmd) => cmd.input.messages[0].content.map((c) => c.text);
  beforeEach(() => {
    transcriptDoc = timedTranscript(600, 10 * 60 * 1000);
    global.fetch = async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET' });
      if (String(url) === TRANSCRIPT_URL) return { ok: true, status: 200, json: async () => transcriptDoc };
      if (String(url) === PROXY_URL) return { ok: true, status: 200, headers: { get: (h) => (h === 'content-length' ? '1500000000' : null) }, body: { cancel: () => {} }, arrayBuffer: async () => { throw new Error('a proxy over 1 GB must not be downloaded'); } };
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
    };
    lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  });
  afterEach(() => { for (const k of ['log', 'warn', 'error']) console[k] = () => {}; });

  it('summarizes from the Mimir transcript alone: no video block, no HeadObject, no staging, mode transcript-only', async () => {
    converse = reply('The board discussed the budget.');
    const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem() });
    assert.equal(out.summary, 'The board discussed the budget.');
    assert.equal(out.mode, 'transcript-only');
    assert.equal(out.modeReason, 'NoVideoFile');
    assert.equal(out.videoSource, 'none');
    assert.equal(out.usedTranscript, true);
    assert.equal(sentCommands.length, 1);
    const content = sentCommands[0].input.messages[0].content;
    assert.ok(content.every((c) => !c.video), 'no video sent');
    assert.match(content[0].text, /w0 w1 .* w599\./s);
    assert.match(content[0].text, /no video of this recording, only its transcript/);
    assert.equal(heads().length, 0);
    assert.equal(puts().length, 0);
    assertNoMimirWrite();
    assert.ok(lines.some((l) => l.includes('segmented live recording, no flat file (7703 segments, no proxy or highRes)')), lines.join('\n'));
    assert.ok(lines.some((l) => l.includes('"mode":"transcript-only"') && l.includes('"liveRecordingWithoutFlatFile":true')));
    assert.ok(lines.every((l) => !l.includes('fake-signature')), 'no pre-signed URL query logged');
  });

  it('a 4 h 17 min meeting transcript fits one call', async () => {
    transcriptDoc = timedTranscript(36000, LIVE_DURATION_MS);
    converse = reply('Summary.');
    const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem() });
    assert.equal(out.transcriptParts, 1);
    assert.equal(sentCommands.length, 1);
    assert.match(texts(sentCommands[0])[0], /w35999\./, 'the whole transcript, not the 12,000-character excerpt');
  });

  it('a transcript over the per-call limit is summarized part by part, then from the part notes', async () => {
    const { summarizeTranscriptOnly } = require('./index.js');
    let n = 0;
    converse = () => ({ output: { message: { content: [{ text: `note ${++n}` }] } } });
    const text = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ');
    const out = await summarizeTranscriptOnly({ itemDetails: liveItem(), transcript: text, modelId: 'm', reason: 'NoVideoFile', maxChars: 6000 });
    const parts = Math.ceil(text.length / 6000);
    assert.ok(parts >= 3);
    assert.equal(out.transcriptParts, sentCommands.length - 1);
    assert.equal(sentCommands.length, out.transcriptParts + 1);
    assert.match(texts(sentCommands[0])[0], /part 1 of \d+/);
    assert.match(texts(sentCommands[sentCommands.length - 1])[0], /Part 1: note 1\n\nPart 2: note 2/);
    assert.equal(out.summary, `note ${n}`);
  });

  it('fails with NoVideoFile naming the case when there is no transcript either', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    await assert.rejects(handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: liveItem({ transcript: false }) }), {
      name: 'NoVideoFile',
      message: `Mimir item ${LIVE_ID} is a segmented live recording, no flat file (7703 segments, no proxy or highRes) and has no transcript; generate a proxy or transcript in Mimir and retry`,
    });
    assert.equal(sentCommands.length, 0);
    assertNoMimirWrite();
  });

  it('a proxy over Nova\'s 1 GB limit is not downloaded: transcript-only (VideoTooLarge)', async () => {
    converse = reply('Summary.');
    const item = { ...event().itemDetails, ingestSourceS3Bucket: '', proxyUrl: PROXY_URL, mimirDetails: { timedTranscriptUrl: TRANSCRIPT_URL } };
    const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: item });
    assert.equal(out.mode, 'transcript-only');
    assert.equal(out.modeReason, 'VideoTooLarge');
    assert.equal(puts().length, 0);
  });

  it('a proxy over 1 GB and no transcript: VideoTooLarge with the size', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    const item = { ...event().itemDetails, ingestSourceS3Bucket: '', proxyUrl: PROXY_URL };
    await assert.rejects(handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: item }), {
      name: 'VideoTooLarge',
      message: `Mimir item ${ITEM_ID} has a video over Nova's 1 GB S3 video limit (1.50 GB) and no transcript; generate a proxy or transcript in Mimir and retry`,
    });
  });

  it('a normal item with a transcript still sends its video and the 12,000-character excerpt', async () => {
    transcriptDoc = timedTranscript(5000, 10 * 60 * 1000);
    converse = reply('Summary.');
    const e = event();
    e.itemDetails.mimirDetails = { timedTranscriptUrl: TRANSCRIPT_URL };
    const out = await handler(e);
    assert.equal(out.mode, 'video');
    assert.equal(out.videoSource, 'direct-s3');
    const content = sentCommands[0].input.messages[0].content;
    assert.ok(content[0].video);
    assert.ok(content[1].text.length < 12100);
  });
});

// The state machine's live branch (test/live-flatten.test.js) leaves livePlan
// and liveWindows (or livePlanError / liveWindowsError) on the item.
describe('summarizer-handler live windows (segmented live recording flattened to MP4)', () => {
  let lines;
  let transcriptDoc;
  const WIN = 15 * 60 * 1000;
  const flatKey = (i) => `live-flat/${LIVE_ID}/${String(i * 449).padStart(6, '0')}-${String((i + 1) * 449).padStart(6, '0')}.mp4`;
  const win = (i, extra = {}) => ({ index: i, startMs: i * WIN, endMs: (i + 1) * WIN, bucket: 'staging-bucket', key: flatKey(i), format: 'mp4', bytes: 160e6, rendition: 'webproxy', cacheHit: false, ...extra });
  const plan = (n) => ({ status: 'windows', itemId: LIVE_ID, bucket: 'example-media-bucket', prefix: `feeds/${LIVE_ID}/`, segmentBase: 0,
    segmentCount: n * 449, segmentDurationMs: 2002, durationMs: n * WIN, windowCount: n, windows: Array.from({ length: n }, (_, i) => win(i)) });
  const withLive = (extra) => ({ ...liveItem(), ...extra });
  beforeEach(() => {
    transcriptDoc = timedTranscript(900, 3 * WIN);
    global.fetch = async (url, init = {}) => {
      requests.push({ url: String(url), method: init.method || 'GET' });
      if (String(url) === TRANSCRIPT_URL) return { ok: true, status: 200, json: async () => transcriptDoc };
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({}) };
    };
    lines = [];
    for (const k of ['log', 'warn', 'error']) console[k] = (...a) => { lines.push(a.map(String).join(' ')); };
  });
  afterEach(() => {
    for (const k of ['log', 'warn', 'error']) console[k] = () => {};
    assert.ok(lines.every((l) => !l.includes('fake-signature')), 'no pre-signed URL query logged');
  });

  it('one window: its MP4 is the video on the normal path (mode video, source live-flat), no HeadObject or staging', async () => {
    converse = reply('One short meeting.');
    const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(1), liveWindows: [win(0)] }) });
    assert.equal(out.mode, 'video');
    assert.equal(out.videoSource, 'live-flat');
    assert.equal(out.liveWindows, 1);
    assert.equal(sentCommands.length, 1);
    const content = sentCommands[0].input.messages[0].content;
    assert.deepEqual(content[0].video, { format: 'mp4', source: { s3Location: { uri: `s3://staging-bucket/${flatKey(0)}` } } });
    assert.match(content[1].text, /Transcript of the spoken audio/);
    assert.equal(s3Commands.length, 0, 'no HeadObject, no PutObject');
  });

  it('one window Nova rejects: transcript-only, modeReason LiveVideoRejected', async () => {
    let n = 0;
    converse = () => {
      if (n++ === 0) throw Object.assign(new Error('detected file MIME type does not match'), { name: 'ValidationException' });
      return { output: { message: { content: [{ text: 'From the transcript.' }] } } };
    };
    const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(1), liveWindows: [win(0)] }) });
    assert.equal(out.mode, 'transcript-only');
    assert.equal(out.modeReason, 'LiveVideoRejected');
    assert.match(out.modeDetail, /ValidationException/);
  });

  it('a window step: notes from that window\'s MP4 and its transcript slice, times from the window start', async () => {
    converse = reply('  Window two notes.  ');
    const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(3) }), liveWindow: win(1), windowCount: 3 });
    assert.deepEqual(out, { index: 1, startMs: WIN, endMs: 2 * WIN, bucket: 'staging-bucket', key: flatKey(1), rendition: 'webproxy', cacheHit: false, notes: 'Window two notes.' });
    assert.equal(sentCommands.length, 1);
    const content = sentCommands[0].input.messages[0].content;
    assert.equal(content[0].video.source.s3Location.uri, `s3://staging-bucket/${flatKey(1)}`);
    // 900 words over 45 min: window 2 holds words 300..599, the first at 00:00:00 of the window.
    assert.match(content[1].text, /^Transcript[^\n]*\n"""\n\[00:00:00\] w300 /);
    assert.ok(!content[1].text.includes(' w299') && !content[1].text.includes(' w600'), 'only this window\'s words');
    assert.match(content[2].text, /window 2 of 3 .* from 00:15:00 to 00:30:00/);
  });

  it('several windows: one text call from the window notes (mode video-windows)', async () => {
    converse = reply('The board met for 45 minutes.');
    const windows = [0, 1, 2].map((i) => ({ ...win(i), notes: `notes ${i}` }));
    const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive({ livePlan: plan(3), liveWindows: [windows[2], windows[0], windows[1]] }) });
    assert.equal(out.summary, 'The board met for 45 minutes.');
    assert.equal(out.mode, 'video-windows');
    assert.equal(out.videoSource, 'live-flat');
    assert.equal(out.liveWindows, 3);
    assert.equal(sentCommands.length, 1);
    const content = sentCommands[0].input.messages[0].content;
    assert.ok(content.every((c) => !c.video));
    assert.match(content[0].text, /Window 1 \(00:00:00 to 00:15:00\): notes 0\n\nWindow 2 \(00:15:00 to 00:30:00\): notes 1\n\nWindow 3/);
  });

  for (const [name, extra, reason, detail] of [
    ['the plan says the recording is too long', { livePlan: { status: 'transcript-only', reason: 'LiveTooLong', detail: '25 windows of 900 s, over the cap of 24' } }, 'LiveTooLong', /over the cap of 24/],
    ['the plan step failed', { livePlanError: { Error: 'Lambda.Unknown', Cause: 'boom' } }, 'LiveFlattenFailed', /plan failed: Lambda.Unknown: boom/],
    ['a window step failed (ffmpeg)', { livePlan: plan(3), liveWindowsError: { Error: 'LiveFlattenFailed', Cause: '{"errorMessage":"window 1: ffmpeg exit 1"}' } }, 'LiveFlattenFailed', /window step failed: LiveFlattenFailed: .*ffmpeg exit 1/],
    ['fewer windows came back than planned', { livePlan: plan(3), liveWindows: [win(0)] }, 'LiveFlattenFailed', /1 of 3 windows flattened/],
  ]) {
    it(`${name}: transcript-only with modeReason ${reason} and the detail`, async () => {
      converse = reply('From the transcript.');
      const out = await handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: withLive(extra) });
      assert.equal(out.mode, 'transcript-only');
      assert.equal(out.modeReason, reason);
      assert.match(out.modeDetail, detail);
      assert.ok(sentCommands[0].input.messages[0].content.every((c) => !c.video));
      assert.equal(s3Commands.length, 0);
      assert.ok(lines.some((l) => l.includes(`"reason":"${reason}"`)));
    });
  }

  it('no flattened video and no transcript: NoVideoFile naming the live case, as before', async () => {
    converse = () => { throw new Error('Bedrock must not be called'); };
    await assert.rejects(handler({ mimirApiKey: 'FAKE-MIMIR-KEY', itemDetails: { ...liveItem({ transcript: false }), livePlan: { status: 'transcript-only', reason: 'LiveSegmentsMissing', detail: 'x' } } }), {
      name: 'NoVideoFile',
      message: `Mimir item ${LIVE_ID} is a segmented live recording, no flat file (7703 segments, no proxy or highRes) and has no transcript; generate a proxy or transcript in Mimir and retry`,
    });
  });
});

describe('summarizer-handler cost allocation', () => {
  const PROFILE = 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/abc123';
  const MODEL = 'us.amazon.nova-pro-v1:0';
  const saved = {};
  beforeEach(() => {
    sentCommands = [];
    for (const k of ['BEDROCK_INFERENCE_PROFILES', 'COST_WORKFLOW']) saved[k] = process.env[k];
  });
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  };

  it('calls the model id when no inference profiles are configured', async () => {
    delete process.env.BEDROCK_INFERENCE_PROFILES;
    converse = reply('Summary.');
    const out = await handler(event());
    restore();
    assert.equal(sentCommands[0].input.modelId, MODEL);
    assert.equal(out.modelUsed, MODEL);
  });

  it("calls the summarize workflow's inference profile when configured, and still reports the model id", async () => {
    process.env.BEDROCK_INFERENCE_PROFILES = JSON.stringify({ summarize: { [MODEL]: PROFILE } });
    process.env.COST_WORKFLOW = 'summarize';
    converse = reply('Summary.');
    const out = await handler(event());
    restore();
    assert.equal(sentCommands[0].input.modelId, PROFILE);
    assert.equal(out.modelUsed, MODEL);
  });
});

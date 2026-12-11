// Transcript-only mode for Summarize and Chapterize: an item with no video
// Nova can read (a live recording without a flat file, or a proxy over
// Nova's 1 GB S3 video limit) is summarized or chapterized from its transcript
// alone. The transcript-only.js files in
// lambda/{summarizer,chapterize}-handler are identical copies
// (test/transcript-only.test.js checks it).

// Errors resolveVideoLocation throws when there is no video Nova can read.
// Either one switches the handler to transcript-only when a transcript exists.
//   NoVideoFile    no proxy or highRes URL and no readable original
//   VideoTooLarge  the only video is over Nova's 1 GB S3 video limit
const TRANSCRIPT_ONLY_ERRORS = new Set(['NoVideoFile', 'VideoTooLarge']);

// Characters of transcript per model call. About 100k tokens at 4 characters
// a token, a third of the 300k context of Nova Pro (Nova 2 Lite has 1M). A
// 4 h meeting (about 200k characters) fits one call; a longer transcript is
// split into parts at segment boundaries.
const TRANSCRIPT_ONLY_MAX_CHARS = 400000;

// A segment ends at sentence punctuation or after this many words.
const SEGMENT_MAX_WORDS = 60;

// Shortest transcript-only chapter; a shorter one is merged into the one before.
const MIN_CHAPTER_MS = 5000;

function namedError(name, message) {
  const err = new Error(message);
  err.name = name;
  return err;
}

/**
 * A live recording without a flat file: a Mimir live recording (NDI, SRT...)
 * kept only as MPEG-TS segments (media.segmentCount > 0), with no proxy and
 * no highRes, so there is no single video file to read. Takes the
 * mimir-details-handler output ({ proxyUrl, highResUrl, mimirDetails }) or a
 * Mimir item itself. Transcript-only is the fallback for this case.
 */
function isLiveRecordingWithoutFlatFile(itemDetails) {
  const d = itemDetails.mimirDetails || itemDetails;
  return Boolean(d.liveRecording)
    && !(itemDetails.proxyUrl || d.proxy)
    && !(itemDetails.highResUrl || itemDetails.highRes || d.highRes)
    && Number(d.media?.segmentCount) > 0;
}

// Error and log text for that case.
function noFlatFileText(itemDetails) {
  const d = itemDetails.mimirDetails || itemDetails;
  return `segmented live recording, no flat file (${Number(d.media.segmentCount)} segments, no proxy or highRes)`;
}

/**
 * The error for an item with no video Nova can read and no transcript to use
 * instead (`what` says which transcript was missing). Same text from
 * Summarize and Chapterize; the name is the cause's (NoVideoFile or
 * VideoTooLarge).
 */
function noVideoNoTranscriptError(itemDetails, cause, what = 'no transcript') {
  const id = itemDetails.id;
  const retry = 'generate a proxy or transcript in Mimir and retry';
  let message;
  if (cause && cause.name === 'VideoTooLarge') {
    message = `Mimir item ${id} has ${cause.message} and ${what}; ${retry}`;
  } else if (isLiveRecordingWithoutFlatFile(itemDetails)) {
    message = `Mimir item ${id} is a ${noFlatFileText(itemDetails)} and has ${what}; ${retry}`;
  } else {
    message = `Mimir item ${id} has no video file (no proxy or highRes URL and no readable original) and ${what}; ${retry}`;
  }
  return namedError(cause?.name || 'NoVideoFile', message);
}

// One log line for why the handler has no video: the cause, and the live
// recording case by name.
function noVideoLogText(itemDetails, cause) {
  return isLiveRecordingWithoutFlatFile(itemDetails) && cause.name === 'NoVideoFile'
    ? `${noFlatFileText(itemDetails)} (${cause.name})`
    : `${cause.name}: ${cause.message}`;
}

// Groups { content, startMs, endMs } words into segments that end at sentence
// punctuation or after SEGMENT_MAX_WORDS words.
function groupWords(words) {
  const segments = [];
  let current = [];
  const flush = () => {
    if (!current.length) return;
    segments.push({
      startMs: current[0].startMs,
      endMs: Math.max(...current.map((w) => w.endMs)),
      text: current.map((w) => w.content).join(' '),
    });
    current = [];
  };
  for (const w of words) {
    current.push(w);
    if (/[.?!]$/.test(w.content) || current.length >= SEGMENT_MAX_WORDS) flush();
  }
  flush();
  return segments;
}

/**
 * Reads a transcript document into { text, segments }, segments being
 * [{ startMs, endMs, text }] in time order ([] when the document has no
 * times). Shapes:
 *   - Mimir timed transcript: { "0": { content, startTime, endTime }, ... } or
 *     an array of those, times in milliseconds;
 *   - ours (transcribe-handler): { fullTranscript, sentences: [{ text,
 *     startTime, endTime }] }, times in seconds;
 *   - { fullTranscript } or { transcript } text only.
 * Returns null when there is no text.
 */
function parseTranscript(data) {
  if (!data || typeof data !== 'object') return null;
  const entries = Array.isArray(data) ? data : Object.values(data);
  if (entries.length && entries[0] && typeof entries[0] === 'object' && entries[0].content !== undefined) {
    const words = entries
      .filter((w) => w && typeof w.content === 'string' && w.content.trim())
      .map((w) => ({ content: w.content.trim(), startMs: Number(w.startTime) || 0, endMs: Number(w.endTime) || Number(w.startTime) || 0 }));
    const text = words.map((w) => w.content).join(' ');
    if (!text) return null;
    words.sort((a, b) => a.startMs - b.startMs);
    return { text, segments: groupWords(words) };
  }
  if (Array.isArray(data.sentences)) {
    const segments = data.sentences
      .filter((s) => s && typeof s.text === 'string' && s.text.trim())
      .map((s) => ({ startMs: Math.round((Number(s.startTime) || 0) * 1000), endMs: Math.round((Number(s.endTime) || 0) * 1000), text: s.text.trim() }))
      .sort((a, b) => a.startMs - b.startMs);
    const text = (typeof data.fullTranscript === 'string' && data.fullTranscript.trim()) || segments.map((s) => s.text).join(' ');
    return text ? { text, segments } : null;
  }
  const text = [data.fullTranscript, data.transcript].find((t) => typeof t === 'string' && t.trim());
  return text ? { text: text.trim(), segments: [] } : null;
}

/**
 * Splits `text` into parts of at most `maxChars`, at whitespace where there is
 * any. One part when it fits.
 */
function splitText(text, maxChars = TRANSCRIPT_ONLY_MAX_CHARS) {
  const parts = [];
  let rest = text;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars);
    if (cut <= 0) cut = maxChars;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

// 3725000 -> '01:02:05'
function hms(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

/**
 * The transcript as numbered lines, `[index] hh:mm:ss text`, split into parts
 * of at most `maxChars` at line boundaries. Returns [{ from, to, startMs,
 * endMs, text }] with the first and last segment index of each part.
 */
function segmentParts(segments, maxChars = TRANSCRIPT_ONLY_MAX_CHARS) {
  const parts = [];
  let lines = [];
  let size = 0;
  let from = 0;
  const flush = (to) => {
    if (!lines.length) return;
    parts.push({ from, to, startMs: segments[from].startMs, endMs: segments[to].endMs, text: lines.join('\n') });
    lines = [];
    size = 0;
    from = to + 1;
  };
  segments.forEach((s, i) => {
    const line = `[${i}] ${hms(s.startMs)} ${s.text}`;
    if (lines.length && size + line.length + 1 > maxChars) flush(i - 1);
    lines.push(line);
    size += line.length + 1;
  });
  flush(segments.length - 1);
  return parts;
}

/**
 * The length of the recording: Mimir's technical_media_duration, else its
 * mediaDuration, else the end of the last transcript segment (all in ms).
 * Returns { durationMs, source }.
 */
function recordingDuration(itemDetails, segments) {
  const d = itemDetails.mimirDetails || {};
  const candidates = [
    ['technicalMetadata', d.technicalMetadata?.formData?.technical_media_duration],
    ['mediaDuration', d.mediaDuration],
    ['videoDurationMs', itemDetails.videoDurationMs],
  ];
  for (const [source, value] of candidates) {
    const n = Number(value);
    if (n > 0) return { durationMs: Math.round(n), source };
  }
  const last = segments.reduce((m, s) => Math.max(m, s.endMs), 0);
  return { durationMs: last, source: 'transcript' };
}

/**
 * Chapters from the segments the model picked as chapter starts
 * (`picks`: [{ startSegment, title }]): each starts at its segment's start
 * time and ends where the next begins, the first at 0 and the last at
 * `durationMs`, so the list is ordered, gapless and within the recording.
 * Picks with an unknown index or at or after the end are dropped, a
 * consecutive repeat of a title is merged, and a chapter under
 * MIN_CHAPTER_MS is merged into the one before (the first into the next).
 */
function chaptersFromPicks(picks, segments, durationMs) {
  const starts = new Map();
  for (const p of picks || []) {
    const i = Number(p && p.startSegment);
    if (!Number.isInteger(i) || i < 0 || i >= segments.length) continue;
    const startMs = i === 0 ? 0 : segments[i].startMs;
    if (startMs >= durationMs) continue;
    const title = String(p.title || '').trim();
    if (!starts.has(startMs)) starts.set(startMs, title);
  }
  let list = [...starts.entries()].sort((a, b) => a[0] - b[0]).map(([startMs, title]) => ({ startMs, title }));
  if (!list.length) return [];
  list[0].startMs = 0;
  list = list.map((c, i) => ({ startMs: c.startMs, endMs: i + 1 < list.length ? list[i + 1].startMs : durationMs, title: c.title || `Chapter ${i + 1}` }));

  const merged = [];
  for (const c of list) {
    const prev = merged[merged.length - 1];
    if (prev && (prev.title === c.title || c.endMs - c.startMs < MIN_CHAPTER_MS)) prev.endMs = c.endMs;
    else merged.push({ ...c });
  }
  if (merged.length > 1 && merged[0].endMs - merged[0].startMs < MIN_CHAPTER_MS) {
    merged[1].startMs = 0;
    merged.shift();
  }
  return merged;
}

module.exports = {
  TRANSCRIPT_ONLY_ERRORS,
  TRANSCRIPT_ONLY_MAX_CHARS,
  MIN_CHAPTER_MS,
  namedError,
  isLiveRecordingWithoutFlatFile,
  noVideoNoTranscriptError,
  noVideoLogText,
  parseTranscript,
  splitText,
  hms,
  segmentParts,
  recordingDuration,
  chaptersFromPicks,
};

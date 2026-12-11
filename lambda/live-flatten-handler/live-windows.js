// Windows of a segmented live recording: a Mimir live recording kept only as
// MPEG-TS segments (<rendition>.NNNNNN.ts, no playlist, no flat file) is cut
// into windows of LIVE_WINDOW_SECONDS. live-flatten-handler joins each
// window's segments into one MP4 (ffmpeg -c copy) in the staging bucket, and
// Summarize and Chapterize read each window's MP4 with that window's slice of
// the transcript. The live-windows.js files in
// lambda/{live-flatten,summarizer,chapterize}-handler are identical copies
// (test/live-flatten.test.js checks it).

// Window length. Nova reads up to 16 min of video at 1 frame per second and
// samples longer video down to 960 frames, so 15 min keeps every second. A
// 15 min webproxy window is about 160 MB, highres about 450 MB: well under
// Nova's 1 GB S3 video limit.
const LIVE_WINDOW_SECONDS = 900;
// Most windows one recording may have (24 x 15 min = 6 h). A longer recording
// is summarized and chapterized from its transcript alone (LiveTooLong).
const LIVE_MAX_WINDOWS = 24;
// A last window shorter than this share of a window joins the one before, so
// no model call gets a few seconds of video (that window is up to 1.25 x long).
const LIVE_TAIL_MERGE_FRACTION = 0.25;
// Renditions tried in order: the web proxy (stream lrwt, about 350 KB per 2 s
// segment), then the high-res recording (lrht, about 1 MB per segment).
const LIVE_RENDITIONS = ['webproxy', 'highres'];
// Staging prefix of the flattened windows (expires with the staging bucket).
const LIVE_FLAT_PREFIX = 'live-flat/';
// Shortest merged chapter; a shorter one is merged into the one before.
const LIVE_MIN_CHAPTER_MS = 5000;

function namedErr(name, message) {
  const err = new Error(message);
  err.name = name;
  return err;
}

// 'webproxy', 12 -> 'webproxy.000012.ts'
function segmentName(rendition, n) {
  return `${rendition}.${String(n).padStart(6, '0')}.ts`;
}

/**
 * Segment length in ms from Mimir's media.segmentDuration: a fraction
 * { numerator, denominator } in seconds (2.002 s = 2002/1000 or
 * 120120/60000), or a plain number of seconds. 0 when unknown.
 */
function segmentDurationMs(media) {
  const d = media && media.segmentDuration;
  let ms = 0;
  if (d && typeof d === 'object') {
    const num = Number(d.numerator);
    const den = Number(d.denominator);
    if (num > 0 && den > 0) ms = (num * 1000) / den;
  } else if (Number(d) > 0) {
    ms = Number(d) * 1000;
  }
  // To the microsecond, so 2.002 s is 2002 ms, not 2001.9999999999998.
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms * 1000) / 1000 : 0;
}

/**
 * Where the recording's segments are: s3://<generatedMediaLocationId><itemId>/
 * (for example generatedMediaLocationId 'example-proxy-stna-1234-us-east-1/feeds/'
 * gives bucket 'example-proxy-stna-1234-us-east-1', prefix 'feeds/<id>/').
 * Returns { bucket, prefix } or null.
 */
function liveSegmentLocation(item, itemId) {
  const gcl = item && item.generatedContentLocation;
  // The documented shape is an object; a bare string is taken as the same id.
  const loc = typeof gcl === 'string' ? gcl : gcl && gcl.generatedMediaLocationId;
  if (typeof loc !== 'string' || !loc.trim() || !itemId) return null;
  const path = loc.trim().replace(/^s3:\/\//, '');
  const slash = path.indexOf('/');
  const bucket = slash < 0 ? path : path.slice(0, slash);
  let prefix = slash < 0 ? '' : path.slice(slash + 1);
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) return null;
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  return { bucket, prefix: `${prefix}${itemId}/` };
}

/**
 * Cuts segmentCount segments of segDurMs into windows of windowSeconds.
 * Returns { windows: [{ index, startSeg, endSeg, startMs, endMs }],
 * durationMs, segmentsPerWindow, tooLong } with endSeg exclusive (segment
 * indexes count from 0 at the start of the recording) and tooLong set when
 * more than maxWindows windows would be needed (then windows is []).
 */
function planWindows({ segmentCount, segDurMs, windowSeconds = LIVE_WINDOW_SECONDS, maxWindows = LIVE_MAX_WINDOWS }) {
  const count = Math.floor(Number(segmentCount));
  if (!(count > 0) || !(segDurMs > 0)) throw namedErr('LiveNoSegmentInfo', 'no segment count or segment duration');
  const per = Math.max(1, Math.floor((windowSeconds * 1000) / segDurMs));
  const durationMs = Math.round(count * segDurMs);
  const bounds = [];
  for (let s = 0; s < count; s += per) bounds.push([s, Math.min(count, s + per)]);
  const last = bounds[bounds.length - 1];
  if (bounds.length > 1 && last[1] - last[0] < per * LIVE_TAIL_MERGE_FRACTION) {
    bounds.pop();
    bounds[bounds.length - 1][1] = count;
  }
  if (bounds.length > maxWindows) return { windows: [], durationMs, segmentsPerWindow: per, tooLong: true, windowCount: bounds.length };
  const windows = bounds.map(([startSeg, endSeg], index) => ({
    index,
    startSeg,
    endSeg,
    startMs: Math.round(startSeg * segDurMs),
    endMs: index === bounds.length - 1 ? durationMs : Math.round(endSeg * segDurMs),
  }));
  return { windows, durationMs, segmentsPerWindow: per, tooLong: false, windowCount: windows.length };
}

// Staging key of a window's MP4. The same window of the same item always gets
// the same key, so a second run reuses the file.
function flatKey(itemId, window) {
  return `${LIVE_FLAT_PREFIX}${itemId}/${String(window.startSeg).padStart(6, '0')}-${String(window.endSeg).padStart(6, '0')}.mp4`;
}

// 3725000 -> '01:02:05'
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

/**
 * The transcript segments ({ startMs, endMs, text }, recording times) that
 * start inside the window, as lines '[hh:mm:ss] text' with times from the
 * start of the window. '' when none.
 */
function transcriptSlice(segments, window) {
  return (segments || [])
    .filter((s) => s.startMs >= window.startMs && s.startMs < window.endMs)
    .map((s) => `[${clock(s.startMs - window.startMs)}] ${s.text}`)
    .join('\n');
}

/**
 * A window's chapters from the model ({ startMs, title }, ms from the start of
 * the window) in recording time: starts outside the window are dropped, the
 * rest are offset by the window start. Sorted by start.
 */
function offsetWindowChapters(chapters, window) {
  const length = window.endMs - window.startMs;
  return (chapters || [])
    .filter((c) => c && typeof c === 'object' && c.startMs !== null && c.startMs !== undefined && c.startMs !== '')
    .map((c) => ({ startMs: Number(c.startMs), title: String(c.title || '').trim() }))
    .filter((c) => Number.isFinite(c.startMs) && c.startMs >= 0 && c.startMs < length)
    .map((c) => ({ startMs: Math.round(c.startMs + window.startMs), title: c.title }))
    .sort((a, b) => a.startMs - b.startMs);
}

/**
 * One chapter list from the windows' chapters (recording time): ordered and
 * gapless from 0 to durationMs, each chapter ending where the next starts. A
 * consecutive repeat of a title (a topic that runs over a window boundary) is
 * merged, and a chapter under LIVE_MIN_CHAPTER_MS is merged into the one
 * before (the first into the next).
 */
function mergeWindowChapters(lists, durationMs) {
  const starts = new Map();
  for (const c of [].concat(...(lists || []))) {
    if (!c || !(c.startMs >= 0) || c.startMs >= durationMs) continue;
    if (!starts.has(c.startMs)) starts.set(c.startMs, c.title || '');
  }
  let list = [...starts.entries()].sort((a, b) => a[0] - b[0]).map(([startMs, title]) => ({ startMs, title }));
  if (!list.length) return [];
  list[0].startMs = 0;
  list = list.map((c, i) => ({ startMs: c.startMs, endMs: i + 1 < list.length ? list[i + 1].startMs : durationMs, title: c.title || `Chapter ${i + 1}` }));
  const merged = [];
  for (const c of list) {
    const prev = merged[merged.length - 1];
    if (prev && (prev.title === c.title || c.endMs - c.startMs < LIVE_MIN_CHAPTER_MS)) prev.endMs = c.endMs;
    else merged.push({ ...c });
  }
  if (merged.length > 1 && merged[0].endMs - merged[0].startMs < LIVE_MIN_CHAPTER_MS) {
    merged[1].startMs = 0;
    merged.shift();
  }
  return merged;
}

/**
 * What the state machine's live branch left on the item for the model step:
 *   null                    not a live branch item (the normal video path)
 *   { mode: 'single', location, durationMs }   one window: its MP4 is the video
 *   { mode: 'windows', windows, durationMs }   several windows, each with the
 *                           model's result for that window
 *   { mode: 'fallback', reason, detail }   no MP4: transcript-only, because the
 *                           plan said so (LiveTooLong, LiveSegmentsMissing...)
 *                           or a step failed (LiveFlattenFailed)
 * Reads livePlan / livePlanError (PlanLiveWindows*) and liveWindows /
 * liveWindowsError (FlattenLiveWindows*).
 */
function liveFlatState(itemDetails) {
  const d = itemDetails || {};
  const errText = (e) => `${(e && e.Error) || 'Error'}: ${String((e && e.Cause) || '').slice(0, 300)}`;
  if (d.livePlanError) return { mode: 'fallback', reason: 'LiveFlattenFailed', detail: `plan failed: ${errText(d.livePlanError)}` };
  const plan = d.livePlan;
  if (!plan) return null;
  if (plan.status !== 'windows') return { mode: 'fallback', reason: plan.reason || 'LiveFlattenFailed', detail: plan.detail || '' };
  if (d.liveWindowsError) return { mode: 'fallback', reason: 'LiveFlattenFailed', detail: `window step failed: ${errText(d.liveWindowsError)}` };
  const windows = Array.isArray(d.liveWindows) ? d.liveWindows : [];
  if (!windows.length || windows.length !== plan.windowCount || windows.some((w) => !w || !w.key)) {
    return { mode: 'fallback', reason: 'LiveFlattenFailed', detail: `${windows.length} of ${plan.windowCount} windows flattened` };
  }
  const sorted = [...windows].sort((a, b) => a.index - b.index);
  if (sorted.length === 1) {
    const w = sorted[0];
    return { mode: 'single', durationMs: plan.durationMs, location: { bucket: w.bucket, key: w.key, source: 'live-flat', format: 'mp4' } };
  }
  return { mode: 'windows', durationMs: plan.durationMs, windows: sorted };
}

module.exports = {
  liveFlatState,
  LIVE_WINDOW_SECONDS,
  LIVE_MAX_WINDOWS,
  LIVE_TAIL_MERGE_FRACTION,
  LIVE_RENDITIONS,
  LIVE_FLAT_PREFIX,
  LIVE_MIN_CHAPTER_MS,
  segmentName,
  segmentDurationMs,
  liveSegmentLocation,
  planWindows,
  flatKey,
  clock,
  transcriptSlice,
  offsetWindowChapters,
  mergeWindowChapters,
};

/**
 * Live Flatten Handler
 *
 * Gives Summarize and Chapterize a video Nova can read for a segmented live
 * recording: a Mimir live recording kept only as MPEG-TS segments
 * (<rendition>.NNNNNN.ts in s3://<generatedMediaLocationId><itemId>/, no
 * playlist, no proxy, no highRes). Nova rejects joined raw TS, so each window
 * of segments is joined and remuxed to MP4 with ffmpeg, with no re-encode
 * (-c copy, aac_adtstoasc, +faststart), into the staging bucket.
 *
 * Actions:
 * - plan: { itemDetails } (mimir-details-handler output). Finds the segments
 *   and cuts the recording into windows (live-windows.js). Returns
 *   { status: 'windows', windows, ... } or { status: 'transcript-only',
 *   reason, detail } when it cannot (LiveNoSegmentInfo, LiveNoSegmentLocation,
 *   LiveBucketNotListed, LiveSegmentsMissing, LiveTooLong).
 * - flatten: { itemId, bucket, prefix, segmentBase, window }. Writes
 *   live-flat/<itemId>/<startSeg>-<endSeg>.mp4, or reuses it when it exists.
 *   Reads the webproxy segments, else the highres ones. Returns
 *   { index, startMs, endMs, bucket, key, bytes, rendition, cacheHit }.
 *
 * Reads segments with GetObject only (names come from the segment count, so no
 * ListBucket), from buckets listed in SourceMediaBucketArns. Logs bucket and
 * key names only, never URLs.
 */

const { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { NOVA_S3_VIDEO_MAX_BYTES, sourceMediaBucketPatterns, bucketAllowed } = require('./source-media');
const lw = require('./live-windows');

const STAGING_BUCKET = process.env.VIDEO_STAGING_BUCKET;
const FFMPEG = process.env.FFMPEG_PATH || '/opt/bin/ffmpeg';
// Segment downloads in flight at once.
const SEGMENT_CONCURRENCY = 16;

function namedError(name, message) {
  const err = new Error(message);
  err.name = name;
  return err;
}

// Runs ffmpeg; resolves { code, stderr } (code 0 = success). Replaced in tests.
function runFfmpeg(args) {
  return new Promise((resolve) => {
    execFile(FFMPEG, args, { maxBuffer: 16 * 1024 * 1024 }, (err, _stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stderr: String(stderr || (err && err.message) || '') });
    });
  });
}

const deps = { s3: new S3Client(), runFfmpeg };

// A missing object: 404, or 403, which S3 answers for a missing key when the
// caller has no s3:ListBucket (this role has none).
function isMissing(err) {
  const status = err && err.$metadata && err.$metadata.httpStatusCode;
  return ['NoSuchKey', 'NotFound', 'AccessDenied', 'Forbidden'].includes(err && err.name) || status === 404 || status === 403;
}

async function exists(Bucket, Key) {
  try {
    const head = await deps.s3.send(new HeadObjectCommand({ Bucket, Key }));
    return { found: true, bytes: Number(head.ContentLength) || 0 };
  } catch (err) {
    if (isMissing(err)) return { found: false };
    throw err;
  }
}

function log(fields) {
  console.log(JSON.stringify({ action: 'live-flatten', ...fields }));
}

async function plan({ itemDetails }) {
  const d = (itemDetails && (itemDetails.mimirDetails || itemDetails)) || {};
  const itemId = (itemDetails && itemDetails.id) || d.id;
  const done = (reason, detail, extra = {}) => {
    log({ step: 'plan', itemId, status: 'transcript-only', reason, detail, ...extra });
    return { status: 'transcript-only', reason, detail, ...extra };
  };

  const segDurMs = lw.segmentDurationMs(d.media);
  const segmentCount = Math.floor(Number(d.media && d.media.segmentCount));
  if (!(segDurMs > 0) || !(segmentCount > 0)) return done('LiveNoSegmentInfo', 'media.segmentCount or media.segmentDuration missing');

  const where = lw.liveSegmentLocation(d, itemId);
  if (!where) return done('LiveNoSegmentLocation', 'generatedContentLocation.generatedMediaLocationId missing or not a bucket path');
  // The role can read only the SourceMediaBucketArns buckets: with no list
  // (no grant) or an unlisted bucket, GetObject could only answer 403.
  const patterns = sourceMediaBucketPatterns();
  if (!patterns.length || !bucketAllowed(where.bucket, patterns)) {
    return done('LiveBucketNotListed', `s3://${where.bucket} is not in SourceMediaBucketArns`);
  }

  const p = lw.planWindows({ segmentCount, segDurMs });
  if (p.tooLong) {
    return done('LiveTooLong', `${p.windowCount} windows of ${lw.LIVE_WINDOW_SECONDS} s, over the cap of ${lw.LIVE_MAX_WINDOWS}`, { durationMs: p.durationMs });
  }

  // Segment numbers start at 0 or 1; the first one that exists decides.
  let segmentBase = null;
  for (const rendition of lw.LIVE_RENDITIONS) {
    for (const base of [0, 1]) {
      if (segmentBase === null && (await exists(where.bucket, `${where.prefix}${lw.segmentName(rendition, base)}`)).found) segmentBase = base;
    }
  }
  if (segmentBase === null) {
    return done('LiveSegmentsMissing', `no ${lw.LIVE_RENDITIONS.join(' or ')} segment 000000 or 000001 under s3://${where.bucket}/${where.prefix}`);
  }

  log({ step: 'plan', itemId, status: 'windows', bucket: where.bucket, prefix: where.prefix, segmentBase, segmentCount,
    segmentDurationMs: segDurMs, durationMs: p.durationMs, windows: p.windows.length, segmentsPerWindow: p.segmentsPerWindow });
  return {
    status: 'windows',
    itemId,
    bucket: where.bucket,
    prefix: where.prefix,
    segmentBase,
    segmentCount,
    segmentDurationMs: segDurMs,
    durationMs: p.durationMs,
    windowCount: p.windows.length,
    windows: p.windows,
  };
}

// Downloads segments [from, to) of `rendition` into `file`, in order. Returns
// the bytes written, or null when a segment is missing.
async function download({ bucket, prefix, rendition, from, to, file }) {
  const fh = await fs.promises.open(file, 'w');
  let bytes = 0;
  try {
    for (let n = from; n < to; n += SEGMENT_CONCURRENCY) {
      const batch = [];
      for (let k = n; k < Math.min(to, n + SEGMENT_CONCURRENCY); k++) batch.push(k);
      const bodies = await Promise.all(batch.map(async (k) => {
        try {
          const r = await deps.s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${prefix}${lw.segmentName(rendition, k)}` }));
          return await r.Body.transformToByteArray();
        } catch (err) {
          if (isMissing(err)) return null;
          throw err;
        }
      }));
      const gap = bodies.findIndex((b) => b === null);
      if (gap >= 0) {
        log({ step: 'download', rendition, missingSegment: lw.segmentName(rendition, batch[gap]) });
        return null;
      }
      for (const b of bodies) {
        await fh.write(b);
        bytes += b.byteLength;
      }
    }
  } finally {
    await fh.close();
  }
  return bytes;
}

async function flatten({ itemId, bucket, prefix, segmentBase = 0, window }) {
  if (!itemId || !bucket || typeof prefix !== 'string' || !window) throw namedError('LiveFlattenBadInput', 'itemId, bucket, prefix and window are required');
  const started = Date.now();
  const key = lw.flatKey(itemId, window);
  const from = segmentBase + window.startSeg;
  const to = segmentBase + window.endSeg;
  const segments = `${String(from).padStart(6, '0')}-${String(to - 1).padStart(6, '0')}`;
  const result = { index: window.index, startMs: window.startMs, endMs: window.endMs, bucket: STAGING_BUCKET, key, format: 'mp4' };

  const cached = await exists(STAGING_BUCKET, key);
  if (cached.found && cached.bytes > 0) {
    log({ step: 'flatten', itemId, window: window.index, segments, cacheHit: true, bytesOut: cached.bytes, ms: Date.now() - started });
    return { ...result, bytes: cached.bytes, rendition: 'cached', cacheHit: true };
  }

  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'live-flat-'));
  const ts = path.join(dir, 'in.ts');
  const mp4 = path.join(dir, 'out.mp4');
  try {
    let rendition = null;
    let bytesIn = null;
    for (const r of lw.LIVE_RENDITIONS) {
      bytesIn = await download({ bucket, prefix, rendition: r, from, to, file: ts });
      if (bytesIn !== null) {
        rendition = r;
        break;
      }
    }
    if (!rendition) {
      throw namedError('LiveSegmentsMissing', `window ${window.index}: segments ${segments} missing under s3://${bucket}/${prefix} for ${lw.LIVE_RENDITIONS.join(' and ')}`);
    }

    // Video and first audio only (a data stream such as SCTE-35 cannot go in
    // MP4); ADTS AAC to MP4 AAC; index at the front.
    const { code, stderr } = await deps.runFfmpeg(['-hide_banner', '-loglevel', 'error', '-y', '-fflags', '+genpts',
      '-i', ts, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', '-f', 'mp4', mp4]);
    const bytesOut = code === 0 && fs.existsSync(mp4) ? fs.statSync(mp4).size : 0;
    log({ step: 'flatten', itemId, window: window.index, segments, rendition, bytesIn, bytesOut, ffmpegExit: code, cacheHit: false, ms: Date.now() - started });
    if (code !== 0 || !bytesOut) {
      throw namedError('LiveFlattenFailed', `window ${window.index}: ffmpeg exit ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ').slice(0, 500)}`);
    }
    if (bytesOut > NOVA_S3_VIDEO_MAX_BYTES) {
      throw namedError('VideoTooLarge', `window ${window.index}: ${(bytesOut / 1e9).toFixed(2)} GB, over Nova's 1 GB S3 video limit`);
    }

    await deps.s3.send(new PutObjectCommand({
      Bucket: STAGING_BUCKET,
      Key: key,
      Body: fs.createReadStream(mp4),
      ContentLength: bytesOut,
      ContentType: 'video/mp4',
    }));
    console.log(`Window ${window.index} written to s3://${STAGING_BUCKET}/${key}`);
    return { ...result, bytes: bytesOut, rendition, cacheHit: false };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

exports.handler = async (event) => {
  const action = event && event.action;
  if (action === 'plan') return plan(event);
  if (action === 'flatten') return flatten(event);
  throw namedError('LiveFlattenBadInput', `unknown action ${JSON.stringify(action)}`);
};

exports.deps = deps;
exports.runFfmpeg = runFfmpeg;

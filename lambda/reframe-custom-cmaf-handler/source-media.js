// Reading the video in place from a customer media bucket
// (SourceMediaBucketArns): the Mimir proxy first, then the original (Reframe:
// the rendition it renders, highRes first). The source-media.js files in
// lambda/{summarizer,chapterize,video-to-s3,transcribe,embedding-trigger,
// live-flatten,vertical-reframe,reframe-custom-cmaf}-handler are identical copies
// (test/source-media-buckets.test.js checks it).
//
//   SOURCE_MEDIA_BUCKETS  JSON array of bucket name patterns, from the bucket
//                         ARNs in SourceMediaBucketArns ('*' and '?' are the
//                         IAM wildcards). '[]' or unset: no pattern list, so
//                         every bucket is tried, as before this setting.

// Bedrock Nova reads a video from S3 up to 1 GB. Larger originals go to the
// Mimir proxy instead.
const NOVA_S3_VIDEO_MAX_BYTES = 1000 * 1000 * 1000;

function sourceMediaBucketPatterns(env = process.env) {
  const raw = (env.SOURCE_MEDIA_BUCKETS || '').trim();
  if (!raw) return [];
  const list = JSON.parse(raw);
  if (!Array.isArray(list) || list.some((p) => typeof p !== 'string')) {
    throw new Error('SOURCE_MEDIA_BUCKETS must be a JSON array of bucket name patterns');
  }
  return list.filter((p) => p !== '');
}

// IAM ARN matching: '*' is any run of characters (also none), '?' is one
// character, everything else is literal and case-sensitive.
function globMatch(pattern, value) {
  const body = pattern.split('').map((c) => {
    if (c === '*') return '.*';
    if (c === '?') return '.';
    return c.replace(/[.+^$(){}|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp('^' + body + '$').test(value);
}

// True when the handler may try to read `bucket` in place: no pattern list,
// or a pattern matches. A bucket outside the list would only answer 403.
function bucketAllowed(bucket, patterns) {
  return patterns.length === 0 || patterns.some((p) => globMatch(p, bucket));
}

// Bedrock errors that a retry with the staged proxy cannot fix: throttling and
// quota errors would fail the same way (the SDK has already retried them).
const NOT_RETRIED_WITH_PROXY = new Set(['ThrottlingException', 'ServiceQuotaExceededException']);

// The sources read in place from a customer bucket. A failed read of either is
// retried once with the staged proxy ('staged-from-proxy'), which is not
// retried again.
const IN_PLACE_SOURCES = new Set(['proxy-in-place', 'direct-s3']);

/**
 * Sends the Converse request for `location`. When Bedrock rejects a video
 * read in place (format, access, size...), logs why and sends it once more
 * with the staged Mimir proxy. Returns { response, location } with the
 * location that was used. Without a proxy to stage, Bedrock's error is thrown.
 */
async function converseWithProxyFallback({ send, inputFor, location, stageProxy }) {
  try {
    return { response: await send(inputFor(location)), location };
  } catch (err) {
    if (!IN_PLACE_SOURCES.has(location.source) || NOT_RETRIED_WITH_PROXY.has(err.name)) throw err;
    const what = location.source === 'proxy-in-place' ? 'proxy' : 'original';
    console.warn(`Bedrock rejected the ${what} at s3://${location.bucket}/${location.key} (${err.name}: ${err.message}); retrying once with the staged Mimir proxy`);
    let proxy;
    try {
      proxy = await stageProxy();
    } catch (stageErr) {
      // No proxy to fall back to: report Bedrock's error, not the staging one.
      console.warn(`Proxy fallback unavailable (${stageErr.message})`);
      throw err;
    }
    console.log(`Using video at: s3://${proxy.bucket}/${proxy.key} (source: ${proxy.source})`);
    return { response: await send(inputFor(proxy)), location: proxy };
  }
}

// Input limits of the services that read an original in place, from their
// docs. Decimal GB, the stricter reading. Duration limits (Transcribe 8 h,
// Nova embeddings 2 h) are not checked: the Mimir proxy has the same duration.
//   transcribe       Amazon Transcribe batch: 2 GB; AMR, FLAC, M4A, MP3, MP4,
//                    Ogg, WebM, WAV.
//   nova-embeddings  Nova 2 Multimodal Embeddings async, video from S3: 2 GB;
//                    MP4, MOV, MKV, WEBM, FLV, MPEG, MPG, WMV, 3GP.
//   nova-video       Bedrock Converse video from S3 (Summarize, Chapterize;
//                    used for the proxy only): 1 GB; the same formats.
//   mediaconvert     MediaConvert FileInput (Reframe, Reframe + Graphics,
//                    Reframe Custom scene encodes): no size limit; the
//                    extensions of its supported input containers.
const IN_PLACE_LIMITS = {
  transcribe: { maxBytes: 2 * 1000 * 1000 * 1000, formats: ['amr', 'flac', 'm4a', 'mp3', 'mp4', 'ogg', 'webm', 'wav'] },
  'nova-embeddings': { maxBytes: 2 * 1000 * 1000 * 1000, formats: ['mp4', 'mov', 'mkv', 'webm', 'flv', 'mpeg', 'mpg', 'wmv', '3gp'] },
  'nova-video': { maxBytes: NOVA_S3_VIDEO_MAX_BYTES, formats: ['mp4', 'mov', 'mkv', 'webm', 'flv', 'mpeg', 'mpg', 'wmv', '3gp'] },
  mediaconvert: { maxBytes: Infinity, formats: ['mp4', 'm4v', 'mov', 'mxf', 'mkv', 'webm', 'avi', 'flv', 'f4v', '3gp', '3g2', 'mpg', 'mpeg', 'ts', 'm2ts', 'mts', 'wmv', 'asf'] },
};

function extensionOf(key) {
  const name = String(key).split('/').pop();
  return name.includes('.') ? name.split('.').pop().toLowerCase() : '';
}

/**
 * Decides whether `consumer` may read s3://bucket/key in place. Only with a
 * non-empty pattern list: a blank SourceMediaBucketArns never reads in place
 * and makes no HeadObject call. Checks, in order: a pattern matches the bucket,
 * the extension is a format the consumer takes, `head(bucket, key)` (the
 * caller's HeadObject) succeeds, and ContentLength is within the consumer's
 * limit. Returns { inPlace: true, format, bytes } or { inPlace: false, reason }.
 */
async function checkInPlace({ bucket, key, consumer, patterns, head }) {
  const limits = IN_PLACE_LIMITS[consumer];
  if (!limits) throw new Error(`Unknown in-place consumer: ${consumer}`);
  if (!bucket || !key) return { inPlace: false, reason: 'no ingest source object' };
  if (patterns.length === 0) return { inPlace: false, reason: 'SourceMediaBucketArns is blank' };
  if (!bucketAllowed(bucket, patterns)) return { inPlace: false, reason: `s3://${bucket} matches no SourceMediaBucketArns pattern` };
  const format = extensionOf(key);
  if (!limits.formats.includes(format)) return { inPlace: false, reason: `format '${format}' is not one ${consumer} reads` };
  let response;
  try {
    response = await head(bucket, key);
  } catch (err) {
    return { inPlace: false, reason: `HeadObject failed (${err.name})` };
  }
  const bytes = response.ContentLength;
  if (!(bytes <= limits.maxBytes)) {
    return { inPlace: false, reason: `original is ${(bytes / 1e9).toFixed(2)} GB, over the ${limits.maxBytes / 1e9} GB ${consumer} limit` };
  }
  return { inPlace: true, format, bytes };
}

// JSON.stringify replacer for log lines: drops the query string of every URL,
// where a pre-signed URL carries its signature (X-Amz-*).
function stripUrlQueries(_key, value) {
  return typeof value === 'string' ? value.replace(/(https?:\/\/[^\s"?#]*)\?[^\s"#]*/gi, '$1?<query omitted>') : value;
}

// S3 REST endpoint hosts: <bucket>.s3.<region>.amazonaws.com,
// <bucket>.s3-<region>.amazonaws.com, <bucket>.s3.amazonaws.com (virtual-hosted)
// and the same without a bucket (path-style). The region shape keeps
// s3-website-*, s3-accesspoint and dualstack hosts out.
const S3_HOST = /^(?:(.+)\.)?s3(?:[.-][a-z]{2}(?:-[a-z]+)+-\d+)?\.amazonaws\.com$/;
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * Returns { bucket, key } of an S3 object from its HTTPS URL (a pre-signed
 * Mimir proxy URL), or null for any other host (CloudFront, Mimir...). The
 * query string, which holds the signature, is dropped; the key is URL-decoded.
 */
function parseS3HttpUrl(url) {
  const m = /^https?:\/\/([^/?#]+)(\/[^?#]*)?/i.exec(typeof url === 'string' ? url : '');
  if (!m) return null;
  const host = S3_HOST.exec(m[1].toLowerCase());
  if (!host) return null;
  let bucket = host[1];
  let rawKey = (m[2] || '/').slice(1);
  if (!bucket) {
    const slash = rawKey.indexOf('/');
    if (slash < 0) return null;
    bucket = rawKey.slice(0, slash);
    rawKey = rawKey.slice(slash + 1);
  }
  if (!BUCKET_NAME.test(bucket) || !rawKey) return null;
  try {
    return { bucket, key: decodeURIComponent(rawKey) };
  } catch {
    return null;
  }
}

/**
 * The video `consumer` reads in place, in order of preference:
 *   1. the Mimir proxy (`proxyUrl`, a pre-signed S3 URL), source 'proxy-in-place':
 *      a small H.264 MP4, so no size or codec risk;
 *   2. the original s3://bucket/key, source 'direct-s3', when there is no
 *      usable proxy (none yet, not an S3 URL, or it fails a check).
 * Each passes checkInPlace. A blank pattern list reads nothing in place and
 * makes no HeadObject call. Returns { inPlace: true, bucket, key, format,
 * source } or { inPlace: false, reason }; the caller then stages the proxy.
 */
async function resolveInPlace({ proxyUrl, bucket, key, consumer, patterns, head }) {
  if (!IN_PLACE_LIMITS[consumer]) throw new Error(`Unknown in-place consumer: ${consumer}`);
  if (patterns.length === 0) return { inPlace: false, reason: 'SourceMediaBucketArns is blank' };
  const proxy = await checkProxyInPlace({ proxyUrl, consumer, patterns, head });
  if (proxy.inPlace) return proxy;
  const original = await checkInPlace({ bucket, key, consumer, patterns, head });
  if (original.inPlace) return { ...original, bucket, key, source: 'direct-s3' };
  return { inPlace: false, reason: `proxy: ${proxy.reason}; original: ${original.reason}` };
}

// Step 1 of resolveInPlace on its own: the proxy object, through checkInPlace.
async function checkProxyInPlace({ proxyUrl, consumer, patterns, head }) {
  if (!proxyUrl) return { inPlace: false, reason: 'no Mimir proxy yet' };
  const proxy = parseS3HttpUrl(proxyUrl);
  if (!proxy) return { inPlace: false, reason: 'the proxy URL is not an S3 URL' };
  const check = await checkInPlace({ ...proxy, consumer, patterns, head });
  return check.inPlace ? { ...check, ...proxy, source: 'proxy-in-place' } : check;
}

module.exports = {
  NOVA_S3_VIDEO_MAX_BYTES,
  IN_PLACE_LIMITS,
  IN_PLACE_SOURCES,
  sourceMediaBucketPatterns,
  globMatch,
  bucketAllowed,
  checkInPlace,
  parseS3HttpUrl,
  stripUrlQueries,
  checkProxyInPlace,
  resolveInPlace,
  converseWithProxyFallback,
};

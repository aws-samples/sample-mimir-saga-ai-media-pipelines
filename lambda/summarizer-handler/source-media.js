// Reading the original video in place from a customer media bucket
// (SourceMediaBucketArns). lambda/summarizer-handler/source-media.js and
// lambda/chapterize-handler/source-media.js are identical copies
// (test/source-media.test.js checks it).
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

/**
 * Sends the Converse request for `location`. When Bedrock rejects an original
 * read in place (format, access, size...), logs why and sends it once more
 * with the staged Mimir proxy. Returns { response, location } with the
 * location that was used. Without a proxy to stage, Bedrock's error is thrown.
 */
async function converseWithProxyFallback({ send, inputFor, location, stageProxy }) {
  try {
    return { response: await send(inputFor(location)), location };
  } catch (err) {
    if (location.source !== 'direct-s3' || NOT_RETRIED_WITH_PROXY.has(err.name)) throw err;
    console.warn(`Bedrock rejected the original at s3://${location.bucket}/${location.key} (${err.name}: ${err.message}); retrying once with the staged Mimir proxy`);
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

module.exports = {
  NOVA_S3_VIDEO_MAX_BYTES,
  sourceMediaBucketPatterns,
  globMatch,
  bucketAllowed,
  converseWithProxyFallback,
};

// Where the reframed item goes in Mimir: the original's folder, and the
// upload location of the original's station (uploadLocationId in the upload
// lock body, PUT /api/v1/items/<newId>/upload), so Mimir stores the reframed
// file in that station's storage. The pipeline never writes to a customer
// bucket itself: Mimir's own upload puts the file there.
//
// Mimir items carry no uploadLocationId. ingestSourceStorageId names the
// configuration that holds the original's high-res media; it can be an upload
// location or another ingest configuration, so it is checked before use.
//
// Object key: the original's real S3 key (ingestKeyOf): the key of its highRes
// signed URL, else ingestSourceFullPath, else ingestSourceKey. Mimir can store
// ingestSourceKey as a composite id '<bucket>_<key>_<tenant>', which is
// unwrapped before a sourceKeyPrefix is compared with it.
//
// Station key: inferred from SOURCE_MEDIA_BUCKETS (the bucket name patterns of
// SourceMediaBucketArns). For a pattern '<literalPrefix>*' (one trailing '*',
// no other wildcard), a bucket that matches it has the key
// <bucket minus literalPrefix>; the longest matching prefix wins. With
// example-proxy-* and example-upload-*, the buckets example-proxy-stna-1234-us-east-1
// and example-upload-stna-1234-us-east-1 share the key stna-1234-us-east-1, so
// they belong to one station. This assumes a station's bucket families differ
// only by prefix.
//
// Upload location, in order (the first that applies):
//   default (warning, no uploadLocationId: Mimir's default upload location):
//     the original could not be read, it has no bucket (no
//     ingestSourceS3Bucket and no generatedContentLocation), or the upload
//     location list cannot be read (the HTTP status is logged).
//   1. ingest-source-storage: the upload location whose id is the original's
//      ingestSourceStorageId, if it is enabled, its sourceBucket is the
//      original's bucket or has the same station key, and its non-empty
//      sourceKeyPrefix starts the original's object key.
//   2. station-bucket: the enabled upload locations whose sourceBucket is the
//      original's bucket.
//   3. station-key: else the enabled upload locations whose sourceBucket has
//      the original's station key.
//   In 2 and 3, several matches are narrowed to the one whose sourceKeyPrefix
//   starts the original's object key (the longest such prefix).
//   4. default (warning): no exact bucket match and no station key.
// When rule 2 matched at least one location, or rule 3 had a key, zero or
// several left is an UploadLocationError: the upload step fails before it
// creates the Mimir item, and the staged output stays in S3 for a retry.

const { parseS3HttpUrl } = require('./source-media');

const isId = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * The station key of a bucket: the bucket name minus the longest literal
 * prefix of a '<literalPrefix>*' pattern it matches, or null. A pattern with
 * '?' or a '*' anywhere but the end gives no key.
 */
function stationKey(bucket, patterns) {
  if (!isId(bucket) || !Array.isArray(patterns)) return null;
  let best = null;
  for (const p of patterns) {
    if (typeof p !== 'string' || p.includes('?') || !p.endsWith('*')) continue;
    const literal = p.slice(0, -1);
    if (literal === '' || literal.includes('*')) continue;
    if (bucket.length > literal.length && bucket.startsWith(literal) && (best === null || literal.length > best.length)) best = literal;
  }
  return best === null ? null : bucket.slice(best.length);
}

// True when the last path segment of `key` has a file extension.
const hasExtension = (key) => /\.[^./]+$/.test(key.split('/').pop());

/**
 * The S3 key inside Mimir's ingestSourceKey. Mimir can store it as a
 * composite id, '<bucket>_<key>_<tenant>'. Without the '<bucket>_' start the
 * value is a plain key and is used as is. With it, a last '_<tenant>' segment
 * (no '/' and no '.') is dropped only when what remains still looks like a key
 * (it has a '/' or a file extension), because file names can contain '_' too.
 * shortcut: a key with no '/' and no extension whose name ends in '_<word>'
 * can lose that word; upgrade if Mimir documents the composite format.
 */
function keyFromIngestSourceKey(value, bucket) {
  const prefix = `${bucket}_`;
  if (!value.startsWith(prefix)) return value.replace(/^\/+/, '') || null;
  const rest = value.slice(prefix.length);
  const cut = rest.lastIndexOf('_');
  if (cut > 0) {
    const tail = rest.slice(cut + 1);
    const head = rest.slice(0, cut);
    if (tail !== '' && !tail.includes('/') && !tail.includes('.') && (head.includes('/') || hasExtension(head))) {
      return head.replace(/^\/+/, '') || null;
    }
  }
  return rest.replace(/^\/+/, '') || null;
}

/**
 * The original's S3 object key and where it came from ({ key, keySource }),
 * from the first of:
 *   'highres-url'              the key of the highRes signed URL, parsed as the
 *                              in-place read parses it (parseS3HttpUrl), when
 *                              it is in the original's bucket. The proxy URL is
 *                              not used: it is another object.
 *   'ingest-source-full-path'  ingestSourceFullPath: s3://bucket/key,
 *                              bucket/key, /key or a key. A value that starts
 *                              with '<bucket>_' is Mimir's composite id, not a
 *                              path, and is skipped.
 *   'ingest-source-key'        ingestSourceKey, minus the composite id parts
 *                              (keyFromIngestSourceKey).
 * { key: null, keySource: null } when none gives a key.
 */
function ingestKeyOf(item, bucket) {
  const highRes = parseS3HttpUrl(item.highRes);
  if (highRes && highRes.bucket === bucket) return { key: highRes.key, keySource: 'highres-url' };
  if (isId(item.ingestSourceFullPath) && !item.ingestSourceFullPath.startsWith(`${bucket}_`)) {
    let path = item.ingestSourceFullPath.replace(/^s3:\/\//, '');
    if (path.startsWith(`${bucket}/`)) path = path.slice(bucket.length + 1);
    path = path.replace(/^\/+/, '');
    if (path) return { key: path, keySource: 'ingest-source-full-path' };
  }
  if (isId(item.ingestSourceKey)) {
    const key = keyFromIngestSourceKey(item.ingestSourceKey, bucket);
    if (key) return { key, keySource: 'ingest-source-key' };
  }
  return { key: null, keySource: null };
}

/**
 * The original's bucket and object key: ingestSourceS3Bucket with the key
 * from ingestKeyOf (keySource says which field gave it), else (a live
 * recording) the bucket of generatedContentLocation.generatedMediaLocationId,
 * which has no object key. null when there is neither.
 */
function sourceOf(original) {
  if (!original) return null;
  if (isId(original.ingestSourceS3Bucket)) {
    const bucket = original.ingestSourceS3Bucket.trim();
    return { bucket, ...ingestKeyOf(original, bucket) };
  }
  const live = original.generatedContentLocation?.generatedMediaLocationId;
  const bucket = isId(live) ? live.replace(/^s3:\/\//, '').split('/')[0] : '';
  return bucket ? { bucket, key: null, keySource: null } : null;
}

class UploadLocationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UploadLocationError';
  }
}

const prefixOf = (l) => (typeof l.sourceKeyPrefix === 'string' ? l.sourceKeyPrefix : '');

/** Several candidates: those whose non-empty sourceKeyPrefix starts the key, longest prefix only; else all of them. */
function breakTieByPrefix(candidates, key) {
  if (candidates.length < 2 || !key) return candidates;
  const fits = candidates.filter((l) => prefixOf(l) !== '' && key.startsWith(prefixOf(l)));
  if (!fits.length) return candidates;
  const longest = Math.max(...fits.map((l) => prefixOf(l).length));
  return fits.filter((l) => prefixOf(l).length === longest);
}

const fallback = (detail) => ({ uploadLocationId: undefined, rule: 'default', detail });

/**
 * Picks the upload location for the reframed item. `locations` is Mimir's
 * upload location list (GET /config/api/v1/config/uploadLocations), or null
 * when it could not be read (`listStatus` says why). `sourceMediaBuckets` is
 * the SOURCE_MEDIA_BUCKETS pattern list. Returns { uploadLocationId, rule,
 * detail } (uploadLocationId undefined for the default rule), or throws
 * UploadLocationError when a station was identified and no single enabled
 * upload location fits it.
 */
function chooseUploadLocation(original, locations, { sourceMediaBuckets = [], listStatus } = {}) {
  if (!original) return fallback('the original item could not be read');
  const source = sourceOf(original);
  if (!source) return fallback('the original has no ingestSourceS3Bucket or generatedContentLocation');
  if (!Array.isArray(locations)) {
    const why = typeof listStatus === 'number' ? `HTTP ${listStatus}` : (listStatus || 'not fetched');
    return fallback(`the upload location list could not be read (${why})`);
  }

  const { bucket, key } = source;
  const station = stationKey(bucket, sourceMediaBuckets);
  const sameStation = (b) => b === bucket || (station !== null && stationKey(b, sourceMediaBuckets) === station);
  const enabled = locations.filter((l) => l && isId(l.id) && l.isDisabled !== true);

  // 1. The original's own storage, when it is an enabled upload location of this station.
  let note;
  if (isId(original.ingestSourceStorageId)) {
    const own = locations.find((l) => l && l.id === original.ingestSourceStorageId);
    if (!own) note = 'ingestSourceStorageId is not an upload location';
    else if (own.isDisabled === true) note = 'ingestSourceStorageId upload location is disabled';
    else if (!sameStation(own.sourceBucket)) note = 'ingestSourceStorageId upload location is for another bucket';
    else if (key && prefixOf(own) && !key.startsWith(prefixOf(own))) note = 'ingestSourceStorageId upload location has another sourceKeyPrefix';
    else return { uploadLocationId: own.id, rule: 'ingest-source-storage', detail: `bucket ${bucket}` };
  } else {
    note = 'no ingestSourceStorageId';
  }

  // 2. Exact sourceBucket; 3. else the same station key.
  let rule = 'station-bucket';
  let hits = enabled.filter((l) => l.sourceBucket === bucket);
  if (!hits.length) {
    if (station === null) {
      return fallback(`no enabled upload location has sourceBucket ${bucket}, and SOURCE_MEDIA_BUCKETS gives the bucket no station key (${note})`);
    }
    rule = 'station-key';
    hits = enabled.filter((l) => stationKey(l.sourceBucket, sourceMediaBuckets) === station);
  }
  const matches = hits.length;
  hits = breakTieByPrefix(hits, key);
  const label = rule === 'station-key' ? `station ${station}` : `bucket ${bucket}`;
  if (hits.length === 1) {
    const tie = matches > 1 ? `; sourceKeyPrefix ${prefixOf(hits[0])} chose 1 of ${matches}` : '';
    return { uploadLocationId: hits[0].id, rule, detail: `${label} (${note})${tie}` };
  }
  throw new UploadLocationError(
    `No unambiguous Mimir upload location for ${label} (matches: ${hits.length}); `
    + `configure one enabled upload location for ${bucket}${rule === 'station-key' ? ` or another bucket of station ${station}` : ''}, `
    + 'or give the matching ones distinct sourceKeyPrefix values',
  );
}

/** The original's folders (folderParents), as a list of folder ids; [] when none. */
function folderParentsOf(original) {
  const parents = original?.folderParents;
  return Array.isArray(parents) ? parents.filter(isId) : [];
}

/**
 * Mimir's upload location list: { locations, status }. locations is null when
 * the list cannot be read (status: the HTTP status, or the network error). The
 * response also carries storage credentials (accessKey), so it is never
 * logged: only id, sourceBucket, sourceKeyPrefix and isDisabled are kept.
 */
async function fetchUploadLocations(mimirBaseUrl, apiKey) {
  try {
    const resp = await fetch(`${mimirBaseUrl}/config/api/v1/config/uploadLocations`, {
      headers: { 'Accept': 'application/json', 'x-mimir-cognito-id-token': `Bearer ${apiKey}` },
    });
    if (!resp.ok) return { locations: null, status: resp.status };
    const list = await resp.json();
    if (!Array.isArray(list)) return { locations: null, status: `${resp.status}, not a list` };
    return {
      locations: list.map((l) => ({ id: l?.id, sourceBucket: l?.sourceBucket, sourceKeyPrefix: l?.sourceKeyPrefix, isDisabled: l?.isDisabled })),
      status: resp.status,
    };
  } catch (err) {
    return { locations: null, status: `network error: ${err.message}` };
  }
}

module.exports = { stationKey, sourceOf, chooseUploadLocation, folderParentsOf, fetchUploadLocations, UploadLocationError };

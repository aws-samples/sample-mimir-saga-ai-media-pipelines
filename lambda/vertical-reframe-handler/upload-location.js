// Where the reframed item goes in Mimir: the original's folder, and the
// original's upload location (uploadLocationId), so Mimir stores the reframed
// file next to the original in the station's storage. The pipeline never
// writes to a customer bucket itself: Mimir's own upload puts the file there.
//
// Upload location, in order (the first that applies):
//   1. original-upload-location: the original item's uploadLocationId, or the
//      upload location whose id is the item's ingestSourceStorageId.
//   2. station-match: the station token (<station>-<n>, e.g. wxyz-1234) of the
//      bucket the original's media lives in (ingestSourceS3Bucket, else the
//      bucket of generatedContentLocation.generatedMediaLocationId, e.g.
//      'mimir-kelda-wxyz-1234-us-east-1/feeds/' for a live recording), matched
//      to the one enabled upload location whose sourceBucket has the same token
//      (an exact bucket match wins when several share the token).
//   3. default: no uploadLocationId, so Mimir uses its default upload location.

// Mimir station bucket names: mimir-<kind>-<station>-<n>-<region>, e.g.
// mimir-upload-wxyz-1234-us-east-1, mimir-kelda-wxyz-1234-us-east-1.
const STATION_BUCKET = /^mimir-[a-z]+-([a-z0-9]+-\d+)-[a-z]{2}(?:-[a-z]+)+-\d+$/;

/** The <station>-<n> token of a Mimir station bucket (a path after it is ignored), or null. */
function stationToken(bucketOrLocation) {
  if (typeof bucketOrLocation !== 'string') return null;
  const bucket = bucketOrLocation.split('/')[0].toLowerCase();
  const m = STATION_BUCKET.exec(bucket);
  return m ? m[1] : null;
}

const isId = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * Picks the upload location for the reframed item. `locations` is Mimir's
 * upload location list (GET /config/api/v1/config/uploadLocations), or null
 * when it could not be read. Returns { uploadLocationId, rule, detail }:
 * uploadLocationId is undefined for the default rule.
 */
function chooseUploadLocation(original, locations) {
  const item = original || {};
  if (isId(item.uploadLocationId)) {
    return { uploadLocationId: item.uploadLocationId, rule: 'original-upload-location', detail: 'uploadLocationId on the original item' };
  }
  const enabled = Array.isArray(locations) ? locations.filter((l) => l && isId(l.id) && l.isDisabled !== true) : [];
  if (isId(item.ingestSourceStorageId)) {
    const own = enabled.find((l) => l.id === item.ingestSourceStorageId);
    if (own) return { uploadLocationId: own.id, rule: 'original-upload-location', detail: 'ingestSourceStorageId of the original item' };
  }
  const mediaBucket = isId(item.ingestSourceS3Bucket) ? item.ingestSourceS3Bucket
    : item.generatedContentLocation?.generatedMediaLocationId;
  const token = stationToken(mediaBucket);
  if (!token) {
    return { uploadLocationId: undefined, rule: 'default', detail: 'no upload location on the original and no station bucket to match' };
  }
  if (!Array.isArray(locations)) {
    return { uploadLocationId: undefined, rule: 'default', detail: `station ${token}, but the upload location list could not be read` };
  }
  let hits = enabled.filter((l) => stationToken(l.sourceBucket) === token);
  if (hits.length > 1) {
    const exact = hits.filter((l) => l.sourceBucket === String(mediaBucket).split('/')[0]);
    if (exact.length === 1) hits = exact;
  }
  if (hits.length === 1) {
    return { uploadLocationId: hits[0].id, rule: 'station-match', detail: `station ${token}` };
  }
  return {
    uploadLocationId: undefined,
    rule: 'default',
    detail: hits.length ? `station ${token} matches ${hits.length} upload locations` : `no upload location for station ${token}`,
  };
}

/** The original's folders (folderParents), as a list of folder ids; [] when none. */
function folderParentsOf(original) {
  const parents = original?.folderParents;
  return Array.isArray(parents) ? parents.filter(isId) : [];
}

/**
 * Mimir's upload location list, or null when it cannot be read (no
 * permission, network). The response also carries storage credentials
 * (accessKey), so it is never logged: only id, sourceBucket and isDisabled
 * are kept.
 */
async function fetchUploadLocations(mimirBaseUrl, apiKey) {
  try {
    const resp = await fetch(`${mimirBaseUrl}/config/api/v1/config/uploadLocations`, {
      headers: { 'Accept': 'application/json', 'x-mimir-cognito-id-token': `Bearer ${apiKey}` },
    });
    if (!resp.ok) {
      console.warn(`Could not list Mimir upload locations: ${resp.status} ${resp.statusText}`);
      return null;
    }
    const list = await resp.json();
    if (!Array.isArray(list)) return null;
    return list.map((l) => ({ id: l?.id, sourceBucket: l?.sourceBucket, isDisabled: l?.isDisabled }));
  } catch (err) {
    console.warn(`Could not list Mimir upload locations: ${err.message}`);
    return null;
  }
}

module.exports = { stationToken, chooseUploadLocation, folderParentsOf, fetchUploadLocations };

// Run with: node --test (from lambda/vertical-reframe-handler)
// The upload location rules of upload-location.js, without Mimir. All bucket
// names and ids are made up.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { stationKey, sourceOf, chooseUploadLocation, folderParentsOf, UploadLocationError } = require('./upload-location');

const PATTERNS = ['example-upload-*', 'example-proxy-*'];
const UP_A = 'example-upload-stna-1234-us-east-1';
const LIVE_A = 'example-proxy-stna-1234-us-east-1';
const UP_B = 'example-upload-stnb-5678-us-east-1';
const loc = (id, sourceBucket, extra = {}) => ({ id, sourceBucket, sourceKeyPrefix: '', isDisabled: false, ...extra });
const A = loc('loc-a', UP_A, { sourceKeyPrefix: 'upload/' });
const B = loc('loc-b', UP_B);
const choose = (original, locations, sourceMediaBuckets = PATTERNS) => chooseUploadLocation(original, locations, { sourceMediaBuckets, listStatus: 200 });
const pick = (r) => [r.uploadLocationId, r.rule];

describe('stationKey', () => {
  it('is the bucket minus the literal prefix of a trailing-* pattern', () => {
    assert.equal(stationKey(LIVE_A, ['example-proxy-*']), 'stna-1234-us-east-1');
    assert.equal(stationKey(UP_A, PATTERNS), 'stna-1234-us-east-1');
  });
  it('uses the longest matching literal prefix', () => {
    assert.equal(stationKey(UP_A, ['example-*', 'example-upload-*']), 'stna-1234-us-east-1');
    assert.equal(stationKey(UP_A, ['example-upload-*', 'example-*']), 'stna-1234-us-east-1');
  });
  it('gives no key for a wildcard elsewhere, "?", an exact name, no match, or no patterns', () => {
    for (const p of [['example-*-stna-*'], ['example-upload-stna-?234-*'], [UP_A], ['media-archive-*'], ['*'], []]) {
      assert.equal(stationKey(UP_A, p), null, JSON.stringify(p));
    }
    assert.equal(stationKey('example-upload-', ['example-upload-*']), null, 'nothing after the prefix');
    assert.equal(stationKey(undefined, PATTERNS), null);
  });
});

describe('sourceOf', () => {
  const keyOf = (fields) => {
    const s = sourceOf({ ingestSourceS3Bucket: UP_A, ...fields });
    return [s.key, s.keySource];
  };

  it('reads the ingest bucket and object key, else the live bucket', () => {
    assert.deepEqual(sourceOf({ ingestSourceS3Bucket: UP_A, ingestSourceKey: 'upload/x.mp4' }), { bucket: UP_A, key: 'upload/x.mp4', keySource: 'ingest-source-key' });
    assert.deepEqual(sourceOf({ ingestSourceS3Bucket: UP_A, ingestSourceFullPath: `s3://${UP_A}/upload/x.mp4` }), { bucket: UP_A, key: 'upload/x.mp4', keySource: 'ingest-source-full-path' });
    assert.deepEqual(sourceOf({ generatedContentLocation: { generatedMediaLocationId: `${LIVE_A}/feeds/` } }), { bucket: LIVE_A, key: null, keySource: null });
    assert.deepEqual(sourceOf({ ingestSourceS3Bucket: UP_A }), { bucket: UP_A, key: null, keySource: null });
    assert.equal(sourceOf({}), null);
    assert.equal(sourceOf(null), null);
  });
  it('unwraps the composite ingestSourceKey <bucket>_<key>_<tenant>, keeping underscores in the file name', () => {
    assert.deepEqual(keyOf({ ingestSourceKey: `${UP_A}_upload/clip_2024_final.mov_exampletenant` }), ['upload/clip_2024_final.mov', 'ingest-source-key']);
    assert.deepEqual(keyOf({ ingestSourceKey: `${UP_A}_clip_2024.mov_exampletenant` }), ['clip_2024.mov', 'ingest-source-key']);
    assert.deepEqual(keyOf({ ingestSourceKey: `${UP_A}_upload/news/a_b.mp4_example-tenant` }), ['upload/news/a_b.mp4', 'ingest-source-key']);
  });
  it('a composite ingestSourceKey with no tenant suffix keeps the whole key', () => {
    assert.deepEqual(keyOf({ ingestSourceKey: `${UP_A}_upload/clip_2024_final.mov` }), ['upload/clip_2024_final.mov', 'ingest-source-key']);
    // What is left after a trailing '_word' would not look like a key: not stripped.
    assert.deepEqual(keyOf({ ingestSourceKey: `${UP_A}_clip_exampletenant` }), ['clip_exampletenant', 'ingest-source-key']);
  });
  it('a plain ingestSourceKey is used as is, underscores and all', () => {
    assert.deepEqual(keyOf({ ingestSourceKey: 'upload/clip_2024_final.mov' }), ['upload/clip_2024_final.mov', 'ingest-source-key']);
    assert.deepEqual(keyOf({ ingestSourceKey: 'upload/raw_take' }), ['upload/raw_take', 'ingest-source-key']);
    assert.deepEqual(keyOf({ ingestSourceKey: '/upload/x.mov' }), ['upload/x.mov', 'ingest-source-key']);
  });
  it('ingestSourceFullPath forms come before ingestSourceKey; a composite one is skipped', () => {
    const composite = `${UP_A}_upload/clip_1.mov_exampletenant`;
    for (const path of [`s3://${UP_A}/upload/clip_1.mov`, `${UP_A}/upload/clip_1.mov`, '/upload/clip_1.mov', 'upload/clip_1.mov']) {
      assert.deepEqual(keyOf({ ingestSourceFullPath: path, ingestSourceKey: composite }), ['upload/clip_1.mov', 'ingest-source-full-path'], path);
    }
    assert.deepEqual(keyOf({ ingestSourceFullPath: composite, ingestSourceKey: composite }), ['upload/clip_1.mov', 'ingest-source-key']);
    assert.deepEqual(keyOf({ ingestSourceFullPath: `s3://${UP_A}/`, ingestSourceKey: composite }), ['upload/clip_1.mov', 'ingest-source-key']);
  });
  it('the highRes signed URL in the original bucket comes first; another bucket and the proxy are not used', () => {
    const composite = `${UP_A}_upload/other_name.mov_exampletenant`;
    const highRes = `https://${UP_A}.s3.us-east-1.amazonaws.com/upload/clip%20one_2.mov?X-Amz-Signature=example`;
    assert.deepEqual(keyOf({ highRes, ingestSourceFullPath: 'upload/x.mov', ingestSourceKey: composite }), ['upload/clip one_2.mov', 'highres-url']);
    const elsewhere = `https://${UP_B}.s3.us-east-1.amazonaws.com/upload/clip.mov?X-Amz-Signature=example`;
    assert.deepEqual(keyOf({ highRes: elsewhere, ingestSourceKey: composite }), ['upload/other_name.mov', 'ingest-source-key']);
    assert.deepEqual(keyOf({ highRes: 'https://media.example.com/upload/clip.mov', ingestSourceKey: composite }), ['upload/other_name.mov', 'ingest-source-key']);
    assert.deepEqual(keyOf({ proxy: `https://${UP_A}.s3.us-east-1.amazonaws.com/proxies/p.mp4`, ingestSourceKey: composite }), ['upload/other_name.mov', 'ingest-source-key']);
  });
});

describe('chooseUploadLocation', () => {
  const orig = (extra = {}) => ({ ingestSourceS3Bucket: UP_A, ingestSourceKey: 'upload/news/x.mp4', ...extra });

  it('1: a valid ingestSourceStorageId is used', () => {
    const own = loc('loc-own', UP_A);
    assert.deepEqual(pick(choose(orig({ ingestSourceStorageId: 'loc-own' }), [A, own])), ['loc-own', 'ingest-source-storage']);
    // Same station through the key (a live bucket's storage id names the upload bucket).
    assert.deepEqual(pick(choose({ ingestSourceS3Bucket: LIVE_A, ingestSourceStorageId: 'loc-a' }, [A])), ['loc-a', 'ingest-source-storage']);
  });
  it('1: a disabled, wrong-bucket, wrong-prefix or unknown storage id falls through to rule 2', () => {
    for (const own of [loc('loc-own', UP_A, { isDisabled: true }), loc('loc-own', UP_B), loc('loc-own', UP_A, { sourceKeyPrefix: 'other/' })]) {
      const r = choose(orig({ ingestSourceStorageId: 'loc-own' }), [A, B, own]);
      assert.deepEqual(pick(r), ['loc-a', 'station-bucket'], JSON.stringify(own));
      assert.match(r.detail, /ingestSourceStorageId upload location (is disabled|is for another bucket|has another sourceKeyPrefix)/);
    }
    assert.match(choose(orig({ ingestSourceStorageId: 'nope' }), [A]).detail, /is not an upload location/);
  });
  it('1: a composite ingestSourceKey is compared by its real key, so a storage id with prefix upload/ is used', () => {
    const composite = { ingestSourceS3Bucket: UP_A, ingestSourceKey: `${UP_A}_upload/clip_2024_final.mov_exampletenant`, ingestSourceStorageId: 'loc-a' };
    const r = choose(composite, [A]);
    assert.deepEqual(pick(r), ['loc-a', 'ingest-source-storage']);
  });
  it('2: a composite ingestSourceKey picks between two locations of one bucket by prefix', () => {
    const other = loc('loc-other', UP_A, { sourceKeyPrefix: 'other/' });
    const composite = { ingestSourceS3Bucket: UP_A, ingestSourceKey: `${UP_A}_upload/clip_2024_final.mov_exampletenant` };
    let r = choose(composite, [other, A]);
    assert.deepEqual(pick(r), ['loc-a', 'station-bucket']);
    assert.match(r.detail, /sourceKeyPrefix upload\/ chose 1 of 2/);
    r = choose({ ...composite, ingestSourceKey: `${UP_A}_other/clip_1.mov_exampletenant` }, [A, other]);
    assert.deepEqual(pick(r), ['loc-other', 'station-bucket']);
  });
  it('2: exact sourceBucket; disabled ones are skipped', () => {
    assert.deepEqual(pick(choose(orig(), [B, A, loc('off', UP_A, { isDisabled: true })])), ['loc-a', 'station-bucket']);
  });
  it('2: sourceKeyPrefix breaks a tie, the longest prefix wins', () => {
    const news = loc('loc-news', UP_A, { sourceKeyPrefix: 'upload/news/' });
    const r = choose(orig(), [A, news, loc('loc-bare', UP_A)]);
    assert.deepEqual(pick(r), ['loc-news', 'station-bucket']);
    assert.match(r.detail, /chose 1 of 3/);
  });
  it('2: several exact matches the prefix cannot split fail', () => {
    assert.throws(() => choose(orig(), [loc('x', UP_A), loc('y', UP_A)]),
      (e) => e instanceof UploadLocationError && /No unambiguous Mimir upload location for bucket example-upload-stna-1234-us-east-1 \(matches: 2\)/.test(e.message));
  });
  it('3: a live item (proxy-family bucket) matches the upload location of its station', () => {
    const r = choose({ generatedContentLocation: { generatedMediaLocationId: `${LIVE_A}/feeds/` } }, [B, A]);
    assert.deepEqual(pick(r), ['loc-a', 'station-key']);
  });
  it('3: zero or several station matches fail', () => {
    const live = { generatedContentLocation: { generatedMediaLocationId: `${LIVE_A}/feeds/` } };
    assert.throws(() => choose(live, [B]), /for station stna-1234-us-east-1 \(matches: 0\); configure one enabled upload location for example-proxy-stna-1234-us-east-1 or another bucket of station/);
    assert.throws(() => choose(live, [A, loc('loc-a2', UP_A)]), /\(matches: 2\)/);
  });
  it('4: no exact match and no station key: default with a reason', () => {
    let r = choose({ ingestSourceS3Bucket: 'media-archive', ingestSourceKey: 'x.mp4' }, [A, B]);
    assert.deepEqual(pick(r), [undefined, 'default']);
    assert.match(r.detail, /gives the bucket no station key/);
    // A wildcard in the middle gives no key either.
    r = choose({ ingestSourceS3Bucket: LIVE_A }, [A], ['example-*-stna-*']);
    assert.equal(r.rule, 'default');
  });
  it('blank SOURCE_MEDIA_BUCKETS: rules 1 and 2 still apply, rule 3 is off', () => {
    assert.deepEqual(pick(choose(orig(), [A], [])), ['loc-a', 'station-bucket']);
    assert.equal(choose({ ingestSourceS3Bucket: LIVE_A }, [A], []).rule, 'default');
  });
  it('default when the original, its bucket or the list is missing', () => {
    assert.equal(choose(null, [A]).rule, 'default');
    assert.equal(choose({}, [A]).rule, 'default');
    const r = chooseUploadLocation(orig(), null, { sourceMediaBuckets: PATTERNS, listStatus: 403 });
    assert.deepEqual(pick(r), [undefined, 'default']);
    assert.match(r.detail, /could not be read \(HTTP 403\)/);
  });
});

describe('folderParentsOf', () => {
  it('keeps folder id strings only', () => {
    assert.deepEqual(folderParentsOf({ folderParents: ['a', '', null, 'b'] }), ['a', 'b']);
    assert.deepEqual(folderParentsOf({}), []);
    assert.deepEqual(folderParentsOf(null), []);
  });
});

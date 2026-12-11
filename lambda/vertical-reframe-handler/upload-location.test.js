// Run with: node --test (from lambda/vertical-reframe-handler)
// The upload location rules of upload-location.js, without Mimir.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { stationToken, chooseUploadLocation, folderParentsOf } = require('./upload-location');

const WXYZ = { id: 'loc-wxyz', sourceBucket: 'mimir-upload-wxyz-1234-us-east-1', isDisabled: false };
const WXYZ2 = { id: 'loc-wxyz-2', sourceBucket: 'mimir-kelda-wxyz-1234-us-east-1', isDisabled: false };
const OFF = { id: 'loc-off', sourceBucket: 'mimir-upload-wabc-5678-us-east-1', isDisabled: true };

describe('stationToken', () => {
  it('reads <station>-<n> from Mimir station buckets and locations', () => {
    assert.equal(stationToken('mimir-upload-wxyz-1234-us-east-1'), 'wxyz-1234');
    assert.equal(stationToken('mimir-kelda-wxyz-1234-us-east-1/feeds/'), 'wxyz-1234');
    assert.equal(stationToken('mimir-upload-kxyz-12-us-gov-west-1'), 'kxyz-12');
  });
  it('returns null for anything else', () => {
    for (const v of ['my-bucket', 'mimir-upload-wxyz-us-east-1', '', null, undefined, 42]) assert.equal(stationToken(v), null, String(v));
  });
});

describe('chooseUploadLocation', () => {
  it('rule 1: the original uploadLocationId wins, even without a list', () => {
    assert.deepEqual(chooseUploadLocation({ uploadLocationId: 'x', ingestSourceS3Bucket: WXYZ.sourceBucket }, null).uploadLocationId, 'x');
  });
  it('rule 1: the upload location whose id is the ingestSourceStorageId', () => {
    const r = chooseUploadLocation({ ingestSourceStorageId: 'loc-wxyz-2', ingestSourceS3Bucket: WXYZ.sourceBucket }, [WXYZ, WXYZ2]);
    assert.deepEqual([r.uploadLocationId, r.rule], ['loc-wxyz-2', 'original-upload-location']);
  });
  it('rule 2: station token match; an exact bucket wins a tie; disabled ones are skipped', () => {
    let r = chooseUploadLocation({ ingestSourceS3Bucket: WXYZ.sourceBucket }, [WXYZ, WXYZ2]);
    assert.deepEqual([r.uploadLocationId, r.rule], ['loc-wxyz', 'station-match']);
    r = chooseUploadLocation({ generatedContentLocation: { generatedMediaLocationId: 'mimir-kelda-wabc-5678-us-east-1/feeds/' } }, [WXYZ, OFF]);
    assert.equal(r.rule, 'default');
  });
  it('rule 3: default when two locations share the token with no exact bucket, or nothing is known', () => {
    const r = chooseUploadLocation({ generatedContentLocation: { generatedMediaLocationId: 'mimir-live-wxyz-1234-us-east-1/x/' } }, [WXYZ, WXYZ2]);
    assert.equal(r.rule, 'default');
    assert.match(r.detail, /matches 2 upload locations/);
    assert.equal(chooseUploadLocation(null, [WXYZ]).rule, 'default');
    assert.equal(chooseUploadLocation({ ingestSourceS3Bucket: WXYZ.sourceBucket }, null).rule, 'default');
  });
});

describe('folderParentsOf', () => {
  it('keeps folder id strings only', () => {
    assert.deepEqual(folderParentsOf({ folderParents: ['a', '', null, 'b'] }), ['a', 'b']);
    assert.deepEqual(folderParentsOf({}), []);
    assert.deepEqual(folderParentsOf(null), []);
  });
});

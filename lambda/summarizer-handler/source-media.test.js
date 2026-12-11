// Run with: node --test   (from lambda/summarizer-handler)
//
// source-media.js decides whether the original is read in place from a
// customer media bucket (SourceMediaBucketArns) and retries a rejected
// original with the Mimir proxy. Pure functions; nothing touches AWS.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  NOVA_S3_VIDEO_MAX_BYTES, sourceMediaBucketPatterns, globMatch, bucketAllowed, converseWithProxyFallback,
} = require('./source-media');

const quiet = ['log', 'warn'].map((k) => [k, console[k]]);
before(() => { for (const [k] of quiet) console[k] = () => {}; });
after(() => { for (const [k, f] of quiet) console[k] = f; });

describe('sourceMediaBucketPatterns', () => {
  it('is empty when unset, blank or []', () => {
    for (const v of [undefined, '', '  ', '[]']) assert.deepEqual(sourceMediaBucketPatterns({ SOURCE_MEDIA_BUCKETS: v }), []);
  });
  it('reads a JSON array of patterns', () => {
    assert.deepEqual(sourceMediaBucketPatterns({ SOURCE_MEDIA_BUCKETS: '["mimir-upload-*","media-archive"]' }), ['mimir-upload-*', 'media-archive']);
  });
  it('rejects anything but a JSON array of strings', () => {
    for (const v of ['mimir-upload-*', '{"a":1}', '[1]']) assert.throws(() => sourceMediaBucketPatterns({ SOURCE_MEDIA_BUCKETS: v }), v);
  });
});

describe('globMatch (IAM wildcards)', () => {
  it('matches * as any run of characters, also none', () => {
    assert.ok(globMatch('mimir-upload-*', 'mimir-upload-wrgb-7473-us-east-1'));
    assert.ok(globMatch('mimir-upload-*', 'mimir-upload-'));
    assert.ok(globMatch('*-us-east-1', 'mimir-upload-wrgb-7473-us-east-1'));
    assert.ok(globMatch('*', 'anything'));
    assert.ok(!globMatch('mimir-upload-*', 'other-mimir-upload-x'));
  });
  it('matches ? as exactly one character', () => {
    assert.ok(globMatch('media-?', 'media-a'));
    assert.ok(!globMatch('media-?', 'media-ab'));
    assert.ok(!globMatch('media-?', 'media-'));
  });
  it('treats dots and other characters literally, case-sensitive', () => {
    assert.ok(globMatch('my.bucket', 'my.bucket'));
    assert.ok(!globMatch('my.bucket', 'myxbucket'));
    assert.ok(!globMatch('Mimir-*', 'mimir-upload'));
    assert.ok(globMatch('exact-name', 'exact-name'));
    assert.ok(!globMatch('exact-name', 'exact-name-2'));
  });
});

describe('bucketAllowed', () => {
  it('allows every bucket when no patterns are set (behaviour before SourceMediaBucketArns)', () => {
    assert.ok(bucketAllowed('any-bucket', []));
  });
  it('allows only buckets that match a pattern', () => {
    const patterns = ['mimir-upload-*', 'archive-?'];
    assert.ok(bucketAllowed('mimir-upload-wrgb-7473-us-east-1', patterns));
    assert.ok(bucketAllowed('archive-1', patterns));
    assert.ok(!bucketAllowed('src-bucket', patterns));
  });
});

describe('NOVA_S3_VIDEO_MAX_BYTES', () => {
  it('is 1 GB', () => assert.equal(NOVA_S3_VIDEO_MAX_BYTES, 1e9));
});

describe('converseWithProxyFallback', () => {
  const direct = { bucket: 'mimir-upload-x', key: 'a.mov', source: 'direct-s3', format: 'mov' };
  const staged = { bucket: 'staging', key: 'summarizer/1/2.mp4', source: 'staged-from-proxy', format: 'mp4' };
  const inputFor = (l) => ({ uri: `s3://${l.bucket}/${l.key}`, format: l.format });
  const named = (name) => Object.assign(new Error(`${name} message`), { name });

  it('returns the first response when Bedrock accepts the original', async () => {
    const sent = [];
    const out = await converseWithProxyFallback({
      send: async (i) => { sent.push(i); return 'ok'; }, inputFor, location: direct,
      stageProxy: async () => { throw new Error('must not stage'); },
    });
    assert.equal(out.response, 'ok');
    assert.equal(out.location, direct);
    assert.deepEqual(sent, [{ uri: 's3://mimir-upload-x/a.mov', format: 'mov' }]);
  });

  for (const name of ['ValidationException', 'AccessDeniedException', 'ModelTimeoutException']) {
    it(`retries once with the staged proxy after ${name} on the original`, async () => {
      const sent = [];
      let staging = 0;
      const out = await converseWithProxyFallback({
        send: async (i) => { sent.push(i); if (sent.length === 1) throw named(name); return 'ok'; },
        inputFor, location: direct, stageProxy: async () => { staging++; return staged; },
      });
      assert.equal(staging, 1);
      assert.equal(out.location, staged);
      assert.deepEqual(sent.map((i) => i.uri), ['s3://mimir-upload-x/a.mov', 's3://staging/summarizer/1/2.mp4']);
    });
  }

  it('does not retry a second time when the proxy is rejected too', async () => {
    let calls = 0;
    await assert.rejects(converseWithProxyFallback({
      send: async () => { calls++; throw named('ValidationException'); },
      inputFor, location: direct, stageProxy: async () => staged,
    }), { name: 'ValidationException' });
    assert.equal(calls, 2);
  });

  for (const name of ['ThrottlingException', 'ServiceQuotaExceededException']) {
    it(`does not retry ${name}`, async () => {
      await assert.rejects(converseWithProxyFallback({
        send: async () => { throw named(name); }, inputFor, location: direct,
        stageProxy: async () => { throw new Error('must not stage'); },
      }), { name });
    });
  }

  it('does not retry when the video was already the staged proxy', async () => {
    let calls = 0;
    await assert.rejects(converseWithProxyFallback({
      send: async () => { calls++; throw named('ValidationException'); }, inputFor, location: staged,
      stageProxy: async () => { throw new Error('must not stage'); },
    }), { name: 'ValidationException' });
    assert.equal(calls, 1);
  });

  it("throws Bedrock's error when there is no proxy to stage", async () => {
    await assert.rejects(converseWithProxyFallback({
      send: async () => { throw named('ValidationException'); }, inputFor, location: direct,
      stageProxy: async () => { throw new Error('No video URL available'); },
    }), { name: 'ValidationException' });
  });
});

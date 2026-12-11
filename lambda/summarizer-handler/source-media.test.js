// Run with: node --test   (from lambda/summarizer-handler)
//
// source-media.js decides whether the Mimir proxy or the original is read in
// place from a customer media bucket (SourceMediaBucketArns) and retries a
// rejected in-place read with the staged Mimir proxy. Pure functions; nothing
// touches AWS.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  NOVA_S3_VIDEO_MAX_BYTES, sourceMediaBucketPatterns, globMatch, bucketAllowed, converseWithProxyFallback, checkInPlace,
  parseS3HttpUrl, checkProxyInPlace, resolveInPlace, stripUrlQueries,
} = require('./source-media');

const quiet = ['log', 'warn'].map((k) => [k, console[k]]);
before(() => { for (const [k] of quiet) console[k] = () => {}; });
after(() => { for (const [k, f] of quiet) console[k] = f; });

describe('sourceMediaBucketPatterns', () => {
  it('is empty when unset, blank or []', () => {
    for (const v of [undefined, '', '  ', '[]']) assert.deepEqual(sourceMediaBucketPatterns({ SOURCE_MEDIA_BUCKETS: v }), []);
  });
  it('reads a JSON array of patterns', () => {
    assert.deepEqual(sourceMediaBucketPatterns({ SOURCE_MEDIA_BUCKETS: '["example-upload-*","media-archive"]' }), ['example-upload-*', 'media-archive']);
  });
  it('rejects anything but a JSON array of strings', () => {
    for (const v of ['example-upload-*', '{"a":1}', '[1]']) assert.throws(() => sourceMediaBucketPatterns({ SOURCE_MEDIA_BUCKETS: v }), v);
  });
});

describe('globMatch (IAM wildcards)', () => {
  it('matches * as any run of characters, also none', () => {
    assert.ok(globMatch('example-upload-*', 'example-upload-stna-1234-us-east-1'));
    assert.ok(globMatch('example-upload-*', 'example-upload-'));
    assert.ok(globMatch('*-us-east-1', 'example-upload-stna-1234-us-east-1'));
    assert.ok(globMatch('*', 'anything'));
    assert.ok(!globMatch('example-upload-*', 'other-example-upload-x'));
  });
  it('matches ? as exactly one character', () => {
    assert.ok(globMatch('media-?', 'media-a'));
    assert.ok(!globMatch('media-?', 'media-ab'));
    assert.ok(!globMatch('media-?', 'media-'));
  });
  it('treats dots and other characters literally, case-sensitive', () => {
    assert.ok(globMatch('my.bucket', 'my.bucket'));
    assert.ok(!globMatch('my.bucket', 'myxbucket'));
    assert.ok(!globMatch('Example-*', 'example-upload'));
    assert.ok(globMatch('exact-name', 'exact-name'));
    assert.ok(!globMatch('exact-name', 'exact-name-2'));
  });
});

describe('bucketAllowed', () => {
  it('allows every bucket when no patterns are set (behaviour before SourceMediaBucketArns)', () => {
    assert.ok(bucketAllowed('any-bucket', []));
  });
  it('allows only buckets that match a pattern', () => {
    const patterns = ['example-upload-*', 'archive-?'];
    assert.ok(bucketAllowed('example-upload-stna-1234-us-east-1', patterns));
    assert.ok(bucketAllowed('archive-1', patterns));
    assert.ok(!bucketAllowed('src-bucket', patterns));
  });
});

describe('NOVA_S3_VIDEO_MAX_BYTES', () => {
  it('is 1 GB', () => assert.equal(NOVA_S3_VIDEO_MAX_BYTES, 1e9));
});

describe('converseWithProxyFallback', () => {
  const direct = { bucket: 'example-upload-x', key: 'a.mov', source: 'direct-s3', format: 'mov' };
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
    assert.deepEqual(sent, [{ uri: 's3://example-upload-x/a.mov', format: 'mov' }]);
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
      assert.deepEqual(sent.map((i) => i.uri), ['s3://example-upload-x/a.mov', 's3://staging/summarizer/1/2.mp4']);
    });
  }

  it('retries a rejected proxy-in-place read once with the staged proxy (never the original)', async () => {
    const proxy = { bucket: 'example-proxy-x', key: 'i/proxy_1.mp4', source: 'proxy-in-place', format: 'mp4' };
    const sent = [];
    let staging = 0;
    const out = await converseWithProxyFallback({
      send: async (i) => { sent.push(i); if (sent.length === 1) throw named('ValidationException'); return 'ok'; },
      inputFor, location: proxy, stageProxy: async () => { staging++; return staged; },
    });
    assert.equal(staging, 1);
    assert.equal(out.location, staged);
    assert.deepEqual(sent.map((i) => i.uri), ['s3://example-proxy-x/i/proxy_1.mp4', 's3://staging/summarizer/1/2.mp4']);
    let calls = 0;
    await assert.rejects(converseWithProxyFallback({
      send: async () => { calls++; throw named('ValidationException'); }, inputFor, location: proxy, stageProxy: async () => staged,
    }), { name: 'ValidationException' });
    assert.equal(calls, 2, 'a rejected staged proxy is not retried again');
  });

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

describe('checkInPlace (Embed and Rough Cut)', () => {
  const run = async (over = {}, headResult = { ContentLength: 1e8 }) => {
    const heads = [];
    const out = await checkInPlace({
      bucket: 'example-upload-a', key: 'x/clip.mov', consumer: 'nova-embeddings', patterns: ['example-upload-*'],
      head: async (b, k) => { heads.push([b, k]); if (headResult instanceof Error) throw headResult; return headResult; },
      ...over,
    });
    return { out, heads };
  };

  it('blank pattern list: never in place and no HeadObject', async () => {
    const { out, heads } = await run({ patterns: [] });
    assert.equal(out.inPlace, false);
    assert.deepEqual(heads, []);
  });

  it('in place for a listed bucket, a supported format and within 2 GB (2e9 bytes inclusive)', async () => {
    assert.deepEqual((await run({}, { ContentLength: 2e9 })).out, { inPlace: true, format: 'mov', bytes: 2e9 });
    assert.equal((await run({}, { ContentLength: 2e9 + 1 })).out.inPlace, false);
    assert.equal((await run({}, {})).out.inPlace, false, 'no ContentLength');
  });

  it('format check per consumer, before the HeadObject', async () => {
    const mov = await run({ consumer: 'transcribe' });
    assert.equal(mov.out.inPlace, false);
    assert.deepEqual(mov.heads, []);
    assert.equal((await run({ consumer: 'transcribe', key: 'x/clip.M4A' })).out.inPlace, true);
    assert.equal((await run({ key: 'x/clip.mxf' })).out.inPlace, false);
    assert.equal((await run({ key: 'x/noext' })).out.inPlace, false);
  });

  it('unlisted bucket or missing fields: no HeadObject; a failed HeadObject is not in place', async () => {
    for (const over of [{ bucket: 'other' }, { bucket: '' }, { key: undefined }]) {
      const { out, heads } = await run(over);
      assert.equal(out.inPlace, false);
      assert.deepEqual(heads, []);
    }
    assert.match((await run({}, Object.assign(new Error('x'), { name: 'Forbidden' }))).out.reason, /Forbidden/);
  });

  it('refuses an unknown consumer', async () => {
    await assert.rejects(run({ consumer: 'nova-converse' }), /Unknown in-place consumer/);
  });
});

describe('parseS3HttpUrl', () => {
  const Q = '?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIDEXAMPLE%2F20261210%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=abc';
  it('virtual-hosted with a region (dot and dash forms) and legacy global', () => {
    const want = { bucket: 'example-proxy-stnb-5678-us-east-1', key: 'item-1/proxy_1.mp4' };
    assert.deepEqual(parseS3HttpUrl(`https://example-proxy-stnb-5678-us-east-1.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4${Q}`), want);
    assert.deepEqual(parseS3HttpUrl(`https://example-proxy-stnb-5678-us-east-1.s3-us-east-1.amazonaws.com/item-1/proxy_1.mp4${Q}`), want);
    assert.deepEqual(parseS3HttpUrl(`https://example-proxy-stnb-5678-us-east-1.s3.amazonaws.com/item-1/proxy_1.mp4${Q}`), want);
    assert.deepEqual(parseS3HttpUrl('https://my.dotted.bucket.s3.eu-west-2.amazonaws.com/a.mp4'), { bucket: 'my.dotted.bucket', key: 'a.mp4' });
    assert.deepEqual(parseS3HttpUrl('https://b-1.s3.us-gov-west-1.amazonaws.com/a.mp4'), { bucket: 'b-1', key: 'a.mp4' });
    assert.deepEqual(parseS3HttpUrl('https://B-1.S3.US-EAST-1.AMAZONAWS.COM/A.mp4'), { bucket: 'b-1', key: 'A.mp4' }, 'host is case-insensitive, key is not');
  });
  it('path-style with a region (dot and dash forms) and global', () => {
    const want = { bucket: 'example-proxy-x', key: 'item-1/proxy_1.mp4' };
    assert.deepEqual(parseS3HttpUrl(`https://s3.us-east-1.amazonaws.com/example-proxy-x/item-1/proxy_1.mp4${Q}`), want);
    assert.deepEqual(parseS3HttpUrl(`https://s3-us-west-2.amazonaws.com/example-proxy-x/item-1/proxy_1.mp4${Q}`), want);
    assert.deepEqual(parseS3HttpUrl(`https://s3.amazonaws.com/example-proxy-x/item-1/proxy_1.mp4${Q}`), want);
  });
  it('URL-decodes the key (spaces, brackets, plus, unicode) and drops the query and fragment', () => {
    assert.deepEqual(parseS3HttpUrl(`https://b-1.s3.us-east-1.amazonaws.com/News%20Clips/%5B2026%5D%20Storm%20(1).mp4${Q}`),
      { bucket: 'b-1', key: 'News Clips/[2026] Storm (1).mp4' });
    assert.deepEqual(parseS3HttpUrl('https://b-1.s3.us-east-1.amazonaws.com/a+b%2Bc.mp4'), { bucket: 'b-1', key: 'a+b+c.mp4' });
    assert.deepEqual(parseS3HttpUrl('https://s3.us-east-1.amazonaws.com/b-1/caf%C3%A9/x.mp4#t=1'), { bucket: 'b-1', key: 'café/x.mp4' });
    assert.deepEqual(parseS3HttpUrl('https://b-1.s3.us-east-1.amazonaws.com/a/../b.mp4'), { bucket: 'b-1', key: 'a/../b.mp4' }, 'no path normalising');
    for (const u of [`https://b-1.s3.us-east-1.amazonaws.com/a.mp4${Q}`]) assert.ok(!JSON.stringify(parseS3HttpUrl(u)).includes('X-Amz-'));
  });
  it('rejects non-S3 hosts and S3 endpoints that are not object URLs', () => {
    for (const u of [
      'https://d111111abcdef8.cloudfront.net/item-1/proxy_1.mp4?Signature=x',
      'https://us.mjoll.no/api/v1/items/1/proxy.mp4',
      'https://media.example.com/p.mp4',
      'https://b-1.s3.us-east-1.amazonaws.com.evil.example/a.mp4',
      'https://evil.example/?x=.s3.amazonaws.com/b/a.mp4',
      'https://b-1.s3-website-us-east-1.amazonaws.com/a.mp4',
      'https://ap-123456789012.s3-accesspoint.us-east-1.amazonaws.com/a.mp4',
      'https://b-1.s3.dualstack.us-east-1.amazonaws.com/a.mp4',
      'https://b-1.s3.us-east-1.amazonaws.com:8443/a.mp4',
      'https://user@b-1.s3.us-east-1.amazonaws.com/a.mp4',
      'https://b-1.s3.us-east-1.amazonaws.com/',
      'https://b-1.s3.us-east-1.amazonaws.com',
      'https://s3.us-east-1.amazonaws.com/b-1',
      'https://s3.us-east-1.amazonaws.com/b-1/',
      'https://s3.us-east-1.amazonaws.com/Bad_Bucket/a.mp4',
      'https://b-1.s3.us-east-1.amazonaws.com/bad%E0%A4%A.mp4',
      's3://b-1/a.mp4',
      'ftp://b-1.s3.amazonaws.com/a.mp4',
      '', null, undefined, 42,
    ]) assert.equal(parseS3HttpUrl(u), null, String(u));
  });
});

describe('stripUrlQueries (log replacer)', () => {
  it('drops every URL query string, also nested and inside text, and keeps the rest', () => {
    const event = {
      itemDetails: {
        proxyUrl: 'https://b-1.s3.us-east-1.amazonaws.com/i/proxy_1.mp4?X-Amz-Signature=abc&X-Amz-Credential=k',
        mimirDetails: { highRes: 'https://u.s3.amazonaws.com/o.mov?X-Amz-Security-Token=t', title: 'Storm? Yes' },
        note: 'see https://x.example/a?X-Amz-Signature=s for details',
      },
    };
    const line = JSON.stringify(event, stripUrlQueries, 2);
    assert.ok(!line.includes('X-Amz-'), line);
    assert.match(line, /proxy_1\.mp4\?<query omitted>/);
    assert.match(line, /Storm\? Yes/);
  });
});

describe('resolveInPlace (proxy first, then the original)', () => {
  const PROXY = 'https://example-proxy-stnb-5678-us-east-1.s3.us-east-1.amazonaws.com/item-1/proxy_1.mp4?X-Amz-Signature=abc';
  const PROXY_OBJ = ['example-proxy-stnb-5678-us-east-1', 'item-1/proxy_1.mp4'];
  const run = async (over = {}, headFor = () => ({ ContentLength: 1e8 })) => {
    const heads = [];
    const out = await resolveInPlace({
      proxyUrl: PROXY, bucket: 'example-upload-a', key: 'x/clip.mov', consumer: 'nova-embeddings',
      patterns: ['example-upload-*', 'example-proxy-*'],
      head: async (b, k) => { heads.push([b, k]); const r = headFor(b); if (r instanceof Error) throw r; return r; },
      ...over,
    });
    return { out, heads };
  };
  const deny = (bucket) => (b) => (b === bucket ? Object.assign(new Error('x'), { name: 'Forbidden' }) : { ContentLength: 1e8 });

  it('1. the proxy in place when it passes the checks; the original is not touched', async () => {
    const { out, heads } = await run();
    assert.deepEqual(out, { inPlace: true, format: 'mp4', bytes: 1e8, bucket: PROXY_OBJ[0], key: PROXY_OBJ[1], source: 'proxy-in-place' });
    assert.deepEqual(heads, [PROXY_OBJ]);
  });

  it('2. the original when there is no usable proxy', async () => {
    const original = { inPlace: true, format: 'mov', bytes: 1e8, bucket: 'example-upload-a', key: 'x/clip.mov', source: 'direct-s3' };
    for (const proxyUrl of [undefined, '', 'https://d1.cloudfront.net/p.mp4?Signature=x']) {
      const { out, heads } = await run({ proxyUrl });
      assert.deepEqual(out, original);
      assert.deepEqual(heads, [['example-upload-a', 'x/clip.mov']]);
    }
    const unlisted = await run({ patterns: ['example-upload-*'] });
    assert.deepEqual(unlisted.out, original);
    assert.deepEqual(unlisted.heads, [['example-upload-a', 'x/clip.mov']]);
    const denied = await run({}, deny(PROXY_OBJ[0]));
    assert.deepEqual(denied.out, original);
    assert.deepEqual(denied.heads, [PROXY_OBJ, ['example-upload-a', 'x/clip.mov']]);
    const big = await run({}, (b) => ({ ContentLength: b === PROXY_OBJ[0] ? 2e9 + 1 : 1e8 }));
    assert.equal(big.out.source, 'direct-s3');
  });

  it('3. not in place (the caller stages the proxy) when neither passes; the reason has no URL', async () => {
    const { out } = await run({ bucket: 'other' }, deny(PROXY_OBJ[0]));
    assert.deepEqual(out, { inPlace: false, reason: 'proxy: HeadObject failed (Forbidden); original: s3://other matches no SourceMediaBucketArns pattern' });
    const none = await run({ proxyUrl: 'https://media.example.com/p.mp4?X-Amz-Signature=s', bucket: '', key: '' });
    assert.deepEqual(none.out, { inPlace: false, reason: 'proxy: the proxy URL is not an S3 URL; original: no ingest source object' });
    assert.deepEqual(none.heads, []);
  });

  it('blank pattern list: nothing in place and no HeadObject, even for an S3 proxy URL', async () => {
    const { out, heads } = await run({ patterns: [] });
    assert.deepEqual(out, { inPlace: false, reason: 'SourceMediaBucketArns is blank' });
    assert.deepEqual(heads, []);
  });

  it('applies the consumer limits to the proxy too', async () => {
    const { out, heads } = await run({ consumer: 'transcribe', key: 'x/clip.mp4', proxyUrl: PROXY.replace('proxy_1.mp4', 'proxy_1.mxf') });
    assert.equal(out.source, 'direct-s3');
    assert.deepEqual(heads, [['example-upload-a', 'x/clip.mp4']], 'the .mxf proxy gets no HeadObject');
  });

  it('refuses an unknown consumer', async () => {
    await assert.rejects(run({ consumer: 'nova-converse' }), /Unknown in-place consumer/);
  });
});

describe('checkProxyInPlace (Summarize, Chapterize: consumer nova-video)', () => {
  const PROXY = 'https://example-proxy-x.s3.us-east-1.amazonaws.com/i/proxy_1.mp4?X-Amz-Signature=abc';
  const head = (r) => async () => r;
  it('in place within 1 GB; over 1 GB or blank is not, blank with no HeadObject', async () => {
    assert.deepEqual(await checkProxyInPlace({ proxyUrl: PROXY, consumer: 'nova-video', patterns: ['example-proxy-*'], head: head({ ContentLength: 1e9 }) }),
      { inPlace: true, format: 'mp4', bytes: 1e9, bucket: 'example-proxy-x', key: 'i/proxy_1.mp4', source: 'proxy-in-place' });
    assert.equal((await checkProxyInPlace({ proxyUrl: PROXY, consumer: 'nova-video', patterns: ['example-proxy-*'], head: head({ ContentLength: 1e9 + 1 }) })).inPlace, false);
    let called = false;
    const blank = await checkProxyInPlace({ proxyUrl: PROXY, consumer: 'nova-video', patterns: [], head: async () => { called = true; } });
    assert.equal(blank.inPlace, false);
    assert.equal(called, false);
  });
});

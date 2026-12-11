// Run with: npx cdk synth --quiet && node --test test/staged-media-retention.test.js
//
// StagedMediaRetentionDays (default 3) expires staged media copies: every
// object in the reframed-videos bucket (current and noncurrent versions; Mimir
// keeps the uploaded copy) and the staged video copies under
// STAGED_MEDIA_PREFIXES in the staging bucket. transcripts/, embeddings/,
// stability/ and the rest of the staging bucket keep the 7-day rule. Bad
// values are refused before anything is built (in-process, no cdk.out).
// Set CDK_OUT and EXPECT_STAGED_MEDIA_RETENTION_DAYS to check another synth.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const cdk = require('aws-cdk-lib');
const { InfrastructureStack, STAGED_MEDIA_PREFIXES } = require('../lib/infrastructure-stack');

const root = path.join(__dirname, '..');

describe('StagedMediaRetentionDays validation', () => {
  for (const bad of ['0', '-1', '1.5', 'three']) {
    it(`rejects ${JSON.stringify(bad)}`, () => {
      const app = new cdk.App({ context: { stagedMediaRetentionDays: bad } });
      assert.throws(
        () => new InfrastructureStack(app, 'StagedMediaTestStack', {
          productName: 'Mimir Saga AI', acronym: 'MSAI',
          env: { account: '123456789012', region: 'us-east-1' },
        }),
        /StagedMediaRetentionDays .* must be a whole number of days, 1 or more/);
    });
  }

  it('covers the staged copies only, never the derived data Rough Cut reuses', () => {
    assert.deepEqual(STAGED_MEDIA_PREFIXES, ['videos/', 'summarizer/', 'chapterize/', 'vertical-reframe/', 'reframe-custom/', 'live-flat/']);
    for (const kept of ['transcripts/', 'embeddings/', 'stability/']) {
      assert.ok(!STAGED_MEDIA_PREFIXES.some((p) => kept.startsWith(p) || p.startsWith(kept)), kept);
    }
  });
});

describe('synthesized CoreStack lifecycle rules', () => {
  const template = path.join(process.env.CDK_OUT || path.join(root, 'cdk.out'), 'MSAI-CoreStack.template.json');
  const days = Number(process.env.EXPECT_STAGED_MEDIA_RETENTION_DAYS || 3);
  const skip = fs.existsSync(template) ? false : `${template} not found: run \`npx cdk synth --quiet\` first`;
  const bucket = (t, part) => {
    const b = Object.values(t.Resources).find((r) => r.Type === 'AWS::S3::Bucket'
      && JSON.stringify(r.Properties.BucketName || '').includes(part));
    assert.ok(b, `${part} bucket not found`);
    return b.Properties;
  };
  const load = () => JSON.parse(fs.readFileSync(template, 'utf-8'));

  it(`reframed-videos: every object and noncurrent version expires after ${days} days`, { skip }, () => {
    const b = bucket(load(), '-reframed-videos-');
    assert.equal(b.VersioningConfiguration.Status, 'Enabled');
    assert.deepEqual(b.LifecycleConfiguration.Rules, [{
      Id: 'expire-staged-reframe-outputs',
      ExpirationInDays: days,
      NoncurrentVersionExpiration: { NoncurrentDays: days },
      Status: 'Enabled',
    }]);
  });

  it(`staging: the 7-day rule stays, staged video copies expire after ${days} days`, { skip }, () => {
    const rules = bucket(load(), '-video-embedding-staging-').LifecycleConfiguration.Rules;
    const all = rules.filter((r) => !r.Prefix);
    assert.equal(all.length, 1);
    assert.equal(all[0].ExpirationInDays, 7);
    const byPrefix = Object.fromEntries(rules.filter((r) => r.Prefix).map((r) => [r.Prefix, r.ExpirationInDays]));
    assert.deepEqual(byPrefix, Object.fromEntries(STAGED_MEDIA_PREFIXES.map((p) => [p, days])));
  });
});

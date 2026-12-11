// Run with: npx cdk synth --quiet && node --test test/source-media-buckets.test.js
//
// SourceMediaBucketArns lets Summarize, Chapterize, Embed, Rough Cut and the
// Reframe actions read the video in place from customer media buckets. The
// stack must reject a value that is not a list of bucket ARNs, grant the eight
// reading Lambda roles (Summarize, Chapterize, video-to-s3, transcribe,
// embedding trigger, live flatten, vertical-reframe, reframe-custom-cmaf) and
// the MediaConvert service role s3:GetObject on <arn>/* only (nothing when
// blank), give them fixed names, output their ARNs, and hand the bucket name
// patterns to the Lambdas in SOURCE_MEDIA_BUCKETS. The bad-value cases construct InfrastructureStack
// in-process (ts-node), so they need no cdk.out, no AWS credentials and no
// ffmpeg layer: validation runs first.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'commonjs' } });
const cdk = require('aws-cdk-lib');
const { resolveSourceMediaBucketArns, sourceMediaBucketPatterns } = require('../lib/source-media-buckets');
const { InfrastructureStack } = require('../lib/infrastructure-stack');

const root = path.join(__dirname, '..');

describe('resolveSourceMediaBucketArns', () => {
  it('is empty when unset or blank', () => {
    for (const raw of [undefined, null, '', ' , ']) assert.deepEqual(resolveSourceMediaBucketArns(raw), []);
  });

  it('accepts comma-separated bucket ARNs with IAM wildcards, trimmed and de-duplicated', () => {
    assert.deepEqual(
      resolveSourceMediaBucketArns(' arn:aws:s3:::example-upload-* , arn:aws:s3:::media.archive-?,arn:aws:s3:::example-upload-*'),
      ['arn:aws:s3:::example-upload-*', 'arn:aws:s3:::media.archive-?']);
    assert.deepEqual(resolveSourceMediaBucketArns('arn:aws-us-gov:s3:::media'), ['arn:aws-us-gov:s3:::media']);
  });

  it('rejects object ARNs, bucket names, upper case and other services', () => {
    for (const bad of ['example-upload-*', 'arn:aws:s3:::example-upload-*/*', 'arn:aws:s3:::Media',
      'arn:aws:s3:us-east-1:123456789012:accesspoint/x', 'arn:aws:kms:us-east-1:123456789012:key/abc']) {
      assert.throws(() => resolveSourceMediaBucketArns(bad), /SourceMediaBucketArns entry/, bad);
    }
  });

  it('gives the Lambdas the bucket name patterns', () => {
    assert.deepEqual(sourceMediaBucketPatterns(['arn:aws:s3:::example-upload-*', 'arn:aws-us-gov:s3:::media']), ['example-upload-*', 'media']);
  });
});

describe('InfrastructureStack synth', () => {
  it('rejects an object ARN in SourceMediaBucketArns', () => {
    const app = new cdk.App({ context: { sourceMediaBucketArns: 'arn:aws:s3:::example-upload-*/*' } });
    assert.throws(
      () => new InfrastructureStack(app, 'SourceMediaTestStack', {
        productName: 'Mimir Saga AI', acronym: 'MSAI',
        env: { account: '123456789012', region: 'us-east-1' },
      }),
      /SourceMediaBucketArns entry .* is not an S3 bucket ARN/);
  });
});

describe('source-media.js copies', () => {
  it('every Lambda that reads originals has the same source-media.js', () => {
    const read = (d) => fs.readFileSync(path.join(root, 'lambda', d, 'source-media.js'), 'utf-8');
    for (const d of ['chapterize-handler', 'video-to-s3-handler', 'transcribe-handler', 'embedding-trigger-handler',
      'live-flatten-handler', 'vertical-reframe-handler', 'reframe-custom-cmaf-handler']) {
      assert.equal(read(d), read('summarizer-handler'), d);
    }
  });
});

// Needs `npx cdk synth --quiet` first (skipped otherwise). Set CDK_OUT to use
// another cloud assembly, e.g. one synthesized with
// -c sourceMediaBucketArns=arn:aws:s3:::example-upload-*,arn:aws:s3:::media-archive
// and EXPECT_SOURCE_MEDIA_BUCKET_ARNS set to the same value.
describe('synthesized CoreStack', () => {
  const template = path.join(process.env.CDK_OUT || path.join(root, 'cdk.out'), 'MSAI-CoreStack.template.json');
  const expected = resolveSourceMediaBucketArns(process.env.EXPECT_SOURCE_MEDIA_BUCKET_ARNS);
  const skip = fs.existsSync(template) ? false : `${template} not found: run \`npx cdk synth --quiet\` first`;
  const load = () => JSON.parse(fs.readFileSync(template, 'utf-8'));
  const fnNamed = (t, name) => {
    const fn = Object.values(t.Resources).find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.FunctionName === name);
    assert.ok(fn, `${name} not found`);
    return fn;
  };
  const roleIdOf = (fn) => fn.Properties.Role['Fn::GetAtt'][0];
  const statementsOf = (t, roleId) => Object.values(t.Resources)
    .filter((r) => r.Type === 'AWS::IAM::Policy' && r.Properties.Roles.some((ref) => ref.Ref === roleId))
    .flatMap((r) => r.Properties.PolicyDocument.Statement);
  const READERS = {
    'msai-summarizer-handler-infra': 'SummarizerHandlerRoleArn',
    'msai-chapterize-handler': 'ChapterizeHandlerRoleArn',
    'msai-video-to-s3-handler': 'VideoToS3HandlerRoleArn',
    'msai-transcribe-handler': 'TranscribeHandlerRoleArn',
    'msai-embedding-trigger-handler': 'EmbeddingTriggerHandlerRoleArn',
    // Reads the MPEG-TS segments of a segmented live recording (GetObject only).
    'msai-live-flatten-handler': 'LiveFlattenHandlerRoleArn',
    'msai-vertical-reframe-handler': 'VerticalReframeHandlerRoleArn',
    'msai-reframe-custom-cmaf-handler': 'ReframeCustomCmafHandlerRoleArn',
  };
  const mediaConvertRole = (t) => {
    const trustsMediaConvert = (doc) => (doc?.Statement || []).some((s) => [].concat(s.Principal?.Service || []).some((svc) => svc === 'mediaconvert.amazonaws.com'));
    const ids = Object.keys(t.Resources).filter((id) => t.Resources[id].Type === 'AWS::IAM::Role'
      && trustsMediaConvert(t.Resources[id].Properties.AssumeRolePolicyDocument));
    assert.equal(ids.length, 1, 'one MediaConvert role');
    return ids[0];
  };

  for (const [name, output] of Object.entries(READERS)) {
    it(`${name}: fixed role name, role ARN output, SOURCE_MEDIA_BUCKETS`, { skip }, () => {
      const t = load();
      const fn = fnNamed(t, name);
      const roleId = roleIdOf(fn);
      assert.equal(t.Resources[roleId].Properties.RoleName, name);
      assert.deepEqual(t.Outputs[output].Value, { 'Fn::GetAtt': [roleId, 'Arn'] });
      assert.deepEqual(JSON.parse(fn.Properties.Environment.Variables.SOURCE_MEDIA_BUCKETS), sourceMediaBucketPatterns(expected));
    });

    it(`${name}: s3:GetObject on <arn>/* of each entry only${expected.length ? '' : ' (none when blank)'}`, { skip }, () => {
      const t = load();
      const grants = statementsOf(t, roleIdOf(fnNamed(t, name))).filter((s) => s.Action === 's3:GetObject');
      if (!expected.length) {
        assert.deepEqual(grants, []);
        return;
      }
      assert.equal(grants.length, 1);
      assert.equal(grants[0].Effect, 'Allow');
      assert.deepEqual([grants[0].Resource].flat(), expected.map((a) => `${a}/*`));
    });
  }

  it('MediaConvert role: fixed name, role ARN output, s3:GetObject on <arn>/* only in S3Access', { skip }, () => {
    const t = load();
    const id = mediaConvertRole(t);
    const role = t.Resources[id].Properties;
    assert.equal(role.RoleName, 'msai-media-convert-role');
    assert.deepEqual(t.Outputs.MediaConvertRoleArn.Value, { 'Fn::GetAtt': [id, 'Arn'] });
    const statements = role.Policies.flatMap((p) => p.PolicyDocument.Statement.map((st) => ({ ...st, policy: p.PolicyName })));
    const grants = statements.filter((st) => st.Action === 's3:GetObject');
    if (!expected.length) {
      assert.deepEqual(grants, []);
      return;
    }
    assert.equal(grants.length, 1);
    assert.equal(grants[0].policy, 'S3Access');
    assert.equal(grants[0].Effect, 'Allow');
    assert.deepEqual([grants[0].Resource].flat(), expected.map((a) => `${a}/*`));
    assert.ok(!statements.some((st) => st !== grants[0] && expected.some((a) => JSON.stringify(st).includes(a))), 'no write or list on the media buckets');
    // No other policy of the MediaConvert role gets the grant.
    for (const r of Object.values(t.Resources).filter((x) => x.Type === 'AWS::IAM::Policy' && x.Properties.Roles.some((ref) => ref.Ref === id))) {
      for (const arn of expected) assert.ok(!JSON.stringify(r.Properties.PolicyDocument).includes(arn), arn);
    }
  });

  it('leaves the other roles without the media bucket grant', { skip }, () => {
    const t = load();
    const readers = new Set(Object.keys(READERS).map((n) => roleIdOf(fnNamed(t, n))));
    readers.add(mediaConvertRole(t));
    for (const r of Object.values(t.Resources).filter((x) => x.Type === 'AWS::IAM::Policy')) {
      if (r.Properties.Roles.some((ref) => readers.has(ref.Ref))) continue;
      for (const arn of expected) assert.ok(!JSON.stringify(r.Properties.PolicyDocument).includes(`${arn}/*`), arn);
    }
    // Inline role policies too (the MediaConvert role carries its grant inline).
    for (const [id, r] of Object.entries(t.Resources).filter(([, x]) => x.Type === 'AWS::IAM::Role')) {
      if (readers.has(id)) continue;
      for (const arn of expected) assert.ok(!JSON.stringify(r.Properties.Policies || []).includes(`${arn}/*`), `${id} ${arn}`);
    }
  });
});

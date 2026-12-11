// Run with: npx cdk synth --quiet && node --test test/mimir-field-ids.test.js
//
// Mimir metadata field IDs are unique per Mimir tenant, so clip classification
// and the Reframe social-post tag take them from the deployment:
// mimirContentTypeFieldId and mimirClipTypeFieldId (default blank, which turns
// the steps off), mimirRawContentTypeValue (default raw) and
// mimirSocialPostContentTypeValue (default 02_social_post). The Terraform
// module and the pipeline template carry the same settings (their own tests).
// Set CDK_OUT and EXPECT_MIMIR_FIELDS (JSON of the four env values) to check
// another synth.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const template = path.join(process.env.CDK_OUT || path.join(root, 'cdk.out'), 'MSAI-CoreStack.template.json');
const skip = fs.existsSync(template) ? false : `${template} not found: run \`npx cdk synth --quiet\` first`;
const expected = {
  MIMIR_CONTENT_TYPE_FIELD_ID: '',
  MIMIR_CLIP_TYPE_FIELD_ID: '',
  MIMIR_RAW_CONTENT_TYPE_VALUE: 'raw',
  MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE: '02_social_post',
  ...JSON.parse(process.env.EXPECT_MIMIR_FIELDS || '{}'),
};

const env = (name) => {
  const fn = Object.values(JSON.parse(fs.readFileSync(template, 'utf-8')).Resources)
    .find((r) => r.Type === 'AWS::Lambda::Function' && r.Properties.FunctionName === name);
  assert.ok(fn, `${name} not found`);
  return fn.Properties.Environment.Variables;
};

describe('synthesized CoreStack Mimir field settings', () => {
  it('classify-clip-handler gets both field IDs and the raw value', { skip }, () => {
    const v = env('msai-classify-clip-handler');
    for (const k of ['MIMIR_CONTENT_TYPE_FIELD_ID', 'MIMIR_CLIP_TYPE_FIELD_ID', 'MIMIR_RAW_CONTENT_TYPE_VALUE']) {
      assert.equal(v[k], expected[k], k);
    }
  });

  it('vertical-reframe-handler gets the content type field ID and the social-post value', { skip }, () => {
    const v = env('msai-vertical-reframe-handler');
    for (const k of ['MIMIR_CONTENT_TYPE_FIELD_ID', 'MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE']) {
      assert.equal(v[k], expected[k], k);
    }
  });

  it('no handler hard-codes a field ID', () => {
    for (const dir of ['classify-clip-handler', 'vertical-reframe-handler']) {
      const src = fs.readFileSync(path.join(root, 'lambda', dir, 'index.js'), 'utf-8');
      assert.doesNotMatch(src, /'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'/, dir);
    }
  });
});

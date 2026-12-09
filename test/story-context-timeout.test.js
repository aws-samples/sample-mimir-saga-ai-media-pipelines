// story-context-handler enriches every asset on a story (one Mimir GET and one
// S3 Vectors lookup each). A story with many rough cuts carries 160+ assets, and
// at 30 s the function timed out (GatherStoryContext, Sandbox.Timedout). Run
// after `npx cdk synth`; reads cdk.out (set CDK_OUT for another assembly).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const CDK_OUT = process.env.CDK_OUT || path.join(__dirname, '..', 'cdk.out');

describe('story-context-handler timeout', () => {
  it('has 120 s, well above the time a 160-asset story needed at 30 s', () => {
    const t = JSON.parse(fs.readFileSync(path.join(CDK_OUT, 'MSAI-CoreStack.template.json'), 'utf8'));
    const fns = Object.values(t.Resources).filter((r) => r.Type === 'AWS::Lambda::Function'
      && JSON.stringify(r.Properties.FunctionName || '').includes('story-context-handler'));
    assert.equal(fns.length, 1);
    assert.equal(fns[0].Properties.Timeout, 120);
  });
});

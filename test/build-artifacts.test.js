// Run with: node --test test/build-artifacts.test.js (after `npx cdk synth --quiet`)
//
// scripts/build-artifacts.sh carries its own list of Lambda keys and source
// directories. Every zip-packaged app Lambda in the synthesized templates must
// be on it, under the contract key (FunctionName without "msai-"), with the
// same source directory.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const script = fs.readFileSync(path.join(root, 'scripts', 'build-artifacts.sh'), 'utf-8');
const block = script.match(/^LAMBDAS="\n([\s\S]*?)^"/m)[1];
const listed = Object.fromEntries(block.trim().split('\n').map((l) => {
  const [key, dir] = l.trim().split(/\s+/);
  return [key, dir];
}));

const cdkOut = process.env.CDK_OUT || path.join(root, 'cdk.out');
const skip = fs.existsSync(path.join(cdkOut, 'manifest.json')) ? false : `${cdkOut} not found: run \`npx cdk synth --quiet\` first`;

describe('build-artifacts.sh Lambda list', () => {
  it('lists existing lambda/ directories', () => {
    for (const [key, dir] of Object.entries(listed)) {
      assert.ok(fs.existsSync(path.join(root, 'lambda', dir)), `${key}: lambda/${dir} missing`);
    }
  });

  it('matches the zip-packaged app Lambdas in cdk.out', { skip }, () => {
    const found = {};
    for (const f of fs.readdirSync(cdkOut).filter((n) => n.endsWith('.template.json'))) {
      const resources = JSON.parse(fs.readFileSync(path.join(cdkOut, f), 'utf-8')).Resources;
      for (const r of Object.values(resources)) {
        if (r.Type !== 'AWS::Lambda::Function' || r.Properties.PackageType === 'Image') continue;
        const name = r.Properties.FunctionName;
        const assetPath = r.Metadata && r.Metadata['aws:asset:path'];
        if (typeof name !== 'string' || !name.startsWith('msai-') || !assetPath) continue;
        // The asset is a copy of the source directory; find it by its files.
        const assetDir = path.join(cdkOut, assetPath);
        const files = fs.readdirSync(assetDir).filter((n) => n !== 'node_modules' && n !== '__pycache__').sort().join(',');
        const dir = fs.readdirSync(path.join(root, 'lambda')).find((d) => {
          const full = path.join(root, 'lambda', d);
          return fs.statSync(full).isDirectory()
            && fs.readdirSync(full).filter((n) => n !== 'node_modules' && n !== '__pycache__').sort().join(',') === files
            && fs.readFileSync(path.join(full, fs.existsSync(path.join(full, 'index.js')) ? 'index.js' : 'index.py'), 'utf-8')
              === fs.readFileSync(path.join(assetDir, fs.existsSync(path.join(assetDir, 'index.js')) ? 'index.js' : 'index.py'), 'utf-8');
        });
        found[name.slice('msai-'.length)] = dir;
      }
    }
    assert.deepEqual(listed, found);
  });
});

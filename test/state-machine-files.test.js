// Run with: node --test test/state-machine-files.test.js
//
// state-machines/*.asl.json are shared by the CDK stacks and the Terraform
// module. substitutions.json must list exactly the placeholders each file uses,
// and the files must render with Terraform templatefile unescaped.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'state-machines');
const substitutions = JSON.parse(fs.readFileSync(path.join(dir, 'substitutions.json'), 'utf-8'));
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.asl.json'));
const kinds = new Set(['lambda', 'table', 'bucket', 'secret', 'ssm', 'sfn', 'agent', 'literal']);

describe('state-machines/', () => {
  it('has a substitutions entry for every file and a file for every entry', () => {
    assert.deepEqual(files.map((f) => f.replace(/\.asl\.json$/, '')).sort(), Object.keys(substitutions).sort());
  });

  for (const file of files) {
    const key = file.replace(/\.asl\.json$/, '');
    it(`${file} parses and its placeholders match substitutions.json`, () => {
      const text = fs.readFileSync(path.join(dir, file), 'utf-8');
      const def = JSON.parse(text);
      assert.ok(def.StartAt && def.States, 'not a state machine definition');
      const used = [...new Set([...text.matchAll(/\$\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]))].sort();
      assert.deepEqual(used, Object.keys(substitutions[key] || {}).sort());
      assert.equal(text.split('${').length - 1, [...text.matchAll(/\$\{[A-Za-z0-9_]+\}/g)].length,
        'a ${ that is not a placeholder would break templatefile');
      assert.ok(!text.includes('%{'), '%{ is a templatefile directive');
      for (const [name, ref] of Object.entries(substitutions[key])) {
        assert.ok(kinds.has(ref.kind), `${name}: unknown kind ${ref.kind}`);
        assert.ok(ref.key, `${name}: no key`);
        if (ref.type !== undefined) {
          assert.equal(ref.type, 'number', `${name}: unknown type ${ref.type}`);
          // Written as "${Name}" so the file is JSON; the loaders drop the quotes.
          assert.equal(text.split(`\${${name}}`).length, text.split(`"\${${name}}"`).length,
            `${name} is a number placeholder: write it only as "\${${name}}"`);
        }
      }
    });
  }
});

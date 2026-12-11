// Run with: node --test test/log-scrub.test.js   (from the repo root)
//
// The Lambdas copy the stripUrlQueries log replacer (each Lambda is its own
// asset). Every copy must be the same function, so a fix to one reaches all.
const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const DEF = /function stripUrlQueries\(_key, value\) \{\n[^\n]*\n\}/g;

it('every lambda/*/ copy of stripUrlQueries is identical', () => {
  const copies = [];
  for (const dir of fs.readdirSync(path.join(root, 'lambda'))) {
    const d = path.join(root, 'lambda', dir);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d).filter((n) => n.endsWith('.js') && !n.endsWith('.test.js'))) {
      for (const m of fs.readFileSync(path.join(d, f), 'utf8').matchAll(DEF)) copies.push({ file: `${dir}/${f}`, body: m[0] });
    }
  }
  assert.ok(copies.length >= 17, `found ${copies.length} copies: ${copies.map((c) => c.file).join(', ')}`);
  for (const c of copies) assert.equal(c.body, copies[0].body, `${c.file} differs from ${copies[0].file}`);
});

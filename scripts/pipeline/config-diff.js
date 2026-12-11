/**
 * Print what this build changed in the saved config (issue #32): one line per
 * key added, changed or removed, with what changed it, compared with the
 * config restored from SSM (both parts), or with nothing on a first build.
 * apply-params.js calls it last, so the config compared is the final
 * parameters.json that post_build saves to SSM:
 *
 *   Config diff (restored from SSM -> this build): 1 added, 1 changed, 0 removed
 *     added   HeadlineModelId = us.amazon.nova-2-lite-v1:0 [stack, new key]
 *     changed SummaryFieldName: description -> ai_summary [override]
 *
 * or `Config unchanged (<n> keys)`. Values of keys that hold secrets print
 * only as (set), (cleared) or (empty); other values have URL credentials and
 * query strings masked and are cut to 60 characters. Printing is
 * best-effort: apply-params.js catches any error, so it never fails a build.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { STACK_PARAMS, HELD_IN_SECRET } = require('./stack-params');

// seed-params.js creates it on a first build: nothing was restored from SSM.
// CodeBuild starts every build with an empty /tmp; it is removed once read.
const FIRST_BUILD_MARKER = path.join(os.tmpdir(), 'msai-config-first-build');
const MAX_VALUE = 60;

const isSecret = (key) => Boolean(HELD_IN_SECRET[key]) || /(ApiKey|Secret|Token|Password|Credentials?)$/i.test(key);

// A non-secret value as printed: one line, no URL user:password or query
// string, at most MAX_VALUE characters.
function shown(value) {
  if (value === undefined || value === null || value === '') return '(empty)';
  const s = String(value)
    .replace(/\s+/g, ' ')
    .replace(/:\/\/[^/\s@]*@/g, '://***@')
    .replace(/\?[^\s,]*/g, '?***');
  return s.length > MAX_VALUE ? s.slice(0, MAX_VALUE - 3) + '...' : s;
}
const shownSecret = (value) => (value ? '(set)' : '(empty)');

// The lines to print. before: the entries restored from SSM, or null on a
// first build. after: the final entries. sources: key -> what set it in
// apply-params.js.
function diffLines(before, after, sources = {}) {
  const toMap = (entries) => {
    const m = new Map();
    for (const p of entries) if (!m.has(p.ParameterKey)) m.set(p.ParameterKey, p.ParameterValue ?? '');
    return m;
  };
  const old = toMap(before || []);
  const now = toMap(after);
  const source = (key) => sources[key] || (before ? 'unknown' : (STACK_PARAMS[key] ? 'stack seed' : 'example default'));
  const lines = [];
  const counts = { added: 0, changed: 0, removed: 0 };
  for (const [key, value] of now) {
    if (!old.has(key)) {
      counts.added++;
      lines.push(`  added   ${key} = ${isSecret(key) ? shownSecret(value) : shown(value)} [${source(key)}]`);
    } else if (old.get(key) !== value) {
      counts.changed++;
      const change = isSecret(key) ? (value ? '(set)' : '(cleared)') : `${shown(old.get(key))} -> ${shown(value)}`;
      lines.push(`  changed ${key}: ${change} [${source(key)}]`);
    }
  }
  for (const [key, value] of old) {
    if (now.has(key)) continue;
    counts.removed++;
    lines.push(`  removed ${key}${isSecret(key) ? '' : ` (was ${shown(value)})`} [${source(key)}]`);
  }
  if (!lines.length) return [`Config unchanged (${now.size} keys)`];
  const against = before ? 'restored from SSM -> this build' : 'first build, nothing saved before';
  return [`Config diff (${against}): ${counts.added} added, ${counts.changed} changed, ${counts.removed} removed`, ...lines];
}

// restored: parameters.json as apply-params.js read it (JSON text).
function printConfigDiff(restored, after, sources) {
  const first = fs.existsSync(FIRST_BUILD_MARKER);
  if (first) fs.rmSync(FIRST_BUILD_MARKER, { force: true });
  for (const line of diffLines(first ? null : JSON.parse(restored), after, sources)) console.log(line);
}

module.exports = { FIRST_BUILD_MARKER, isSecret, shown, diffLines, printConfigDiff };

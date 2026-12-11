/**
 * Print parameters.json as the deploy pipeline saves it to SSM: keys and
 * values only, compact. A Standard parameter holds 4096 characters, so the
 * pipeline (scripts/deploy-pipeline.yaml) saves the config in two parameters,
 * <name> and <name>-2. Run from the repo clone:
 *
 *   node scripts/pipeline/ssm-config.js 1 > /tmp/ssm-config.json
 *   node scripts/pipeline/ssm-config.js 2 > /tmp/ssm-config-2.json
 *
 * Part 1 holds the entries, in file order, while they fit in PART_BUDGET
 * characters; part 2 holds the rest ([] when there are none). A config that
 * fits is all in part 1, saved as v1.4.0 saved it. The restore appends the
 * part 2 keys that part 1 lacks. With no argument it prints the whole config,
 * as the v1.4.0 buildspec saves it to <name>.
 *
 * Exits 1, printing nothing, when the output is over 4096 characters, so the
 * build fails before any put-parameter.
 */
const LIMIT = 4096;
// 10% of each parameter is kept free for an edit made in the SSM console.
const PART_BUDGET = Math.floor(LIMIT * 0.9);

// [part 1, part 2] of the compact entries: part 1 is the longest prefix that
// fits in PART_BUDGET characters.
function split(entries) {
  let n = 0;
  while (n < entries.length && JSON.stringify(entries.slice(0, n + 1)).length <= PART_BUDGET) n++;
  return [entries.slice(0, n), entries.slice(n)];
}

if (require.main === module) {
  const p = JSON.parse(require('fs').readFileSync('parameters.json'));
  const entries = p.map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue }));
  const part = process.argv[2];
  if (part && part !== '1' && part !== '2') {
    console.error(`ssm-config.js: unknown part ${part} (use 1 or 2)`);
    process.exit(1);
  }
  const out = JSON.stringify(part ? split(entries)[Number(part) - 1] : entries);
  if (out.length > LIMIT) {
    console.error(`ssm-config.js: ${part ? `part ${part}` : 'the config'} is ${out.length} characters; an SSM parameter holds ${LIMIT}.`);
    process.exit(1);
  }
  process.stdout.write(out);
}

module.exports = { LIMIT, PART_BUDGET, split };

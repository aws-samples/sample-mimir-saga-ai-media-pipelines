/**
 * Print parameters.json as the deploy pipeline saves it to SSM: keys and
 * values only, compact (a Standard parameter holds 4096 characters). Run from
 * the repo clone:
 *
 *   node scripts/pipeline/ssm-config.js > /tmp/ssm-config.json
 */
const p = JSON.parse(require('fs').readFileSync('parameters.json'));
process.stdout.write(JSON.stringify(p.map(({ ParameterKey, ParameterValue }) => ({ ParameterKey, ParameterValue }))));

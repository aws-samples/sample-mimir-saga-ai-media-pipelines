/**
 * First build of the deploy pipeline (scripts/deploy-pipeline.yaml): seed
 * parameters.json, a copy of parameters.example.json, from the stack
 * parameters. Run from the repo clone:
 *
 *   node scripts/pipeline/seed-params.js
 */
const fs = require('fs');
const { STACK_PARAMS, stackValue } = require('./stack-params');

const params = JSON.parse(fs.readFileSync('parameters.json'));
// Seed every key the app's example has from its stack parameter.
for (const p of params) {
  if (STACK_PARAMS[p.ParameterKey]) p.ParameterValue = stackValue(p.ParameterKey);
}
fs.writeFileSync('parameters.json', JSON.stringify(params, null, 2));

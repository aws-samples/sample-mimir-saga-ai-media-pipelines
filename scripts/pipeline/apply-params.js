/**
 * Every build of the deploy pipeline (scripts/deploy-pipeline.yaml), after
 * parameters.json is restored or seeded: add keys the saved config lacks from
 * the stack, pin existing secrets named on the stack, then apply
 * MSAI_PARAM_OVERRIDES. Run from the repo clone:
 *
 *   node scripts/pipeline/apply-params.js
 *
 * On second-and-later deploys, SSM is authoritative: the CloudFormation stack
 * parameters only seed SSM on first deploy, and must not silently stomp
 * operator fixes to the stored config (issue #32); only a key it lacks is
 * added from the stack. To change a saved value, choose ONE of:
 *
 * 1. JSON override for a single build:
 *    aws codebuild start-build --project-name <name> \
 *      --environment-variables-override \
 *        name=MSAI_PARAM_OVERRIDES,value='{"SummaryFieldName":"ai_summary"}',type=PLAINTEXT
 *    Never put API keys in a PLAINTEXT override: override values are stored
 *    on the build record. Use option 2.
 *
 * 2. Edit the SSM parameter directly (one-off correction):
 *    aws ssm put-parameter --name "$SSM_CONFIG_PARAM" \
 *      --type SecureString --value "$(cat parameters.json)" --overwrite
 *    with keys and values only (4096 characters at most). Keys that do not
 *    fit are in "$SSM_CONFIG_PARAM-2" (ssm-config.js); edit a key where it is.
 *
 * 3. Delete the SSM parameter "$SSM_CONFIG_PARAM" to re-seed from the stack
 *    parameters on the next build (full reset; the build rewrites both).
 *
 * Values of keys whose name has "Key", and of keys that hold a secret, are
 * logged as (set); other values as config-diff.js shows them (URL
 * credentials and query strings masked, cut to 60 characters). Keys added
 * from the stack are logged by name only.
 * Last, config-diff.js prints what the build changed, values masked.
 */
const fs = require('fs');
const { STACK_PARAMS, HELD_IN_SECRET, stackValue } = require('./stack-params');

const restored = fs.readFileSync('parameters.json', 'utf-8');
const params = JSON.parse(restored);
let changed = false;
// Key -> what set it this build, for the config diff (config-diff.js).
const sources = {};
// An override value as logged, masked as the config diff masks it. If
// config-diff.js fails to load, every value is *** (the diff below warns).
let logged = () => '***';
try {
  const { isSecret, shown } = require('./config-diff');
  logged = (key, val) => (key.includes('Key') || HELD_IN_SECRET[key] || isSecret(key) ? '(set)' : shown(val));
} catch { /* keep *** */ }
const apply = (paramKey, val, source) => {
  if (!val) return;
  const p = params.find(p => p.ParameterKey === paramKey);
  if (p && p.ParameterValue !== val) {
    console.log('Override (' + source + '): ' + paramKey + ' = ' + logged(paramKey, val));
    p.ParameterValue = val;
    changed = true;
  } else if (!p) {
    console.log('Adding parameter (' + source + '): ' + paramKey);
    params.push({ ParameterKey: paramKey, ParameterValue: val });
    changed = true;
  }
  sources[paramKey] = source === 'JSON' ? 'override' : 'ARN pin';
};
// Add a key the app knows but the saved config lacks (new in a later release)
// from its stack parameter. Keys present are never changed here; no value is
// logged.
const known = new Set(JSON.parse(fs.readFileSync('parameters.example.json')).map(p => p.ParameterKey));
for (const key of Object.keys(STACK_PARAMS)) {
  if (!known.has(key) || !process.env[STACK_PARAMS[key][0]] || params.some(p => p.ParameterKey === key)) continue;
  const value = stackValue(key);
  // No copy next to the existing secret the config reads.
  const arn = HELD_IN_SECRET[key] && params.find(p => p.ParameterKey === key + 'SecretArn');
  if (!value || (arn && arn.ParameterValue)) continue;
  console.log('Adding parameter (stack, new key): ' + key);
  params.push({ ParameterKey: key, ParameterValue: value });
  sources[key] = 'stack, new key';
  changed = true;
}
// Existing secrets named on the pipeline stack apply on every build, not only
// the first: the stack points the build at them, and parameters.json (so SSM)
// must keep no copy of a value they hold. MSAI_PARAM_OVERRIDES below still
// wins for the ARN; a value next to an ARN is cleared after it.
const pins = [
  ['MimirApiKeySecretArn', 'MSAI_MIMIR_API_KEY_SECRET_ARN', 'MimirApiKey'],
  ['SagaApiKeySecretArn', 'MSAI_SAGA_API_KEY_SECRET_ARN', 'SagaApiKey'],
  ['SagaApiUrlSecretArn', 'MSAI_SAGA_API_URL_SECRET_ARN', 'SagaApiUrl'],
];
for (const [arnKey, envName] of pins) {
  if (process.env[envName]) apply(arnKey, process.env[envName], 'stack');
}
if (pins.some(([, envName]) => process.env[envName])) apply('SecretsKmsKeyArns', process.env.MSAI_SECRETS_KMS_KEY_ARNS, 'stack');
const overrides = JSON.parse(process.env.MSAI_PARAM_OVERRIDES || '{}');
for (const [k, v] of Object.entries(overrides)) apply(k, v, 'JSON');
// After the overrides, whatever set the ARN (the stack, an override or an SSM
// edit): the app reads an existing secret and ignores a value next to it, so
// the config keeps no copy. A saved config therefore never holds both, which
// the SSM size budget relies on.
for (const [arnKey, , valueKey] of pins) {
  const arn = params.find(p => p.ParameterKey === arnKey);
  const v = params.find(p => p.ParameterKey === valueKey);
  if (arn && arn.ParameterValue && v && v.ParameterValue) {
    console.log('Clearing ' + valueKey + ' (read from ' + arnKey + ')');
    v.ParameterValue = '';
    sources[valueKey] = 'cleared next to ARN';
    changed = true;
  }
}
if (changed) {
  fs.writeFileSync('parameters.json', JSON.stringify(params, null, 2));
  console.log('parameters.json updated with overrides');
} else {
  console.log('No overrides to apply');
}
// What this build changed in the saved config. It only prints: an error
// is a warning (its name only, never a message that could quote a value).
try {
  require('./config-diff').printConfigDiff(restored, params, sources);
} catch (e) {
  console.log('WARNING: config diff not printed (' + ((e && e.name) || 'error') + '); the build goes on');
}

'use strict';
// Cost allocation helpers. The same file is copied into every Lambda that
// needs it (each Lambda directory is packaged on its own);
// test/cost-allocation.test.js checks that the copies are identical.
//
// Env vars (set by lib/cost-allocation.ts and terraform/modules/pipeline):
//   BEDROCK_INFERENCE_PROFILES  {"<workflow>": {"<model id>": "<application inference profile ARN>"}}
//   COST_WORKFLOW               this function's own workflow
//   COST_ALLOCATION_TAGS        {"<key>": "<value>"} the deployment's own tags
//   WORKFLOW_TAG_KEY            key of the workflow tag ('' = no workflow tag)
// An event may carry costWorkflow: the workflow of the state machine that
// called a function several workflows share.

const TAG_CHARS = /^[\p{L}\p{N}\s_.:/=+\-@]*$/u;

function parseJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
  } catch {
    console.warn(JSON.stringify({ action: 'cost-allocation-bad-env', detail: String(raw).slice(0, 80) }));
    return fallback;
  }
}

// The event's costWorkflow when it is a plain tag value, else this function's own.
function costWorkflow(event, env = process.env) {
  const w = event && typeof event.costWorkflow === 'string' ? event.costWorkflow.trim() : '';
  if (w && w.length <= 256 && TAG_CHARS.test(w)) return w;
  return env.COST_WORKFLOW || 'shared';
}

// The modelId to send to Bedrock: the workflow's application inference
// profile for this model when one is configured, otherwise the model id
// itself (profiles turned off, or a model with no profile).
function bedrockModelId(modelId, workflow, env = process.env) {
  const profiles = parseJson(env.BEDROCK_INFERENCE_PROFILES, {});
  const byModel = profiles[workflow || env.COST_WORKFLOW || ''];
  const arn = byModel && typeof byModel === 'object' ? byModel[modelId] : undefined;
  return typeof arn === 'string' && arn.startsWith('arn:') ? arn : modelId;
}

// Tags for a job this function starts: the deployment tags plus the workflow
// tag. {} when there are none.
function jobTags(workflow, env = process.env) {
  const tags = {};
  for (const [k, v] of Object.entries(parseJson(env.COST_ALLOCATION_TAGS, {}))) {
    if (typeof v === 'string') tags[k] = v;
  }
  if (env.WORKFLOW_TAG_KEY && workflow) tags[env.WORKFLOW_TAG_KEY] = workflow;
  return tags;
}

module.exports = { costWorkflow, bedrockModelId, jobTags };

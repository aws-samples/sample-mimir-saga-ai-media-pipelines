// AgentModelId: the Bedrock model the Rough Cut agent (agents/rough-cut-agent)
// plans with. The agent reads transcripts, embeddings and stability maps, not
// video, so text models with Converse tool use are offered.
//
// Same values as AgentModelId in scripts/deploy-pipeline.yaml and
// agent_model_id in the Terraform module. The agent sets max_tokens and
// temperature per model (_model_settings in rough_cut_agent.py).
export const AGENT_MODEL_IDS = [
  'us.anthropic.claude-sonnet-4-6', // default, what the agent was tuned on
  'us.anthropic.claude-sonnet-5-5', // newer Sonnet, lower list price
  'us.anthropic.claude-haiku-5-5', // lowest cost
  'us.amazon.ergo-1.0', // Amazon Ergo (open weights); the account needs Ergo access
  'us.anthropic.claude-opus-5-5', // highest list price; always thinks (counts against max_tokens)
] as const;
export const DEFAULT_AGENT_MODEL_ID = AGENT_MODEL_IDS[0];

export function resolveAgentModelId(raw: unknown): string {
  const id = String(raw ?? '').trim();
  if (id === '') return DEFAULT_AGENT_MODEL_ID;
  if (!(AGENT_MODEL_IDS as readonly string[]).includes(id)) {
    throw new Error(`AgentModelId ${JSON.stringify(id)} must be one of ${AGENT_MODEL_IDS.join(', ')}`);
  }
  return id;
}

// Suffix for the rough-cut agent's application inference profile name. The
// default model keeps today's name (<prefix>-rough-cut-agent-model); any other
// model gets its own name, so switching models replaces the profile (new name,
// then the old one is deleted) instead of an in-place replacement of a
// custom-named resource, which CloudFormation cannot do. Terraform builds the
// same suffix (cost_allocation.tf).
export function agentModelProfileSuffix(modelId: string): string {
  if (modelId === DEFAULT_AGENT_MODEL_ID) return '';
  const name = modelId.split('.').slice(2).join('.').replace(/^claude-/, '');
  return `-${name.replace(/[^0-9a-zA-Z]+/g, '-')}`;
}

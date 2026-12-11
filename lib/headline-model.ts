// HeadlineModelId: the Bedrock model that writes the Reframe + Graphics (and
// Reframe Custom) overlay lines: category, kicker lines, headline and location
// (lambda/classify-category-handler). It reads text only (title,
// description, transcript excerpt), so text models are offered as well as
// the Nova models.
//
// Same values as HeadlineModelId in scripts/deploy-pipeline.yaml and
// headline_model_id in the Terraform module. cost-allocation/workflows.json
// has a profile entry per value and workflow (headlineConsumers). The handler
// sets temperature and max tokens per model (inferenceSettings in its
// index.js).
export const HEADLINE_MODEL_IDS = [
  'us.amazon.nova-pro-v1:0', // default, what the prompt was tuned on
  'us.amazon.nova-2-lite-v1:0', // lower cost
  'us.openai.gpt-6.2-sol', // OpenAI GPT-6.2 Sol; always reasons
  'us.anthropic.claude-haiku-5-5', // Claude Haiku 5.5; adaptive thinking
] as const;
export const DEFAULT_HEADLINE_MODEL_ID = HEADLINE_MODEL_IDS[0];

export function resolveHeadlineModelId(raw: unknown): string {
  const id = String(raw ?? '').trim();
  if (id === '') return DEFAULT_HEADLINE_MODEL_ID;
  if (!(HEADLINE_MODEL_IDS as readonly string[]).includes(id)) {
    throw new Error(`HeadlineModelId ${JSON.stringify(id)} must be one of ${HEADLINE_MODEL_IDS.join(', ')}`);
  }
  return id;
}

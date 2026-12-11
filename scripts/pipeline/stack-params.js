/**
 * Pipeline stack parameters (scripts/deploy-pipeline.yaml) and the CodeBuild
 * variables that carry them, for the buildspec's seed-params.js and
 * apply-params.js. Used for the first-build seeding and for keys a saved
 * config lacks.
 *
 * Shipped with the release, so the template of a release needs a GitBranch at
 * that release or later (the first is v1.4.0). An older template keeps its own
 * inline copy of this table and does not read this file.
 */

// ParameterKey -> [build variable, value when blank].
const STACK_PARAMS = {
  MimirApiKey: ['MSAI_MIMIR_API_KEY', ''],
  SagaApiKey: ['MSAI_SAGA_API_KEY', ''],
  SagaApiUrl: ['MSAI_SAGA_API_URL', ''],
  MimirApiKeySecretArn: ['MSAI_MIMIR_API_KEY_SECRET_ARN', ''],
  SagaApiKeySecretArn: ['MSAI_SAGA_API_KEY_SECRET_ARN', ''],
  SagaApiUrlSecretArn: ['MSAI_SAGA_API_URL_SECRET_ARN', ''],
  SecretsKmsKeyArns: ['MSAI_SECRETS_KMS_KEY_ARNS', ''],
  MimirInstance: ['MSAI_MIMIR_INSTANCE', ''],
  SummaryFieldName: ['MSAI_SUMMARY_FIELD', ''],
  MimirContentTypeFieldId: ['MSAI_MIMIR_CONTENT_TYPE_FIELD_ID', ''],
  MimirClipTypeFieldId: ['MSAI_MIMIR_CLIP_TYPE_FIELD_ID', ''],
  MimirRawContentTypeValue: ['MSAI_MIMIR_RAW_CONTENT_TYPE_VALUE', 'raw'],
  MimirSocialPostContentTypeValue: ['MSAI_MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE', '02_social_post'],
  MimirAllowedIssuer: ['MSAI_ALLOWED_ISSUER', ''],
  MimirAllowedAudience: ['MSAI_ALLOWED_AUDIENCE', ''],
  MimirAllowedTenant: ['MSAI_ALLOWED_TENANT', ''],
  EnableTranscribeFallback: ['MSAI_TRANSCRIBE_FALLBACK', 'true'],
  GraphicsTemplatePrefix: ['MSAI_GRAPHICS_TEMPLATE_PREFIX', 'graphics-overlay'],
  SourceMediaBucketArns: ['MSAI_SOURCE_MEDIA_BUCKET_ARNS', ''],
  VideoModelId: ['MSAI_VIDEO_MODEL_ID', 'us.amazon.nova-pro-v1:0'],
  AgentModelId: ['MSAI_AGENT_MODEL_ID', 'us.anthropic.claude-sonnet-4-6'],
  HeadlineModelId: ['MSAI_HEADLINE_MODEL_ID', 'us.amazon.nova-pro-v1:0'],
  EnableSagaFeeds: ['MSAI_ENABLE_SAGA_FEEDS', 'true'],
  ManageAccountSettings: ['MSAI_MANAGE_ACCOUNT_SETTINGS', 'true'],
  AlarmTopicArn: ['MSAI_ALARM_TOPIC_ARN', ''],
  EnableEmbeddingsWebhook: ['MSAI_ENABLE_EMBEDDINGS_WEBHOOK', 'true'],
  EmbeddingsFilterField: ['MSAI_EMBEDDINGS_FILTER_FIELD', ''],
  EmbeddingsFilterValues: ['MSAI_EMBEDDINGS_FILTER_VALUES', ''],
  RoughCutEmbedConcurrency: ['MSAI_ROUGH_CUT_EMBED_CONCURRENCY', '10'],
  StagedMediaRetentionDays: ['MSAI_STAGED_MEDIA_RETENTION_DAYS', '3'],
  PollyEngine: ['MSAI_POLLY_ENGINE', 'generative'],
  PollyVoiceId: ['MSAI_POLLY_VOICE_ID', 'Stephen'],
  CostAllocationTags: ['MSAI_COST_ALLOCATION_TAGS', ''],
  WorkflowTagKey: ['MSAI_WORKFLOW_TAG_KEY', 'MimirSagaWorkflow'],
  EnableBedrockInferenceProfiles: ['MSAI_ENABLE_BEDROCK_INFERENCE_PROFILES', 'true'],
};

// A value kept in an existing secret is not copied: the ARN goes into
// parameters.json instead.
const HELD_IN_SECRET = {
  MimirApiKey: 'MSAI_MIMIR_API_KEY_SECRET_ARN',
  SagaApiKey: 'MSAI_SAGA_API_KEY_SECRET_ARN',
  SagaApiUrl: 'MSAI_SAGA_API_URL_SECRET_ARN',
};

const stackValue = (key) => {
  const [envName, fallback] = STACK_PARAMS[key];
  if (HELD_IN_SECRET[key] && process.env[HELD_IN_SECRET[key]]) return '';
  return process.env[envName] || fallback;
};

module.exports = { STACK_PARAMS, HELD_IN_SECRET, stackValue };

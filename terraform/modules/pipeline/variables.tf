# Inputs for the pipeline core. Stream D declares its own inputs in
# variables_orch.tf; the config inputs below are shared and must not be
# declared again there.

variable "name_prefix" {
  description = "Prefix for physical resource names. Replaces the CDK acronym (msai). Up to 32 characters; a name that would exceed its AWS limit is shortened deterministically (see names.tf). Keep it to 10 characters or fewer to get exactly the CDK names with this prefix."
  type        = string
  default     = "msai"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,30}[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must be 2-32 lowercase letters, digits or hyphens, starting with a letter and not ending with a hyphen (bucket and role names are built from it)."
  }
}

variable "ssm_prefix" {
  description = "Root for every SSM parameter the module creates, e.g. /MimirSagaAI/infrastructure/mimir-api-key-arn."
  type        = string
  default     = "/MimirSagaAI"

  validation {
    condition     = can(regex("^/[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$", var.ssm_prefix))
    error_message = "ssm_prefix must start with \"/\" and must not end with \"/\"."
  }
}

variable "tags" {
  description = "Tags applied to every taggable resource, and to the MediaConvert and Transcribe jobs the pipeline starts. Your cost allocation tags go here (README \"Cost allocation\"); the CDK app's equivalent is costAllocationTags."
  type        = map(string)
  default     = {}

  validation {
    condition     = length(var.tags) <= 48
    error_message = "tags can hold at most 48 entries: with the workflow tag they must stay under the 50-tag limit per resource."
  }
  validation {
    condition = alltrue([
      for k, v in var.tags : length(k) >= 1 && length(k) <= 128 && length(v) <= 256 && !startswith(lower(k), "aws:")
      && can(regex("^[\\p{L}\\p{N}\\s_.:/=+\\-@]*$", k)) && can(regex("^[\\p{L}\\p{N}\\s_.:/=+\\-@]*$", v))
    ])
    error_message = "Each tag key must be 1-128 and each value at most 256 letters, digits, spaces or _ . : / = + - @, and keys must not start with aws:."
  }
}

variable "workflow_tag_key" {
  description = "Key of the workflow cost allocation tag: each resource gets the workflow that owns it (cost-allocation/workflows.json) as its value. \"\" turns the tag off. CDK: workflowTagKey."
  type        = string
  default     = "MimirSagaWorkflow"

  validation {
    condition     = var.workflow_tag_key == "" || (length(var.workflow_tag_key) <= 128 && !startswith(lower(var.workflow_tag_key), "aws:") && can(regex("^[\\p{L}\\p{N}\\s_.:/=+\\-@]+$", var.workflow_tag_key)))
    error_message = "workflow_tag_key must be \"\" or a valid tag key (1-128 letters, digits, spaces or _ . : / = + - @, not starting with aws:)."
  }
}

variable "enable_bedrock_inference_profiles" {
  description = "Create a tagged Bedrock application inference profile per workflow and model and route the pipeline's Bedrock calls through it, so Bedrock spend carries the tags. false: call the model ids directly (for Regions or accounts without application inference profiles). CDK: enableBedrockInferenceProfiles."
  type        = bool
  default     = true
}

# ---------------------------------------------------------------- artifacts

variable "artifact_bucket" {
  description = "S3 bucket holding the build artifacts (artifacts module output bucket_id)."
  type        = string
}

variable "artifact_version" {
  description = "Release version of the artifacts to deploy, e.g. v1.2.0. Selects <version>/manifest.json."
  type        = string
}

variable "artifact_manifest" {
  description = "Optional manifest object (same shape as manifest.json). When set, the module does not read the manifest from S3. Used by tests."
  type        = any
  default     = null
}

# ---------------------------------------------------------------- config (CDK context / parameters.json)

variable "mimir_instance" {
  description = "Mimir instance short name; the API base is https://<instance>.mjoll.no (CDK mimirInstance). Trimmed and lowercased; blank means us. Same rule as lib/mimir-api-base.ts."
  type        = string
  default     = "us"
  nullable    = false

  validation {
    # It becomes part of a hostname: lowercase letters, digits and inner hyphens only.
    condition     = can(regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", lower(trimspace(var.mimir_instance)) == "" ? "us" : lower(trimspace(var.mimir_instance))))
    error_message = "mimir_instance must be lowercase letters, digits and hyphens (e.g. us)."
  }
}

variable "summary_field_name" {
  description = "Mimir metadata field the summary is written to (CDK summaryFieldName)."
  type        = string
  default     = "description"
}

variable "mimir_content_type_field_id" {
  description = "ID of your tenant's Mimir content type metadata field (CDK mimirContentTypeFieldId; IDs are unique per tenant). Empty turns off clip classification and the social-post tag on Reframe outputs."
  type        = string
  default     = ""
  nullable    = false
}

variable "mimir_clip_type_field_id" {
  description = "ID of your tenant's Mimir clip type metadata field that clip classification writes to (CDK mimirClipTypeFieldId). Empty turns off clip classification."
  type        = string
  default     = ""
  nullable    = false
}

variable "mimir_raw_content_type_value" {
  description = "Content type value of the items clip classification classifies, compared case-insensitively (CDK mimirRawContentTypeValue). Empty means raw."
  type        = string
  default     = "raw"
  nullable    = false
}

variable "mimir_social_post_content_type_value" {
  description = "Content type value Reframe writes on its outputs (CDK mimirSocialPostContentTypeValue). Must be an allowed value of the content type field. Empty means 02_social_post."
  type        = string
  default     = "02_social_post"
  nullable    = false
}

variable "mimir_allowed_issuer" {
  description = "Expected iss claim of Mimir custom-action JWTs (CDK mimirAllowedIssuer). Empty reads it from https://<mimir_instance>.mjoll.no/api/v1; the plan fails if no issuer results."
  type        = string
  default     = ""
}

variable "mimir_allowed_audience" {
  description = "Expected aud claim of Mimir custom-action JWTs (CDK mimirAllowedAudience). Empty reads it from the same document as the issuer."
  type        = string
  default     = ""
}

variable "mimir_allowed_tenant" {
  description = "Expected tenant claim of Mimir custom-action JWTs (CDK mimirAllowedTenant)."
  type        = string
  default     = ""
}

variable "graphics_template_prefix" {
  description = "Lottie template name prefix under templates/ in the templates bucket (CDK graphicsTemplatePrefix)."
  type        = string
  default     = "graphics-overlay"

  validation {
    condition     = can(regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$", var.graphics_template_prefix)) && !strcontains(var.graphics_template_prefix, "..")
    error_message = "Use 1-100 letters, digits, \".\", \"_\" or \"-\", starting with a letter or digit, with no \"/\" or \"..\"."
  }
}

variable "rough_cut_embed_concurrency" {
  description = "How many clips the rough cut embeds at once when a story has clips with no embeddings (EnsureEmbeddings Map MaxConcurrency; CDK roughCutEmbedConcurrency). Each clip holds one Nova 2 Multimodal Embeddings async job for about 31 s. Bedrock allows 30 such jobs per account and Region, shared with the embed-video-content state machine, so keep it well under 30."
  type        = number
  default     = 10

  validation {
    condition     = var.rough_cut_embed_concurrency == floor(var.rough_cut_embed_concurrency) && var.rough_cut_embed_concurrency >= 1 && var.rough_cut_embed_concurrency <= 30
    error_message = "rough_cut_embed_concurrency must be an integer from 1 to 30 (Bedrock allows 30 concurrent Nova 2 Multimodal Embeddings async jobs per account and Region)."
  }
}

variable "staged_media_retention_days" {
  description = "Days a staged media copy is kept (CDK stagedMediaRetentionDays): reframe outputs in the reframed-videos bucket (current and noncurrent versions; Mimir holds its own copy after the upload) and the staged video copies under videos/, summarizer/, chapterize/, vertical-reframe/, reframe-custom/ and live-flat/ in the staging bucket. Transcripts, embeddings and other derived data keep 7 days. A run after expiry downloads or renders the video again."
  type        = number
  default     = 3

  validation {
    condition     = var.staged_media_retention_days == floor(var.staged_media_retention_days) && var.staged_media_retention_days >= 1
    error_message = "staged_media_retention_days must be a whole number of days, 1 or more."
  }
}

variable "source_media_bucket_arns" {
  description = "Customer media bucket ARNs (IAM wildcards allowed in the name, e.g. arn:aws:s3:::example-upload-*) Summarize, Chapterize, Embed and Rough Cut may read the Mimir proxy, else the original, from in place: s3:GetObject on <arn>/* for five Lambda roles (CDK sourceMediaBucketArns, comma-separated there). Empty = no grant; they stage the Mimir proxy."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for a in var.source_media_bucket_arns : can(regex("^arn:aws[a-z-]*:s3:::[a-z0-9.*?-]{1,63}$", a))])
    error_message = "Each entry must be an S3 bucket ARN with no key part, e.g. arn:aws:s3:::example-upload-*; \"*\" and \"?\" are allowed in the bucket name."
  }
}

variable "video_model_id" {
  description = "Bedrock model for the calls that send video or images: Summarize, Chapterize and the Reframe Custom scene analysis (CDK videoModelId). us.amazon.nova-pro-v1:0 (Amazon Nova Pro, default) or us.amazon.nova-2-lite-v1:0 (Amazon Nova 2 Lite). Story research stays on Nova Pro; graphics classification follows headline_model_id."
  type        = string
  default     = "us.amazon.nova-pro-v1:0"

  validation {
    condition     = contains(["us.amazon.nova-pro-v1:0", "us.amazon.nova-2-lite-v1:0"], var.video_model_id)
    error_message = "video_model_id must be us.amazon.nova-pro-v1:0 or us.amazon.nova-2-lite-v1:0."
  }
}

variable "headline_model_id" {
  description = "Bedrock model that writes the Reframe + Graphics overlay lines (CDK headlineModelId, deploy pipeline HeadlineModelId): us.amazon.nova-pro-v1:0 (Amazon Nova Pro, default), us.amazon.nova-2-lite-v1:0 (Amazon Nova 2 Lite), us.openai.gpt-6.2-sol (OpenAI GPT-6.2 Sol) or us.anthropic.claude-haiku-5-5 (Claude Haiku 5.5)."
  type        = string
  default     = "us.amazon.nova-pro-v1:0"

  validation {
    condition     = contains(["us.amazon.nova-pro-v1:0", "us.amazon.nova-2-lite-v1:0", "us.openai.gpt-6.2-sol", "us.anthropic.claude-haiku-5-5"], var.headline_model_id)
    error_message = "headline_model_id must be us.amazon.nova-pro-v1:0, us.amazon.nova-2-lite-v1:0, us.openai.gpt-6.2-sol or us.anthropic.claude-haiku-5-5."
  }
}

variable "visibility_group_map" {
  description = "JSON string mapping Saga visibility values to Mimir groups, passed as VISIBILITY_GROUP_MAP (CDK visibilityGroupMap)."
  type        = string
  default     = ""
}

variable "embeddings_filter_field" {
  description = "Optional Mimir metadata field id an item must match to be embedded (CDK embeddingsFilterField)."
  type        = string
  default     = ""
}

variable "embeddings_filter_values" {
  description = "Values of embeddings_filter_field that are embedded (CDK embeddingsFilterValues, comma-separated there)."
  type        = list(string)
  default     = []

  validation {
    condition     = (var.embeddings_filter_field == "") == (length(var.embeddings_filter_values) == 0)
    error_message = "Set embeddings_filter_field and embeddings_filter_values together, or neither."
  }
}

variable "embeddings_filter_field_key" {
  description = "Optional formData key (field UUID) for embeddings_filter_field. When empty and a filter is set, the trigger Lambda looks it up in Mimir."
  type        = string
  default     = ""
}

variable "lottie_templates_dir" {
  description = "Directory of Lottie templates uploaded to templates/ in the templates bucket. Defaults to the repo's graphics/templates."
  type        = string
  default     = null
}

# ---------------------------------------------------------------- secrets

variable "manage_secret_values" {
  description = "When true, write mimir_api_key, saga_api_key and saga_api_url into Secrets Manager (write-only, never in state). When false, the secrets are created empty and filled out of band, as the CDK path does."
  type        = bool
  default     = true
}

variable "mimir_api_key" {
  description = "Mimir API key. Write-only: not stored in state or plan."
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
}

variable "saga_api_key" {
  description = "Saga API key. Write-only: not stored in state or plan."
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
}

variable "saga_api_url" {
  description = "Saga API base URL. Write-only: not stored in state or plan."
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
}

variable "secret_values_version" {
  description = "Bump to write new values of mimir_api_key, saga_api_key and saga_api_url."
  type        = number
  default     = 1
}

variable "mimir_api_key_secret_arn" {
  description = "ARN of an existing Secrets Manager secret holding the Mimir API key as its plain secret string (not JSON). When set, the module creates no mimir-api-key secret or value (mimir_api_key is ignored) and every consumer reads this ARN."
  type        = string
  default     = null

  validation {
    condition     = var.mimir_api_key_secret_arn == null || can(regex("^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:.+$", var.mimir_api_key_secret_arn))
    error_message = "mimir_api_key_secret_arn must be a Secrets Manager secret ARN (arn:<partition>:secretsmanager:<region>:<account>:secret:<name>-<suffix>)."
  }
}

variable "saga_api_key_secret_arn" {
  description = "ARN of an existing Secrets Manager secret holding the Saga API key as its plain secret string (not JSON). When set, the module creates no saga-api-key secret (nor the saga-feeds-saga-api-key copy) or value, and every consumer, the Saga feeds included, reads this ARN."
  type        = string
  default     = null

  validation {
    condition     = var.saga_api_key_secret_arn == null || can(regex("^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:.+$", var.saga_api_key_secret_arn))
    error_message = "saga_api_key_secret_arn must be a Secrets Manager secret ARN (arn:<partition>:secretsmanager:<region>:<account>:secret:<name>-<suffix>)."
  }
}

variable "saga_api_url_secret_arn" {
  description = "ARN of an existing Secrets Manager secret holding the Saga API base URL as its plain secret string (not JSON). When set, the module creates no saga-api-url secret (nor the saga-feeds-saga-api-url copy) or value, and every consumer, the Saga feeds included, reads this ARN."
  type        = string
  default     = null

  validation {
    condition     = var.saga_api_url_secret_arn == null || can(regex("^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:.+$", var.saga_api_url_secret_arn))
    error_message = "saga_api_url_secret_arn must be a Secrets Manager secret ARN (arn:<partition>:secretsmanager:<region>:<account>:secret:<name>-<suffix>)."
  }
}

variable "kms_key_arns" {
  description = "Customer managed KMS keys that encrypt the existing secrets given by *_secret_arn. Every role that reads one of those secrets gets kms:Decrypt on these keys, through Secrets Manager only (kms:ViaService). Not needed for secrets encrypted with the AWS managed key aws/secretsmanager."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for k in var.kms_key_arns : can(regex("^arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:key/.+$", k))])
    error_message = "kms_key_arns must hold KMS key ARNs (arn:<partition>:kms:<region>:<account>:key/<key id>)."
  }
}

variable "generated_secrets_version" {
  description = "Bump to rotate the generated Saga actions API key and Mimir webhook token."
  type        = number
  default     = 1
}

# ---------------------------------------------------------------- lifecycle
# manage_account_settings is declared by stream D (variables_orch.tf).

variable "force_destroy" {
  description = "Allow destroying buckets that still hold objects. Buckets CDK auto-empties (staging, media analysis) are always force-destroyed."
  type        = bool
  default     = false
}

# ---------------------------------------------------------------- shared with stream D
# Declared here (not in variables_orch.tf) under the names D's files use.

variable "log_retention_days" {
  description = "Retention of the log groups the module creates (CDK: 30 days; the Saga feeds webhook processor keeps 731)."
  type        = number
  default     = 30
}

variable "enable_embeddings_webhook" {
  description = "Register the Mimir embeddings webhook (CDK enableEmbeddingsWebhook)."
  type        = bool
  default     = true
}

variable "enable_saga_feeds" {
  description = "Deploy the Saga wire feeds (CDK enableSagaFeeds): feed buckets, ingestion and feeds webhook state machines, their Lambdas, the feed-items table, /webhook/item-create and /webhook/item-change, and the xml-processor-agent runtime. false for accounts that run feeds separately; see feeds.tf for what stays."
  type        = bool
  default     = true
}

variable "enable_transcribe_fallback" {
  description = "Transcribe items that have no Mimir transcript before summarizing or chapterizing (CDK enableTranscribeFallback)."
  type        = bool
  default     = true
}

variable "polly_engine" {
  description = "Amazon Polly engine for AI voice-over (CDK pollyEngine)."
  type        = string
  default     = "generative"
}

variable "polly_voice_id" {
  description = "Amazon Polly voice for AI voice-over (CDK pollyVoiceId)."
  type        = string
  default     = "Stephen"
}

variable "lambda_insights_layer_arn" {
  description = "CloudWatch Lambda Insights extension layer version ARN for this region (e.g. arn:aws:lambda:<region>:<aws account>:layer:LambdaInsightsExtension:<version>). When set, every zip-packaged app Lambda of the layer's architecture gets the layer (an ARN with \"Arm64\" in the layer name is for arm64 functions, any other for x86_64; all app Lambdas are x86_64 today) and its role gets CloudWatchLambdaInsightsExecutionRolePolicy. Container-image Lambdas cannot take layers and are skipped. Null turns it off."
  type        = string
  default     = null

  validation {
    condition     = var.lambda_insights_layer_arn == null || can(regex("^arn:aws[a-z-]*:lambda:[a-z0-9-]+:[0-9]{12}:layer:[A-Za-z0-9_-]+:[0-9]+$", var.lambda_insights_layer_arn))
    error_message = "lambda_insights_layer_arn must be a Lambda layer version ARN (arn:<partition>:lambda:<region>:<account>:layer:<name>:<version>)."
  }
}

variable "log_bucket_id" {
  description = "Bucket for S3 server access logs of every bucket the pipeline module creates (the artifacts module has the same input). Each bucket logs under \"<log_prefix><bucket key>/\". The bucket must allow logging.s3.amazonaws.com to write. Null turns access logging off."
  type        = string
  default     = null
}

variable "log_prefix" {
  description = "Key prefix for the access logs in log_bucket_id; the bucket key and \"/\" are appended."
  type        = string
  default     = "s3-access/"
}

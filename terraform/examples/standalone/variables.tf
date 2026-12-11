variable "region" {
  description = "AWS Region to deploy into."
  type        = string
  default     = "us-east-1"
}

variable "name_prefix" {
  description = "Prefix for every physical resource name (the CDK app uses \"msai\"). Use a different prefix to run a second copy in the same account. Up to 32 characters; names that would exceed an AWS limit are shortened with a stable hash."
  type        = string
  default     = "msai"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,30}[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must be 2-32 characters: lowercase letters, digits and hyphens, starting with a letter and not ending with a hyphen."
  }
}

variable "ssm_prefix" {
  description = "Root path for every SSM parameter this deployment creates and reads."
  type        = string
  default     = "/MimirSagaAI"

  validation {
    condition     = can(regex("^/[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$", var.ssm_prefix))
    error_message = "ssm_prefix must start with \"/\" and must not end with \"/\"."
  }
}

variable "tags" {
  description = "Extra tags for every resource, e.g. your cost allocation tags ({ CostCenter = \"1234\" }). Applied through the provider's default_tags and passed to the modules, which also put them on the MediaConvert and Transcribe jobs the pipeline starts."
  type        = map(string)
  default     = {}
}

variable "workflow_tag_key" {
  description = "Key of the workflow cost allocation tag (value: the workflow that owns the resource). \"\" turns it off."
  type        = string
  default     = "MimirSagaWorkflow"
}

variable "enable_bedrock_inference_profiles" {
  description = "Route Bedrock calls through tagged application inference profiles, one per workflow and model. false: call the model ids directly."
  type        = bool
  default     = true
}

variable "source_repository_url" {
  description = "Git repository the artifacts CodeBuild project builds from."
  type        = string
  default     = "https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines.git"
}

variable "source_version" {
  description = "Default tag, branch or commit the artifacts build checks out (also its default artifact version)."
  type        = string
  default     = "main"
}

variable "artifact_version" {
  description = "Release version of the built artifacts (Lambda zips, layers, images) to deploy, for example \"v1.2.0\". Leave null on the first apply: only the artifacts module is created, so the build can run before the pipeline exists."
  type        = string
  default     = null
}

variable "artifact_manifest" {
  description = "Optional artifact manifest object (same shape as <version>/manifest.json in the artifact bucket). When set, the pipeline module uses it instead of reading the manifest from S3. Used by terraform test; leave null for real deployments."
  type        = any
  default     = null
}

variable "manage_account_settings" {
  description = "Create account-wide singletons (API Gateway CloudWatch role, Bedrock model invocation logging, X-Ray trace segment destination and indexing rule). Set false when something else in this account and Region already owns them, for example a CDK deployment of this sample."
  type        = bool
  default     = true
}

variable "register_mimir_integrations" {
  description = "Register the Mimir custom actions and webhooks on apply and remove them on destroy. Needs mimir_api_key."
  type        = bool
  default     = true
}

variable "mimir_action_suffix" {
  description = "Suffix for Mimir custom action ids and labels, so a second deployment can register into the same Mimir tenant without overwriting the first. Empty keeps the default names."
  type        = string
  default     = ""
}

variable "enable_saga_feeds" {
  description = "Deploy the Saga wire feeds (ingestion, feeds webhook, xml-processor agent and its image). Set false when feeds run elsewhere."
  type        = bool
  default     = true
}

variable "enable_embeddings_webhook" {
  description = "Register the Mimir item webhook that starts video embeddings. Set false for a second deployment sharing a Mimir tenant."
  type        = bool
  default     = true
}

variable "mimir_instance" {
  description = "Mimir instance name: the API is https://<mimir_instance>.mjoll.no. Blank means us; lowercase letters, digits and hyphens (the module checks it, as CDK MimirInstance)."
  type        = string
  default     = "us"
}

variable "mimir_allowed_tenant" {
  description = "Mimir tenant id that custom-action requests must come from (the tenant claim of the Mimir JWT). Set it: requests from other tenants are then refused."
  type        = string
  default     = ""
}

variable "mimir_content_type_field_id" {
  description = "ID of your tenant's Mimir content type metadata field (field IDs are unique per tenant; see GET /api/v1/mdfs/default). Empty turns off clip classification and the social-post tag on Reframe outputs."
  type        = string
  default     = ""
}

variable "mimir_clip_type_field_id" {
  description = "ID of your tenant's Mimir clip type metadata field that clip classification writes to. Empty turns off clip classification."
  type        = string
  default     = ""
}

variable "mimir_raw_content_type_value" {
  description = "Content type value of the items clip classification classifies, compared case-insensitively (default raw)."
  type        = string
  default     = "raw"
}

variable "mimir_social_post_content_type_value" {
  description = "Content type value Reframe writes on its outputs (default 02_social_post); must be an allowed value of the content type field."
  type        = string
  default     = "02_social_post"
}

variable "mimir_allowed_issuer" {
  description = "Expected issuer of Mimir custom-action JWTs. Empty reads it from https://<mimir_instance>.mjoll.no/api/v1 (clientConfig.cognitoEndpoint), as deploy.sh does."
  type        = string
  default     = ""
}

variable "mimir_allowed_audience" {
  description = "Expected audience of Mimir custom-action JWTs Empty reads clientConfig.appClientId from the same document."
  type        = string
  default     = ""
}

variable "manage_secret_values" {
  description = "Write mimir_api_key, saga_api_key and saga_api_url into Secrets Manager. Set false to create the secrets empty and fill them out of band (scripts/sync-api-key-secrets.js does that for the CDK path). An ephemeral value cannot decide whether a resource exists, so this flag does."
  type        = bool
  default     = true
}

variable "mimir_api_key" {
  description = "Mimir API key. Written to Secrets Manager as a write-only value: it is not stored in Terraform state or plan files. Required when manage_secret_values is true."
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
}

variable "saga_api_key" {
  description = "Saga API key. Write-only, like mimir_api_key."
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
}

variable "saga_api_url" {
  description = "Saga API base URL. Write-only, like mimir_api_key."
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
}

variable "mimir_api_key_secret_arn" {
  description = "Existing Secrets Manager secret ARN for the Mimir API key, instead of a secret this deployment creates. mimir_api_key is then not used."
  type        = string
  default     = null
}

variable "saga_api_key_secret_arn" {
  description = "Existing Secrets Manager secret ARN for the Saga API key, instead of the secrets this deployment creates. saga_api_key is then not used."
  type        = string
  default     = null
}

variable "saga_api_url_secret_arn" {
  description = "Existing Secrets Manager secret ARN for the Saga API base URL, instead of the secrets this deployment creates. saga_api_url is then not used."
  type        = string
  default     = null
}

variable "kms_key_arns" {
  description = "Customer managed KMS keys that encrypt the existing secrets above; readers get kms:Decrypt through Secrets Manager."
  type        = list(string)
  default     = []
}

variable "secret_values_version" {
  description = "Version number of the secret values above. Write-only values are only sent when this changes: bump it to rotate a key."
  type        = number
  default     = 1
}

variable "force_destroy" {
  description = "Let terraform destroy delete non-empty buckets and ECR repositories, and delete secrets without a recovery window. Keep false for anything you want to keep."
  type        = bool
  default     = false
}

variable "rough_cut_embed_concurrency" {
  description = "How many clips the rough cut embeds at once (1-30, default 10). Bedrock allows 30 concurrent Nova 2 Multimodal Embeddings async jobs per account and Region, shared with the embed-video-content state machine."
  type        = number
  default     = 10
}

variable "staged_media_retention_days" {
  description = "Days staged media copies (reframe outputs, staged video copies) are kept, 1 or more (default 3). Transcripts and embeddings keep 7 days."
  type        = number
  default     = 3
}

variable "video_model_id" {
  description = "Bedrock model for Summarize, Chapterize and the Reframe Custom scene analysis: us.amazon.nova-pro-v1:0 (default) or us.amazon.nova-2-lite-v1:0."
  type        = string
  default     = "us.amazon.nova-pro-v1:0"
}

variable "agent_model_id" {
  description = "Bedrock model the Rough Cut agent plans with: us.anthropic.claude-sonnet-4-6 (default), us.anthropic.claude-sonnet-5-5, us.anthropic.claude-haiku-5-5, us.amazon.ergo-1.0 (needs Bedrock access to Ergo) or us.anthropic.claude-opus-5-5."
  type        = string
  default     = "us.anthropic.claude-sonnet-4-6"
}

variable "headline_model_id" {
  description = "Bedrock model that writes the Reframe + Graphics overlay lines: us.amazon.nova-pro-v1:0 (default), us.amazon.nova-2-lite-v1:0, us.openai.gpt-6.2-sol or us.anthropic.claude-haiku-5-5."
  type        = string
  default     = "us.amazon.nova-pro-v1:0"
}

variable "source_media_bucket_arns" {
  description = "Customer media bucket ARNs (IAM wildcards allowed, e.g. arn:aws:s3:::example-upload-*) that Summarize, Chapterize, Embed and Rough Cut read the Mimir proxy, else the original, from in place (s3:GetObject only). Empty = no grant; they stage the Mimir proxy."
  type        = list(string)
  default     = []
}

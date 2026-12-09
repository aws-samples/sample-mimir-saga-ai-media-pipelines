# -----------------------------------------------------------------------------
# TEMPORARY STUB (stream D only). DELETE AT INTEGRATION.
#
# Stands in for what stream C owns (versions.tf, variables.tf, locals.tf,
# locals_interface.tf) so stream D's files validate on their own. Keys follow
# the contract rule (physical name minus "<prefix>-", else kebab construct id)
# taken from the credential-free synth of db5153b. Values are placeholders.
# -----------------------------------------------------------------------------

terraform {
  required_version = ">= 1.11"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.73.0, < 7.0"
    }
  }
}

data "aws_caller_identity" "stub" {}
data "aws_region" "stub" {}
data "aws_partition" "stub" {}

variable "name_prefix" {
  type    = string
  default = "msai"
}

variable "ssm_prefix" {
  type    = string
  default = "/MimirSagaAI"
}

variable "tags" {
  type    = map(string)
  default = {}
}

variable "mimir_instance" {
  type    = string
  default = "us"
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "force_destroy" {
  type    = bool
  default = false
}

variable "enable_embeddings_webhook" {
  type    = bool
  default = true
}

variable "embeddings_filter_field" {
  type    = string
  default = ""
}

variable "embeddings_filter_values" {
  type    = list(string)
  default = []
}

variable "enable_transcribe_fallback" {
  type    = bool
  default = true
}

variable "graphics_template_prefix" {
  type    = string
  default = "graphics-overlay"
}

variable "polly_engine" {
  type    = string
  default = "generative"
}

variable "polly_voice_id" {
  type    = string
  default = "Stephen"
}

locals {
  account_id = data.aws_caller_identity.stub.account_id
  region     = data.aws_region.stub.region
  partition  = data.aws_partition.stub.partition
  tags       = var.tags

  _stub_lambda_keys = [
    "mimir-details-handler-infra", "mimir-asset-handler-infra", "summarizer-handler-infra",
    "mimir-update-handler-infra", "chapterize-handler", "mimir-logging-handler", "video-to-s3-handler",
    "transcribe-handler", "mimir-handler", "saga-action-handler", "webhook-authorizer",
    "item-change-webhook", "item-create-webhook", "story-context-handler", "invoke-rough-cut-agent",
    "classify-clip-handler", "embedding-trigger-handler", "embedding-store-handler",
    "story-research-handler", "stability-analysis-handler", "vertical-reframe-handler",
    "classify-category-handler", "graphics-overlay-handler", "reframe-custom-cmaf-handler",
    "reframe-custom-ei-handler", "reframe-custom-scene-analysis-handler",
    "reframe-custom-mediaconvert-handler", "reframe-custom-stitch-handler",
    "reframe-custom-tile-handler", "register-mimir-integrations", "move-file-to-processed",
    "parse-xml-feeddata", "get-agentcore-parameters", "invoke-xml-processor-agent",
    "mimir-asset-handler", "mimir-details-handler", "update-mimir-title", "saga-feed-handler",
  ]

  lambda_names = { for k in local._stub_lambda_keys : k => "${var.name_prefix}-${k}" }
  lambda_arns  = { for k, n in local.lambda_names : k => "arn:${local.partition}:lambda:${local.region}:${local.account_id}:function:${n}" }

  _stub_bucket_keys = [
    "reframed-videos", "video-embedding-staging", "media-analysis", "lottie-templates",
    "saga-feeds-abc-source", "saga-feeds-fox-source", "saga-feeds-processed",
  ]
  bucket_names = { for k in local._stub_bucket_keys : k => "${var.name_prefix}-${k}-${local.account_id}-${local.region}" }
  bucket_arns  = { for k, n in local.bucket_names : k => "arn:${local.partition}:s3:::${n}" }

  table_names = { "saga-feed-items" = "${var.name_prefix}-saga-feed-items" }
  table_arns  = { for k, n in local.table_names : k => "arn:${local.partition}:dynamodb:${local.region}:${local.account_id}:table/${n}" }

  secret_arns = {
    for k in ["mimir-api-key", "saga-api-key", "saga-api-url", "saga-actions-api-key", "mimir-webhook-token"] :
    k => "arn:${local.partition}:secretsmanager:${local.region}:${local.account_id}:secret:${var.name_prefix}-${k}-AbCdEf"
  }

  ssm_parameter_names = {}

  vector_bucket_name = "${var.name_prefix}-video-embeddings-${local.account_id}"
  vector_index_arns  = {}

  # Stage invoke URLs, no trailing slash (aws_api_gateway_stage.invoke_url).
  api_urls = {
    "mimir-custom-actions-api" = "https://stubactions.execute-api.${local.region}.amazonaws.com/prod"
    "item-change-webhook-api"  = "https://stubwebhooks.execute-api.${local.region}.amazonaws.com/prod"
  }

  # CONTRACT-GAP: stream D needs container image URIs by image key (from the
  # artifacts manifest: "<repository_url>:<tag>" or "@<digest>") and the bare
  # repository URLs. Stream C should expose these from locals_interface.tf.
  image_uris = {
    for k in ["xml-processor-agent", "rough-cut-agent", "mimir-mcp-server"] :
    k => "${local.account_id}.dkr.ecr.${local.region}.amazonaws.com/${var.name_prefix}-${k}:v0.0.0"
  }
  image_repository_urls = {
    for k in ["xml-processor-agent", "rough-cut-agent", "mimir-mcp-server"] :
    k => "${local.account_id}.dkr.ecr.${local.region}.amazonaws.com/${var.name_prefix}-${k}"
  }
}

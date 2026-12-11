locals {
  tags = merge({ Project = "mimir-saga-ai-media-pipelines" }, var.tags)

  # Step 1 (artifact_version = null) creates only the artifact bucket, ECR
  # repositories and CodeBuild projects. Step 2 builds a version. Step 3 sets
  # artifact_version and creates the pipeline from that build.
  deploy_pipeline = var.artifact_version != null
}

module "artifacts" {
  source = "../../modules/artifacts"

  name_prefix = var.name_prefix
  # The artifact build (bucket, ECR, CodeBuild) serves every workflow.
  tags          = merge(local.tags, var.workflow_tag_key == "" ? {} : { (var.workflow_tag_key) = "shared" })
  force_destroy = var.force_destroy

  # Repository and ref the CodeBuild project checks out by default (each build
  # can override SOURCE_VERSION / ARTIFACT_VERSION when started).
  source_repository_url = var.source_repository_url
  source_version        = var.source_version

  # Only the Saga feeds use the xml-processor agent.
  exclude_images = var.enable_saga_feeds ? [] : ["xml-processor-agent"]
}

module "pipeline" {
  source = "../../modules/pipeline"
  count  = local.deploy_pipeline ? 1 : 0

  name_prefix = var.name_prefix
  ssm_prefix  = var.ssm_prefix
  tags        = local.tags

  artifact_bucket   = module.artifacts.bucket_id
  artifact_version  = var.artifact_version
  artifact_manifest = var.artifact_manifest
  # Image URIs come from the manifest the build writes (repository_url + digest).

  mimir_instance       = var.mimir_instance
  mimir_allowed_tenant = var.mimir_allowed_tenant
  # Empty issuer/audience are read from https://<mimir_instance>.mjoll.no/api/v1
  # by the module; the plan fails if no issuer results.
  mimir_allowed_issuer        = var.mimir_allowed_issuer
  mimir_allowed_audience      = var.mimir_allowed_audience
  manage_account_settings     = var.manage_account_settings
  register_mimir_integrations = var.register_mimir_integrations
  mimir_action_suffix         = var.mimir_action_suffix
  enable_embeddings_webhook   = var.enable_embeddings_webhook
  enable_saga_feeds           = var.enable_saga_feeds
  rough_cut_embed_concurrency = var.rough_cut_embed_concurrency
  staged_media_retention_days = var.staged_media_retention_days
  source_media_bucket_arns    = var.source_media_bucket_arns
  video_model_id              = var.video_model_id
  agent_model_id              = var.agent_model_id
  headline_model_id           = var.headline_model_id

  # Mimir metadata field IDs are unique per tenant; empty field IDs turn off
  # clip classification and the Reframe social-post tag.
  mimir_content_type_field_id          = var.mimir_content_type_field_id
  mimir_clip_type_field_id             = var.mimir_clip_type_field_id
  mimir_raw_content_type_value         = var.mimir_raw_content_type_value
  mimir_social_post_content_type_value = var.mimir_social_post_content_type_value

  # Cost allocation (README "Cost allocation"): var.tags reach every resource
  # and the MediaConvert/Transcribe jobs; the workflow tag and Bedrock
  # inference profiles split the cost by workflow.
  workflow_tag_key                  = var.workflow_tag_key
  enable_bedrock_inference_profiles = var.enable_bedrock_inference_profiles

  # Secret inputs are `sensitive = true, ephemeral = true` (an ephemeral root variable can
  # only be passed to an ephemeral module variable) and feed only
  # aws_secretsmanager_secret_version.secret_string_wo, versioned by
  # secret_values_version.
  # An ephemeral value cannot drive count/for_each, so whether the versions exist
  # is the plain bool manage_secret_values (plan section 5).
  manage_secret_values  = var.manage_secret_values
  mimir_api_key         = var.mimir_api_key
  saga_api_key          = var.saga_api_key
  saga_api_url          = var.saga_api_url
  secret_values_version = var.secret_values_version

  # Existing secrets by ARN replace the ones above (none created, values unused).
  mimir_api_key_secret_arn = var.mimir_api_key_secret_arn
  saga_api_key_secret_arn  = var.saga_api_key_secret_arn
  saga_api_url_secret_arn  = var.saga_api_url_secret_arn
  kms_key_arns             = var.kms_key_arns

  # force_destroy also empties buckets and ECR and deletes secrets at once.
  force_destroy = var.force_destroy
}

locals {
  tags = merge({ Project = "mimir-saga-ai-media-pipelines" }, var.tags)

  # Step 1 (artifact_version = null) creates only the artifact bucket, ECR
  # repositories and CodeBuild projects. Step 2 builds a version. Step 3 sets
  # artifact_version and creates the pipeline from that build.
  deploy_pipeline = var.artifact_version != null
}

module "artifacts" {
  source = "../../modules/artifacts"

  name_prefix   = var.name_prefix
  tags          = local.tags
  force_destroy = var.force_destroy

  # Repository and ref the CodeBuild project checks out by default (each build
  # can override SOURCE_VERSION / ARTIFACT_VERSION when started).
  source_repository_url = var.source_repository_url
  source_version        = var.source_version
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
  rough_cut_embed_concurrency = var.rough_cut_embed_concurrency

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

  # force_destroy also empties buckets and ECR and deletes secrets at once.
  force_destroy = var.force_destroy
}

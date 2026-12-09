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
  # CONTRACT-GAP: the artifacts module (stream B) inputs are not in the contract
  # yet. Expected: name_prefix, tags, force_destroy, and optionally the source
  # repository URL the CodeBuild project checks out (default: the public repo).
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
  # CONTRACT-GAP: images are named in the manifest by repository_url + tag/digest.
  # If the pipeline module also needs the repository URLs (stream D stub asks for
  # local.image_repository_urls), it should take them from the manifest, not as a
  # separate input, so this root stays two inputs wide.

  mimir_instance       = var.mimir_instance
  mimir_allowed_tenant = var.mimir_allowed_tenant
  # CONTRACT-GAP: the module defaults issuer/audience to "" (check disabled);
  # plan section 5 derives them from the Mimir instance when unset, as deploy.sh
  # does. Until it does, set them here.
  mimir_allowed_issuer        = var.mimir_allowed_issuer
  mimir_allowed_audience      = var.mimir_allowed_audience
  manage_account_settings     = var.manage_account_settings
  register_mimir_integrations = var.register_mimir_integrations
  mimir_action_suffix         = var.mimir_action_suffix

  # CONTRACT-GAP: names of the secret inputs. The module variables must be
  # declared `sensitive = true, ephemeral = true` (an ephemeral root variable can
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

  # CONTRACT-GAP: force_destroy is expected to cover buckets and to set
  # recovery_window_in_days = 0 on secrets (plan section 7).
  force_destroy = var.force_destroy
}

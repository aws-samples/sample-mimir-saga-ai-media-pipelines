data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_partition" "current" {}

# Manifest written by scripts/build-artifacts.sh to <artifact_version>/manifest.json.
data "aws_s3_object" "manifest" {
  count  = var.artifact_manifest == null ? 1 : 0
  bucket = var.artifact_bucket
  key    = "${var.artifact_version}/manifest.json"
}

locals {
  manifest = var.artifact_manifest != null ? var.artifact_manifest : jsondecode(data.aws_s3_object.manifest[0].body)

  # Same rule as lib/mimir-api-base.ts: trimmed and lowercased, blank means us.
  # One base for every Lambda and runtime that calls Mimir, the integration
  # registration and the JWT issuer discovery (mimir_auth.tf).
  mimir_instance = lower(trimspace(var.mimir_instance)) == "" ? "us" : lower(trimspace(var.mimir_instance))
  mimir_api_base = "https://${local.mimir_instance}.mjoll.no"

  embeddings_filter_enabled = var.embeddings_filter_field != ""

  # Same rule as lib/infrastructure-stack.ts: trimmed, blank means the default.
  mimir_raw_content_type_value         = trimspace(var.mimir_raw_content_type_value) == "" ? "raw" : trimspace(var.mimir_raw_content_type_value)
  mimir_social_post_content_type_value = trimspace(var.mimir_social_post_content_type_value) == "" ? "02_social_post" : trimspace(var.mimir_social_post_content_type_value)

  lottie_templates_dir = coalesce(var.lottie_templates_dir, "${path.module}/../../../graphics/templates")
}

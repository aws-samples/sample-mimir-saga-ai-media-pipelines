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

  mimir_api_base = "https://${var.mimir_instance}.mjoll.no"

  embeddings_filter_enabled = var.embeddings_filter_field != ""

  lottie_templates_dir = coalesce(var.lottie_templates_dir, "${path.module}/../../../graphics/templates")
}

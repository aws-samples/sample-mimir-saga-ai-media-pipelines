# Lambda layers. CDK FfmpegLayer: static FFmpeg build, from the artifacts
# manifest (layers["ffmpeg-layer"], the key scripts/build-artifacts.sh writes). The CDK AwsCli layer only served the bucket
# deployment plumbing and is not translated.

locals {
  layer_definitions = {
    "ffmpeg-layer" = {
      layer_name          = "ffmpeg-static"
      description         = "Static FFmpeg build for CMAF conversion and keyframe extraction"
      compatible_runtimes = ["nodejs24.x"]
    }
  }
}

resource "aws_lambda_layer_version" "this" {
  for_each = local.layer_definitions

  # CDK names this layer without the product prefix; the prefix is added so two
  # deployments in one account keep separate version streams.
  layer_name          = "${var.name_prefix}-${each.value.layer_name}"
  description         = each.value.description
  compatible_runtimes = each.value.compatible_runtimes
  s3_bucket           = var.artifact_bucket
  s3_key              = local.manifest.layers[each.key].s3_key
  source_code_hash    = local.manifest.layers[each.key].sha256_b64
}

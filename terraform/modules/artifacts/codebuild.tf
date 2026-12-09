resource "aws_cloudwatch_log_group" "build" {
  name              = "/aws/codebuild/${local.project_name}"
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

# Batch builds need a source provider (NO_SOURCE fails at DOWNLOAD_BATCHSPEC),
# so the project source is a small zip in the artifact bucket that holds only
# the buildspec. The repository itself is fetched inside each job from the
# public URL, so the project needs no source credentials.
data "archive_file" "buildspec" {
  type        = "zip"
  output_path = "${path.root}/.terraform/tmp/${local.project_name}-buildspec.zip"

  source {
    content  = local.buildspec
    filename = "buildspec.yml"
  }
}

resource "aws_s3_object" "buildspec" {
  bucket      = aws_s3_bucket.artifacts.id
  key         = "_build/buildspec.zip"
  source      = data.archive_file.buildspec.output_path
  source_hash = data.archive_file.buildspec.output_base64sha256
  tags        = local.tags
}

# One project, run as a batch (aws codebuild start-build-batch): the batch
# runs the zips job and one job per image on its own architecture, then the
# manifest job.
resource "aws_codebuild_project" "artifacts" {
  name          = local.project_name
  description   = "Builds Lambda zips, layers and container images for a release version"
  service_role  = aws_iam_role.codebuild.arn
  build_timeout = var.build_timeout_minutes

  source {
    type     = "S3"
    location = "${aws_s3_bucket.artifacts.id}/${aws_s3_object.buildspec.key}"
    # Also inline: a CodePipeline run replaces the source with the repository,
    # which has no buildspec.yml of its own.
    buildspec = local.buildspec
  }

  artifacts {
    type = "NO_ARTIFACTS"
  }

  environment {
    type            = "LINUX_CONTAINER"
    image           = var.x86_build_image
    compute_type    = var.x86_compute_type
    privileged_mode = true

    environment_variable {
      name  = "ARTIFACT_BUCKET"
      value = aws_s3_bucket.artifacts.id
    }
    environment_variable {
      name  = "ARTIFACT_VERSION"
      value = var.source_version
    }
    environment_variable {
      name  = "SOURCE_REPOSITORY_URL"
      value = var.source_repository_url
    }
    environment_variable {
      name  = "SOURCE_VERSION"
      value = var.source_version
    }
    environment_variable {
      name  = "REPOSITORY_URLS"
      value = jsonencode({ for k, r in aws_ecr_repository.images : k => r.repository_url })
    }
    environment_variable {
      name  = "IMAGE_KEYS"
      value = jsonencode(sort(keys(var.images)))
    }
    environment_variable {
      name  = "PRE_PUSH_SCAN_COMMAND"
      value = var.pre_push_scan_command
    }
  }

  build_batch_config {
    service_role    = aws_iam_role.codebuild.arn
    timeout_in_mins = var.build_timeout_minutes * 2
    restrictions {
      maximum_builds_allowed = length(var.images) + 2
      compute_types_allowed  = distinct([var.x86_compute_type, var.arm_compute_type])
    }
  }

  logs_config {
    cloudwatch_logs {
      group_name = aws_cloudwatch_log_group.build.name
    }
  }

  tags = local.tags
}

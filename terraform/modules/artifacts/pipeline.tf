# Optional: build every pushed tag that matches pipeline_tag_patterns. The
# artifact version is the commit id, because a tag trigger exposes no tag-name
# variable to the build.
# shortcut: the version is the commit id, not the tag; when releases must be
# published under their tag name, start the build by hand instead.

data "aws_iam_policy_document" "pipeline_assume" {
  count = var.enable_pipeline ? 1 : 0
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["codepipeline.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "pipeline" {
  count              = var.enable_pipeline ? 1 : 0
  name               = "${local.project_name}-pipeline"
  assume_role_policy = data.aws_iam_policy_document.pipeline_assume[0].json
  tags               = local.tags
}

data "aws_iam_policy_document" "pipeline" {
  count = var.enable_pipeline ? 1 : 0

  statement {
    actions = ["s3:GetObject", "s3:GetObjectVersion", "s3:PutObject"]
    # CodePipeline stores artifacts under the first 20 characters of its name.
    resources = ["${aws_s3_bucket.artifacts.arn}/${substr(local.project_name, 0, 20)}/*"]
  }
  statement {
    actions   = ["s3:GetBucketVersioning", "s3:GetBucketLocation", "s3:ListBucket"]
    resources = [aws_s3_bucket.artifacts.arn]
  }
  statement {
    actions   = ["codeconnections:UseConnection", "codestar-connections:UseConnection"]
    resources = [var.pipeline_connection_arn]
  }
  statement {
    actions   = ["codebuild:StartBuildBatch", "codebuild:BatchGetBuildBatches"]
    resources = [aws_codebuild_project.artifacts.arn]
  }
}

resource "aws_iam_role_policy" "pipeline" {
  count  = var.enable_pipeline ? 1 : 0
  name   = "pipeline"
  role   = aws_iam_role.pipeline[0].id
  policy = data.aws_iam_policy_document.pipeline[0].json
}

resource "aws_codepipeline" "artifacts" {
  count         = var.enable_pipeline ? 1 : 0
  name          = local.project_name
  role_arn      = aws_iam_role.pipeline[0].arn
  pipeline_type = "V2"

  artifact_store {
    type     = "S3"
    location = aws_s3_bucket.artifacts.id
  }

  trigger {
    provider_type = "CodeStarSourceConnection"
    git_configuration {
      source_action_name = "Source"
      push {
        tags {
          includes = var.pipeline_tag_patterns
        }
      }
    }
  }

  stage {
    name = "Source"
    action {
      name             = "Source"
      category         = "Source"
      owner            = "AWS"
      provider         = "CodeStarSourceConnection"
      version          = "1"
      namespace        = "SourceVariables"
      output_artifacts = ["source"]
      configuration = {
        ConnectionArn    = var.pipeline_connection_arn
        FullRepositoryId = var.pipeline_repository_id
        BranchName       = "main"
      }
    }
  }

  stage {
    name = "Build"
    action {
      name            = "Build"
      category        = "Build"
      owner           = "AWS"
      provider        = "CodeBuild"
      version         = "1"
      input_artifacts = ["source"]
      configuration = {
        ProjectName  = aws_codebuild_project.artifacts.name
        BatchEnabled = "true"
        EnvironmentVariables = jsonencode([
          { name = "ARTIFACT_VERSION", value = "#{SourceVariables.CommitId}", type = "PLAINTEXT" },
          { name = "SOURCE_VERSION", value = "#{SourceVariables.CommitId}", type = "PLAINTEXT" },
        ])
      }
    }
  }

  tags = local.tags
}

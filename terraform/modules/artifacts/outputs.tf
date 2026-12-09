output "bucket_id" {
  description = "Artifact bucket name. Pass it to the pipeline module as artifact_bucket."
  value       = aws_s3_bucket.artifacts.id
}

output "bucket_arn" {
  description = "Artifact bucket ARN."
  value       = aws_s3_bucket.artifacts.arn
}

output "image_repository_urls" {
  description = "ECR repository URL per image key."
  value       = { for k, r in aws_ecr_repository.images : k => r.repository_url }
}

output "codebuild_project_names" {
  description = "CodeBuild project(s) that build a version. Start one with aws codebuild start-build-batch."
  value       = [aws_codebuild_project.artifacts.name]
}

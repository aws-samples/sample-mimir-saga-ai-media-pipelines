output "artifact_bucket" {
  description = "S3 bucket holding the built artifacts (<version>/lambda, <version>/layers, <version>/manifest.json)."
  value       = module.artifacts.bucket_id
}

output "codebuild_project_names" {
  description = "CodeBuild projects that build a release version: start each with aws codebuild start-build --source-version <tag>."
  value       = module.artifacts.codebuild_project_names
}

output "image_repository_urls" {
  description = "ECR repositories the build pushes images to, by image key."
  value       = module.artifacts.image_repository_urls
}

output "pipeline" {
  description = "Outputs of the pipeline module (null until artifact_version is set)."
  value       = local.deploy_pipeline ? module.pipeline[0] : null
}

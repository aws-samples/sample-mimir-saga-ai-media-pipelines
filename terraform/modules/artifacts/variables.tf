variable "name_prefix" {
  description = "Prefix for every physical name (bucket, repositories, projects, roles). Up to 32 characters; a bucket name over 63 characters is shortened deterministically."
  type        = string
  default     = "msai"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,30}[a-z0-9]$", var.name_prefix))
    error_message = "name_prefix must be 2-32 lowercase letters, digits or '-', starting with a letter and not ending with '-'."
  }
}

variable "tags" {
  description = "Tags set on every taggable resource."
  type        = map(string)
  default     = {}
}

variable "source_repository_url" {
  description = "Public Git repository the build checks out (HTTPS, no credentials)."
  type        = string
  default     = "https://github.com/aws-samples/sample-mimir-saga-ai-media-pipelines.git"

  validation {
    condition     = can(regex("^https://", var.source_repository_url))
    error_message = "source_repository_url must be an https:// URL."
  }
}

variable "source_version" {
  description = "Tag, branch or commit to build by default, e.g. \"v1.2.0\". Also the default artifact version; override ARTIFACT_VERSION and SOURCE_VERSION when starting a build."
  type        = string

  validation {
    condition     = can(regex("^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$", var.source_version))
    error_message = "source_version must be a Git ref of letters, digits, '.', '_', '/' or '-'."
  }
}

variable "force_destroy" {
  description = "Let terraform destroy delete the artifact bucket and repositories with their contents."
  type        = bool
  default     = false
}

variable "log_bucket_id" {
  description = "Bucket for S3 server access logs of the artifact bucket. Null turns access logging off."
  type        = string
  default     = null
}

variable "log_prefix" {
  description = "Key prefix for the access logs in log_bucket_id."
  type        = string
  default     = "s3-access/artifacts/"
}

variable "noncurrent_version_expiration_days" {
  description = "Days after which overwritten or deleted artifact versions are removed."
  type        = number
  default     = 90
}

variable "images" {
  description = "Container images to build: key -> Docker build context (repository-relative path) and CPU architecture (arm64 or x86_64)."
  type = map(object({
    context      = string
    architecture = string
  }))
  default = {
    "rough-cut-agent"          = { context = "agents/rough-cut-agent", architecture = "arm64" }
    "xml-processor-agent"      = { context = "agents/xml-processor-agent", architecture = "arm64" }
    "mimir-mcp-server"         = { context = "agents/mimir-mcp-server", architecture = "arm64" }
    "graphics-overlay-handler" = { context = "lambda/graphics-overlay-handler", architecture = "x86_64" }
  }

  validation {
    condition     = alltrue([for k, v in var.images : contains(["arm64", "x86_64"], v.architecture) && can(regex("^[a-z0-9][a-z0-9-]{0,40}$", k))])
    error_message = "Each image key must be lowercase letters, digits or '-' and each architecture arm64 or x86_64."
  }
}

variable "exclude_images" {
  description = "Image keys of var.images not to build, for example [\"xml-processor-agent\"] when the pipeline module runs with enable_saga_feeds = false."
  type        = list(string)
  default     = []
}

variable "image_retention_count" {
  description = "Images kept per repository; older ones are expired."
  type        = number
  default     = 10
}

variable "pre_push_scan_command" {
  description = "Optional shell command run before each image push, with IMAGE_REF set to the local image. A non-zero exit stops the build. Runs as shell code in the build container: set it only from trusted configuration."
  type        = string
  default     = ""
}

variable "x86_compute_type" {
  description = "CodeBuild compute type for the x86_64 jobs."
  type        = string
  default     = "BUILD_GENERAL1_MEDIUM"
}

variable "arm_compute_type" {
  description = "CodeBuild compute type for the arm64 jobs (BUILD_GENERAL1_SMALL or BUILD_GENERAL1_LARGE)."
  type        = string
  default     = "BUILD_GENERAL1_LARGE"
}

variable "x86_build_image" {
  description = "CodeBuild image for the x86_64 jobs."
  type        = string
  default     = "aws/codebuild/amazonlinux-x86_64-standard:5.0"
}

variable "arm_build_image" {
  description = "CodeBuild image for the arm64 jobs."
  type        = string
  default     = "aws/codebuild/amazonlinux-aarch64-standard:3.0"
}

variable "build_timeout_minutes" {
  description = "Timeout of each build job."
  type        = number
  default     = 60
}

variable "log_retention_days" {
  description = "Retention of the CodeBuild log group."
  type        = number
  default     = 30
}

variable "enable_pipeline" {
  description = "Create a CodePipeline that runs the build when the source repository changes. Off by default: start builds yourself."
  type        = bool
  default     = false
}

variable "pipeline_connection_arn" {
  description = "CodeConnections (CodeStar) connection to the source repository host. Required when enable_pipeline is true."
  type        = string
  default     = null

  validation {
    condition     = !var.enable_pipeline || var.pipeline_connection_arn != null
    error_message = "enable_pipeline needs pipeline_connection_arn."
  }
}

variable "pipeline_repository_id" {
  description = "Repository for the pipeline source, \"owner/name\". Required when enable_pipeline is true."
  type        = string
  default     = null
  validation {
    condition     = !var.enable_pipeline || var.pipeline_repository_id != null
    error_message = "enable_pipeline needs pipeline_repository_id (\"owner/name\")."
  }
}

variable "pipeline_tag_patterns" {
  description = "Git tags that start the pipeline."
  type        = list(string)
  default     = ["v*"]
}

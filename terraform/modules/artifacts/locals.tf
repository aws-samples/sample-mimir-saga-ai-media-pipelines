locals {
  # var.images without var.exclude_images.
  images = { for k, v in var.images : k => v if !contains(var.exclude_images, k) }
}

data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_partition" "current" {}

locals {
  tags       = var.tags
  account_id = data.aws_caller_identity.current.account_id
  region     = data.aws_region.current.region
  partition  = data.aws_partition.current.partition

  bucket_full = "${var.name_prefix}-artifacts-${local.account_id}-${local.region}"
  # S3 bucket names are capped at 63 characters; a long prefix gets a stable hash.
  bucket_name  = length(local.bucket_full) <= 63 ? local.bucket_full : "${substr(local.bucket_full, 0, 54)}-${substr(sha1(local.bucket_full), 0, 8)}"
  project_name = "${var.name_prefix}-artifacts"

  job_script = file("${path.module}/codebuild-job.sh")

  # One batch job per image, one for the zips, and a final manifest job that
  # waits for all of them.
  image_jobs = [
    for key in sort(keys(local.images)) : {
      identifier = "image_${replace(key, "-", "_")}"
      env = {
        type            = local.images[key].architecture == "arm64" ? "ARM_CONTAINER" : "LINUX_CONTAINER"
        image           = local.images[key].architecture == "arm64" ? var.arm_build_image : var.x86_build_image
        compute-type    = local.images[key].architecture == "arm64" ? var.arm_compute_type : var.x86_compute_type
        privileged-mode = true
        variables = {
          JOB           = "image"
          IMAGE_KEY     = key
          IMAGE_CONTEXT = local.images[key].context
        }
      }
    }
  ]
  x86_env = {
    type         = "LINUX_CONTAINER"
    image        = var.x86_build_image
    compute-type = var.x86_compute_type
  }

  buildspec = yamlencode({
    # A number: CodeBuild rejects the quoted string yamlencode writes for "0.2".
    version = 0.2
    batch = {
      fast-fail = true
      build-graph = concat(
        [{ identifier = "zips", env = merge(local.x86_env, { variables = { JOB = "zips" } }) }],
        local.image_jobs,
        [{
          identifier = "manifest"
          depend-on  = concat(["zips"], [for j in local.image_jobs : j.identifier])
          env        = merge(local.x86_env, { variables = { JOB = "manifest" } })
        }],
      )
    }
    phases = {
      build = {
        commands = [
          "cat > /tmp/codebuild-job.sh <<'CODEBUILD_JOB_EOF'\n${local.job_script}\nCODEBUILD_JOB_EOF",
          "bash /tmp/codebuild-job.sh",
        ]
      }
    }
  })
}

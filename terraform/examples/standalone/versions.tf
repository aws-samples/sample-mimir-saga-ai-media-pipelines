terraform {
  # 1.11 adds write-only attributes (secret_string_wo) and ephemeral variables.
  required_version = ">= 1.11"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.73.0, < 7.0"
    }
  }

  # No backend block: state uses the default local backend (terraform.tfstate in
  # this directory). For a shared deployment, add a remote backend (S3 with
  # use_lockfile, or HCP Terraform). Leaving it out also keeps terraform test,
  # which calls this root as a module, free of backend warnings.
}

provider "aws" {
  region = var.region

  default_tags {
    tags = local.tags
  }
}

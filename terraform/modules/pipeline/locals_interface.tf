# Cross-file interface of the pipeline module (contract: stream C defines these).
# Every map is keyed by the resource key described in MAPPING.md.

locals {
  tags       = merge(var.tags, local.workflow_tags["shared"])
  account_id = data.aws_caller_identity.current.account_id
  region     = data.aws_region.current.region
  partition  = data.aws_partition.current.partition
  dns_suffix = data.aws_partition.current.dns_suffix

  lambda_arns  = { for k, f in aws_lambda_function.this : k => f.arn }
  lambda_names = { for k, f in aws_lambda_function.this : k => f.function_name }

  # .bucket, not .id: the same value once created, but known at plan (and in a
  # mocked plan), so the CI drift check can compare the definitions that use it.
  bucket_names = { for k, b in aws_s3_bucket.this : k => b.bucket }
  bucket_arns  = { for k, b in aws_s3_bucket.this : k => b.arn }

  table_names = { for k, t in aws_dynamodb_table.this : k => t.name }
  table_arns  = { for k, t in aws_dynamodb_table.this : k => t.arn }

  # Created secrets plus the existing ones given by ARN (feeds.tf).
  secret_arns = merge(
    { for k, s in aws_secretsmanager_secret.this : k => s.arn },
    local.existing_secret_arns,
  )

  ssm_parameter_names = { for k, p in aws_ssm_parameter.this : k => p.name }

  # Name-derived so Lambda env vars and the SSM parameter need no resource reference.
  vector_bucket_name = (length(local.vector_bucket_full_name) <= 63 ? local.vector_bucket_full_name : "${substr(local.vector_bucket_full_name, 0, 54)}-${substr(sha1(local.vector_bucket_full_name), 0, 8)}")

  api_urls = { for k, s in aws_api_gateway_stage.this : k => s.invoke_url }

  # Container images by image key, from the artifacts manifest. Digest-pinned
  # when the manifest has a digest, else tag-pinned.
  image_repository_urls = { for k, i in local.manifest.images : k => i.repository_url }
  image_uris = {
    for k, i in local.manifest.images : k => (
      try(i.digest, null) != null ? "${i.repository_url}@${i.digest}" : "${i.repository_url}:${i.tag}"
    )
  }

}

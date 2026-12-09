# Cross-file interface of the pipeline module (contract: stream C defines these).
# Every map is keyed by the resource key described in MAPPING.md.

locals {
  tags       = var.tags
  account_id = data.aws_caller_identity.current.account_id
  region     = data.aws_region.current.region
  partition  = data.aws_partition.current.partition
  dns_suffix = data.aws_partition.current.dns_suffix

  lambda_arns        = { for k, f in aws_lambda_function.this : k => f.arn }
  lambda_names       = { for k, f in aws_lambda_function.this : k => f.function_name }
  lambda_invoke_arns = { for k, f in aws_lambda_function.this : k => f.invoke_arn }
  lambda_role_arns   = { for k, r in aws_iam_role.lambda : k => r.arn }

  bucket_names = { for k, b in aws_s3_bucket.this : k => b.id }
  bucket_arns  = { for k, b in aws_s3_bucket.this : k => b.arn }

  table_names = { for k, t in aws_dynamodb_table.this : k => t.name }
  table_arns  = { for k, t in aws_dynamodb_table.this : k => t.arn }

  secret_arns = { for k, s in aws_secretsmanager_secret.this : k => s.arn }

  ssm_parameter_names = { for k, p in aws_ssm_parameter.this : k => p.name }

  # Name-derived so Lambda env vars and the SSM parameter need no resource reference.
  vector_bucket_name = "${var.name_prefix}-video-embeddings-${local.account_id}"
  vector_index_arns  = { for k, i in aws_s3vectors_index.this : k => i.index_arn }

  api_urls = { for k, s in aws_api_gateway_stage.this : k => s.invoke_url }

  # API Gateway access log groups (state machine log groups are stream D's).
  log_group_arns  = { for k, g in aws_cloudwatch_log_group.this : k => g.arn }
  log_group_names = { for k, g in aws_cloudwatch_log_group.this : k => g.name }

  layer_arns = { for k, l in aws_lambda_layer_version.this : k => l.arn }

  service_role_arns = { for k, r in aws_iam_role.service : k => r.arn }

  # Container images by image key, from the artifacts manifest. Digest-pinned
  # when the manifest has a digest, else tag-pinned.
  image_repository_urls = { for k, i in local.manifest.images : k => i.repository_url }
  image_uris = {
    for k, i in local.manifest.images : k => (
      try(i.digest, null) != null ? "${i.repository_url}@${i.digest}" : "${i.repository_url}:${i.tag}"
    )
  }

  # For depends_on in registration.tf: the Mimir key and webhook token must be
  # written before the registration Lambda runs.
  secret_version_ids = concat(
    aws_secretsmanager_secret_version.mimir_api_key[*].id,
    [aws_secretsmanager_secret_version.mimir_webhook_token.id],
  )
}

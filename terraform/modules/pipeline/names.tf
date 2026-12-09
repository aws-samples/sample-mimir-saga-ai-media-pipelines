# Physical names that can outgrow their AWS limit when name_prefix is long.
#
# A name within its limit is used as is. A longer one keeps its first
# (limit - 9) characters and ends in "-" (or "_" for AgentCore) plus the first
# 8 hex characters of the full name's SHA-1, so it stays unique and does not
# change between plans. With a prefix of 10 characters or fewer nothing is
# shortened, and names match the CDK app's names suffix for suffix (which
# scripts/tf-parity.js relies on).
#
# Limits: Lambda function and IAM role 64, EventBridge rule 64, S3 bucket 63,
# S3 Vectors bucket 63, Step Functions state machine 80, AgentCore runtime and
# memory 48, CloudWatch Logs delivery source/destination 60, Cognito domain 63.

locals {
  lambda_full_names = { for k, _ in local.lambda_definitions : k => "${var.name_prefix}-${k}" }
  # Function name, and the name of its execution role (same string, same limit).
  lambda_function_names = {
    for k, n in local.lambda_full_names : k => length(n) <= 64 ? n : "${substr(n, 0, 55)}-${substr(sha1(n), 0, 8)}"
  }

  service_role_full_names = { for k, _ in local.service_roles : k => "${var.name_prefix}-${k}" }
  service_role_names = {
    for k, n in local.service_role_full_names : k => length(n) <= 64 ? n : "${substr(n, 0, 55)}-${substr(sha1(n), 0, 8)}"
  }

  bucket_full_names = { for k, _ in local.bucket_definitions : k => "${var.name_prefix}-${k}-${local.account_id}-${local.region}" }
  bucket_physical_names = {
    for k, n in local.bucket_full_names : k => length(n) <= 63 ? n : "${substr(n, 0, 54)}-${substr(sha1(n), 0, 8)}"
  }

  vector_bucket_full_name = "${var.name_prefix}-video-embeddings-${local.account_id}"
  bedrock_logs_full_name  = "${var.name_prefix}-bedrock-logs-${local.account_id}-${local.region}"
  cognito_domain_full     = "${var.name_prefix}-mcp-gateway-${local.account_id}"
  agent_memory_full_name  = "${local.agentcore_name_prefix}_shared_memory"
}

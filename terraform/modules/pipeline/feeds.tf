# Saga wire feeds switch (var.enable_saga_feeds, CDK context enableSagaFeeds).
#
# false leaves out everything only the feeds use: the CDK SagaFeedsStack (feed
# source and processed buckets, ingestion state machine and its EventBridge
# rule, its eight Lambdas and Saga secret pair), the CoreStack feed-items
# table and its SSM parameter, the feeds webhook state machine with
# /webhook/item-create and /webhook/item-change and their Lambdas, the
# xml-processor-agent runtime and the agent role's saga-feeds-* S3 grant.
# Shared resources stay: the webhook API (/webhook/item-embed), the Mimir and
# Saga secrets, the AgentCore memory and the other agents.
#
# The generated maps are defined as <name>_all and filtered here. Entries that
# are themselves dropped read feeds resources through the feeds_* lookups
# below, which give "" when the resource does not exist, so a dropped entry
# never fails on a missing key. Nothing that stays may read them.

locals {
  saga_feeds_keys = {
    lambda = [
      "move-file-to-processed",
      "parse-xml-feeddata",
      "get-agentcore-parameters",
      "invoke-xml-processor-agent",
      "mimir-asset-handler",
      "mimir-details-handler",
      "update-mimir-title",
      "saga-feed-handler",
      "item-create-webhook",
      "item-change-webhook",
    ]
    bucket        = ["saga-feeds-abc-source", "saga-feeds-fox-source", "saga-feeds-processed"]
    table         = ["saga-feed-items"]
    secret        = ["saga-feeds-saga-api-key", "saga-feeds-saga-api-url"]
    state_machine = ["saga-feeds-webhook", "saga-feeds-ingestion-state-machine"]
    ssm           = ["saga-feeds/dynamodb/table-name"]
    service_role  = ["api-gateway-step-functions-role", "saga-feeds-ingestion-state-machine-events-role"]
    api_resource  = ["item-change-webhook-api:/webhook/item-change", "item-change-webhook-api:/webhook/item-create"]
    agent         = ["xml-processor-agent"]
  }

  # Keys left out, per kind: none while feeds are on.
  feeds_off = { for kind, keys in local.saga_feeds_keys : kind => var.enable_saga_feeds ? [] : keys }

  lambda_definitions       = { for k, v in local.lambda_definitions_all : k => v if !contains(local.feeds_off.lambda, k) }
  lambda_managed_policies  = { for k, v in local.lambda_managed_policies_all : k => v if !contains(local.feeds_off.lambda, k) }
  lambda_policy_documents  = { for k, v in local.lambda_policy_documents_all : k => v if !contains(local.feeds_off.lambda, k) }
  lambda_permissions       = { for k, v in local.lambda_permissions_all : k => v if !contains(local.feeds_off.lambda, v.function) }
  bucket_definitions       = { for k, v in local.bucket_definitions_all : k => v if !contains(local.feeds_off.bucket, k) }
  bucket_policy_statements = { for k, v in local.bucket_policy_statements_all : k => v if !contains(local.feeds_off.bucket, k) }
  table_definitions        = { for k, v in { "saga-feed-items" = { hash_key = "title" } } : k => v if !contains(local.feeds_off.table, k) }
  ssm_parameters           = { for k, v in local.ssm_parameters_all : k => v if !contains(local.feeds_off.ssm, k) }
  service_roles            = { for k, v in local.service_roles_all : k => v if !contains(local.feeds_off.service_role, k) }
  sfn_role_statements      = { for k, v in local.sfn_role_statements_all : k => v if !contains(local.feeds_off.state_machine, k) }
  api_resources            = { for k, v in local.api_resources_all : k => v if !contains(local.feeds_off.api_resource, k) }
  api_methods              = { for k, v in local.api_methods_all : k => v if !contains(local.feeds_off.api_resource, v.resource) }
  agent_runtimes           = { for k, v in local.agent_runtimes_all : k => v if !contains(local.feeds_off.agent, k) }

  # Names and ARNs stay name-derived for every key; only resources are filtered.
  state_machine_keys = [for k in local.state_machine_keys_all : k if !contains(local.feeds_off.state_machine, k)]

  # Lookups for the feeds-only entries above ("" when feeds are off).
  feeds_bucket_arns  = { for k in local.saga_feeds_keys.bucket : k => try(aws_s3_bucket.this[k].arn, "") }
  feeds_bucket_names = { for k in local.saga_feeds_keys.bucket : k => try(aws_s3_bucket.this[k].bucket, "") }
  feeds_table_names  = { for k in local.saga_feeds_keys.table : k => try(aws_dynamodb_table.this[k].name, "") }
  feeds_table_arns   = { for k in local.saga_feeds_keys.table : k => try(aws_dynamodb_table.this[k].arn, "") }
  feeds_lambda_arns  = { for k in local.saga_feeds_keys.lambda : k => try(aws_lambda_function.this[k].arn, "") }
  feeds_secret_arns  = { for k in local.saga_feeds_keys.secret : k => lookup(local.secret_arns, k, "") }
}

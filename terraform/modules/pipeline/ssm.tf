# SSM String parameters from CDK CoreStack (10), same paths rooted at
# var.ssm_prefix. The 22 AgentCoreStack and 4 McpGatewayStack parameters are
# stream D's (agentcore.tf, mcp_gateway.tf).

resource "aws_ssm_parameter" "this" {
  for_each = local.ssm_parameters

  name        = "${var.ssm_prefix}/${each.key}"
  type        = "String"
  value       = each.value.value
  description = each.value.description
  tags        = local.tags
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
# 10 String parameters, same paths as CDK under var.ssm_prefix. Keys: path without the leading "/".
locals {
  ssm_parameters = {
    "saga-feeds/dynamodb/table-name" = {
      description = "DynamoDB table name for Saga feed items"
      value       = aws_dynamodb_table.this["saga-feed-items"].name
    }
    "fonn-custom-actions/reframe-custom/state-machine-arn" = {
      description = "ARN of the ReframeCustom Step Functions state machine"
      value       = local.state_machine_arns["reframe-custom"]
    }
    "infrastructure/mimir-api-key-arn" = {
      description = "ARN of the Mimir API key secret (for cross-stack reference)"
      value       = aws_secretsmanager_secret.this["mimir-api-key"].arn
    }
    "infrastructure/saga-api-key-arn" = {
      description = "ARN of the Saga API key secret (for cross-stack reference)"
      value       = aws_secretsmanager_secret.this["saga-api-key"].arn
    }
    "infrastructure/saga-api-url-arn" = {
      description = "ARN of the Saga API URL secret (for cross-stack reference)"
      value       = aws_secretsmanager_secret.this["saga-api-url"].arn
    }
    "infrastructure/vector-bucket-name" = {
      description = "S3 Vector Bucket name (for cross-stack reference)"
      value       = local.vector_bucket_name
    }
    "infrastructure/video-staging-bucket-name" = {
      description = "Video staging bucket name (for cross-stack reference)"
      value       = aws_s3_bucket.this["video-embedding-staging"].id
    }
    "infrastructure/media-analysis-bucket-name" = {
      description = "Durable media-analysis bucket name (camera-stability maps, etc.)"
      value       = aws_s3_bucket.this["media-analysis"].id
    }
    "infrastructure/webhook-api-base-url" = {
      description = "Base URL of the Mimir Webhooks API Gateway"
      value       = "https://${aws_api_gateway_rest_api.this["item-change-webhook-api"].id}.execute-api.${local.region}.${local.dns_suffix}/${aws_api_gateway_stage.this["item-change-webhook-api"].stage_name}/"
    }
    "infrastructure/webhook-token-secret-arn" = {
      description = "ARN of the secret Mimir sends in the x-mimir-webhook-token header"
      value       = aws_secretsmanager_secret.this["mimir-webhook-token"].arn
    }
  }
}

# SSM String parameters (CDK: 10 CoreStack, 22 AgentCoreStack, 4 McpGatewayStack).
# Same paths as CDK, rooted at var.ssm_prefix. Values that point at stream D
# resources (AgentCore runtimes/memory, MCP gateway) come from D's interface locals.

resource "aws_ssm_parameter" "this" {
  for_each = local.ssm_parameters

  name        = "${var.ssm_prefix}/${each.key}"
  type        = "String"
  value       = each.value.value
  description = each.value.description
  tags        = local.tags
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
# 36 String parameters, same paths as CDK under var.ssm_prefix. Keys: path without the leading "/".
locals {
  ssm_parameters = {
    "agentcore/shared/memory-id" = {
      description = "Shared AgentCore Memory ID for fonn-group-custom-actions"
      value       = local.agent_memory_id
    }
    "agentcore/shared/memory-execution-role-arn" = {
      description = "Shared AgentCore Memory Execution Role ARN for fonn-group-custom-actions"
      value       = local.agent_memory_execution_role_arn
    }
    "agentcore/xml_processor_agent/memory-id" = {
      description = "AgentCore Memory ID for xml-processor-agent (shared)"
      value       = local.agent_memory_id
    }
    "agentcore/xml_processor_agent/memory-execution-role-arn" = {
      description = "AgentCore Memory Execution Role ARN for xml-processor-agent"
      value       = local.agent_memory_execution_role_arn
    }
    "agentcore/xml_processor_agent/agent-name" = {
      description = "Normalized agent name for xml-processor-agent"
      value       = "xml_processor_agent"
    }
    "agentcore/xml_processor_agent/ecr-repository-uri" = {
      description = "ECR Repository URI for xml-processor-agent"
      value       = local.manifest.images["xml-processor-agent"].repository_url
    }
    "agentcore/xml_processor_agent/codebuild-project-name" = {
      description = "CodeBuild Project Name for xml-processor-agent"
      value       = lookup(var.agent_codebuild_project_names, "xml-processor-agent", "managed-by-artifacts-module")
    }
    "agentcore/xml_processor_agent/runtime-arn" = {
      description = "AgentCore Runtime ARN for xml-processor-agent"
      value       = local.agent_runtime_arns["xml-processor-agent"]
    }
    "agentcore/rough_cut_agent/memory-id" = {
      description = "AgentCore Memory ID for rough-cut-agent (shared)"
      value       = local.agent_memory_id
    }
    "agentcore/rough_cut_agent/memory-execution-role-arn" = {
      description = "AgentCore Memory Execution Role ARN for rough-cut-agent"
      value       = local.agent_memory_execution_role_arn
    }
    "agentcore/rough_cut_agent/agent-name" = {
      description = "Normalized agent name for rough-cut-agent"
      value       = "rough_cut_agent"
    }
    "agentcore/rough_cut_agent/ecr-repository-uri" = {
      description = "ECR Repository URI for rough-cut-agent"
      value       = local.manifest.images["rough-cut-agent"].repository_url
    }
    "agentcore/rough_cut_agent/codebuild-project-name" = {
      description = "CodeBuild Project Name for rough-cut-agent"
      value       = lookup(var.agent_codebuild_project_names, "rough-cut-agent", "managed-by-artifacts-module")
    }
    "agentcore/rough_cut_agent/runtime-arn" = {
      description = "AgentCore Runtime ARN for rough-cut-agent"
      value       = local.agent_runtime_arns["rough-cut-agent"]
    }
    "agentcore/mimir_mcp_server/memory-id" = {
      description = "AgentCore Memory ID for mimir-mcp-server (shared)"
      value       = local.agent_memory_id
    }
    "agentcore/mimir_mcp_server/memory-execution-role-arn" = {
      description = "AgentCore Memory Execution Role ARN for mimir-mcp-server"
      value       = local.agent_memory_execution_role_arn
    }
    "agentcore/mimir_mcp_server/agent-name" = {
      description = "Normalized agent name for mimir-mcp-server"
      value       = "mimir_mcp_server"
    }
    "agentcore/mimir_mcp_server/ecr-repository-uri" = {
      description = "ECR Repository URI for mimir-mcp-server"
      value       = local.manifest.images["mimir-mcp-server"].repository_url
    }
    "agentcore/mimir_mcp_server/codebuild-project-name" = {
      description = "CodeBuild Project Name for mimir-mcp-server"
      value       = lookup(var.agent_codebuild_project_names, "mimir-mcp-server", "managed-by-artifacts-module")
    }
    "agentcore/mimir_mcp_server/runtime-arn" = {
      description = "AgentCore Runtime ARN for mimir-mcp-server"
      value       = local.agent_runtime_arns["mimir-mcp-server"]
    }
    "fonn-custom-actions/agentcore/rough-cut-agent/runtime-arn" = {
      description = "Rough Cut Agent Runtime ARN"
      value       = local.agent_runtime_arns["rough-cut-agent"]
    }
    "fonn-custom-actions/agentcore/mimir-mcp-server/runtime-arn" = {
      description = "Mimir MCP Server Runtime ARN"
      value       = local.agent_runtime_arns["mimir-mcp-server"]
    }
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
    "fonn-custom-actions/mcp-gateway/client-id" = {
      description = "Cognito App Client ID for the MCP Gateway"
      value       = local.mcp_gateway_client_id
    }
    "fonn-custom-actions/mcp-gateway/token-url" = {
      description = "Cognito OAuth token endpoint for the MCP Gateway"
      value       = "https://${local.mcp_gateway_domain}.auth.${local.region}.amazoncognito.com/oauth2/token"
    }
    "fonn-custom-actions/mcp-gateway/scope" = {
      description = "OAuth scope required to invoke MCP tools"
      value       = "mcp-gateway/invoke"
    }
    "fonn-custom-actions/mcp-gateway/url" = {
      description = "MCP Gateway URL"
      value       = local.mcp_gateway_url
    }
  }
}

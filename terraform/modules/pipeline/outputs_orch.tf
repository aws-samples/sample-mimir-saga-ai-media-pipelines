# Interface locals stream C consumes (contract: name-derived, no resource
# references, so Lambda env vars and IAM policies can use them without cycles),
# and the module outputs for orchestration, agents and the MCP gateway.

locals {
  # Keyed by state-machine key (CDK StateMachineName minus "<prefix>-", or the
  # kebab construct id when CDK sets no name).
  state_machine_keys = [
    "summarize-content",
    "chapterize-content",
    "rough-cut-timeline",
    "story-research",
    "saga-feeds-webhook",
    "embed-video-content",
    "vertical-reframe",
    "reframe-with-graphics",
    "reframe-custom",
    "saga-feeds-ingestion-state-machine",
  ]

  state_machine_names = { for k in local.state_machine_keys : k => "${var.name_prefix}-${k}" }

  state_machine_arns = {
    for k, n in local.state_machine_names :
    k => "arn:${local.partition}:states:${local.region}:${local.account_id}:stateMachine:${n}"
  }

  # Runtime ARNs end in a service-generated id (runtime/<name>-<random>), so
  # they cannot be derived from the name. Consumers read them from SSM
  # (local.agentcore_ssm_parameter_names) or use this resource-derived map
  # where no cycle arises.
  # CONTRACT-GAP: the contract asks for name-derived runtime ARNs; that is not
  # possible. Stream C should grant bedrock-agentcore:InvokeAgentRuntime on
  # local.agent_runtime_arn_pattern and pass SSM parameter names, not ARNs.
  agent_runtime_arns        = { for k, r in aws_bedrockagentcore_agent_runtime.this : k => r.agent_runtime_arn }
  agent_runtime_arn_pattern = "arn:${local.partition}:bedrock-agentcore:${local.region}:${local.account_id}:runtime/${local.agentcore_name_prefix}_*"

  # Full SSM names, keyed by the CDK path without its leading "/".
  agentcore_ssm_parameter_names = merge(
    { for k, _ in local.agentcore_ssm : k => "${var.ssm_prefix}/${k}" },
    { for k, _ in local.mcp_gateway_ssm : k => "${var.ssm_prefix}/${k}" },
  )
}

output "state_machine_arns" {
  description = "Step Functions state machine ARNs by key."
  value       = local.state_machine_arns
}

output "agent_runtime_arns" {
  description = "AgentCore runtime ARNs by runtime key."
  value       = local.agent_runtime_arns
}

output "agentcore_memory_arn" {
  description = "Shared AgentCore memory ARN."
  value       = aws_bedrockagentcore_memory.shared.arn
}

output "mcp_gateway_url" {
  description = "AgentCore MCP gateway endpoint (Base URL for Quick Suite)."
  value       = var.enable_mcp_gateway ? aws_bedrockagentcore_gateway.mcp[0].gateway_url : null
}

output "mcp_gateway_cognito_user_pool_id" {
  description = "Cognito user pool that authorizes the MCP gateway."
  value       = var.enable_mcp_gateway ? aws_cognito_user_pool.mcp_gateway[0].id : null
}

output "mcp_gateway_cognito_client_id" {
  description = "Cognito app client id for MCP service-to-service auth. Its secret is not an output."
  value       = var.enable_mcp_gateway ? aws_cognito_user_pool_client.mcp_gateway[0].id : null
}

output "mcp_gateway_token_url" {
  description = "Cognito OAuth token URL for the MCP gateway."
  value       = var.enable_mcp_gateway ? local.mcp_gateway_ssm["fonn-custom-actions/mcp-gateway/token-url"].value : null
}

output "mcp_gateway_scope" {
  description = "OAuth scope to request for the MCP gateway."
  value       = local.mcp_gateway_scope
}

output "mimir_registration_result" {
  description = "Result the registration Lambda returned on the last create/update (custom action and webhook statuses, no secrets)."
  value       = local.mimir_registration_enabled ? aws_lambda_invocation.register_mimir_integrations[0].result : null
}

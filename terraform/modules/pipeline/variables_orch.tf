# Inputs owned by stream D (orchestration, agents, MCP gateway, registration,
# observability). Shared inputs (name_prefix, ssm_prefix, tags, mimir_instance,
# log_retention_days, embeddings and Polly settings) live in variables.tf.

variable "manage_account_settings" {
  description = "Manage account-wide singletons: API Gateway CloudWatch role, Bedrock model invocation logging, X-Ray trace segment destination and indexing rule, the X-Ray Transaction Search log resource policy and log groups. Set false when another stack or team owns them in this account/region."
  type        = bool
  default     = true
}

variable "enable_agent_trace_delivery" {
  description = "Deliver AgentCore runtime traces to X-Ray. Needs X-Ray Transaction Search (trace segment destination CloudWatchLogs) in the account. Null follows manage_account_settings, which sets it up."
  type        = bool
  default     = null
}

variable "alarm_sns_topic_arn" {
  description = "Existing SNS topic for the state machine failure alarms. Null creates a topic <name_prefix>-state-machine-alarms with no subscriptions (CDK: context alarmTopicArn)."
  type        = string
  default     = null
}

variable "xray_indexing_sampling_percentage" {
  description = "X-Ray Transaction Search indexing sampling percentage for the Default indexing rule (manage_account_settings only)."
  type        = number
  default     = 10

  validation {
    condition     = var.xray_indexing_sampling_percentage >= 0 && var.xray_indexing_sampling_percentage <= 100
    error_message = "xray_indexing_sampling_percentage must be between 0 and 100."
  }
}

variable "enable_mcp_gateway" {
  description = "Create the AgentCore MCP gateway, its target and the Cognito user pool that authorizes it."
  type        = bool
  default     = true
}

variable "mcp_gateway_target_name" {
  description = "Name of the MCP gateway target. MCP clients see every tool as \"<target name>___<tool>\", so the default matches the CDK deployment's tool names. Target names only need to be unique within one gateway, and each deployment has its own gateway."
  type        = string
  default     = "MimirSagaMcpServer"

  validation {
    condition     = can(regex("^([0-9a-zA-Z][-]?){1,100}$", var.mcp_gateway_target_name))
    error_message = "mcp_gateway_target_name must be 1-100 letters or digits, optionally separated by single hyphens."
  }
}

variable "cognito_domain_prefix" {
  description = "Cognito hosted domain prefix for the MCP gateway token endpoint. Null uses \"<name_prefix>-mcp-gateway-<account id>\". Must be globally unique within the region."
  type        = string
  default     = null
}

variable "agent_model_id" {
  description = "Bedrock model the Rough Cut agent plans with (CDK agentModelId, deploy pipeline AgentModelId): us.anthropic.claude-sonnet-4-6 (Claude Sonnet 4.6, default), us.anthropic.claude-sonnet-5-5 (Claude Sonnet 5.5), us.anthropic.claude-haiku-5-5 (Claude Haiku 5.5), us.amazon.ergo-1.0 (Amazon Ergo 1.0; the account needs Bedrock access to Ergo) or us.anthropic.claude-opus-5-5 (Claude Opus 5.5)."
  type        = string
  default     = "us.anthropic.claude-sonnet-4-6"

  validation {
    condition     = contains(["us.anthropic.claude-sonnet-4-6", "us.anthropic.claude-sonnet-5-5", "us.anthropic.claude-haiku-5-5", "us.amazon.ergo-1.0", "us.anthropic.claude-opus-5-5"], var.agent_model_id)
    error_message = "agent_model_id must be us.anthropic.claude-sonnet-4-6, us.anthropic.claude-sonnet-5-5, us.anthropic.claude-haiku-5-5, us.amazon.ergo-1.0 or us.anthropic.claude-opus-5-5."
  }
}

variable "agent_memory_event_expiry_days" {
  description = "Event expiry for the shared AgentCore memory, in days."
  type        = number
  default     = 365
}

variable "register_mimir_integrations" {
  description = "Register the Mimir custom actions and webhooks with the registration Lambda (create/update on apply, delete on destroy). Needs the Mimir API key secret to hold a value."
  type        = bool
  default     = true
}

variable "mimir_action_suffix" {
  description = "Suffix appended to the Mimir custom action externalIds and labels and to the embed webhook labels, so a second copy of this stack can register into the same Mimir tenant without overwriting the first. Empty keeps the CDK names."
  type        = string
  default     = ""

  validation {
    condition     = can(regex("^[a-z0-9-]*$", var.mimir_action_suffix))
    error_message = "mimir_action_suffix may contain only lowercase letters, digits and hyphens."
  }
}

variable "mimir_registration_trigger" {
  description = "Change this value to re-run the Mimir registration without any other change (the CDK app re-registers on every deploy)."
  type        = string
  default     = ""
}

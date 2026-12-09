# TEMPORARY STUB (stream C). Delete at integration: stream D's
# outputs_orch.tf defines the real locals below. It exists only so the core
# files validate on their own.
#
# Keys: state machines = CDK StateMachineName minus "<prefix>-", or the
# kebab-case construct id when CDK sets no name (saga-feeds-ingestion-state-machine).
# CONTRACT-GAP: AgentCore runtime ARNs carry a generated suffix, so they cannot
# be name-derived; D should expose the resource attribute (no cycle: runtimes do
# not depend on core Lambdas). The memory id, memory execution role and MCP
# gateway values below are also needed by ssm.tf and are not in the contract.

locals {
  state_machine_arns = {
    for k in [
      "summarize-content", "chapterize-content", "rough-cut-timeline", "story-research",
      "saga-feeds-webhook", "embed-video-content", "vertical-reframe", "reframe-with-graphics",
      "reframe-custom", "saga-feeds-ingestion-state-machine",
    ] : k => "arn:${local.partition}:states:${local.region}:${local.account_id}:stateMachine:${var.name_prefix}-${k}"
  }

  agent_runtime_arns = {
    for k in ["xml-processor-agent", "rough-cut-agent", "mimir-mcp-server"] :
    k => "arn:${local.partition}:bedrock-agentcore:${local.region}:${local.account_id}:runtime/${replace(k, "-", "_")}-stub"
  }

  agent_memory_id                 = "stub-memory-id"
  agent_memory_execution_role_arn = "arn:${local.partition}:iam::${local.account_id}:role/${var.name_prefix}-agentcore-memory-execution"
  mcp_gateway_client_id           = "stub-client-id"
  mcp_gateway_domain              = "${var.name_prefix}-mcp-gateway-${local.account_id}"
  mcp_gateway_url                 = "https://stub.gateway.bedrock-agentcore.${local.region}.amazonaws.com/mcp"
}

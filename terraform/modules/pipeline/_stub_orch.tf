# TEMPORARY STUB (stream C). DELETE AT INTEGRATION: stream D defines all of
# this in outputs_orch.tf, agentcore.tf, observability.tf and variables_orch.tf
# (tf/pipeline-orch 0636e8b). It exists only so the core files validate alone.

variable "manage_account_settings" {
  type    = bool
  default = true
}

resource "aws_api_gateway_account" "this" {
  count = var.manage_account_settings ? 1 : 0
}

locals {
  state_machine_arns = {
    for k in [
      "summarize-content", "chapterize-content", "rough-cut-timeline", "story-research",
      "saga-feeds-webhook", "embed-video-content", "vertical-reframe", "reframe-with-graphics",
      "reframe-custom", "saga-feeds-ingestion-state-machine",
    ] : k => "arn:${local.partition}:states:${local.region}:${local.account_id}:stateMachine:${var.name_prefix}-${k}"
  }

  agentcore_ssm_parameter_names = {
    for k in [
      "agentcore/shared/memory-id",
      "agentcore/xml_processor_agent/runtime-arn",
      "fonn-custom-actions/agentcore/rough-cut-agent/runtime-arn",
    ] : k => "${var.ssm_prefix}/${k}"
  }
}

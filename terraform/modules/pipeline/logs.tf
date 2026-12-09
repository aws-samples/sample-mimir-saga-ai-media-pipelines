# API Gateway access log groups. CDK lets CloudFormation name them; here they
# are /aws/vendedlogs/<prefix>/<key>. The state machine log groups are stream
# D's (stepfunctions.tf). CDK creates no Lambda log groups; Lambda does.

resource "aws_cloudwatch_log_group" "this" {
  for_each = local.log_group_definitions

  name              = "/aws/vendedlogs/${var.name_prefix}/${each.key}"
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
locals {
  log_group_definitions = {
    mimir-custom-actions-api-logs = {
      retention_in_days = 30
    }
    mimir-webhooks-api-logs = {
      retention_in_days = 30
    }
  }
}

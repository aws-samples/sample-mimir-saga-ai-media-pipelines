# CloudWatch log groups the CDK app creates explicitly (Step Functions and
# API Gateway access logs). CDK lets CloudFormation name them; here they are
# /aws/vendedlogs/<prefix>/<key>. Lambda log groups are not created by CDK
# either and are left to Lambda.

resource "aws_cloudwatch_log_group" "this" {
  for_each = local.log_group_definitions

  name              = "/aws/vendedlogs/${var.name_prefix}/${each.key}"
  retention_in_days = each.value.retention_in_days
  tags              = local.tags
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
locals {
  log_group_definitions = {
    summarizer-state-machine-logs = {
      retention_in_days = 30
    }
    chapterize-state-machine-logs = {
      retention_in_days = 30
    }
    mimir-custom-actions-api-logs = {
      retention_in_days = 30
    }
    mimir-webhooks-api-logs = {
      retention_in_days = 30
    }
    rough-cut-state-machine-logs = {
      retention_in_days = 30
    }
    story-research-state-machine-logs = {
      retention_in_days = 30
    }
    saga-feeds-webhook-log-group = {
      retention_in_days = 731
    }
    embedding-state-machine-logs = {
      retention_in_days = 30
    }
    vertical-reframe-state-machine-logs = {
      retention_in_days = 30
    }
    reframe-with-graphics-state-machine-logs = {
      retention_in_days = 30
    }
    reframe-custom-state-machine-logs = {
      retention_in_days = 30
    }
    saga-feeds-ingestion-logs = {
      retention_in_days = 30
    }
  }
}

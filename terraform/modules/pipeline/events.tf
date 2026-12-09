# EventBridge (CDK SagaFeedsStack S3FeedsEventRule): new .xml/.mp4 objects in
# the ABC and Fox feed source buckets start the Saga feeds ingestion state
# machine (only with enable_saga_feeds). The AgentCoreStack CodeBuild completion rules were build plumbing
# and are replaced by the artifacts module.

resource "aws_cloudwatch_event_rule" "this" {
  for_each = var.enable_saga_feeds ? {
    "s3-feeds-event-rule" = {
      pattern = {
        source        = ["aws.s3"]
        "detail-type" = ["Object Created"]
        detail = {
          bucket = { name = [local.feeds_bucket_names["saga-feeds-abc-source"], local.feeds_bucket_names["saga-feeds-fox-source"]] }
          object = { key = [{ suffix = ".xml" }, { suffix = ".mp4" }] }
        }
      }
    }
  } : {}

  name          = (length("${var.name_prefix}-${each.key}") <= 64 ? "${var.name_prefix}-${each.key}" : "${substr("${var.name_prefix}-${each.key}", 0, 55)}-${substr(sha1("${var.name_prefix}-${each.key}"), 0, 8)}")
  event_pattern = jsonencode(each.value.pattern)
  state         = "ENABLED"
  tags          = local.tags
}

resource "aws_cloudwatch_event_target" "this" {
  for_each = var.enable_saga_feeds ? {
    "s3-feeds-event-rule" = {
      target_id = "Target0"
      arn       = local.state_machine_arns["saga-feeds-ingestion-state-machine"]
      role      = "saga-feeds-ingestion-state-machine-events-role"
    }
  } : {}

  rule       = aws_cloudwatch_event_rule.this[each.key].name
  target_id  = each.value.target_id
  arn        = each.value.arn
  role_arn   = aws_iam_role.service[each.value.role].arn
  input_path = "$"
}

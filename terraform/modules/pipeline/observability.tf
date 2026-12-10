# Observability. Replaces lib/observability-stack.ts (BedrockLoggingConfig
# custom resource) and the two AWS::ApiGateway::Account resources CDK emits.
#
# Everything here except the state machine failure alarms is account-wide (one per account
# and region) and is gated by var.manage_account_settings. Leave it false when
# another stack or team already owns these settings; Terraform would otherwise
# overwrite them, and destroy would remove them.

locals {
  account_settings_count = var.manage_account_settings ? 1 : 0
  bedrock_logs_bucket    = (length(local.bedrock_logs_full_name) <= 63 ? local.bedrock_logs_full_name : "${substr(local.bedrock_logs_full_name, 0, 54)}-${substr(sha1(local.bedrock_logs_full_name), 0, 8)}")
}

# -----------------------------------------------------------------------------
# API Gateway account CloudWatch role
# -----------------------------------------------------------------------------

resource "aws_iam_role" "api_gateway_cloudwatch" {
  count = local.account_settings_count

  name = "${var.name_prefix}-apigw-cloudwatch"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "apigateway.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = local.tags
}

resource "aws_iam_role_policy_attachment" "api_gateway_cloudwatch" {
  count = local.account_settings_count

  role       = aws_iam_role.api_gateway_cloudwatch[0].name
  policy_arn = "arn:${local.partition}:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs"
}

resource "aws_api_gateway_account" "this" {
  count = local.account_settings_count

  cloudwatch_role_arn = aws_iam_role.api_gateway_cloudwatch[0].arn

  depends_on = [aws_iam_role_policy_attachment.api_gateway_cloudwatch]
}

# -----------------------------------------------------------------------------
# Bedrock model invocation logging (S3 + CloudWatch Logs)
# -----------------------------------------------------------------------------

resource "aws_s3_bucket" "bedrock_logs" {
  count = local.account_settings_count

  bucket        = local.bedrock_logs_bucket
  force_destroy = var.force_destroy
  tags          = local.tags
}

resource "aws_s3_bucket_logging" "bedrock_logs" {
  count = var.log_bucket_id == null ? 0 : local.account_settings_count

  bucket        = aws_s3_bucket.bedrock_logs[0].id
  target_bucket = var.log_bucket_id
  target_prefix = "${var.log_prefix}bedrock-logs/"
}

resource "aws_s3_bucket_ownership_controls" "bedrock_logs" {
  count = local.account_settings_count

  bucket = aws_s3_bucket.bedrock_logs[0].id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "bedrock_logs" {
  count = local.account_settings_count

  bucket                  = aws_s3_bucket.bedrock_logs[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "bedrock_logs" {
  count = local.account_settings_count

  bucket = aws_s3_bucket.bedrock_logs[0].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_policy" "bedrock_logs" {
  count = local.account_settings_count

  bucket = aws_s3_bucket.bedrock_logs[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = "s3:*"
        Resource  = [aws_s3_bucket.bedrock_logs[0].arn, "${aws_s3_bucket.bedrock_logs[0].arn}/*"]
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "AmazonBedrockLogsWrite"
        Effect    = "Allow"
        Principal = { Service = "bedrock.amazonaws.com" }
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.bedrock_logs[0].arn}/bedrock-logs/AWSLogs/${local.account_id}/BedrockModelInvocationLogs/*"
        Condition = {
          StringEquals = { "aws:SourceAccount" = local.account_id }
          ArnLike      = { "aws:SourceArn" = "arn:${local.partition}:bedrock:${local.region}:${local.account_id}:*" }
        }
      },
    ]
  })

  depends_on = [aws_s3_bucket_public_access_block.bedrock_logs]
}

resource "aws_cloudwatch_log_group" "bedrock_model_invocations" {
  count = local.account_settings_count

  name              = "/aws/bedrock/modelinvocations"
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

resource "aws_iam_role" "bedrock_logging" {
  count = local.account_settings_count

  name = "${var.name_prefix}-bedrock-logging"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "bedrock.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = local.tags
}

resource "aws_iam_role_policy" "bedrock_logging" {
  count = local.account_settings_count

  name = "LoggingPolicy"
  role = aws_iam_role.bedrock_logging[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource = [aws_cloudwatch_log_group.bedrock_model_invocations[0].arn, "${aws_cloudwatch_log_group.bedrock_model_invocations[0].arn}:*"]
    }]
  })
}

resource "aws_bedrock_model_invocation_logging_configuration" "this" {
  count = local.account_settings_count

  logging_config {
    text_data_delivery_enabled      = true
    image_data_delivery_enabled     = true
    embedding_data_delivery_enabled = true

    s3_config {
      bucket_name = aws_s3_bucket.bedrock_logs[0].id
      key_prefix  = "bedrock-logs"
    }

    cloudwatch_config {
      log_group_name = aws_cloudwatch_log_group.bedrock_model_invocations[0].name
      role_arn       = aws_iam_role.bedrock_logging[0].arn
    }
  }

  depends_on = [aws_s3_bucket_policy.bedrock_logs, aws_iam_role_policy.bedrock_logging]
}

# -----------------------------------------------------------------------------
# X-Ray Transaction Search: spans to CloudWatch Logs, 10% indexing by default
# -----------------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "xray_spans" {
  count = local.account_settings_count

  name              = "/aws/spans/default"
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

resource "aws_cloudwatch_log_resource_policy" "transaction_search" {
  count = local.account_settings_count

  policy_name = "TransactionSearchAccess"
  policy_document = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "TransactionSearchXRayAccess"
      Effect    = "Allow"
      Principal = { Service = "xray.amazonaws.com" }
      Action    = "logs:PutLogEvents"
      Resource = [
        "arn:${local.partition}:logs:${local.region}:${local.account_id}:log-group:aws/spans:*",
        "arn:${local.partition}:logs:${local.region}:${local.account_id}:log-group:/aws/spans:*",
        "arn:${local.partition}:logs:${local.region}:${local.account_id}:log-group:/aws/application-signals/data:*",
      ]
      Condition = {
        ArnLike      = { "aws:SourceArn" = "arn:${local.partition}:xray:${local.region}:${local.account_id}:*" }
        StringEquals = { "aws:SourceAccount" = local.account_id }
      }
    }]
  })
}

resource "aws_xray_trace_segment_destination" "this" {
  count = local.account_settings_count

  destination = "CloudWatchLogs"

  depends_on = [aws_cloudwatch_log_resource_policy.transaction_search, aws_cloudwatch_log_group.xray_spans]
}

resource "aws_xray_indexing_rule" "default" {
  count = local.account_settings_count

  name = "Default"
  rule {
    probabilistic {
      desired_sampling_percentage = var.xray_indexing_sampling_percentage
    }
  }

  depends_on = [aws_xray_trace_segment_destination.this]
}

# -----------------------------------------------------------------------------
# State machine failure alarms (lib/state-machine-alarms.ts in the CDK app):
# one alarm per state machine, <name>-executions-failed, ALARM when
# ExecutionsFailed + ExecutionsTimedOut > 0 in a 5-minute period, OK again
# after a period with none. Both notify alarm_sns_topic_arn, or a new topic
# <name_prefix>-state-machine-alarms with no subscriptions when it is null.
# -----------------------------------------------------------------------------

resource "aws_sns_topic" "state_machine_alarms" {
  count = var.alarm_sns_topic_arn == null ? 1 : 0

  name         = "${var.name_prefix}-state-machine-alarms"
  display_name = "Step Functions run failures"
  tags         = local.tags
}

# Same policy as the CDK topic: CloudWatch alarms of this account may publish,
# and a publish without TLS is refused (enforceSSL).
resource "aws_sns_topic_policy" "state_machine_alarms" {
  count = var.alarm_sns_topic_arn == null ? 1 : 0

  arn = aws_sns_topic.state_machine_alarms[0].arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AllowCloudWatchAlarms"
        Effect    = "Allow"
        Principal = { Service = "cloudwatch.amazonaws.com" }
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.state_machine_alarms[0].arn
        Condition = {
          StringEquals = { "aws:SourceAccount" = local.account_id }
          ArnLike      = { "aws:SourceArn" = "arn:${local.partition}:cloudwatch:${local.region}:${local.account_id}:alarm:*" }
        }
      },
      {
        Sid       = "AllowPublishThroughSSLOnly"
        Effect    = "Deny"
        Principal = "*"
        Action    = "sns:Publish"
        Resource  = aws_sns_topic.state_machine_alarms[0].arn
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
    ]
  })
}

locals {
  alarm_topic_arn = var.alarm_sns_topic_arn != null ? var.alarm_sns_topic_arn : aws_sns_topic.state_machine_alarms[0].arn
}

resource "aws_cloudwatch_metric_alarm" "sfn_executions_failed" {
  for_each = toset(local.state_machine_keys)

  alarm_name          = "${local.state_machine_names[each.key]}-executions-failed"
  alarm_description   = "Step Functions ${local.state_machine_names[each.key]} had failed or timed-out executions."
  comparison_operator = "GreaterThanThreshold"
  threshold           = 0
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [local.alarm_topic_arn]
  ok_actions          = [local.alarm_topic_arn]
  tags                = local.sfn_tags[each.key]

  metric_query {
    id          = "expr_1"
    expression  = "FILL(failed, 0) + FILL(timedOut, 0)"
    label       = "Failed or timed-out executions"
    return_data = true
  }
  metric_query {
    id = "failed"
    metric {
      namespace   = "AWS/States"
      metric_name = "ExecutionsFailed"
      dimensions  = { StateMachineArn = local.state_machine_arns[each.key] }
      stat        = "Sum"
      period      = 300
    }
  }
  metric_query {
    id = "timedOut"
    metric {
      namespace   = "AWS/States"
      metric_name = "ExecutionsTimedOut"
      dimensions  = { StateMachineArn = local.state_machine_arns[each.key] }
      stat        = "Sum"
      period      = 300
    }
  }
}

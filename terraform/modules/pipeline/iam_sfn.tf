# IAM for the Step Functions state machines: one role per state machine, as in
# the CDK app, with one inline policy holding the statements the synth grants
# that role plus the log-delivery and X-Ray statements every role gets.
# Statements are generated from the db5153b synth (keys per the contract).

locals {
  sfn_common_statements = [
    {
      Effect   = "Allow"
      Action   = ["logs:CreateLogDelivery", "logs:GetLogDelivery", "logs:UpdateLogDelivery", "logs:DeleteLogDelivery", "logs:ListLogDeliveries", "logs:PutResourcePolicy", "logs:DescribeResourcePolicies", "logs:DescribeLogGroups"]
      Resource = "*"
    },
    {
      Effect   = "Allow"
      Action   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords", "xray:GetSamplingRules", "xray:GetSamplingTargets"]
      Resource = "*"
    },
  ]

  sfn_role_statements_all = {
    "summarize-content" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-details-handler-infra"],
          "${local.lambda_arns["mimir-details-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["summarizer-handler-infra"],
          "${local.lambda_arns["summarizer-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["live-flatten-handler"],
          "${local.lambda_arns["live-flatten-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["transcribe-handler"],
          "${local.lambda_arns["transcribe-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["video-to-s3-handler"],
          "${local.lambda_arns["video-to-s3-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-update-handler-infra"],
          "${local.lambda_arns["mimir-update-handler-infra"]}:*",
        ]
      },
    ]
    "chapterize-content" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-details-handler-infra"],
          "${local.lambda_arns["mimir-details-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["transcribe-handler"],
          "${local.lambda_arns["transcribe-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["video-to-s3-handler"],
          "${local.lambda_arns["video-to-s3-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["chapterize-handler"],
          "${local.lambda_arns["chapterize-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["live-flatten-handler"],
          "${local.lambda_arns["live-flatten-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-logging-handler"],
          "${local.lambda_arns["mimir-logging-handler"]}:*",
        ]
      },
    ]
    "rough-cut-timeline" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["story-context-handler"],
          "${local.lambda_arns["story-context-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["invoke-rough-cut-agent"],
          "${local.lambda_arns["invoke-rough-cut-agent"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["video-to-s3-handler"],
          "${local.lambda_arns["video-to-s3-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["transcribe-handler"],
          "${local.lambda_arns["transcribe-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-details-handler-infra"],
          "${local.lambda_arns["mimir-details-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["embedding-trigger-handler"],
          "${local.lambda_arns["embedding-trigger-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["embedding-store-handler"],
          "${local.lambda_arns["embedding-store-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["classify-clip-handler"],
          "${local.lambda_arns["classify-clip-handler"]}:*",
        ]
      },
    ]
    "story-research" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["story-context-handler"],
          "${local.lambda_arns["story-context-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["story-research-handler"],
          "${local.lambda_arns["story-research-handler"]}:*",
        ]
      },
    ]
    "saga-feeds-webhook" = [
      {
        Action   = "dynamodb:GetItem"
        Effect   = "Allow"
        Resource = "arn:${local.partition}:dynamodb:${local.region}:${local.account_id}:table/${local.feeds_table_names["saga-feed-items"]}"
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["item-create-webhook"],
          "${local.feeds_lambda_arns["item-create-webhook"]}:*",
        ]
      },
    ]
    "embed-video-content" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-details-handler-infra"],
          "${local.lambda_arns["mimir-details-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["video-to-s3-handler"],
          "${local.lambda_arns["video-to-s3-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["stability-analysis-handler"],
          "${local.lambda_arns["stability-analysis-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["embedding-trigger-handler"],
          "${local.lambda_arns["embedding-trigger-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["embedding-store-handler"],
          "${local.lambda_arns["embedding-store-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-update-handler-infra"],
          "${local.lambda_arns["mimir-update-handler-infra"]}:*",
        ]
      },
    ]
    "vertical-reframe" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-details-handler-infra"],
          "${local.lambda_arns["mimir-details-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["vertical-reframe-handler"],
          "${local.lambda_arns["vertical-reframe-handler"]}:*",
        ]
      },
    ]
    "reframe-with-graphics" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-details-handler-infra"],
          "${local.lambda_arns["mimir-details-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["classify-category-handler"],
          "${local.lambda_arns["classify-category-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["graphics-overlay-handler"],
          "${local.lambda_arns["graphics-overlay-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["vertical-reframe-handler"],
          "${local.lambda_arns["vertical-reframe-handler"]}:*",
        ]
      },
    ]
    "reframe-custom" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["mimir-details-handler-infra"],
          "${local.lambda_arns["mimir-details-handler-infra"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["classify-category-handler"],
          "${local.lambda_arns["classify-category-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["reframe-custom-cmaf-handler"],
          "${local.lambda_arns["reframe-custom-cmaf-handler"]}:*",
        ]
      },
      {
        Action   = "cloudwatch:putMetricData"
        Effect   = "Allow"
        Resource = "*"
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["reframe-custom-ei-handler"],
          "${local.lambda_arns["reframe-custom-ei-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["reframe-custom-stitch-handler"],
          "${local.lambda_arns["reframe-custom-stitch-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["vertical-reframe-handler"],
          "${local.lambda_arns["vertical-reframe-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["reframe-custom-mediaconvert-handler"],
          "${local.lambda_arns["reframe-custom-mediaconvert-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["reframe-custom-tile-handler"],
          "${local.lambda_arns["reframe-custom-tile-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["reframe-custom-scene-analysis-handler"],
          "${local.lambda_arns["reframe-custom-scene-analysis-handler"]}:*",
        ]
      },
      {
        Action   = "states:StartExecution"
        Effect   = "Allow"
        Resource = local.state_machine_arns["reframe-with-graphics"]
      },
      {
        Action = [
          "states:DescribeExecution",
          "states:StopExecution",
        ]
        Effect   = "Allow"
        Resource = "arn:${local.partition}:states:${local.region}:${local.account_id}:execution:${local.state_machine_names["reframe-with-graphics"]}*"
      },
      {
        Action = [
          "events:PutTargets",
          "events:PutRule",
          "events:DescribeRule",
        ]
        Effect   = "Allow"
        Resource = "arn:${local.partition}:events:${local.region}:${local.account_id}:rule/StepFunctionsGetEventsForStepFunctionsExecutionRule"
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.lambda_arns["graphics-overlay-handler"],
          "${local.lambda_arns["graphics-overlay-handler"]}:*",
        ]
      },
      {
        Action   = "cloudwatch:PutMetricData"
        Effect   = "Allow"
        Resource = "*"
      },
    ]
    "saga-feeds-ingestion-state-machine" = [
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["move-file-to-processed"],
          "${local.feeds_lambda_arns["move-file-to-processed"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["parse-xml-feeddata"],
          "${local.feeds_lambda_arns["parse-xml-feeddata"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["get-agentcore-parameters"],
          "${local.feeds_lambda_arns["get-agentcore-parameters"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["invoke-xml-processor-agent"],
          "${local.feeds_lambda_arns["invoke-xml-processor-agent"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["mimir-asset-handler"],
          "${local.feeds_lambda_arns["mimir-asset-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["mimir-details-handler"],
          "${local.feeds_lambda_arns["mimir-details-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["saga-feed-handler"],
          "${local.feeds_lambda_arns["saga-feed-handler"]}:*",
        ]
      },
      {
        Action = "lambda:InvokeFunction"
        Effect = "Allow"
        Resource = [
          local.feeds_lambda_arns["update-mimir-title"],
          "${local.feeds_lambda_arns["update-mimir-title"]}:*",
        ]
      },
      {
        Action = [
          "s3:GetObject*",
          "s3:GetBucket*",
          "s3:List*",
        ]
        Effect = "Allow"
        Resource = [
          local.feeds_bucket_arns["saga-feeds-abc-source"],
          "${local.feeds_bucket_arns["saga-feeds-abc-source"]}/*",
        ]
      },
      {
        Action = [
          "s3:GetObject*",
          "s3:GetBucket*",
          "s3:List*",
        ]
        Effect = "Allow"
        Resource = [
          local.feeds_bucket_arns["saga-feeds-fox-source"],
          "${local.feeds_bucket_arns["saga-feeds-fox-source"]}/*",
        ]
      },
      {
        Action = [
          "s3:GetObject*",
          "s3:GetBucket*",
          "s3:List*",
          "s3:DeleteObject*",
          "s3:PutObject",
          "s3:PutObjectLegalHold",
          "s3:PutObjectRetention",
          "s3:PutObjectTagging",
          "s3:PutObjectVersionTagging",
          "s3:Abort*",
        ]
        Effect = "Allow"
        Resource = [
          local.feeds_bucket_arns["saga-feeds-processed"],
          "${local.feeds_bucket_arns["saga-feeds-processed"]}/*",
        ]
      },
      {
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
        ]
        Effect   = "Allow"
        Resource = local.feeds_table_arns["saga-feed-items"]
      },
      {
        Action = [
          "s3:GetObject",
          "s3:DeleteObject",
          "s3:PutObject",
          "s3:CopyObject",
        ]
        Effect = "Allow"
        Resource = [
          "${local.feeds_bucket_arns["saga-feeds-abc-source"]}/*",
          "${local.feeds_bucket_arns["saga-feeds-fox-source"]}/*",
          "${local.feeds_bucket_arns["saga-feeds-processed"]}/*",
        ]
      },
    ]
  }
}

locals {
  # IAM role names are capped at 64 characters; long prefixes get a stable hash.
  sfn_role_names = {
    for k, _ in local.sfn_role_statements : k => (
      length("${local.state_machine_names[k]}-sfn") <= 64
      ? "${local.state_machine_names[k]}-sfn"
      : "${substr("${local.state_machine_names[k]}-sfn", 0, 55)}-${substr(sha1("${local.state_machine_names[k]}-sfn"), 0, 8)}"
    )
  }
}

resource "aws_iam_role" "sfn" {
  for_each = local.sfn_role_statements

  name = local.sfn_role_names[each.key]
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "states.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = local.sfn_tags[each.key]
}

resource "aws_iam_role_policy" "sfn" {
  for_each = local.sfn_role_statements

  name = "sfn-policy"
  role = aws_iam_role.sfn[each.key].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = concat(each.value, local.sfn_common_statements)
  })
}

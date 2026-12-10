# AgentCore: shared memory, three agent runtimes (container images built by the
# artifacts module), their runtime log/trace deliveries and the SSM parameters
# runtime code and scripts read. Replaces lib/agentcore-stack.ts and
# lib/constructs/{multi-agent-core,agentcore}.ts. The CDK build plumbing
# (ECR, CodeBuild, BuildTrigger, WaitCondition, RuntimeRefresh) is not needed:
# container_uri carries the release tag, so a new version updates the runtime.

locals {
  # AgentCore runtime and memory names allow only [a-zA-Z0-9_], max 48 chars.
  agentcore_name_prefix = replace(var.name_prefix, "-", "_")

  # Keyed by runtime key (= agents/<dir> = image key).
  agent_runtimes_all = {
    "xml-processor-agent" = {
      protocol = "HTTP"
      env      = {}
    }
    "rough-cut-agent" = {
      protocol = "HTTP"
      env = {
        MIMIR_API_BASE            = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN  = local.secret_arns["mimir-api-key"]
        SAGA_API_KEY_SECRET_ARN   = local.secret_arns["saga-api-key"]
        SAGA_API_URL_SECRET_ARN   = local.secret_arns["saga-api-url"]
        VECTOR_BUCKET_NAME        = local.vector_bucket_name
        VECTOR_INDEX_NAME         = "video-embeddings-index"
        TRANSCRIPT_STAGING_BUCKET = local.bucket_names["video-embedding-staging"]
        STABILITY_BUCKET          = local.bucket_names["media-analysis"]
        POLLY_VOICE_ID            = var.polly_voice_id
        POLLY_ENGINE              = lower(var.polly_engine)
        AGENT_MODEL_ID            = var.agent_model_id
      }
    }
    "mimir-mcp-server" = {
      protocol = "MCP"
      env = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        SAGA_API_KEY_SECRET_ARN  = local.secret_arns["saga-api-key"]
        SAGA_API_URL_SECRET_ARN  = local.secret_arns["saga-api-url"]
      }
    }
  }

  # Physical runtime name, e.g. msai_rough_cut_agent (CDK: rough_cut_agent).
  agent_runtime_names = {
    for k, _ in local.agent_runtimes : k => (length("${local.agentcore_name_prefix}_${replace(k, "-", "_")}") <= 48 ? "${local.agentcore_name_prefix}_${replace(k, "-", "_")}" : "${substr("${local.agentcore_name_prefix}_${replace(k, "-", "_")}", 0, 39)}_${substr(sha1("${local.agentcore_name_prefix}_${replace(k, "-", "_")}"), 0, 8)}")
  }

  agentcore_app_log_group_name = "/aws/vendedlogs/bedrock-agentcore/runtime/${var.name_prefix}/APPLICATION_LOGS"
}

# -----------------------------------------------------------------------------
# Shared execution role (memory + all runtimes), as in the CDK app.
# -----------------------------------------------------------------------------

resource "aws_iam_role" "agentcore_runtime" {
  name = "${var.name_prefix}-agentcore-runtime"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "bedrock-agentcore.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = local.tags
}

resource "aws_iam_role_policy_attachment" "agentcore_runtime_bedrock" {
  role       = aws_iam_role.agentcore_runtime.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/AmazonBedrockFullAccess"
}

resource "aws_iam_role_policy" "agentcore_runtime" {
  name = "${var.name_prefix}-agentcore-runtime"
  role = aws_iam_role.agentcore_runtime.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      {
        Effect   = "Allow"
        Action   = ["ecr:GetAuthorizationToken", "ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
        Resource = "*"
      },
      ], slice([{
        # Same unprefixed names the CDK construct grants (no such buckets are
        # created; kept for parity). Left out with the feeds.
        Effect = "Allow"
        Action = ["s3:GetObject", "s3:GetObjectVersion", "s3:ListBucket", "s3:PutObject"]
        Resource = [
          "arn:${local.partition}:s3:::saga-feeds-source-${local.account_id}-${local.region}",
          "arn:${local.partition}:s3:::saga-feeds-source-${local.account_id}-${local.region}/*",
          "arn:${local.partition}:s3:::saga-feeds-processed-${local.account_id}-${local.region}",
          "arn:${local.partition}:s3:::saga-feeds-processed-${local.account_id}-${local.region}/*",
        ]
      }], 0, var.enable_saga_feeds ? 1 : 0), [
      {
        Effect   = "Allow"
        Action   = ["xray:PutTraceSegments", "xray:PutTelemetryRecords", "logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents", "cloudwatch:PutMetricData"]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["states:SendTaskSuccess", "states:SendTaskFailure", "states:SendTaskHeartbeat"]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["bedrock-agentcore:CreateEvent", "bedrock-agentcore:GetEvent", "bedrock-agentcore:ListEvents", "bedrock-agentcore:DeleteEvent"]
        Resource = "arn:${local.partition}:bedrock-agentcore:${local.region}:${local.account_id}:memory/*"
      },
      {
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = [local.secret_arns["mimir-api-key"], local.secret_arns["saga-api-key"], local.secret_arns["saga-api-url"]]
      },
      {
        Effect   = "Allow"
        Action   = ["s3vectors:QueryVectors", "s3vectors:PutVectors", "s3vectors:GetVectors", "s3vectors:ListVectors"]
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = "s3:GetObject"
        Resource = ["${local.bucket_arns["video-embedding-staging"]}/*", "${local.bucket_arns["media-analysis"]}/*"]
      },
      {
        Effect   = "Allow"
        Action   = "polly:SynthesizeSpeech"
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = "${local.bucket_arns["video-embedding-staging"]}/*"
      },
    ], slice(local.existing_secret_kms_statements, 0, length(local.existing_secret_arns) > 0 ? length(local.existing_secret_kms_statements) : 0))
  })
}

# -----------------------------------------------------------------------------
# Memory and runtimes
# -----------------------------------------------------------------------------

resource "aws_bedrockagentcore_memory" "shared" {
  name                      = (length(local.agent_memory_full_name) <= 48 ? local.agent_memory_full_name : "${substr(local.agent_memory_full_name, 0, 39)}_${substr(sha1(local.agent_memory_full_name), 0, 8)}")
  description               = "Shared memory for the ${var.name_prefix} agents"
  event_expiry_duration     = var.agent_memory_event_expiry_days
  memory_execution_role_arn = aws_iam_role.agentcore_runtime.arn
  tags                      = local.tags
}

resource "aws_bedrockagentcore_agent_runtime" "this" {
  for_each = local.agent_runtimes

  agent_runtime_name = local.agent_runtime_names[each.key]
  description        = "AgentCore Runtime for ${each.key}"
  role_arn           = aws_iam_role.agentcore_runtime.arn

  agent_runtime_artifact {
    container_configuration {
      container_uri = local.image_uris[each.key]
    }
  }

  network_configuration {
    network_mode = "PUBLIC"
  }

  protocol_configuration {
    server_protocol = each.value.protocol
  }

  environment_variables = merge(
    { AGENTCORE_MEMORY_ARN = aws_bedrockagentcore_memory.shared.arn },
    each.value.env,
    # Tagged Bedrock inference profiles (cost_allocation.tf).
    lookup(local.bedrock_profile_env, "agentcore:${each.key}", {}),
  )

  tags = local.agentcore_tags[each.key]

  # The role's policies must exist before the runtime pulls its image.
  depends_on = [
    aws_iam_role_policy.agentcore_runtime,
    aws_iam_role_policy_attachment.agentcore_runtime_bedrock,
  ]
}

# -----------------------------------------------------------------------------
# Runtime observability (replaces the RuntimeObservability custom resources and
# the shared log group/resource policy the CDK ObservabilityStack creates).
# APPLICATION_LOGS go to one shared log group, TRACES to X-Ray.
# -----------------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "agentcore_application_logs" {
  name              = local.agentcore_app_log_group_name
  retention_in_days = var.log_retention_days
  tags              = local.tags
}

resource "aws_cloudwatch_log_resource_policy" "agentcore_delivery" {
  policy_name = "${var.name_prefix}-AgentCoreV2DeliveryPolicy"
  policy_document = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AgentCoreDeliveryAccess"
      Effect    = "Allow"
      Principal = { Service = "delivery.logs.amazonaws.com" }
      Action    = ["logs:CreateLogStream", "logs:PutLogEvents"]
      Resource  = "${aws_cloudwatch_log_group.agentcore_application_logs.arn}:*"
      Condition = {
        StringEquals = { "aws:SourceAccount" = local.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:${local.partition}:logs:${local.region}:${local.account_id}:delivery-source:*" }
      }
    }]
  })
}

resource "aws_cloudwatch_log_delivery_source" "agent_logs" {
  for_each = local.agent_runtimes

  name         = (length("${local.agent_runtime_names[each.key]}-logs-source") <= 60 ? "${local.agent_runtime_names[each.key]}-logs-source" : "${substr("${local.agent_runtime_names[each.key]}-logs-source", 0, 51)}-${substr(sha1("${local.agent_runtime_names[each.key]}-logs-source"), 0, 8)}")
  log_type     = "APPLICATION_LOGS"
  resource_arn = aws_bedrockagentcore_agent_runtime.this[each.key].agent_runtime_arn
  tags         = local.tags
}

# Trace deliveries need X-Ray Transaction Search (trace segment destination
# CloudWatchLogs) in the account; CreateDelivery fails without it.
# observability.tf sets it when manage_account_settings is true. The CDK app
# creates them in a custom resource that logs and ignores that failure.
locals {
  agent_trace_delivery = coalesce(var.enable_agent_trace_delivery, var.manage_account_settings)
}

resource "aws_cloudwatch_log_delivery_source" "agent_traces" {
  for_each = local.agent_trace_delivery ? local.agent_runtimes : {}

  name         = (length("${local.agent_runtime_names[each.key]}-traces-source") <= 60 ? "${local.agent_runtime_names[each.key]}-traces-source" : "${substr("${local.agent_runtime_names[each.key]}-traces-source", 0, 51)}-${substr(sha1("${local.agent_runtime_names[each.key]}-traces-source"), 0, 8)}")
  log_type     = "TRACES"
  resource_arn = aws_bedrockagentcore_agent_runtime.this[each.key].agent_runtime_arn
  tags         = local.tags
}

resource "aws_cloudwatch_log_delivery_destination" "agent_logs" {
  for_each = local.agent_runtimes

  name                      = (length("${local.agent_runtime_names[each.key]}-logs-destination") <= 60 ? "${local.agent_runtime_names[each.key]}-logs-destination" : "${substr("${local.agent_runtime_names[each.key]}-logs-destination", 0, 51)}-${substr(sha1("${local.agent_runtime_names[each.key]}-logs-destination"), 0, 8)}")
  delivery_destination_type = "CWL"

  delivery_destination_configuration {
    destination_resource_arn = aws_cloudwatch_log_group.agentcore_application_logs.arn
  }

  tags = local.tags
}

resource "aws_cloudwatch_log_delivery_destination" "agent_traces" {
  for_each = local.agent_trace_delivery ? local.agent_runtimes : {}

  name                      = (length("${local.agent_runtime_names[each.key]}-traces-destination") <= 60 ? "${local.agent_runtime_names[each.key]}-traces-destination" : "${substr("${local.agent_runtime_names[each.key]}-traces-destination", 0, 51)}-${substr(sha1("${local.agent_runtime_names[each.key]}-traces-destination"), 0, 8)}")
  delivery_destination_type = "XRAY"
  tags                      = local.tags
}

resource "aws_cloudwatch_log_delivery" "agent_logs" {
  for_each = local.agent_runtimes

  delivery_source_name     = aws_cloudwatch_log_delivery_source.agent_logs[each.key].name
  delivery_destination_arn = aws_cloudwatch_log_delivery_destination.agent_logs[each.key].arn
  tags                     = local.tags

  depends_on = [aws_cloudwatch_log_resource_policy.agentcore_delivery]
}

resource "aws_cloudwatch_log_delivery" "agent_traces" {
  for_each = local.agent_trace_delivery ? local.agent_runtimes : {}

  delivery_source_name     = aws_cloudwatch_log_delivery_source.agent_traces[each.key].name
  delivery_destination_arn = aws_cloudwatch_log_delivery_destination.agent_traces[each.key].arn
  tags                     = local.tags

  depends_on = [aws_xray_trace_segment_destination.this]
}

# -----------------------------------------------------------------------------
# SSM parameters (CDK: /agentcore/... and /fonn-custom-actions/agentcore/...,
# here under var.ssm_prefix). Runtime code reads runtime-arn and memory-id.
# get-agentcore-parameters, invoke-xml-processor-agent and
# invoke-rough-cut-agent read these paths from env vars that lambda.tf sets
# from local.agentcore_ssm_parameter_names (outputs_orch.tf). The CDK "codebuild-project-name" parameters are not created: no
# CodeBuild project exists per agent here and nothing reads them.
# -----------------------------------------------------------------------------

locals {
  agentcore_memory_id = element(split("/", aws_bedrockagentcore_memory.shared.arn), 1)

  agentcore_ssm_shared = {
    "agentcore/shared/memory-id"                 = { value = local.agentcore_memory_id, description = "Shared AgentCore Memory ID" }
    "agentcore/shared/memory-execution-role-arn" = { value = aws_iam_role.agentcore_runtime.arn, description = "Shared AgentCore Memory Execution Role ARN" }
  }

  agentcore_ssm_per_agent = merge([
    for k, _ in local.agent_runtimes : {
      "agentcore/${replace(k, "-", "_")}/memory-id"                 = { value = local.agentcore_memory_id, description = "AgentCore Memory ID for ${k} (shared)" }
      "agentcore/${replace(k, "-", "_")}/memory-execution-role-arn" = { value = aws_iam_role.agentcore_runtime.arn, description = "AgentCore Memory Execution Role ARN for ${k}" }
      "agentcore/${replace(k, "-", "_")}/agent-name"                = { value = local.agent_runtime_names[k], description = "Normalized agent name for ${k}" }
      "agentcore/${replace(k, "-", "_")}/ecr-repository-uri"        = { value = local.image_repository_urls[k], description = "ECR Repository URI for ${k}" }
      "agentcore/${replace(k, "-", "_")}/runtime-arn"               = { value = aws_bedrockagentcore_agent_runtime.this[k].agent_runtime_arn, description = "AgentCore Runtime ARN for ${k}" }
    }
  ]...)

  agentcore_ssm_fonn = {
    "fonn-custom-actions/agentcore/rough-cut-agent/runtime-arn"  = { value = aws_bedrockagentcore_agent_runtime.this["rough-cut-agent"].agent_runtime_arn, description = "Rough Cut Agent Runtime ARN" }
    "fonn-custom-actions/agentcore/mimir-mcp-server/runtime-arn" = { value = aws_bedrockagentcore_agent_runtime.this["mimir-mcp-server"].agent_runtime_arn, description = "Mimir MCP Server Runtime ARN" }
  }

  agentcore_ssm = merge(local.agentcore_ssm_shared, local.agentcore_ssm_per_agent, local.agentcore_ssm_fonn)
}

resource "aws_ssm_parameter" "agentcore" {
  for_each = local.agentcore_ssm

  name        = "${var.ssm_prefix}/${each.key}"
  description = each.value.description
  type        = "String"
  value       = each.value.value
  tags        = local.tags
}

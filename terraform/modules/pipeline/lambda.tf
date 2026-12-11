# App Lambdas (CDK: 31 in CoreStack, 8 in SagaFeedsStack). CDK plumbing
# Lambdas (auto-delete objects, bucket notifications, bucket deployment,
# custom resource providers) are not translated; their effect is native here.
# Code comes from the artifacts manifest: lambdas.<key> for zips,
# images.<key> for container images.
#
# The agent-invoking Lambdas read AgentCore SSM parameter names from env vars
# (stream B, tf/shared-sources 7d16bd4); the names come from stream D's
# local.agentcore_ssm_parameter_names.

resource "aws_lambda_function" "this" {
  for_each = local.lambda_definitions

  function_name = local.lambda_function_names[each.key]
  description   = each.value.description
  role          = aws_iam_role.lambda[each.key].arn
  package_type  = try(each.value.package_type, "Zip")
  architectures = each.value.architectures
  memory_size   = each.value.memory_size
  timeout       = each.value.timeout
  layers        = contains(local.lambda_insights_keys, each.key) ? concat(each.value.layers, [var.lambda_insights_layer_arn]) : each.value.layers

  runtime = try(each.value.runtime, null)
  handler = try(each.value.handler, null)

  s3_bucket        = try(each.value.package_type, "Zip") == "Zip" ? var.artifact_bucket : null
  s3_key           = try(each.value.package_type, "Zip") == "Zip" ? local.manifest.lambdas[each.key].s3_key : null
  source_code_hash = try(each.value.package_type, "Zip") == "Zip" ? local.manifest.lambdas[each.key].sha256_b64 : null

  image_uri = try(each.value.package_type, "Zip") == "Image" ? local.image_uris[each.value.image_key] : null

  ephemeral_storage {
    size = each.value.ephemeral_storage
  }

  dynamic "environment" {
    for_each = length(local.lambda_environment[each.key]) > 0 ? [1] : []
    content {
      variables = local.lambda_environment[each.key]
    }
  }

  tags = local.lambda_tags[each.key]

  depends_on = [aws_iam_role_policy_attachment.lambda, aws_iam_role_policy_attachment.lambda_insights, aws_iam_role_policy.lambda]
}

locals {
  # Lambda Insights (optional): zip-packaged app Lambdas whose architecture
  # matches the layer. Lambda Insights layer names end in "-Arm64" for arm64.
  lambda_insights_arch = var.lambda_insights_layer_arn == null ? null : (strcontains(var.lambda_insights_layer_arn, "Arm64") ? "arm64" : "x86_64")
  lambda_insights_keys = var.lambda_insights_layer_arn == null ? [] : [
    for k, d in local.lambda_definitions : k
    if try(d.package_type, "Zip") == "Zip" && contains(d.architectures, local.lambda_insights_arch)
  ]

  # CDK adds the embeddings filter variables only when a filter is configured.
  embedding_trigger_filter_env = local.embeddings_filter_enabled ? merge(
    {
      EMBEDDINGS_FILTER_FIELD  = var.embeddings_filter_field
      EMBEDDINGS_FILTER_VALUES = jsonencode(var.embeddings_filter_values)
    },
    var.embeddings_filter_field_key != "" ? { EMBEDDINGS_FILTER_FIELD_KEY = var.embeddings_filter_field_key } : {
      MIMIR_API_BASE                                                      = local.mimir_api_base
      MIMIR_API_KEY_SECRET_ARN                                            = local.secret_arns["mimir-api-key"]
    }
  ) : {}

  agent_parameter_env = {
    xml = {
      XML_PROCESSOR_RUNTIME_ARN_PARAMETER = "${var.ssm_prefix}/agentcore/xml_processor_agent/runtime-arn"
      SHARED_MEMORY_ID_PARAMETER          = local.agentcore_ssm_parameter_names["agentcore/shared/memory-id"]
    }
    rough_cut = {
      ROUGH_CUT_RUNTIME_ARN_PARAMETER = local.agentcore_ssm_parameter_names["agentcore/rough-cut-agent/runtime-arn"]
    }
  }

  lambda_extra_environment = {
    "embedding-trigger-handler"  = local.embedding_trigger_filter_env
    "get-agentcore-parameters"   = local.agent_parameter_env.xml
    "invoke-xml-processor-agent" = local.agent_parameter_env.xml
    "invoke-rough-cut-agent"     = local.agent_parameter_env.rough_cut
  }

  lambda_environment = {
    for k, d in local.lambda_definitions : k => merge(d.environment, lookup(local.lambda_extra_environment, k, {}), local.cost_allocation_lambda_env[k])
  }
}

resource "aws_lambda_permission" "this" {
  for_each = local.lambda_permissions

  statement_id  = substr(replace(replace(each.key, "/", "-"), ":", "-"), 0, 100)
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.this[each.value.function].function_name
  principal     = each.value.principal
  source_arn    = each.value.source_arn
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
# Keys: physical FunctionName minus "<prefix>-".
locals {
  lambda_definitions_all = {
    mimir-details-handler-infra = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
      }
    }
    mimir-asset-handler-infra = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        OUTPUT_BUCKET_NAME       = aws_s3_bucket.this["reframed-videos"].id
        VISIBILITY_GROUP_MAP     = var.visibility_group_map
      }
    }
    summarizer-handler-infra = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 10240
      timeout           = 900
      ephemeral_storage = 10240
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        MIMIR_API_BASE           = local.mimir_api_base
        VIDEO_STAGING_BUCKET     = aws_s3_bucket.this["video-embedding-staging"].id
        SUMMARIZER_MODEL_ID      = var.video_model_id
        SOURCE_MEDIA_BUCKETS     = local.source_media_buckets
      }
    }
    mimir-update-handler-infra = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        SUMMARY_FIELD_NAME       = var.summary_field_name
      }
    }
    chapterize-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 10240
      timeout           = 900
      ephemeral_storage = 10240
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        MIMIR_API_BASE           = local.mimir_api_base
        VIDEO_STAGING_BUCKET     = aws_s3_bucket.this["video-embedding-staging"].id
        CHAPTERIZE_MODEL_ID      = var.video_model_id
        SOURCE_MEDIA_BUCKETS     = local.source_media_buckets
      }
    }
    mimir-logging-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
      }
    }
    video-to-s3-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 1024
      timeout           = 300
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        VIDEO_STAGING_BUCKET     = aws_s3_bucket.this["video-embedding-staging"].id
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        SOURCE_MEDIA_BUCKETS     = local.source_media_buckets
      }
    }
    transcribe-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 256
      timeout           = 60
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        VIDEO_STAGING_BUCKET     = aws_s3_bucket.this["video-embedding-staging"].id
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        MIMIR_API_BASE           = local.mimir_api_base
        SOURCE_MEDIA_BUCKETS     = local.source_media_buckets
      }
    }
    mimir-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_ALLOWED_ISSUER                    = local.mimir_allowed_issuer
        MIMIR_ALLOWED_AUDIENCE                  = local.mimir_allowed_audience
        MIMIR_ALLOWED_TENANT                    = var.mimir_allowed_tenant
        LOTTIE_TEMPLATE_PREFIX                  = var.graphics_template_prefix
        SUMMARIZER_STATE_MACHINE_ARN            = local.state_machine_arns["summarize-content"]
        CHAPTERIZE_STATE_MACHINE_ARN            = local.state_machine_arns["chapterize-content"]
        VERTICAL_REFRAME_STATE_MACHINE_ARN      = local.state_machine_arns["vertical-reframe"]
        REFRAME_WITH_GRAPHICS_STATE_MACHINE_ARN = local.state_machine_arns["reframe-with-graphics"]
        REFRAME_CUSTOM_STATE_MACHINE_ARN        = local.state_machine_arns["reframe-custom"]
      }
    }
    saga-action-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        SAGA_API_KEY_SECRET_ARN          = local.secret_arns["saga-api-key"]
        SAGA_API_URL_SECRET_ARN          = local.secret_arns["saga-api-url"]
        SAGA_ACTIONS_API_KEY_SECRET_ARN  = local.secret_arns["saga-actions-api-key"]
        ROUGH_CUT_STATE_MACHINE_ARN      = local.state_machine_arns["rough-cut-timeline"]
        STORY_RESEARCH_STATE_MACHINE_ARN = local.state_machine_arns["story-research"]
      }
    }
    webhook-authorizer = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 10
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        WEBHOOK_TOKEN_SECRET_ARN = local.secret_arns["mimir-webhook-token"]
      }
    }
    item-change-webhook = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
      }
    }
    item-create-webhook = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
      }
    }
    story-context-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 120
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        SAGA_API_KEY_SECRET_ARN  = local.secret_arns["saga-api-key"]
        SAGA_API_URL_SECRET_ARN  = local.secret_arns["saga-api-url"]
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        VECTOR_BUCKET_NAME       = local.vector_bucket_name
        VECTOR_INDEX_NAME        = "video-embeddings-index"
      }
    }
    invoke-rough-cut-agent = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 256
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment       = {}
    }
    classify-clip-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        TRANSCRIPT_STAGING_BUCKET    = aws_s3_bucket.this["video-embedding-staging"].id
        MIMIR_API_BASE               = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN     = local.secret_arns["mimir-api-key"]
        MIMIR_CONTENT_TYPE_FIELD_ID  = trimspace(var.mimir_content_type_field_id)
        MIMIR_CLIP_TYPE_FIELD_ID     = trimspace(var.mimir_clip_type_field_id)
        MIMIR_RAW_CONTENT_TYPE_VALUE = local.mimir_raw_content_type_value
      }
    }
    embedding-trigger-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        VIDEO_STAGING_BUCKET = aws_s3_bucket.this["video-embedding-staging"].id
        SOURCE_MEDIA_BUCKETS = local.source_media_buckets
      }
    }
    embedding-store-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 120
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        VECTOR_BUCKET_NAME = local.vector_bucket_name
        VECTOR_INDEX_NAME  = "video-embeddings-index"
      }
    }
    story-research-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 512
      timeout           = 300
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE            = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN  = local.secret_arns["mimir-api-key"]
        SAGA_API_KEY_SECRET_ARN   = local.secret_arns["saga-api-key"]
        SAGA_API_URL_SECRET_ARN   = local.secret_arns["saga-api-url"]
        TRANSCRIPT_STAGING_BUCKET = aws_s3_bucket.this["video-embedding-staging"].id
        BEDROCK_MODEL_ID          = "us.amazon.nova-pro-v1:0"
        BEDROCK_REGION            = local.region
      }
    }
    # Joins a segmented live recording's MPEG-TS segments into MP4 windows
    # (ffmpeg -c copy) for Summarize and Chapterize (CDK LiveFlattenHandler).
    live-flatten-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 2048
      timeout           = 900
      ephemeral_storage = 4096
      architectures     = ["x86_64"]
      layers            = [aws_lambda_layer_version.this["ffmpeg-layer"].arn]
      environment = {
        VIDEO_STAGING_BUCKET = aws_s3_bucket.this["video-embedding-staging"].id
        SOURCE_MEDIA_BUCKETS = local.source_media_buckets
        FFMPEG_PATH          = "/opt/bin/ffmpeg"
      }
    }
    stability-analysis-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 3008
      timeout           = 900
      ephemeral_storage = 2048
      architectures     = ["x86_64"]
      layers            = [aws_lambda_layer_version.this["ffmpeg-layer"].arn]
      environment = {
        VIDEO_STAGING_BUCKET = aws_s3_bucket.this["video-embedding-staging"].id
        STABILITY_BUCKET     = aws_s3_bucket.this["media-analysis"].id
        FFMPEG_PATH          = "/opt/bin/ffmpeg"
        FFPROBE_PATH         = "/opt/bin/ffprobe"
      }
    }
    vertical-reframe-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 1024
      timeout           = 300
      ephemeral_storage = 10240
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_KEY_SECRET_ARN             = local.secret_arns["mimir-api-key"]
        VIDEO_STAGING_BUCKET                 = aws_s3_bucket.this["video-embedding-staging"].id
        OUTPUT_BUCKET                        = aws_s3_bucket.this["reframed-videos"].id
        MEDIACONVERT_ROLE_ARN                = aws_iam_role.service["media-convert-role"].arn
        MIMIR_API_BASE                       = local.mimir_api_base
        SOURCE_MEDIA_BUCKETS                 = local.source_media_buckets
        MIMIR_CONTENT_TYPE_FIELD_ID          = trimspace(var.mimir_content_type_field_id)
        MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE = local.mimir_social_post_content_type_value
      }
    }
    classify-category-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        CLASSIFY_MODEL_ID         = "us.amazon.nova-pro-v1:0"
        TRANSCRIPT_STAGING_BUCKET = aws_s3_bucket.this["video-embedding-staging"].id
        MIMIR_API_KEY_SECRET_ARN  = local.secret_arns["mimir-api-key"]
      }
    }
    graphics-overlay-handler = {
      description       = null
      package_type      = "Image"
      image_key         = "graphics-overlay-handler"
      memory_size       = 3008
      timeout           = 900
      ephemeral_storage = 10240
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        LOTTIE_TEMPLATES_BUCKET = aws_s3_bucket.this["lottie-templates"].id
        OUTPUT_BUCKET           = aws_s3_bucket.this["reframed-videos"].id
      }
    }
    reframe-custom-cmaf-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 10240
      timeout           = 900
      ephemeral_storage = 10240
      architectures     = ["x86_64"]
      layers            = [aws_lambda_layer_version.this["ffmpeg-layer"].arn]
      environment = {
        STAGING_BUCKET       = aws_s3_bucket.this["video-embedding-staging"].id
        OUTPUT_BUCKET        = aws_s3_bucket.this["reframed-videos"].id
        FFMPEG_PATH          = "/opt/bin/ffmpeg"
        SOURCE_MEDIA_BUCKETS = local.source_media_buckets
      }
    }
    reframe-custom-ei-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 512
      timeout           = 900
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        STAGING_BUCKET = aws_s3_bucket.this["video-embedding-staging"].id
        EI_REGION      = "us-west-2"
      }
    }
    reframe-custom-scene-analysis-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 1024
      timeout           = 300
      ephemeral_storage = 1024
      architectures     = ["x86_64"]
      layers            = [aws_lambda_layer_version.this["ffmpeg-layer"].arn]
      environment = {
        STAGING_BUCKET        = aws_s3_bucket.this["video-embedding-staging"].id
        NOVA_MODEL_ID         = var.video_model_id
        XY_VARIANCE_THRESHOLD = "5000"
        FFMPEG_PATH           = "/opt/bin/ffmpeg"
      }
    }
    reframe-custom-mediaconvert-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 256
      timeout           = 300
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        OUTPUT_BUCKET         = aws_s3_bucket.this["reframed-videos"].id
        MEDIACONVERT_ROLE_ARN = aws_iam_role.service["media-convert-role"].arn
        MEDIACONVERT_REGION   = "us-west-2"
      }
    }
    reframe-custom-stitch-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 3008
      timeout           = 900
      ephemeral_storage = 10240
      architectures     = ["x86_64"]
      layers            = [aws_lambda_layer_version.this["ffmpeg-layer"].arn]
      environment = {
        OUTPUT_BUCKET = aws_s3_bucket.this["reframed-videos"].id
        FFMPEG_PATH   = "/opt/bin/ffmpeg"
      }
    }
    reframe-custom-tile-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 3008
      timeout           = 600
      ephemeral_storage = 2048
      architectures     = ["x86_64"]
      layers            = [aws_lambda_layer_version.this["ffmpeg-layer"].arn]
      environment = {
        OUTPUT_BUCKET = aws_s3_bucket.this["reframed-videos"].id
        FFMPEG_PATH   = "/opt/bin/ffmpeg"
      }
    }
    register-mimir-integrations = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 60
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
      }
    }
    move-file-to-processed = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 120
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        DESTINATION_BUCKET = local.feeds_bucket_names["saga-feeds-processed"]
      }
    }
    parse-xml-feeddata = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 120
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        DESTINATION_BUCKET = local.feeds_bucket_names["saga-feeds-processed"]
      }
    }
    get-agentcore-parameters = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        LOG_LEVEL = "INFO"
      }
    }
    invoke-xml-processor-agent = {
      description       = null
      runtime           = "python3.14"
      handler           = "index.lambda_handler"
      memory_size       = 128
      timeout           = 120
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        LOG_LEVEL = "INFO"
      }
    }
    mimir-asset-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 1024
      timeout           = 300
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        OUTPUT_BUCKET_NAME       = local.feeds_bucket_names["saga-feeds-processed"]
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
        VISIBILITY_GROUP_MAP     = var.visibility_group_map
      }
    }
    mimir-details-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
      }
    }
    update-mimir-title = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 30
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        MIMIR_API_BASE           = local.mimir_api_base
        MIMIR_API_KEY_SECRET_ARN = local.secret_arns["mimir-api-key"]
      }
    }
    saga-feed-handler = {
      description       = null
      runtime           = "nodejs24.x"
      handler           = "index.handler"
      memory_size       = 128
      timeout           = 120
      ephemeral_storage = 512
      architectures     = ["x86_64"]
      layers            = []
      environment = {
        SAGA_API_KEY_SECRET_ARN = local.feeds_secret_arns["saga-feeds-saga-api-key"]
        SAGA_API_URL_SECRET_ARN = local.feeds_secret_arns["saga-feeds-saga-api-url"]
      }
    }
  }
}

locals {
  # CDK Lambda::Permission resources for app Lambdas
  lambda_permissions_all = {
    "mimir-details-handler-infra/states" = {
      function   = "mimir-details-handler-infra"
      principal  = "states.amazonaws.com"
      source_arn = null
    }
    "summarizer-handler-infra/states" = {
      function   = "summarizer-handler-infra"
      principal  = "states.amazonaws.com"
      source_arn = null
    }
    "mimir-update-handler-infra/states" = {
      function   = "mimir-update-handler-infra"
      principal  = "states.amazonaws.com"
      source_arn = null
    }
    "chapterize-handler/states" = {
      function   = "chapterize-handler"
      principal  = "states.amazonaws.com"
      source_arn = null
    }
    "mimir-logging-handler/states" = {
      function   = "mimir-logging-handler"
      principal  = "states.amazonaws.com"
      source_arn = null
    }
    "mimir-handler/post/actions/summarizer" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/summarizer"
    }
    "mimir-handler/test/post/actions/summarizer" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/summarizer"
    }
    "mimir-handler/post/actions/chapterize" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/chapterize"
    }
    "mimir-handler/test/post/actions/chapterize" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/chapterize"
    }
    "mimir-handler/post/actions/vertical-reframe" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/vertical-reframe"
    }
    "mimir-handler/test/post/actions/vertical-reframe" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/vertical-reframe"
    }
    "mimir-handler/post/actions/reframe-9-16" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/reframe-9-16"
    }
    "mimir-handler/test/post/actions/reframe-9-16" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/reframe-9-16"
    }
    "mimir-handler/post/actions/reframe-1-1" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/reframe-1-1"
    }
    "mimir-handler/test/post/actions/reframe-1-1" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/reframe-1-1"
    }
    "mimir-handler/post/actions/reframe-4-5" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/reframe-4-5"
    }
    "mimir-handler/test/post/actions/reframe-4-5" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/reframe-4-5"
    }
    "saga-action-handler/post/actions/generate-vo" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/generate-vo"
    }
    "saga-action-handler/test/post/actions/generate-vo" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/generate-vo"
    }
    "saga-action-handler/post/actions/generate-vosot" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/generate-vosot"
    }
    "saga-action-handler/test/post/actions/generate-vosot" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/generate-vosot"
    }
    "saga-action-handler/post/actions/generate-ai-vo" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/generate-ai-vo"
    }
    "saga-action-handler/test/post/actions/generate-ai-vo" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/generate-ai-vo"
    }
    "saga-action-handler/post/actions/generate-package" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/generate-package"
    }
    "saga-action-handler/test/post/actions/generate-package" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/generate-package"
    }
    "saga-action-handler/post/actions/story-research" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/story-research"
    }
    "saga-action-handler/test/post/actions/story-research" = {
      function   = "saga-action-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/story-research"
    }
    "mimir-handler/post/actions/reframe-with-graphics" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/reframe-with-graphics"
    }
    "mimir-handler/test/post/actions/reframe-with-graphics" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/reframe-with-graphics"
    }
    "mimir-handler/post/actions/reframe-custom" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/${aws_api_gateway_stage.this["mimir-custom-actions-api"].stage_name}/POST/actions/reframe-custom"
    }
    "mimir-handler/test/post/actions/reframe-custom" = {
      function   = "mimir-handler"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["mimir-custom-actions-api"].id}/test-invoke-stage/POST/actions/reframe-custom"
    }
    "webhook-authorizer/authorizer" = {
      function   = "webhook-authorizer"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["item-change-webhook-api"].id}/authorizers/${aws_api_gateway_authorizer.this["webhook-token-authorizer"].id}"
    }
    "item-change-webhook/post/webhook/item-change" = {
      function   = "item-change-webhook"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["item-change-webhook-api"].id}/${aws_api_gateway_stage.this["item-change-webhook-api"].stage_name}/POST/webhook/item-change"
    }
    "item-change-webhook/test/post/webhook/item-change" = {
      function   = "item-change-webhook"
      principal  = "apigateway.amazonaws.com"
      source_arn = "arn:${local.partition}:execute-api:${local.region}:${local.account_id}:${aws_api_gateway_rest_api.this["item-change-webhook-api"].id}/test-invoke-stage/POST/webhook/item-change"
    }
  }
}

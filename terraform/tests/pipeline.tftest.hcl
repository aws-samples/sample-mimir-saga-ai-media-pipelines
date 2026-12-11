# terraform test for modules/pipeline, planned directly with an artifact
# manifest object and a mocked AWS provider (no AWS calls). Run it from the
# terraform/ directory together with standalone.tftest.hcl:
#
#   cd terraform
#   terraform init -backend=false
#   terraform test
#
# Resource addresses are the ones streams C (tf/pipeline-core 413f792) and D
# (tf/pipeline-orch 0636e8b) use; see terraform/modules/pipeline/MAPPING.md.
# Secret versions are one resource per secret because an ephemeral input
# cannot drive for_each.

mock_provider "aws" {
  source          = "./tests/mocks"
  override_during = plan
}

# Mimir's public service document, read by modules/pipeline/mimir_auth.tf when
# the JWT issuer/audience are left empty.
mock_provider "http" {
  mock_data "http" {
    defaults = {
      status_code   = 200
      response_body = "{\"clientConfig\":{\"cognitoEndpoint\":\"https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool1\",\"appClientId\":\"testclientid123\"}}"
    }
  }
}

variables {
  name_prefix           = "msaitest"
  ssm_prefix            = "/msaitest"
  tags                  = { Environment = "test" }
  mimir_instance        = "test"
  artifact_bucket       = "msaitest-artifacts-123456789012-us-east-1"
  artifact_version      = "v0.0.0-test"
  force_destroy         = true
  secret_values_version = 1
  mimir_action_suffix   = "tftest"
  artifact_manifest = {
    version = "v0.0.0-test"
    lambdas = {
      "mimir-details-handler-infra"           = { s3_key = "v0.0.0-test/lambda/mimir-details-handler-infra.zip", sha256_b64 = "dGVzdA==" }
      "mimir-asset-handler-infra"             = { s3_key = "v0.0.0-test/lambda/mimir-asset-handler-infra.zip", sha256_b64 = "dGVzdA==" }
      "summarizer-handler-infra"              = { s3_key = "v0.0.0-test/lambda/summarizer-handler-infra.zip", sha256_b64 = "dGVzdA==" }
      "mimir-update-handler-infra"            = { s3_key = "v0.0.0-test/lambda/mimir-update-handler-infra.zip", sha256_b64 = "dGVzdA==" }
      "chapterize-handler"                    = { s3_key = "v0.0.0-test/lambda/chapterize-handler.zip", sha256_b64 = "dGVzdA==" }
      "mimir-logging-handler"                 = { s3_key = "v0.0.0-test/lambda/mimir-logging-handler.zip", sha256_b64 = "dGVzdA==" }
      "video-to-s3-handler"                   = { s3_key = "v0.0.0-test/lambda/video-to-s3-handler.zip", sha256_b64 = "dGVzdA==" }
      "transcribe-handler"                    = { s3_key = "v0.0.0-test/lambda/transcribe-handler.zip", sha256_b64 = "dGVzdA==" }
      "mimir-handler"                         = { s3_key = "v0.0.0-test/lambda/mimir-handler.zip", sha256_b64 = "dGVzdA==" }
      "saga-action-handler"                   = { s3_key = "v0.0.0-test/lambda/saga-action-handler.zip", sha256_b64 = "dGVzdA==" }
      "webhook-authorizer"                    = { s3_key = "v0.0.0-test/lambda/webhook-authorizer.zip", sha256_b64 = "dGVzdA==" }
      "item-change-webhook"                   = { s3_key = "v0.0.0-test/lambda/item-change-webhook.zip", sha256_b64 = "dGVzdA==" }
      "item-create-webhook"                   = { s3_key = "v0.0.0-test/lambda/item-create-webhook.zip", sha256_b64 = "dGVzdA==" }
      "live-flatten-handler"                  = { s3_key = "v0.0.0-test/lambda/live-flatten-handler.zip", sha256_b64 = "dGVzdA==" }
      "story-context-handler"                 = { s3_key = "v0.0.0-test/lambda/story-context-handler.zip", sha256_b64 = "dGVzdA==" }
      "invoke-rough-cut-agent"                = { s3_key = "v0.0.0-test/lambda/invoke-rough-cut-agent.zip", sha256_b64 = "dGVzdA==" }
      "classify-clip-handler"                 = { s3_key = "v0.0.0-test/lambda/classify-clip-handler.zip", sha256_b64 = "dGVzdA==" }
      "embedding-trigger-handler"             = { s3_key = "v0.0.0-test/lambda/embedding-trigger-handler.zip", sha256_b64 = "dGVzdA==" }
      "embedding-store-handler"               = { s3_key = "v0.0.0-test/lambda/embedding-store-handler.zip", sha256_b64 = "dGVzdA==" }
      "story-research-handler"                = { s3_key = "v0.0.0-test/lambda/story-research-handler.zip", sha256_b64 = "dGVzdA==" }
      "stability-analysis-handler"            = { s3_key = "v0.0.0-test/lambda/stability-analysis-handler.zip", sha256_b64 = "dGVzdA==" }
      "vertical-reframe-handler"              = { s3_key = "v0.0.0-test/lambda/vertical-reframe-handler.zip", sha256_b64 = "dGVzdA==" }
      "classify-category-handler"             = { s3_key = "v0.0.0-test/lambda/classify-category-handler.zip", sha256_b64 = "dGVzdA==" }
      "reframe-custom-cmaf-handler"           = { s3_key = "v0.0.0-test/lambda/reframe-custom-cmaf-handler.zip", sha256_b64 = "dGVzdA==" }
      "reframe-custom-ei-handler"             = { s3_key = "v0.0.0-test/lambda/reframe-custom-ei-handler.zip", sha256_b64 = "dGVzdA==" }
      "reframe-custom-scene-analysis-handler" = { s3_key = "v0.0.0-test/lambda/reframe-custom-scene-analysis-handler.zip", sha256_b64 = "dGVzdA==" }
      "reframe-custom-mediaconvert-handler"   = { s3_key = "v0.0.0-test/lambda/reframe-custom-mediaconvert-handler.zip", sha256_b64 = "dGVzdA==" }
      "reframe-custom-stitch-handler"         = { s3_key = "v0.0.0-test/lambda/reframe-custom-stitch-handler.zip", sha256_b64 = "dGVzdA==" }
      "reframe-custom-tile-handler"           = { s3_key = "v0.0.0-test/lambda/reframe-custom-tile-handler.zip", sha256_b64 = "dGVzdA==" }
      "register-mimir-integrations"           = { s3_key = "v0.0.0-test/lambda/register-mimir-integrations.zip", sha256_b64 = "dGVzdA==" }
      "move-file-to-processed"                = { s3_key = "v0.0.0-test/lambda/move-file-to-processed.zip", sha256_b64 = "dGVzdA==" }
      "parse-xml-feeddata"                    = { s3_key = "v0.0.0-test/lambda/parse-xml-feeddata.zip", sha256_b64 = "dGVzdA==" }
      "get-agentcore-parameters"              = { s3_key = "v0.0.0-test/lambda/get-agentcore-parameters.zip", sha256_b64 = "dGVzdA==" }
      "invoke-xml-processor-agent"            = { s3_key = "v0.0.0-test/lambda/invoke-xml-processor-agent.zip", sha256_b64 = "dGVzdA==" }
      "mimir-asset-handler"                   = { s3_key = "v0.0.0-test/lambda/mimir-asset-handler.zip", sha256_b64 = "dGVzdA==" }
      "mimir-details-handler"                 = { s3_key = "v0.0.0-test/lambda/mimir-details-handler.zip", sha256_b64 = "dGVzdA==" }
      "update-mimir-title"                    = { s3_key = "v0.0.0-test/lambda/update-mimir-title.zip", sha256_b64 = "dGVzdA==" }
      "saga-feed-handler"                     = { s3_key = "v0.0.0-test/lambda/saga-feed-handler.zip", sha256_b64 = "dGVzdA==" }
    }
    layers = {
      "ffmpeg-layer" = { s3_key = "v0.0.0-test/layers/ffmpeg-layer.zip", sha256_b64 = "dGVzdA==" }
    }
    images = {
      "graphics-overlay-handler" = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msaitest-graphics-overlay-handler", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
      "rough-cut-agent"          = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msaitest-rough-cut-agent", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
      "xml-processor-agent"      = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msaitest-xml-processor-agent", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
      "mimir-mcp-server"         = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msaitest-mimir-mcp-server", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
    }
  }
}

run "lambdas_use_the_manifest" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition     = length(setsubtract(keys(var.artifact_manifest.lambdas), keys(aws_lambda_function.this))) == 0
    error_message = "Every Lambda zip in the manifest must have a function."
  }

  assert {
    condition = alltrue([
      for k, f in aws_lambda_function.this :
      f.package_type == "Image"
      ? startswith(f.image_uri, var.artifact_manifest.images["graphics-overlay-handler"].repository_url)
      : (f.s3_bucket == var.artifact_bucket && f.s3_key == var.artifact_manifest.lambdas[k].s3_key)
    ])
    error_message = "Every Lambda must take its code from the manifest: s3_key from lambdas[<key>], or image_uri from images[<key>]."
  }

  assert {
    condition     = alltrue([for k, f in aws_lambda_function.this : f.function_name == "msaitest-${k}"])
    error_message = "Lambda names must be \"<name_prefix>-<key>\" (contract naming rule)."
  }
}

# Same rule as test/shared-account-names.test.js for CDK: every SSM parameter
# the module creates or reads is under var.ssm_prefix, so two deployments
# with different prefixes can share an account.
run "every_ssm_parameter_is_under_ssm_prefix" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    ssm_prefix                  = "/MimirSagaReframer"
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = alltrue(flatten([
      [for p in aws_ssm_parameter.this : startswith(p.name, "/MimirSagaReframer/")],
      [for p in aws_ssm_parameter.agentcore : startswith(p.name, "/MimirSagaReframer/")],
      [for p in aws_ssm_parameter.mcp_gateway : startswith(p.name, "/MimirSagaReframer/")],
    ]))
    error_message = "Every SSM parameter name must start with var.ssm_prefix."
  }

  assert {
    condition     = length(aws_ssm_parameter.this) + length(aws_ssm_parameter.agentcore) + length(aws_ssm_parameter.mcp_gateway) >= 30
    error_message = "Expected at least 30 SSM parameters."
  }

  assert {
    condition = alltrue(flatten([
      for f in ["get-agentcore-parameters", "invoke-xml-processor-agent", "invoke-rough-cut-agent"] : [
        for k, v in local.lambda_extra_environment[f] : v == aws_ssm_parameter.agentcore[trimprefix(v, "/MimirSagaReframer/")].name
      ]
    ]))
    error_message = "The SSM readers' *_PARAMETER env vars must name parameters the module creates under var.ssm_prefix."
  }
}

run "secrets_hold_no_plaintext" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = true
    mimir_api_key               = "tftest-not-a-real-key"
    saga_api_key                = "tftest-not-a-real-key"
    saga_api_url                = "https://saga.example.test"
  }

  assert {
    condition = alltrue([
      for v in concat(
        aws_secretsmanager_secret_version.mimir_api_key,
        aws_secretsmanager_secret_version.saga_api_key,
        aws_secretsmanager_secret_version.saga_api_url,
        aws_secretsmanager_secret_version.saga_feeds_saga_api_key,
        aws_secretsmanager_secret_version.saga_feeds_saga_api_url,
      ) : v.secret_string == null && v.secret_binary == null && v.secret_string_wo_version == var.secret_values_version
    ])
    error_message = "API key values must only go to secret_string_wo (write-only), versioned by secret_values_version."
  }

  assert {
    condition = length(concat(
      aws_secretsmanager_secret_version.mimir_api_key,
      aws_secretsmanager_secret_version.saga_api_key,
      aws_secretsmanager_secret_version.saga_api_url,
      aws_secretsmanager_secret_version.saga_feeds_saga_api_key,
      aws_secretsmanager_secret_version.saga_feeds_saga_api_url,
    )) == 5
    error_message = "manage_secret_values = true must write all five API key secrets."
  }

  assert {
    condition = alltrue([
      for v in [aws_secretsmanager_secret_version.saga_actions_api_key, aws_secretsmanager_secret_version.mimir_webhook_token] :
      v.secret_string == null && v.secret_binary == null
    ])
    error_message = "Generated tokens must only go to secret_string_wo (write-only)."
  }

  assert {
    condition     = alltrue([for s in aws_secretsmanager_secret.this : s.recovery_window_in_days == 0])
    error_message = "force_destroy = true must delete secrets without a recovery window."
  }
}

run "no_secret_values_when_managed_out_of_band" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = length(concat(
      aws_secretsmanager_secret_version.mimir_api_key,
      aws_secretsmanager_secret_version.saga_api_key,
      aws_secretsmanager_secret_version.saga_api_url,
      aws_secretsmanager_secret_version.saga_feeds_saga_api_key,
      aws_secretsmanager_secret_version.saga_feeds_saga_api_url,
    )) == 0
    error_message = "manage_secret_values = false must leave the API key secrets empty."
  }

  assert {
    condition     = length(aws_secretsmanager_secret.this) == 7
    error_message = "The seven secrets exist whether or not their values are managed."
  }
}

run "account_settings_off_creates_no_singletons" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = (
      length(aws_api_gateway_account.this) == 0 &&
      length(aws_bedrock_model_invocation_logging_configuration.this) == 0 &&
      length(aws_xray_trace_segment_destination.this) == 0 &&
      length(aws_xray_indexing_rule.default) == 0
    )
    error_message = "manage_account_settings = false must not create any account-wide singleton."
  }

  assert {
    condition     = length(aws_cloudwatch_log_delivery.agent_traces) == 0 && length(aws_cloudwatch_log_delivery.agent_logs) == 3
    error_message = "Without account settings (X-Ray Transaction Search) only the runtime log deliveries may be created."
  }
}

run "account_settings_on_creates_each_singleton_once" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = (
      length(aws_api_gateway_account.this) == 1 &&
      length(aws_bedrock_model_invocation_logging_configuration.this) == 1 &&
      length(aws_xray_trace_segment_destination.this) == 1 &&
      length(aws_xray_indexing_rule.default) == 1
    )
    error_message = "manage_account_settings = true must create each account-wide singleton exactly once."
  }
}

run "registration_off_creates_no_invocation" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition     = length(aws_lambda_invocation.register_mimir_integrations) == 0
    error_message = "register_mimir_integrations = false must not invoke the registration Lambda."
  }
}

run "registration_on_invokes_once_without_secrets_in_input" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = true
    manage_secret_values        = true
    mimir_api_key               = "tftest-not-a-real-key"
    saga_api_key                = "tftest-not-a-real-key"
    saga_api_url                = "https://saga.example.test"
  }

  assert {
    condition     = length(aws_lambda_invocation.register_mimir_integrations) == 1
    error_message = "register_mimir_integrations = true must invoke the registration Lambda once."
  }

  assert {
    condition     = !strcontains(aws_lambda_invocation.register_mimir_integrations[0].input, "tftest-not-a-real-key")
    error_message = "The registration input is stored in state: it must carry ARNs, never the key."
  }
}

run "taggable_resources_carry_the_tags" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  # A test cannot enumerate every resource, so this covers each for_each
  # collection of taggable types. The CI parity run against a real plan checks
  # the rest.
  assert {
    condition = alltrue(flatten([
      [for r in aws_lambda_function.this : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_s3_bucket.this : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_dynamodb_table.this : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_sfn_state_machine.this : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_secretsmanager_secret.this : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_ssm_parameter.this : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_cloudwatch_log_group.sfn : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_cloudwatch_metric_alarm.sfn_executions_failed : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_bedrockagentcore_agent_runtime.this : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_bedrock_inference_profile.this : lookup(r.tags, "Environment", "") == "test"],
      [lookup(aws_bedrockagentcore_memory.shared.tags, "Environment", "") == "test"],
      [for r in aws_bedrockagentcore_gateway.mcp : lookup(r.tags, "Environment", "") == "test"],
      [for r in aws_cognito_user_pool.mcp_gateway : lookup(r.tags, "Environment", "") == "test"],
      [lookup(aws_s3vectors_vector_bucket.this.tags, "Environment", "") == "test"],
      [for r in aws_s3vectors_index.this : lookup(r.tags, "Environment", "") == "test"],
    ]))
    error_message = "Every taggable resource must set tags = local.tags (from var.tags)."
  }

  # Workflow tag (cost-allocation/workflows.json), default key MimirSagaWorkflow.
  assert {
    condition = alltrue(flatten([
      [for r in aws_lambda_function.this : contains(["rough-cut", "reframe-graphics", "vertical-reframe", "reframe-custom", "summarize", "chapterize", "story-research", "embeddings", "saga-feeds", "mcp", "shared"], lookup(r.tags, "MimirSagaWorkflow", ""))],
      [for r in aws_ssm_parameter.this : lookup(r.tags, "MimirSagaWorkflow", "") == "shared"],
    ]))
    error_message = "Every Lambda must carry a known MimirSagaWorkflow tag; resources not listed in workflows.json are shared."
  }
  assert {
    condition = (
      aws_lambda_function.this["summarizer-handler-infra"].tags["MimirSagaWorkflow"] == "summarize"
      && aws_sfn_state_machine.this["rough-cut-timeline"].tags["MimirSagaWorkflow"] == "rough-cut"
      && aws_cloudwatch_log_group.sfn["vertical-reframe"].tags["MimirSagaWorkflow"] == "vertical-reframe"
      && aws_bedrockagentcore_agent_runtime.this["mimir-mcp-server"].tags["MimirSagaWorkflow"] == "mcp"
      && aws_bedrock_inference_profile.this["reframe-custom-nova-pro"].tags["MimirSagaWorkflow"] == "reframe-custom"
    )
    error_message = "Workflow tags must follow cost-allocation/workflows.json."
  }
}

run "cost_allocation_job_tags_and_inference_profiles" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition     = length(aws_bedrock_inference_profile.this) == 8
    error_message = "One inference profile per workflows.json profile entry."
  }
  assert {
    condition = (
      aws_bedrock_inference_profile.this["summarize-nova-pro"].model_source[0].copy_from == "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.nova-pro-v1:0"
      && aws_bedrock_inference_profile.this["saga-feeds-nova-pro"].model_source[0].copy_from == "arn:aws:bedrock:us-east-1::foundation-model/amazon.nova-pro-v1:0"
      && aws_bedrock_inference_profile.this["rough-cut-agent-model"].model_source[0].copy_from == "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-4-6"
    )
    error_message = "A system inference profile id copies the inference profile ARN; a foundation model id the foundation-model ARN."
  }
  assert {
    condition     = alltrue([for p in aws_bedrock_inference_profile.this : can(regex("^([0-9a-zA-Z:.][ _-]?)+$", p.description)) && can(regex("^([0-9a-zA-Z][ _-]?)+$", p.name))])
    error_message = "Profile name and description must match the Bedrock API patterns."
  }
  assert {
    condition = (
      aws_lambda_function.this["transcribe-handler"].environment[0].variables["COST_ALLOCATION_TAGS"] == jsonencode({ Environment = "test" })
      && aws_lambda_function.this["transcribe-handler"].environment[0].variables["WORKFLOW_TAG_KEY"] == "MimirSagaWorkflow"
      && aws_lambda_function.this["reframe-custom-mediaconvert-handler"].environment[0].variables["COST_WORKFLOW"] == "reframe-custom"
      && aws_lambda_function.this["classify-category-handler"].environment[0].variables["COST_WORKFLOW"] == "reframe-graphics"
    )
    error_message = "The job-starting Lambdas get the job tag env vars, the Bedrock callers their workflow."
  }
}

run "inference_profiles_and_workflow_tag_off" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings           = false
    register_mimir_integrations       = false
    manage_secret_values              = false
    enable_bedrock_inference_profiles = false
    workflow_tag_key                  = ""
  }

  assert {
    condition     = length(aws_bedrock_inference_profile.this) == 0
    error_message = "enable_bedrock_inference_profiles = false creates no profiles."
  }
  assert {
    condition = alltrue([
      for r in aws_lambda_function.this : !contains(keys(r.environment[0].variables), "BEDROCK_INFERENCE_PROFILES") && !contains(keys(r.tags), "MimirSagaWorkflow")
    ])
    error_message = "Without profiles no Lambda gets BEDROCK_INFERENCE_PROFILES; with workflow_tag_key = \"\" no resource gets the workflow tag."
  }
}

run "cost_allocation_tags_are_validated" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    tags = { "aws:cost" = "x" }
  }

  expect_failures = [var.tags]
}

run "mimir_auth_is_read_from_the_mimir_instance_when_unset" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_secret_values = false
  }

  assert {
    condition     = aws_lambda_function.this["mimir-handler"].environment[0].variables["MIMIR_ALLOWED_ISSUER"] == "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_TestPool1"
    error_message = "An empty mimir_allowed_issuer must be read from <instance>.mjoll.no/api/v1."
  }

  assert {
    condition     = aws_lambda_function.this["mimir-handler"].environment[0].variables["MIMIR_ALLOWED_AUDIENCE"] == "testclientid123"
    error_message = "An empty mimir_allowed_audience must be read from the same document."
  }
}

run "explicit_mimir_auth_wins_and_skips_the_lookup" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    mimir_allowed_issuer   = "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Explicit1"
    mimir_allowed_audience = "explicitclient"
    manage_secret_values   = false
  }

  assert {
    condition     = length(data.http.mimir_client_config) == 0
    error_message = "With both values set, the Mimir document must not be read."
  }

  assert {
    condition     = aws_lambda_function.this["mimir-handler"].environment[0].variables["MIMIR_ALLOWED_ISSUER"] == "https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Explicit1"
    error_message = "An explicit mimir_allowed_issuer must be used as given."
  }
}

run "fails_closed_without_a_mimir_issuer" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_secret_values = false
  }

  override_data {
    target = data.http.mimir_client_config
    values = {
      status_code   = 200
      response_body = "{\"clientConfig\":{}}"
    }
  }

  expect_failures = [terraform_data.mimir_auth_check]
}

run "lambda_insights_and_access_logging_off_by_default" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition     = length(aws_iam_role_policy_attachment.lambda_insights) == 0 && length(aws_s3_bucket_logging.this) == 0 && length(aws_s3_bucket_logging.bedrock_logs) == 0
    error_message = "Lambda Insights and S3 access logging must be off unless their inputs are set."
  }
}

run "lambda_insights_and_access_logging_on" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
    lambda_insights_layer_arn   = "arn:aws:lambda:us-east-1:111122223333:layer:LambdaInsightsExtension:99"
    log_bucket_id               = "access-logs-bucket"
  }

  assert {
    condition = alltrue([
      for k, f in aws_lambda_function.this :
      f.package_type == "Image" ? !contains(f.layers, var.lambda_insights_layer_arn) : contains(f.layers, var.lambda_insights_layer_arn)
    ])
    error_message = "Every zip Lambda (x86_64) must get the Lambda Insights layer; image Lambdas cannot take layers."
  }

  assert {
    condition     = length(aws_iam_role_policy_attachment.lambda_insights) == length([for f in aws_lambda_function.this : f if f.package_type != "Image"])
    error_message = "Every Lambda with the layer must get CloudWatchLambdaInsightsExecutionRolePolicy."
  }

  assert {
    condition     = alltrue([for a in aws_iam_role_policy_attachment.lambda_insights : a.policy_arn == "arn:aws:iam::aws:policy/CloudWatchLambdaInsightsExecutionRolePolicy"])
    error_message = "Lambda Insights policy ARN."
  }

  assert {
    condition     = length(aws_s3_bucket_logging.this) == length(aws_s3_bucket.this) && length(aws_s3_bucket_logging.bedrock_logs) == 1
    error_message = "With log_bucket_id set, every pipeline bucket must log to it."
  }

  assert {
    condition     = alltrue([for k, l in aws_s3_bucket_logging.this : l.target_bucket == "access-logs-bucket" && l.target_prefix == "s3-access/${k}/"])
    error_message = "Each bucket logs under its own prefix <log_prefix><bucket key>/."
  }
}

run "lambda_insights_arm64_layer_skips_x86_functions" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    lambda_insights_layer_arn   = "arn:aws:lambda:us-east-1:111122223333:layer:LambdaInsightsExtension-Arm64:99"
  }

  assert {
    condition     = length(aws_iam_role_policy_attachment.lambda_insights) == 0 && alltrue([for f in aws_lambda_function.this : !contains(f.layers, var.lambda_insights_layer_arn)])
    error_message = "An arm64 Lambda Insights layer must not be added to x86_64 functions."
  }
}

run "name_prefix_over_32_characters_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    name_prefix                 = "mimirsaga-media-prof-1234-us-east-1"
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  expect_failures = [var.name_prefix]
}

run "name_prefix_of_32_characters" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    name_prefix                 = "mimirsaga-media-prof-1234-us-e-1"
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = alltrue(concat(
      [for f in aws_lambda_function.this : length(f.function_name) <= 64],
      [for r in aws_iam_role.lambda : length(r.name) <= 64],
      [for r in aws_iam_role.service : length(r.name) <= 64],
      [for r in aws_iam_role.sfn : length(r.name) <= 64],
      [for r in aws_cloudwatch_event_rule.this : length(r.name) <= 64],
      [for b in aws_s3_bucket.this : length(b.bucket) <= 63],
      [for b in aws_s3_bucket.bedrock_logs : length(b.bucket) <= 63],
      [length(aws_s3vectors_vector_bucket.this.vector_bucket_name) <= 63],
      [for s in aws_sfn_state_machine.this : length(s.name) <= 80],
      [for r in aws_bedrockagentcore_agent_runtime.this : can(regex("^[a-zA-Z][a-zA-Z0-9_]{0,47}$", r.agent_runtime_name))],
      [can(regex("^[a-zA-Z][a-zA-Z0-9_]{0,47}$", aws_bedrockagentcore_memory.shared.name))],
      [for d in aws_cloudwatch_log_delivery_source.agent_logs : length(d.name) <= 60],
      [for d in aws_cloudwatch_log_delivery_source.agent_traces : length(d.name) <= 60],
      [for d in aws_cloudwatch_log_delivery_destination.agent_logs : length(d.name) <= 60],
      [for d in aws_cloudwatch_log_delivery_destination.agent_traces : length(d.name) <= 60],
      [for d in aws_cognito_user_pool_domain.mcp_gateway : length(d.domain) <= 63],
    ))
    error_message = "Every physical name must be within its AWS limit."
  }

  assert {
    condition = (
      length(distinct([for f in aws_lambda_function.this : f.function_name])) == length(aws_lambda_function.this) &&
      length(distinct([for b in aws_s3_bucket.this : b.bucket])) == length(aws_s3_bucket.this) &&
      length(distinct([for r in aws_bedrockagentcore_agent_runtime.this : r.agent_runtime_name])) == length(aws_bedrockagentcore_agent_runtime.this)
    )
    error_message = "Shortened names must stay unique."
  }

  assert {
    condition = (
      aws_lambda_function.this["mimir-handler"].function_name == "mimirsaga-media-prof-1234-us-e-1-mimir-handler" &&
      aws_lambda_function.this["reframe-custom-scene-analysis-handler"].function_name == "${substr("mimirsaga-media-prof-1234-us-e-1-reframe-custom-scene-analysis-handler", 0, 55)}-${substr(sha1("mimirsaga-media-prof-1234-us-e-1-reframe-custom-scene-analysis-handler"), 0, 8)}"
    )
    error_message = "Names within the limit are unchanged; longer ones keep their start and end in 8 hex of the full name's SHA-1."
  }
}

run "rough_cut_embed_concurrency_defaults_to_10" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition     = jsondecode(aws_sfn_state_machine.this["rough-cut-timeline"].definition).States.EnsureEmbeddings.MaxConcurrency == 10
    error_message = "EnsureEmbeddings MaxConcurrency is not the number 10 by default."
  }
}

run "rough_cut_embed_concurrency_is_passed_through" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
    rough_cut_embed_concurrency = 7
  }

  assert {
    condition     = jsondecode(aws_sfn_state_machine.this["rough-cut-timeline"].definition).States.EnsureEmbeddings.MaxConcurrency == 7
    error_message = "EnsureEmbeddings MaxConcurrency does not follow rough_cut_embed_concurrency."
  }
}

run "rough_cut_embed_concurrency_over_30_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
    rough_cut_embed_concurrency = 31
  }

  expect_failures = [var.rough_cut_embed_concurrency]
}

run "rough_cut_embed_concurrency_fraction_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
    rough_cut_embed_concurrency = 2.5
  }

  expect_failures = [var.rough_cut_embed_concurrency]
}

# ---------------------------------------------------------------- Video model

run "video_model_defaults_to_nova_pro" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = (
      aws_lambda_function.this["summarizer-handler-infra"].environment[0].variables["SUMMARIZER_MODEL_ID"] == "us.amazon.nova-pro-v1:0"
      && aws_lambda_function.this["chapterize-handler"].environment[0].variables["CHAPTERIZE_MODEL_ID"] == "us.amazon.nova-pro-v1:0"
      && aws_lambda_function.this["reframe-custom-scene-analysis-handler"].environment[0].variables["NOVA_MODEL_ID"] == "us.amazon.nova-pro-v1:0"
    )
    error_message = "The video calls default to Nova Pro."
  }
  assert {
    condition     = length([for k, _ in aws_bedrock_inference_profile.this : k if endswith(k, "-nova-2-lite")]) == 0
    error_message = "No Nova 2 Lite profile is created with the default video model."
  }
}

run "video_model_nova_2_lite" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    video_model_id              = "us.amazon.nova-2-lite-v1:0"
  }

  assert {
    condition = (
      aws_lambda_function.this["summarizer-handler-infra"].environment[0].variables["SUMMARIZER_MODEL_ID"] == "us.amazon.nova-2-lite-v1:0"
      && aws_lambda_function.this["chapterize-handler"].environment[0].variables["CHAPTERIZE_MODEL_ID"] == "us.amazon.nova-2-lite-v1:0"
      && aws_lambda_function.this["reframe-custom-scene-analysis-handler"].environment[0].variables["NOVA_MODEL_ID"] == "us.amazon.nova-2-lite-v1:0"
      && aws_lambda_function.this["story-research-handler"].environment[0].variables["BEDROCK_MODEL_ID"] == "us.amazon.nova-pro-v1:0"
      && aws_lambda_function.this["classify-category-handler"].environment[0].variables["CLASSIFY_MODEL_ID"] == "us.amazon.nova-pro-v1:0"
    )
    error_message = "video_model_id sets the three video calls only; the text calls stay on Nova Pro."
  }
  assert {
    condition = (
      sort(keys(aws_bedrock_inference_profile.this)) == sort(["summarize-nova-2-lite", "chapterize-nova-2-lite", "reframe-custom-nova-2-lite", "reframe-custom-nova-pro", "reframe-graphics-nova-pro", "story-research-nova-pro", "rough-cut-agent-model", "rough-cut-nova-pro", "saga-feeds-nova-pro"])
      && aws_bedrock_inference_profile.this["summarize-nova-2-lite"].model_source[0].copy_from == "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.nova-2-lite-v1:0"
      && aws_bedrock_inference_profile.this["reframe-custom-nova-2-lite"].tags["MimirSagaWorkflow"] == "reframe-custom"
    )
    error_message = "The video workflows get Nova 2 Lite profiles; Summarize and Chapterize get no Nova Pro profile."
  }
}

run "headline_model_defaults_to_nova_pro" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = (
      aws_lambda_function.this["classify-category-handler"].environment[0].variables["CLASSIFY_MODEL_ID"] == "us.amazon.nova-pro-v1:0"
      && contains(keys(aws_bedrock_inference_profile.this), "reframe-graphics-nova-pro")
      && contains(keys(aws_bedrock_inference_profile.this), "reframe-custom-nova-pro")
      && length([for k in keys(aws_bedrock_inference_profile.this) : k if endswith(k, "-gpt-6-2-sol") || endswith(k, "-haiku-5-5")]) == 0
    )
    error_message = "The default headline model is Nova Pro, through the reframe-graphics and reframe-custom Nova Pro profiles; no profile for another headline model."
  }
}

run "headline_model_gpt_sol" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    headline_model_id           = "us.openai.gpt-6.2-sol"
  }

  assert {
    condition = (
      aws_lambda_function.this["classify-category-handler"].environment[0].variables["CLASSIFY_MODEL_ID"] == "us.openai.gpt-6.2-sol"
      && aws_lambda_function.this["story-research-handler"].environment[0].variables["BEDROCK_MODEL_ID"] == "us.amazon.nova-pro-v1:0"
      && aws_bedrock_inference_profile.this["reframe-graphics-gpt-6-2-sol"].model_source[0].copy_from == "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.openai.gpt-6.2-sol"
      && aws_bedrock_inference_profile.this["reframe-custom-gpt-6-2-sol"].tags["MimirSagaWorkflow"] == "reframe-custom"
      && !contains(keys(aws_bedrock_inference_profile.this), "reframe-graphics-nova-pro")
      && contains(keys(aws_bedrock_inference_profile.this), "reframe-custom-nova-pro")
    )
    error_message = "headline_model_id moves the headline call and its two profiles to GPT Sol; Reframe Custom keeps its Nova Pro profile for the scene analysis."
  }
}

run "headline_model_other_value_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    headline_model_id           = "us.openai.gpt-6.1-sol"
  }

  expect_failures = [var.headline_model_id]
}

run "video_model_other_value_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    video_model_id              = "us.amazon.nova-lite-v1:0"
  }

  expect_failures = [var.video_model_id]
}

# ---------------------------------------------------------------- Rough Cut agent model

run "agent_model_defaults_to_sonnet_4_6" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = (
      aws_bedrockagentcore_agent_runtime.this["rough-cut-agent"].environment_variables["AGENT_MODEL_ID"] == "us.anthropic.claude-sonnet-4-6"
      && aws_bedrock_inference_profile.this["rough-cut-agent-model"].name == "msaitest-rough-cut-agent-model"
    )
    error_message = "The default agent model is Claude Sonnet 4.6 and keeps the profile name msaitest-rough-cut-agent-model."
  }
}

run "agent_model_ergo" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    agent_model_id              = "us.amazon.ergo-1.0"
  }

  assert {
    condition = (
      aws_bedrockagentcore_agent_runtime.this["rough-cut-agent"].environment_variables["AGENT_MODEL_ID"] == "us.amazon.ergo-1.0"
      && aws_bedrock_inference_profile.this["rough-cut-agent-model"].name == "msaitest-rough-cut-agent-model-ergo-1-0"
      && aws_bedrock_inference_profile.this["rough-cut-agent-model"].model_source[0].copy_from == "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.amazon.ergo-1.0"
      && aws_bedrock_inference_profile.this["rough-cut-nova-pro"].name == "msaitest-rough-cut-nova-pro"
    )
    error_message = "agent_model_id sets the agent's model and an agent-model profile named after it; the Nova Pro fallback profile stays."
  }
}

run "agent_model_sonnet_5_5_profile_name" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    agent_model_id              = "us.anthropic.claude-sonnet-5-5"
  }

  assert {
    condition     = aws_bedrock_inference_profile.this["rough-cut-agent-model"].name == "msaitest-rough-cut-agent-model-sonnet-5-5"
    error_message = "The CDK and Terraform agent-model profile suffixes match (lib/agent-model.ts)."
  }
}

run "agent_model_opus_5_5" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    agent_model_id              = "us.anthropic.claude-opus-5-5"
  }

  assert {
    condition = (
      aws_bedrockagentcore_agent_runtime.this["rough-cut-agent"].environment_variables["AGENT_MODEL_ID"] == "us.anthropic.claude-opus-5-5"
      && aws_bedrock_inference_profile.this["rough-cut-agent-model"].name == "msaitest-rough-cut-agent-model-opus-5-5"
    )
    error_message = "agent_model_id Claude Opus 5.5 sets the agent's model and an agent-model profile named after it (lib/agent-model.ts)."
  }
}

run "agent_model_other_value_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    agent_model_id              = "global.amazon.ergo-1.0"
  }

  expect_failures = [var.agent_model_id]
}

# ---------------------------------------------------------------- Staged media retention

run "staged_media_retention_defaults_to_3_days" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = (
      length(aws_s3_bucket_lifecycle_configuration.this["reframed-videos"].rule) == 1
      && one(aws_s3_bucket_lifecycle_configuration.this["reframed-videos"].rule).id == "expire-staged-reframe-outputs"
      && one(one(aws_s3_bucket_lifecycle_configuration.this["reframed-videos"].rule).expiration).days == 3
      && one(one(aws_s3_bucket_lifecycle_configuration.this["reframed-videos"].rule).noncurrent_version_expiration).noncurrent_days == 3
    )
    error_message = "reframed-videos must expire current and noncurrent versions after 3 days by default."
  }

  assert {
    condition = (
      length([for r in aws_s3_bucket_lifecycle_configuration.this["video-embedding-staging"].rule : r if r.id == "expire-objects" && one(r.expiration).days == 7]) == 1
      && toset([for r in aws_s3_bucket_lifecycle_configuration.this["video-embedding-staging"].rule : one(r.filter).prefix if r.id != "expire-objects" && one(r.expiration).days == 3]) == toset(["videos/", "summarizer/", "chapterize/", "vertical-reframe/", "reframe-custom/", "live-flat/"])
      && length(aws_s3_bucket_lifecycle_configuration.this["video-embedding-staging"].rule) == 7
    )
    error_message = "The staging bucket keeps its 7-day rule and expires only the staged video copy prefixes after 3 days (not transcripts/, embeddings/ or stability/)."
  }
}

run "staged_media_retention_is_passed_through" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    staged_media_retention_days = 1
  }

  assert {
    condition = (
      one(one(aws_s3_bucket_lifecycle_configuration.this["reframed-videos"].rule).expiration).days == 1
      && alltrue([for r in aws_s3_bucket_lifecycle_configuration.this["video-embedding-staging"].rule : one(r.expiration).days == (r.id == "expire-objects" ? 7 : 1)])
    )
    error_message = "The staged media rules must follow staged_media_retention_days; the 7-day staging rule must not."
  }
}

run "staged_media_retention_zero_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    staged_media_retention_days = 0
  }

  expect_failures = [var.staged_media_retention_days]
}

run "staged_media_retention_fraction_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    staged_media_retention_days = 1.5
  }

  expect_failures = [var.staged_media_retention_days]
}

# ---------------------------------------------------------------- Mimir field IDs
# Field IDs are unique per Mimir tenant (made-up IDs here). Same settings as
# CDK mimirContentTypeFieldId, mimirClipTypeFieldId, mimirRawContentTypeValue
# and mimirSocialPostContentTypeValue.

run "mimir_field_ids_default_blank" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = (
      aws_lambda_function.this["classify-clip-handler"].environment[0].variables["MIMIR_CONTENT_TYPE_FIELD_ID"] == ""
      && aws_lambda_function.this["classify-clip-handler"].environment[0].variables["MIMIR_CLIP_TYPE_FIELD_ID"] == ""
      && aws_lambda_function.this["classify-clip-handler"].environment[0].variables["MIMIR_RAW_CONTENT_TYPE_VALUE"] == "raw"
      && aws_lambda_function.this["vertical-reframe-handler"].environment[0].variables["MIMIR_CONTENT_TYPE_FIELD_ID"] == ""
      && aws_lambda_function.this["vertical-reframe-handler"].environment[0].variables["MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE"] == "02_social_post"
    )
    error_message = "By default the field IDs are blank (classification and the social-post tag off) and the values are raw and 02_social_post."
  }
}

run "mimir_field_ids_are_passed_through" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings              = false
    register_mimir_integrations          = false
    manage_secret_values                 = false
    mimir_content_type_field_id          = " 11111111-aaaa-4bbb-8ccc-000000000001 "
    mimir_clip_type_field_id             = "22222222-aaaa-4bbb-8ccc-000000000002"
    mimir_raw_content_type_value         = "Camera_Original"
    mimir_social_post_content_type_value = "social"
  }

  assert {
    condition = (
      aws_lambda_function.this["classify-clip-handler"].environment[0].variables["MIMIR_CONTENT_TYPE_FIELD_ID"] == "11111111-aaaa-4bbb-8ccc-000000000001"
      && aws_lambda_function.this["classify-clip-handler"].environment[0].variables["MIMIR_CLIP_TYPE_FIELD_ID"] == "22222222-aaaa-4bbb-8ccc-000000000002"
      && aws_lambda_function.this["classify-clip-handler"].environment[0].variables["MIMIR_RAW_CONTENT_TYPE_VALUE"] == "Camera_Original"
      && aws_lambda_function.this["vertical-reframe-handler"].environment[0].variables["MIMIR_CONTENT_TYPE_FIELD_ID"] == "11111111-aaaa-4bbb-8ccc-000000000001"
      && aws_lambda_function.this["vertical-reframe-handler"].environment[0].variables["MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE"] == "social"
    )
    error_message = "The Mimir field IDs (trimmed) and content type values must reach classify-clip-handler and vertical-reframe-handler."
  }
}

run "mimir_field_values_blank_mean_default" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings              = false
    register_mimir_integrations          = false
    manage_secret_values                 = false
    mimir_raw_content_type_value         = " "
    mimir_social_post_content_type_value = ""
  }

  assert {
    condition = (
      aws_lambda_function.this["classify-clip-handler"].environment[0].variables["MIMIR_RAW_CONTENT_TYPE_VALUE"] == "raw"
      && aws_lambda_function.this["vertical-reframe-handler"].environment[0].variables["MIMIR_SOCIAL_POST_CONTENT_TYPE_VALUE"] == "02_social_post"
    )
    error_message = "Blank content type values must fall back to raw and 02_social_post, as CDK does."
  }
}

# ---------------------------------------------------------------- Customer media buckets

run "source_media_no_grant_by_default" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  # transcribe-handler and embedding-trigger-handler already read the staging
  # bucket (an Action list); the media grant is the lone "s3:GetObject" string.
  assert {
    condition = alltrue([for k in ["summarizer-handler-infra", "chapterize-handler", "video-to-s3-handler", "transcribe-handler", "embedding-trigger-handler", "vertical-reframe-handler", "reframe-custom-cmaf-handler"] : (
      aws_lambda_function.this[k].environment[0].variables.SOURCE_MEDIA_BUCKETS == "[]"
      && length([for s in jsondecode(aws_iam_role_policy.lambda[k].policy).Statement : s if s.Action == "s3:GetObject"]) == 0
    )])
    error_message = "Without source_media_bucket_arns there must be no s3:GetObject grant and SOURCE_MEDIA_BUCKETS must be []."
  }

  # MediaConvert's own s3:GetObject is the Action list on the staging and
  # output buckets; the media grant would be a lone "s3:GetObject" string.
  assert {
    condition     = length([for s in jsondecode(aws_iam_role_policy.service["media-convert-role/S3Access"].policy).Statement : s if s.Action == "s3:GetObject"]) == 0
    error_message = "Without source_media_bucket_arns the MediaConvert role must have no media bucket grant."
  }

  assert {
    condition = (
      aws_iam_role.lambda["summarizer-handler-infra"].name == "msaitest-summarizer-handler-infra"
      && aws_iam_role.lambda["chapterize-handler"].name == "msaitest-chapterize-handler"
      && aws_iam_role.lambda["video-to-s3-handler"].name == "msaitest-video-to-s3-handler"
      && aws_iam_role.lambda["transcribe-handler"].name == "msaitest-transcribe-handler"
      && aws_iam_role.lambda["embedding-trigger-handler"].name == "msaitest-embedding-trigger-handler"
      && aws_iam_role.lambda["vertical-reframe-handler"].name == "msaitest-vertical-reframe-handler"
      && aws_iam_role.lambda["reframe-custom-cmaf-handler"].name == "msaitest-reframe-custom-cmaf-handler"
      && aws_iam_role.service["media-convert-role"].name == "msaitest-media-convert-role"
      && output.summarizer_handler_role_arn == aws_iam_role.lambda["summarizer-handler-infra"].arn
      && output.chapterize_handler_role_arn == aws_iam_role.lambda["chapterize-handler"].arn
      && output.video_to_s3_handler_role_arn == aws_iam_role.lambda["video-to-s3-handler"].arn
      && output.transcribe_handler_role_arn == aws_iam_role.lambda["transcribe-handler"].arn
      && output.embedding_trigger_handler_role_arn == aws_iam_role.lambda["embedding-trigger-handler"].arn
      && aws_iam_role.lambda["live-flatten-handler"].name == "msaitest-live-flatten-handler"
      && output.live_flatten_handler_role_arn == aws_iam_role.lambda["live-flatten-handler"].arn
      && output.vertical_reframe_handler_role_arn == aws_iam_role.lambda["vertical-reframe-handler"].arn
      && output.reframe_custom_cmaf_handler_role_arn == aws_iam_role.lambda["reframe-custom-cmaf-handler"].arn
      && output.media_convert_role_arn == aws_iam_role.service["media-convert-role"].arn
    )
    error_message = "The nine media-reading roles must have fixed <name_prefix> names and be output."
  }
}

run "source_media_grant_is_get_object_only" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
    source_media_bucket_arns    = ["arn:aws:s3:::example-upload-*", "arn:aws:s3:::media-archive"]
  }

  assert {
    condition = alltrue([for k in ["summarizer-handler-infra", "chapterize-handler", "video-to-s3-handler", "transcribe-handler", "embedding-trigger-handler", "live-flatten-handler", "vertical-reframe-handler", "reframe-custom-cmaf-handler"] : (
      jsondecode(aws_lambda_function.this[k].environment[0].variables.SOURCE_MEDIA_BUCKETS) == ["example-upload-*", "media-archive"]
      && length([for s in jsondecode(aws_iam_role_policy.lambda[k].policy).Statement : s
      if s.Action == "s3:GetObject" && s.Resource == ["arn:aws:s3:::example-upload-*/*", "arn:aws:s3:::media-archive/*"]]) == 1
    )])
    error_message = "The eight media-reading Lambda roles must get s3:GetObject on <arn>/* of each source_media_bucket_arns entry, and the bucket patterns in SOURCE_MEDIA_BUCKETS."
  }

  assert {
    condition = length([for s in jsondecode(aws_iam_role_policy.service["media-convert-role/S3Access"].policy).Statement : s
    if s.Action == "s3:GetObject" && s.Resource == ["arn:aws:s3:::example-upload-*/*", "arn:aws:s3:::media-archive/*"]]) == 1
    error_message = "The MediaConvert role must get s3:GetObject on <arn>/* of each source_media_bucket_arns entry (Reframe reads the original in place)."
  }

  assert {
    condition = alltrue([for k, p in aws_iam_role_policy.lambda : !strcontains(p.policy, "example-upload-")
    if !contains(["summarizer-handler-infra", "chapterize-handler", "video-to-s3-handler", "transcribe-handler", "embedding-trigger-handler", "live-flatten-handler", "vertical-reframe-handler", "reframe-custom-cmaf-handler"], k)])
    error_message = "Only the eight media-reading Lambda roles get the media bucket grant (not stability-analysis-handler, not reframe-custom-mediaconvert-handler, not any other)."
  }

  assert {
    condition = length([for s in jsondecode(aws_iam_role_policy.lambda["live-flatten-handler"].policy).Statement : s
    if s.Action != "s3:GetObject"]) == 1 && anytrue([for s in jsondecode(aws_iam_role_policy.lambda["live-flatten-handler"].policy).Statement : s.Action == ["s3:GetObject", "s3:PutObject"] && endswith(s.Resource, "/live-flat/*")])
    error_message = "live-flatten-handler: besides the media read, only s3:GetObject and s3:PutObject on staging live-flat/*."
  }

  assert {
    condition     = alltrue([for k, p in aws_iam_role_policy.service : !strcontains(p.policy, "example-upload-") if k != "media-convert-role/S3Access"])
    error_message = "No other service role (Step Functions, AgentCore, ...) and no other MediaConvert policy gets the media bucket grant."
  }
}

run "source_media_object_arn_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = true
    register_mimir_integrations = false
    manage_secret_values        = false
    source_media_bucket_arns    = ["arn:aws:s3:::example-upload-*/*"]
  }

  expect_failures = [var.source_media_bucket_arns]
}

# ---------------------------------------------------------------- Saga feeds switch

run "saga_feeds_on_by_default" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition = alltrue([
      contains(keys(aws_lambda_function.this), "saga-feed-handler"),
      contains(keys(aws_lambda_function.this), "item-create-webhook"),
      contains(keys(aws_s3_bucket.this), "saga-feeds-processed"),
      contains(keys(aws_dynamodb_table.this), "saga-feed-items"),
      contains(keys(aws_sfn_state_machine.this), "saga-feeds-ingestion-state-machine"),
      contains(keys(aws_sfn_state_machine.this), "saga-feeds-webhook"),
      contains(keys(aws_bedrockagentcore_agent_runtime.this), "xml-processor-agent"),
      contains(keys(aws_secretsmanager_secret.this), "saga-feeds-saga-api-key"),
      length(aws_cloudwatch_event_rule.this) == 1,
      contains(keys(aws_api_gateway_method.this), "item-change-webhook-api:/webhook/item-create:POST"),
    ])
    error_message = "enable_saga_feeds defaults to true and must plan every Saga feeds resource."
  }
}

run "saga_feeds_off_plans_no_feeds_resources" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = true
    manage_secret_values        = true
    mimir_api_key               = "tftest-not-a-real-key"
    saga_api_key                = "tftest-not-a-real-key"
    saga_api_url                = "https://saga.example.test"
    enable_saga_feeds           = false
  }

  assert {
    condition     = length(setintersection(keys(aws_lambda_function.this), local.saga_feeds_keys.lambda)) == 0 && length(setintersection(keys(aws_iam_role.lambda), local.saga_feeds_keys.lambda)) == 0
    error_message = "With enable_saga_feeds = false no feeds Lambda or Lambda role may be planned."
  }

  assert {
    condition = alltrue([
      length(setintersection(keys(aws_s3_bucket.this), local.saga_feeds_keys.bucket)) == 0,
      length(aws_dynamodb_table.this) == 0,
      length(setintersection(keys(aws_sfn_state_machine.this), local.saga_feeds_keys.state_machine)) == 0,
      length(setintersection(keys(aws_iam_role.sfn), local.saga_feeds_keys.state_machine)) == 0,
      length(setintersection(keys(aws_iam_role.service), local.saga_feeds_keys.service_role)) == 0,
      length(aws_cloudwatch_event_rule.this) == 0,
      length(aws_cloudwatch_event_target.this) == 0,
      length(setintersection(keys(aws_secretsmanager_secret.this), local.saga_feeds_keys.secret)) == 0,
      length(aws_secretsmanager_secret_version.saga_feeds_saga_api_key) == 0,
      length(aws_secretsmanager_secret_version.saga_feeds_saga_api_url) == 0,
      !contains(keys(aws_ssm_parameter.this), "saga-feeds/dynamodb/table-name"),
      !contains(keys(aws_bedrockagentcore_agent_runtime.this), "xml-processor-agent"),
      length([for k in keys(aws_ssm_parameter.agentcore) : k if strcontains(k, "xml_processor_agent")]) == 0,
      length(setintersection(keys(aws_api_gateway_resource.l2), local.saga_feeds_keys.api_resource)) == 0,
      length([for k in keys(aws_api_gateway_method.this) : k if strcontains(k, "item-create") || strcontains(k, "item-change:")]) == 0,
      length([for k, p in aws_lambda_permission.this : k if contains(local.saga_feeds_keys.lambda, p.function_name)]) == 0,
      !strcontains(aws_iam_role_policy.agentcore_runtime.policy, "saga-feeds"),
    ])
    error_message = "With enable_saga_feeds = false the feeds buckets, table, state machines, roles, rule, secrets, SSM parameters, xml-processor agent and feed webhook endpoints must not be planned."
  }

  assert {
    condition = alltrue([
      contains(keys(aws_lambda_function.this), "mimir-asset-handler-infra"),
      contains(keys(aws_lambda_function.this), "story-context-handler"),
      contains(keys(aws_sfn_state_machine.this), "rough-cut-timeline"),
      contains(keys(aws_api_gateway_method.this), "item-change-webhook-api:/webhook/item-embed:POST"),
      contains(keys(aws_bedrockagentcore_agent_runtime.this), "rough-cut-agent"),
      contains(keys(aws_bedrockagentcore_agent_runtime.this), "mimir-mcp-server"),
      contains(keys(aws_secretsmanager_secret.this), "saga-api-key"),
      length(aws_secretsmanager_secret_version.saga_api_key) == 1,
      length(aws_lambda_invocation.register_mimir_integrations) == 1,
    ])
    error_message = "Shared resources (webhook API, Saga secrets, rough cut, other agents, registration) must stay with enable_saga_feeds = false."
  }
}

# ---------------------------------------------------------------- existing secrets

run "existing_secret_arns_replace_the_module_secrets" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = true
    manage_secret_values        = true
    mimir_api_key_secret_arn    = "arn:aws:secretsmanager:us-east-1:123456789012:secret:existing/mimir-api-key-AbCdEf"
    saga_api_key_secret_arn     = "arn:aws:secretsmanager:us-east-1:123456789012:secret:existing/saga-api-key-AbCdEf"
    saga_api_url_secret_arn     = "arn:aws:secretsmanager:us-east-1:123456789012:secret:existing/saga-api-url-AbCdEf"
    kms_key_arns                = ["arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555"]
  }

  assert {
    condition     = toset(keys(aws_secretsmanager_secret.this)) == toset(["mimir-webhook-token", "saga-actions-api-key"])
    error_message = "With all three ARNs set only the generated secrets (webhook token, Saga actions key) may be created."
  }

  assert {
    condition = length(concat(
      aws_secretsmanager_secret_version.mimir_api_key,
      aws_secretsmanager_secret_version.saga_api_key,
      aws_secretsmanager_secret_version.saga_api_url,
      aws_secretsmanager_secret_version.saga_feeds_saga_api_key,
      aws_secretsmanager_secret_version.saga_feeds_saga_api_url,
    )) == 0
    error_message = "No value may be written into an existing secret."
  }

  assert {
    condition = alltrue(flatten([
      for k, f in aws_lambda_function.this : [
        for name, want in {
          MIMIR_API_KEY_SECRET_ARN = var.mimir_api_key_secret_arn
          SAGA_API_KEY_SECRET_ARN  = var.saga_api_key_secret_arn
          SAGA_API_URL_SECRET_ARN  = var.saga_api_url_secret_arn
        } : try(f.environment[0].variables[name], want) == want
      ]
    ]))
    error_message = "Every Lambda (the feeds Lambdas included) must read the given ARNs."
  }

  assert {
    condition = alltrue(flatten([
      for k, r in aws_bedrockagentcore_agent_runtime.this : [
        try(r.environment_variables.MIMIR_API_KEY_SECRET_ARN, var.mimir_api_key_secret_arn) == var.mimir_api_key_secret_arn,
        try(r.environment_variables.SAGA_API_KEY_SECRET_ARN, var.saga_api_key_secret_arn) == var.saga_api_key_secret_arn,
      ]
    ]))
    error_message = "The agent runtimes must read the given ARNs."
  }

  assert {
    condition = alltrue([
      aws_ssm_parameter.this["infrastructure/mimir-api-key-arn"].value == var.mimir_api_key_secret_arn,
      aws_ssm_parameter.this["infrastructure/saga-api-key-arn"].value == var.saga_api_key_secret_arn,
      aws_ssm_parameter.this["infrastructure/saga-api-url-arn"].value == var.saga_api_url_secret_arn,
      jsondecode(aws_lambda_invocation.register_mimir_integrations[0].input).MimirApiKeySecretArn == var.mimir_api_key_secret_arn,
      strcontains(aws_sfn_state_machine.this["rough-cut-timeline"].definition, var.saga_api_key_secret_arn),
    ])
    error_message = "The SSM *-arn parameters, the registration input and the state machine substitutions must carry the given ARNs."
  }

  assert {
    condition = alltrue([
      for k in ["mimir-details-handler-infra", "story-context-handler", "saga-feed-handler", "register-mimir-integrations"] :
      strcontains(aws_iam_role_policy.lambda[k].policy, var.mimir_api_key_secret_arn) || strcontains(aws_iam_role_policy.lambda[k].policy, var.saga_api_key_secret_arn)
    ])
    error_message = "secretsmanager:GetSecretValue must name the given ARNs."
  }

  assert {
    condition = alltrue([
      for k, p in aws_iam_role_policy.lambda : strcontains(p.policy, "kms:Decrypt") == (
        strcontains(p.policy, var.mimir_api_key_secret_arn) || strcontains(p.policy, var.saga_api_key_secret_arn) || strcontains(p.policy, var.saga_api_url_secret_arn)
      )
    ]) && strcontains(aws_iam_role_policy.agentcore_runtime.policy, "kms:Decrypt")
    error_message = "Exactly the roles that read an existing secret must get kms:Decrypt on kms_key_arns."
  }
}

run "no_kms_statement_by_default" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
  }

  assert {
    condition     = alltrue([for p in aws_iam_role_policy.lambda : !strcontains(p.policy, "kms:Decrypt")]) && !strcontains(aws_iam_role_policy.agentcore_runtime.policy, "kms:Decrypt")
    error_message = "Without existing secrets and KMS keys no role gets kms:Decrypt."
  }
}

run "existing_secret_arn_must_be_a_secrets_manager_arn" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    manage_account_settings     = false
    register_mimir_integrations = false
    mimir_api_key_secret_arn    = "arn:aws:ssm:us-east-1:123456789012:parameter/mimir-api-key"
    kms_key_arns                = ["alias/aws/secretsmanager"]
  }

  expect_failures = [var.mimir_api_key_secret_arn, var.kms_key_arns]
}

# Same rule as lib/mimir-api-base.ts: the instance is trimmed and lowercased,
# and every Lambda and runtime that calls Mimir, the registration and the JWT
# issuer lookup use https://<instance>.mjoll.no.
run "non_us_mimir_instance_sets_one_api_base_everywhere" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    mimir_instance       = " EU "
    manage_secret_values = false
  }

  assert {
    condition = alltrue([
      for k in [
        "classify-clip-handler", "item-change-webhook", "item-create-webhook",
        "mimir-asset-handler", "mimir-asset-handler-infra", "mimir-details-handler",
        "mimir-details-handler-infra", "mimir-logging-handler", "mimir-update-handler-infra",
        "story-context-handler", "story-research-handler", "update-mimir-title",
      ] : aws_lambda_function.this[k].environment[0].variables["MIMIR_API_BASE"] == "https://eu.mjoll.no"
    ])
    error_message = "Every Lambda that calls Mimir must get MIMIR_API_BASE https://eu.mjoll.no."
  }

  assert {
    condition = alltrue([
      for k in ["rough-cut-agent", "mimir-mcp-server"] :
      aws_bedrockagentcore_agent_runtime.this[k].environment_variables["MIMIR_API_BASE"] == "https://eu.mjoll.no"
    ])
    error_message = "The rough cut and MCP runtimes must get MIMIR_API_BASE https://eu.mjoll.no."
  }

  assert {
    condition     = jsondecode(aws_lambda_invocation.register_mimir_integrations[0].input).MimirBaseUrl == "https://eu.mjoll.no"
    error_message = "The integration registration must use the same Mimir host."
  }

  assert {
    condition     = data.http.mimir_client_config[0].url == "https://eu.mjoll.no/api/v1"
    error_message = "The JWT issuer and audience must be read from the same Mimir host."
  }
}

run "mimir_instance_that_is_not_a_host_label_is_refused" {
  command = plan

  module {
    source = "./modules/pipeline"
  }

  variables {
    mimir_instance       = "x@other.example/"
    manage_secret_values = false
  }

  expect_failures = [var.mimir_instance]
}

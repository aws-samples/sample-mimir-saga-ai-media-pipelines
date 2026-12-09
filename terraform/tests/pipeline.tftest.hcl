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
    ]))
    error_message = "Every taggable resource must set tags = local.tags (from var.tags)."
  }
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

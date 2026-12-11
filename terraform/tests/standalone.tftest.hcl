# terraform test for the standalone example root module. Offline: the AWS
# provider is mocked, nothing is planned against a real account. terraform/
# has no configuration of its own; each run block names the module it plans.
#
#   cd terraform
#   terraform init -backend=false
#   terraform test
#
# Invariants that need the pipeline module's own resources (manifest keys,
# write-only secrets, account settings, registration, tags) are in
# pipeline.tftest.hcl, which plans that module directly: assertions can only
# see the resources of the module under test.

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
  name_prefix   = "msaitest"
  ssm_prefix    = "/msaitest"
  force_destroy = true
  tags          = { Environment = "test" }
}

run "first_apply_creates_only_the_artifacts_module" {
  command = plan

  module {
    source = "./examples/standalone"
  }

  variables {
    artifact_version = null
  }

  assert {
    condition     = length(module.pipeline) == 0
    error_message = "With artifact_version unset only the artifacts module may be planned."
  }

  assert {
    condition     = output.pipeline == null
    error_message = "The pipeline output must be null before artifact_version is set."
  }
}

run "pipeline_from_a_manifest" {
  command = plan

  module {
    source = "./examples/standalone"
  }

  variables {
    artifact_version            = "v0.0.0-test"
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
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

  assert {
    condition     = length(module.pipeline) == 1
    error_message = "Setting artifact_version must plan the pipeline module."
  }

  assert {
    condition     = output.pipeline != null
    error_message = "The pipeline output must be set once artifact_version is set."
  }
}

# Same plan with the Mimir/Saga secrets given by ARN: scripts/tf-drift-check.sh
# --existing-secrets compares it with a CDK synth given the same ARNs.
run "pipeline_with_existing_secrets" {
  command = plan

  module {
    source = "./examples/standalone"
  }

  variables {
    artifact_version            = "v0.0.0-test"
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    mimir_api_key_secret_arn    = "arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-mimir-api-key-AbCdEf"
    saga_api_key_secret_arn     = "arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-key-GhIjKl"
    saga_api_url_secret_arn     = "arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-url-MnOpQr"
    kms_key_arns                = ["arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555"]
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

  assert {
    condition     = length(module.pipeline) == 1
    error_message = "Setting artifact_version must plan the pipeline module."
  }
}

# Same plan with the Saga feeds off: scripts/tf-drift-check.sh --saga-feeds-off
# compares it with a CDK synth run with -c enableSagaFeeds=false.
run "pipeline_without_saga_feeds" {
  command = plan

  module {
    source = "./examples/standalone"
  }

  variables {
    artifact_version            = "v0.0.0-test"
    manage_account_settings     = false
    register_mimir_integrations = false
    manage_secret_values        = false
    enable_saga_feeds           = false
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

  assert {
    condition     = length(module.pipeline) == 1
    error_message = "Setting artifact_version must plan the pipeline module."
  }

  assert {
    condition     = !contains(keys(output.image_repository_urls), "xml-processor-agent")
    error_message = "With enable_saga_feeds = false the xml-processor-agent image must not be built."
  }
}

run "artifacts_bucket_name_fits_with_a_32_character_prefix" {
  command = plan

  module {
    source = "./modules/artifacts"
  }

  variables {
    name_prefix    = "mimirsaga-media-prof-1234-us-e-1"
    source_version = "v0.0.0-test"
  }

  assert {
    condition     = length(aws_s3_bucket.artifacts.bucket) <= 63 && startswith(aws_s3_bucket.artifacts.bucket, "mimirsaga-media-prof-1234-us-e-1-artifacts-")
    error_message = "The artifact bucket name must be shortened to 63 characters, keeping its start."
  }
}

run "rejects_a_bad_prefix" {
  command = plan

  module {
    source = "./examples/standalone"
  }

  variables {
    name_prefix = "Bad_Prefix"
  }

  expect_failures = [var.name_prefix]
}

run "rejects_a_trailing_slash_ssm_prefix" {
  command = plan

  module {
    source = "./examples/standalone"
  }

  variables {
    ssm_prefix = "/msaitest/"
  }

  expect_failures = [var.ssm_prefix]
}

# terraform test for the pipeline module's orchestration files (Step Functions,
# AgentCore, MCP gateway, registration, observability), planned and applied
# against a mocked AWS provider. Adapted from stream D's own checks. Run from
# terraform/ with the other test files:
#
#   cd terraform
#   terraform init -backend=false
#   terraform test
#
# command = apply only applies to the mock provider: nothing reaches AWS. The
# inline mock values below override the shared ones in tests/mocks so the
# assertions can match exact ARNs and ids.

mock_provider "aws" {
  source = "./tests/mocks"

  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_region" {
    defaults = { region = "us-east-1" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_resource "aws_bedrockagentcore_memory" {
    defaults = { arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:memory/msai_shared_memory-abc" }
  }
  mock_resource "aws_bedrockagentcore_agent_runtime" {
    defaults = { agent_runtime_arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/msai_x-abc" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:log-group:x" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/x" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::x" }
  }
  mock_resource "aws_cloudwatch_log_delivery_destination" {
    defaults = { arn = "arn:aws:logs:us-east-1:123456789012:delivery-destination:x" }
  }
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
  name_prefix           = "msai"
  ssm_prefix            = "/msaitest"
  tags                  = { Environment = "test" }
  mimir_instance        = "test"
  artifact_bucket       = "msai-artifacts-123456789012-us-east-1"
  artifact_version      = "v0.0.0-test"
  force_destroy         = true
  secret_values_version = 1
  mimir_action_suffix   = "tftest"
  # Placeholders: terraform test asks for every ephemeral input on an apply run,
  # even one with a null default and manage_secret_values = false.
  mimir_api_key = "tftest-not-a-real-key"
  saga_api_key  = "tftest-not-a-real-key"
  saga_api_url  = "https://saga.example.test"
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
      "graphics-overlay-handler" = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msai-graphics-overlay-handler", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
      "rough-cut-agent"          = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msai-rough-cut-agent", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
      "xml-processor-agent"      = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msai-xml-processor-agent", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
      "mimir-mcp-server"         = { repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/msai-mimir-mcp-server", tag = "v0.0.0-test", digest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" }
    }
  }
}

run "orchestration_defaults" {
  command = apply

  module {
    source = "./modules/pipeline"
  }
  variables {
    alarm_sns_topic_arn         = "arn:aws:sns:us-east-1:123456789012:alarms"
    manage_secret_values        = false
    manage_account_settings     = true
    register_mimir_integrations = false
  }

  assert {
    condition     = length(aws_sfn_state_machine.this) == 10
    error_message = "10 state machines"
  }
  assert {
    condition     = jsondecode(aws_sfn_state_machine.this["reframe-custom"].definition) != null
    error_message = "definition"
  }
  assert {
    condition     = strcontains(aws_sfn_state_machine.this["reframe-custom"].definition, "arn:aws:states:us-east-1:123456789012:stateMachine:msai-reframe-with-graphics")
    error_message = "reframe-custom must reference reframe-with-graphics by ARN"
  }
  assert {
    condition     = aws_ssm_parameter.agentcore["agentcore/shared/memory-id"].value == "msai_shared_memory-abc"
    error_message = "memory id"
  }
  assert {
    condition     = strcontains(aws_bedrockagentcore_gateway_target.mcp_server[0].target_configuration[0].mcp[0].mcp_server[0].endpoint, "arn%3Aaws%3Abedrock-agentcore%3Aus-east-1%3A123456789012%3Aruntime%2Fmsai_x-abc/invocations")
    error_message = "endpoint encoding"
  }
  assert {
    condition     = aws_bedrockagentcore_gateway_target.mcp_server[0].name == "MimirSagaMcpServer"
    error_message = "gateway target name must match CDK, so MCP tool names are identical"
  }
  assert {
    condition     = length(aws_sns_topic.state_machine_alarms) == 0 && length(aws_cloudwatch_metric_alarm.sfn_executions_failed) == 10
    error_message = "an existing alarm topic: no new topic, one alarm per state machine"
  }
  assert {
    condition = alltrue([for a in aws_cloudwatch_metric_alarm.sfn_executions_failed : (
      a.alarm_actions == toset(["arn:aws:sns:us-east-1:123456789012:alarms"]) &&
      a.ok_actions == toset(["arn:aws:sns:us-east-1:123456789012:alarms"])
    )])
    error_message = "every alarm notifies alarm_sns_topic_arn on ALARM and OK"
  }
  assert {
    condition = (
      aws_cloudwatch_metric_alarm.sfn_executions_failed["reframe-custom"].alarm_name == "msai-reframe-custom-executions-failed" &&
      aws_cloudwatch_metric_alarm.sfn_executions_failed["saga-feeds-ingestion-state-machine"].alarm_name == "msai-saga-feeds-ingestion-state-machine-executions-failed"
    )
    error_message = "alarm names match the CDK alarms (<prefix>-<key>-executions-failed)"
  }
  assert {
    condition = alltrue([for a in aws_cloudwatch_metric_alarm.sfn_executions_failed : (
      a.comparison_operator == "GreaterThanThreshold" && a.threshold == 0 && a.evaluation_periods == 1 &&
      a.treat_missing_data == "notBreaching" &&
      contains([for q in a.metric_query : q.expression if q.return_data == true], "FILL(failed, 0) + FILL(timedOut, 0)") &&
      toset(flatten([for q in a.metric_query : [for m in q.metric : "${m.metric_name}/${m.period}/${m.stat}"]])) == toset(["ExecutionsFailed/300/Sum", "ExecutionsTimedOut/300/Sum"])
    )])
    error_message = "alarm: failed + timed-out executions > 0 over 5 minutes, like CDK"
  }
}

run "orchestration_variants_and_flags_off" {
  command = apply

  module {
    source = "./modules/pipeline"
  }
  variables {
    enable_transcribe_fallback  = false
    embeddings_filter_field     = "station"
    embeddings_filter_values    = ["A"]
    manage_account_settings     = false
    enable_mcp_gateway          = false
    register_mimir_integrations = false
    alarm_sns_topic_arn         = null
    manage_secret_values        = false
  }
  assert {
    condition     = length(aws_api_gateway_account.this) == 0 && length(aws_bedrockagentcore_gateway.mcp) == 0 && length(aws_lambda_invocation.register_mimir_integrations) == 0
    error_message = "flags"
  }
  assert {
    condition     = length(aws_sns_topic.state_machine_alarms) == 1 && aws_sns_topic.state_machine_alarms[0].name == "msai-state-machine-alarms"
    error_message = "no alarm_sns_topic_arn: one new topic, named like the CDK topic"
  }
  assert {
    condition = (
      length(aws_cloudwatch_metric_alarm.sfn_executions_failed) == 10 &&
      alltrue([for a in aws_cloudwatch_metric_alarm.sfn_executions_failed : a.alarm_actions == toset([aws_sns_topic.state_machine_alarms[0].arn])])
    )
    error_message = "no alarm_sns_topic_arn: the alarms still exist and notify the new topic"
  }
  assert {
    condition     = strcontains(aws_sns_topic_policy.state_machine_alarms[0].policy, "cloudwatch.amazonaws.com") && strcontains(aws_sns_topic_policy.state_machine_alarms[0].policy, "aws:SecureTransport")
    error_message = "topic policy: CloudWatch may publish, and TLS is required (as CDK enforceSSL)"
  }
}

run "another_prefix_reaches_no_default_named_resource" {
  command = apply

  module {
    source = "./modules/pipeline"
  }
  variables {
    name_prefix                 = "msaitest"
    ssm_prefix                  = "/msaitest"
    manage_secret_values        = false
    manage_account_settings     = false
    register_mimir_integrations = false
  }

  # A literal "msai-" in a shared ASL file or a policy would point a second
  # deployment at the first deployment's resources.
  assert {
    condition     = alltrue([for k, sm in aws_sfn_state_machine.this : !strcontains(sm.definition, "msai-")])
    error_message = "A state machine definition names a msai- resource under another prefix."
  }
  assert {
    condition     = alltrue([for k, p in aws_iam_role_policy.sfn : !strcontains(p.policy, "msai-")])
    error_message = "A state machine policy names a msai- resource under another prefix."
  }
}

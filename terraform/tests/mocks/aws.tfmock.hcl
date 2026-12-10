# Shared mock values for terraform test (mock_provider "aws" { source = ... }).
# Mocked computed attributes are random strings by default; these give ARNs,
# ids and JSON documents the shapes the modules parse, so functions such as
# split() and jsondecode() see realistic input. Nothing here calls AWS.

mock_data "aws_caller_identity" {
  defaults = {
    account_id = "123456789012"
    arn        = "arn:aws:iam::123456789012:root"
  }
}

mock_data "aws_region" {
  defaults = {
    name   = "us-east-1"
    region = "us-east-1"
  }
}

mock_data "aws_partition" {
  defaults = {
    partition  = "aws"
    dns_suffix = "amazonaws.com"
  }
}

mock_data "aws_iam_policy_document" {
  defaults = {
    json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
  }
}

mock_resource "aws_iam_role" {
  defaults = {
    arn = "arn:aws:iam::123456789012:role/mock-role"
  }
}

mock_resource "aws_lambda_function" {
  defaults = {
    arn        = "arn:aws:lambda:us-east-1:123456789012:function:mock"
    invoke_arn = "arn:aws:apigateway:us-east-1:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-1:123456789012:function:mock/invocations"
  }
}

mock_resource "aws_lambda_layer_version" {
  defaults = {
    arn       = "arn:aws:lambda:us-east-1:123456789012:layer:mock:1"
    layer_arn = "arn:aws:lambda:us-east-1:123456789012:layer:mock"
  }
}

mock_resource "aws_sfn_state_machine" {
  defaults = {
    arn = "arn:aws:states:us-east-1:123456789012:stateMachine:mock"
  }
}

mock_resource "aws_s3_bucket" {
  defaults = {
    arn                         = "arn:aws:s3:::mock-bucket"
    bucket_regional_domain_name = "mock-bucket.s3.us-east-1.amazonaws.com"
  }
}

mock_resource "aws_dynamodb_table" {
  defaults = {
    arn = "arn:aws:dynamodb:us-east-1:123456789012:table/mock"
  }
}

mock_resource "aws_secretsmanager_secret" {
  defaults = {
    arn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:mock-AbCdEf"
  }
}

mock_resource "aws_cloudwatch_log_group" {
  defaults = {
    arn = "arn:aws:logs:us-east-1:123456789012:log-group:mock"
  }
}

mock_resource "aws_api_gateway_rest_api" {
  defaults = {
    id               = "mockapi123"
    root_resource_id = "mockroot12"
    execution_arn    = "arn:aws:execute-api:us-east-1:123456789012:mockapi123"
  }
}

mock_resource "aws_api_gateway_stage" {
  defaults = {
    invoke_url    = "https://mockapi123.execute-api.us-east-1.amazonaws.com/prod"
    execution_arn = "arn:aws:execute-api:us-east-1:123456789012:mockapi123/prod"
  }
}

mock_resource "aws_ecr_repository" {
  defaults = {
    arn            = "arn:aws:ecr:us-east-1:123456789012:repository/mock"
    repository_url = "123456789012.dkr.ecr.us-east-1.amazonaws.com/mock"
  }
}

mock_resource "aws_cognito_user_pool" {
  defaults = {
    arn      = "arn:aws:cognito-idp:us-east-1:123456789012:userpool/us-east-1_Mock12345"
    id       = "us-east-1_Mock12345"
    endpoint = "cognito-idp.us-east-1.amazonaws.com/us-east-1_Mock12345"
  }
}

mock_resource "aws_bedrockagentcore_agent_runtime" {
  defaults = {
    agent_runtime_arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/mock-AbCdEf1234"
    agent_runtime_id  = "mock-AbCdEf1234"
  }
}

mock_resource "aws_bedrockagentcore_memory" {
  defaults = {
    arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:memory/mock-AbCdEf1234"
    id  = "mock-AbCdEf1234"
  }
}

mock_resource "aws_bedrockagentcore_gateway" {
  defaults = {
    gateway_arn = "arn:aws:bedrock-agentcore:us-east-1:123456789012:gateway/mock-AbCdEf1234"
    gateway_url = "https://mock.gateway.bedrock-agentcore.us-east-1.amazonaws.com/mcp"
  }
}

mock_resource "aws_sns_topic" {
  defaults = {
    arn = "arn:aws:sns:us-east-1:123456789012:mock-topic"
  }
}

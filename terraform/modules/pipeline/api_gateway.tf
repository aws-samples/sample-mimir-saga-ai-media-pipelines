# API Gateway REST APIs (CDK CoreStack): "Mimir Custom Actions API" (custom
# actions, CORS on every resource) and "Mimir Webhooks API" (Lambda token
# authorizer; Lambda and Step Functions integrations). Paths are at most two
# levels deep, so resources are split into l1/l2 (a for_each resource cannot
# reference itself).

resource "aws_api_gateway_rest_api" "this" {
  for_each = local.rest_apis

  name        = each.value.name
  description = each.value.description
  tags        = local.tags
}

resource "aws_api_gateway_resource" "l1" {
  for_each = { for k, r in local.api_resources : k => r if r.depth == 1 }

  rest_api_id = aws_api_gateway_rest_api.this[each.value.api].id
  parent_id   = aws_api_gateway_rest_api.this[each.value.api].root_resource_id
  path_part   = each.value.path_part
}

resource "aws_api_gateway_resource" "l2" {
  for_each = { for k, r in local.api_resources : k => r if r.depth == 2 }

  rest_api_id = aws_api_gateway_rest_api.this[each.value.api].id
  parent_id   = aws_api_gateway_resource.l1[each.value.parent].id
  path_part   = each.value.path_part
}

locals {
  api_resource_ids = merge(
    { for k, a in aws_api_gateway_rest_api.this : "${k}:" => a.root_resource_id },
    { for k, r in aws_api_gateway_resource.l1 : k => r.id },
    { for k, r in aws_api_gateway_resource.l2 : k => r.id },
  )

  api_integration_responses = { for k, m in local.api_methods : k => m.integration_responses[0] if length(m.integration_responses) > 0 }
  api_method_responses      = { for k, m in local.api_methods : k => m.method_responses[0] if length(m.method_responses) > 0 }
}

resource "aws_api_gateway_authorizer" "this" {
  for_each = local.api_authorizers

  name                             = each.value.name
  rest_api_id                      = aws_api_gateway_rest_api.this[each.value.api].id
  type                             = each.value.type
  authorizer_uri                   = each.value.uri
  identity_source                  = each.value.identity_source
  authorizer_result_ttl_in_seconds = each.value.ttl
}

resource "aws_api_gateway_method" "this" {
  for_each = local.api_methods

  rest_api_id      = aws_api_gateway_rest_api.this[each.value.api].id
  resource_id      = local.api_resource_ids[each.value.resource]
  http_method      = each.value.http_method
  authorization    = each.value.authorization
  authorizer_id    = each.value.authorizer == null ? null : aws_api_gateway_authorizer.this[each.value.authorizer].id
  api_key_required = each.value.api_key_required
}

resource "aws_api_gateway_integration" "this" {
  for_each = local.api_methods

  rest_api_id             = aws_api_gateway_rest_api.this[each.value.api].id
  resource_id             = local.api_resource_ids[each.value.resource]
  http_method             = aws_api_gateway_method.this[each.key].http_method
  type                    = each.value.integration.type
  integration_http_method = each.value.integration.integration_http_method
  uri                     = each.value.integration.uri
  credentials             = each.value.integration.credentials
  request_templates       = length(each.value.integration.request_templates) > 0 ? each.value.integration.request_templates : null
  passthrough_behavior    = each.value.integration.passthrough_behavior
}

resource "aws_api_gateway_method_response" "this" {
  for_each = local.api_method_responses

  rest_api_id         = aws_api_gateway_rest_api.this[local.api_methods[each.key].api].id
  resource_id         = local.api_resource_ids[local.api_methods[each.key].resource]
  http_method         = aws_api_gateway_method.this[each.key].http_method
  status_code         = each.value.StatusCode
  response_parameters = try(each.value.ResponseParameters, null)
  response_models     = try(each.value.ResponseModels, null)
}

resource "aws_api_gateway_integration_response" "this" {
  for_each = local.api_integration_responses

  rest_api_id         = aws_api_gateway_rest_api.this[local.api_methods[each.key].api].id
  resource_id         = local.api_resource_ids[local.api_methods[each.key].resource]
  http_method         = aws_api_gateway_method.this[each.key].http_method
  status_code         = aws_api_gateway_method_response.this[each.key].status_code
  response_parameters = try(each.value.ResponseParameters, null)
  response_templates  = try(each.value.ResponseTemplates, null)
  selection_pattern   = try(each.value.SelectionPattern, null)

  depends_on = [aws_api_gateway_integration.this]
}

resource "aws_api_gateway_deployment" "this" {
  for_each = local.rest_apis

  rest_api_id = aws_api_gateway_rest_api.this[each.key].id
  description = each.value.description

  # Redeploy when any method, integration or response of this API changes.
  triggers = {
    redeployment = sha1(jsonencode([
      for k, m in local.api_methods : [
        k,
        aws_api_gateway_method.this[k].id,
        aws_api_gateway_integration.this[k].id,
        jsonencode(aws_api_gateway_integration.this[k].request_templates),
        try(aws_api_gateway_integration_response.this[k].id, ""),
        try(aws_api_gateway_method_response.this[k].id, ""),
      ] if m.api == each.key
    ]))
  }

  lifecycle {
    create_before_destroy = true
  }

  depends_on = [aws_api_gateway_integration.this, aws_api_gateway_integration_response.this]
}

resource "aws_api_gateway_stage" "this" {
  for_each = local.api_stages

  rest_api_id          = aws_api_gateway_rest_api.this[each.key].id
  deployment_id        = aws_api_gateway_deployment.this[each.key].id
  stage_name           = each.value.stage_name
  xray_tracing_enabled = each.value.tracing

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.this[each.value.access_log_group].arn
    format          = each.value.access_log_format
  }

  tags = local.tags

  depends_on = [aws_api_gateway_account.this]
}

resource "aws_api_gateway_method_settings" "this" {
  for_each = merge([
    for api, s in local.api_stages : { for i, ms in s.method_settings : "${api}/${i}" => { api = api, ms = ms } }
  ]...)

  rest_api_id = aws_api_gateway_rest_api.this[each.value.api].id
  stage_name  = aws_api_gateway_stage.this[each.value.api].stage_name
  # CDK "*" / "/*" (all methods) is "*/*" here.
  method_path = "${trimprefix(each.value.ms.ResourcePath, "/")}/${each.value.ms.HttpMethod}"

  settings {
    logging_level      = each.value.ms.LoggingLevel
    data_trace_enabled = each.value.ms.DataTraceEnabled
  }
}

# Account-wide singleton. CDK emits one per API (same account setting twice);
# here there is one, behind manage_account_settings.
resource "aws_iam_role" "apigw_cloudwatch" {
  count = var.manage_account_settings ? 1 : 0

  name               = "${var.name_prefix}-apigw-cloudwatch"
  assume_role_policy = data.aws_iam_policy_document.assume["apigateway.amazonaws.com"].json
  tags               = local.tags
}

resource "aws_iam_role_policy_attachment" "apigw_cloudwatch" {
  count = var.manage_account_settings ? 1 : 0

  role       = aws_iam_role.apigw_cloudwatch[0].name
  policy_arn = "arn:${local.partition}:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs"
}

resource "aws_api_gateway_account" "this" {
  count = var.manage_account_settings ? 1 : 0

  cloudwatch_role_arn = aws_iam_role.apigw_cloudwatch[0].arn

  depends_on = [aws_iam_role_policy_attachment.apigw_cloudwatch]
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
locals {
  rest_apis = {
    mimir-custom-actions-api = {
      name        = "Mimir Custom Actions API"
      description = "API Gateway for Mimir custom actions"
    }
    item-change-webhook-api = {
      name        = "Mimir Webhooks API"
      description = "API Gateway for all Mimir webhooks"
    }
  }

  api_resources = {
    "mimir-custom-actions-api:/actions" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions"
      parent    = "mimir-custom-actions-api:"
      path_part = "actions"
      depth     = 1
    }
    "mimir-custom-actions-api:/actions/summarizer" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/summarizer"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "summarizer"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/chapterize" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/chapterize"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "chapterize"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/vertical-reframe" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/vertical-reframe"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "vertical-reframe"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/reframe-9-16" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/reframe-9-16"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "reframe-9-16"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/reframe-1-1" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/reframe-1-1"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "reframe-1-1"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/reframe-4-5" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/reframe-4-5"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "reframe-4-5"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/generate-vo" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/generate-vo"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "generate-vo"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/generate-vosot" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/generate-vosot"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "generate-vosot"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/generate-ai-vo" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/generate-ai-vo"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "generate-ai-vo"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/generate-package" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/generate-package"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "generate-package"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/story-research" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/story-research"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "story-research"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/reframe-with-graphics" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/reframe-with-graphics"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "reframe-with-graphics"
      depth     = 2
    }
    "mimir-custom-actions-api:/actions/reframe-custom" = {
      api       = "mimir-custom-actions-api"
      path      = "/actions/reframe-custom"
      parent    = "mimir-custom-actions-api:/actions"
      path_part = "reframe-custom"
      depth     = 2
    }
    "item-change-webhook-api:/webhook" = {
      api       = "item-change-webhook-api"
      path      = "/webhook"
      parent    = "item-change-webhook-api:"
      path_part = "webhook"
      depth     = 1
    }
    "item-change-webhook-api:/webhook/item-change" = {
      api       = "item-change-webhook-api"
      path      = "/webhook/item-change"
      parent    = "item-change-webhook-api:/webhook"
      path_part = "item-change"
      depth     = 2
    }
    "item-change-webhook-api:/webhook/item-create" = {
      api       = "item-change-webhook-api"
      path      = "/webhook/item-create"
      parent    = "item-change-webhook-api:/webhook"
      path_part = "item-create"
      depth     = 2
    }
    "item-change-webhook-api:/webhook/item-embed" = {
      api       = "item-change-webhook-api"
      path      = "/webhook/item-embed"
      parent    = "item-change-webhook-api:/webhook"
      path_part = "item-embed"
      depth     = 2
    }
  }

  api_authorizers = {
    webhook-token-authorizer = {
      api             = "item-change-webhook-api"
      name            = "${var.name_prefix}-webhook-token-authorizer"
      type            = "REQUEST"
      identity_source = "method.request.header.x-mimir-webhook-token"
      ttl             = 300
      uri             = "arn:${element(split(":", local.lambda_arns["webhook-authorizer"]), 1)}:apigateway:${element(split(":", local.lambda_arns["webhook-authorizer"]), 3)}:lambda:path/2015-03-31/functions/${local.lambda_arns["webhook-authorizer"]}/invocations"
    }
  }

  api_stages = {
    mimir-custom-actions-api = {
      stage_name        = "prod"
      tracing           = true
      access_log_group  = "mimir-custom-actions-api-logs"
      access_log_format = "{\"requestId\":\"$context.requestId\",\"ip\":\"$context.identity.sourceIp\",\"user\":\"$context.identity.user\",\"caller\":\"$context.identity.caller\",\"requestTime\":\"$context.requestTime\",\"httpMethod\":\"$context.httpMethod\",\"resourcePath\":\"$context.resourcePath\",\"status\":\"$context.status\",\"protocol\":\"$context.protocol\",\"responseLength\":\"$context.responseLength\"}"
      method_settings = [
        {
          DataTraceEnabled = false
          HttpMethod       = "*"
          LoggingLevel     = "INFO"
          ResourcePath     = "/*"
        },
      ]
    }
    item-change-webhook-api = {
      stage_name        = "prod"
      tracing           = true
      access_log_group  = "mimir-webhooks-api-logs"
      access_log_format = "{\"requestId\":\"$context.requestId\",\"ip\":\"$context.identity.sourceIp\",\"user\":\"$context.identity.user\",\"caller\":\"$context.identity.caller\",\"requestTime\":\"$context.requestTime\",\"httpMethod\":\"$context.httpMethod\",\"resourcePath\":\"$context.resourcePath\",\"status\":\"$context.status\",\"protocol\":\"$context.protocol\",\"responseLength\":\"$context.responseLength\"}"
      method_settings = [
        {
          DataTraceEnabled     = false
          HttpMethod           = "*"
          LoggingLevel         = "INFO"
          ResourcePath         = "/*"
          ThrottlingBurstLimit = 100
          ThrottlingRateLimit  = 50
        },
      ]
    }
  }

  api_methods = {
    "mimir-custom-actions-api:/:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/summarizer:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/summarizer"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/summarizer:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/summarizer"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/chapterize:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/chapterize"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/chapterize:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/chapterize"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/vertical-reframe:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/vertical-reframe"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/vertical-reframe:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/vertical-reframe"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/reframe-9-16:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-9-16"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/reframe-9-16:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-9-16"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/reframe-1-1:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-1-1"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/reframe-1-1:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-1-1"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/reframe-4-5:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-4-5"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/reframe-4-5:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-4-5"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/generate-vo:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-vo"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/generate-vo:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-vo"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["saga-action-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/generate-vosot:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-vosot"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/generate-vosot:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-vosot"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["saga-action-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/generate-ai-vo:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-ai-vo"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/generate-ai-vo:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-ai-vo"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["saga-action-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/generate-package:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-package"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/generate-package:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/generate-package"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["saga-action-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/story-research:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/story-research"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/story-research:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/story-research"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["saga-action-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/reframe-with-graphics:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-with-graphics"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/reframe-with-graphics:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-with-graphics"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "mimir-custom-actions-api:/actions/reframe-custom:OPTIONS" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-custom"
      http_method      = "OPTIONS"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "MOCK"
        integration_http_method = null
        uri                     = null
        credentials             = null
        request_templates = {
          "application/json" = "{ statusCode: 200 }"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = "'Content-Type,X-API-Key,Authorization'"
            "method.response.header.Access-Control-Allow-Origin"  = "'*'"
            "method.response.header.Access-Control-Allow-Methods" = "'OPTIONS,GET,PUT,POST,DELETE,PATCH,HEAD'"
          }
          StatusCode = "204"
        },
      ]
      method_responses = [
        {
          ResponseParameters = {
            "method.response.header.Access-Control-Allow-Headers" = true
            "method.response.header.Access-Control-Allow-Origin"  = true
            "method.response.header.Access-Control-Allow-Methods" = true
          }
          StatusCode = "204"
        },
      ]
    }
    "mimir-custom-actions-api:/actions/reframe-custom:POST" = {
      api              = "mimir-custom-actions-api"
      resource         = "mimir-custom-actions-api:/actions/reframe-custom"
      http_method      = "POST"
      authorization    = "NONE"
      authorizer       = null
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["mimir-handler"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "item-change-webhook-api:/webhook/item-change:POST" = {
      api              = "item-change-webhook-api"
      resource         = "item-change-webhook-api:/webhook/item-change"
      http_method      = "POST"
      authorization    = "CUSTOM"
      authorizer       = "webhook-token-authorizer"
      api_key_required = false
      integration = {
        type                    = "AWS_PROXY"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:lambda:path/2015-03-31/functions/${local.lambda_arns["item-change-webhook"]}/invocations"
        credentials             = null
        request_templates       = {}
        passthrough_behavior    = null
      }
      integration_responses = []
      method_responses      = []
    }
    "item-change-webhook-api:/webhook/item-create:POST" = {
      api              = "item-change-webhook-api"
      resource         = "item-change-webhook-api:/webhook/item-create"
      http_method      = "POST"
      authorization    = "CUSTOM"
      authorizer       = "webhook-token-authorizer"
      api_key_required = false
      integration = {
        type                    = "AWS"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:states:action/StartSyncExecution"
        credentials             = aws_iam_role.service["api-gateway-step-functions-role"].arn
        request_templates = {
          "application/json" = "{\"stateMachineArn\":\"${local.state_machine_arns["saga-feeds-webhook"]}\",\"input\":\"$util.escapeJavaScript($input.json('$'))\"}"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseTemplates = {
            "application/json" = "$input.path(\"$.output\")"
          }
          StatusCode = "200"
        },
      ]
      method_responses = [
        {
          ResponseModels = {
            "application/json" = "Empty"
          }
          StatusCode = "200"
        },
      ]
    }
    "item-change-webhook-api:/webhook/item-embed:POST" = {
      api              = "item-change-webhook-api"
      resource         = "item-change-webhook-api:/webhook/item-embed"
      http_method      = "POST"
      authorization    = "CUSTOM"
      authorizer       = "webhook-token-authorizer"
      api_key_required = false
      integration = {
        type                    = "AWS"
        integration_http_method = "POST"
        uri                     = "arn:${local.partition}:apigateway:${local.region}:states:action/StartExecution"
        credentials             = aws_iam_role.service["embedding-api-gateway-role"].arn
        request_templates = {
          "application/json" = "{\"stateMachineArn\":\"${local.state_machine_arns["embed-video-content"]}\",\"input\":\"$util.escapeJavaScript($input.json('$'))\"}"
        }
        passthrough_behavior = null
      }
      integration_responses = [
        {
          ResponseTemplates = {
            "application/json" = "{\"executionArn\": $input.json(\"$.executionArn\"), \"startDate\": $input.json(\"$.startDate\")}"
          }
          StatusCode = "200"
        },
      ]
      method_responses = [
        {
          ResponseModels = {
            "application/json" = "Empty"
          }
          StatusCode = "200"
        },
      ]
    }
  }
}

# IAM for the app Lambdas (one role + one inline policy each, as CDK's
# ServiceRole + DefaultPolicy) and for the service roles they and the APIs use
# (Transcribe, MediaConvert, API Gateway -> Step Functions, EventBridge).
# Step Functions roles belong to iam_sfn.tf (stream D).

data "aws_iam_policy_document" "assume" {
  for_each = toset(concat(["lambda.amazonaws.com", "apigateway.amazonaws.com"], [for r in local.service_roles : r.service]))

  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = [each.key]
    }
  }
}

resource "aws_iam_role" "lambda" {
  for_each = local.lambda_definitions

  name               = local.lambda_function_names[each.key]
  assume_role_policy = data.aws_iam_policy_document.assume["lambda.amazonaws.com"].json
  tags               = local.lambda_tags[each.key]
}

resource "aws_iam_role_policy_attachment" "lambda" {
  for_each = merge([
    for k, arns in local.lambda_managed_policies : { for i, arn in arns : "${k}/${i}" => { role = k, arn = arn } }
  ]...)

  role       = aws_iam_role.lambda[each.value.role].name
  policy_arn = each.value.arn
}

resource "aws_iam_role_policy_attachment" "lambda_insights" {
  for_each = toset(local.lambda_insights_keys)

  role       = aws_iam_role.lambda[each.key].name
  policy_arn = "arn:${local.partition}:iam::aws:policy/CloudWatchLambdaInsightsExecutionRolePolicy"
}

resource "aws_iam_role_policy" "lambda" {
  for_each = local.lambda_policy_documents_final

  name   = "DefaultPolicy"
  role   = aws_iam_role.lambda[each.key].id
  policy = jsonencode(each.value)
}

locals {
  # CDK grants the embedding trigger read on the Mimir key only when an
  # embeddings filter is set without a field key.
  embedding_trigger_mimir_read = local.embeddings_filter_enabled && var.embeddings_filter_field_key == "" ? [{
    Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
    Effect   = "Allow"
    Resource = local.secret_arns["mimir-api-key"]
  }] : []

  # Summarize, Chapterize, Embed and Rough Cut read originals in place from the
  # customer media buckets in var.source_media_bucket_arns: s3:GetObject on
  # objects only (CDK sourceMediaBucketArns, grantSourceMediaRead), for the
  # Summarize and Chapterize Lambdas, video-to-s3-handler (HeadObject),
  # transcribe-handler (Amazon Transcribe reads as the caller),
  # embedding-trigger-handler (Bedrock reads as the caller) and
  # live-flatten-handler (live recording segments). Reframe, Reframe +
  # Graphics and Reframe Custom read the rendition they render from in place:
  # vertical-reframe-handler and reframe-custom-cmaf-handler (HeadObject) and
  # media-convert-role (MediaConvert reads FileInput as this role). The Lambdas
  # get the bucket name patterns in SOURCE_MEDIA_BUCKETS and skip the HeadObject
  # for any other bucket.
  source_media_buckets = jsonencode([for a in var.source_media_bucket_arns : split(":::", a)[1]])
  source_media_read = length(var.source_media_bucket_arns) > 0 ? [{
    Action   = "s3:GetObject"
    Effect   = "Allow"
    Resource = [for a in var.source_media_bucket_arns : "${a}/*"]
  }] : []

  lambda_policy_documents_with_filter = merge(local.lambda_policy_documents, {
    "embedding-trigger-handler" = merge(local.lambda_policy_documents["embedding-trigger-handler"], {
      Statement = concat(local.lambda_policy_documents["embedding-trigger-handler"].Statement, local.embedding_trigger_mimir_read, local.source_media_read)
    })
    }, {
    for k in ["summarizer-handler-infra", "chapterize-handler", "video-to-s3-handler", "transcribe-handler", "live-flatten-handler", "vertical-reframe-handler", "reframe-custom-cmaf-handler"] : k => merge(local.lambda_policy_documents[k], {
      Statement = concat(local.lambda_policy_documents[k].Statement, local.source_media_read)
    })
  })

  # Roles whose policy names an existing secret also get kms:Decrypt on
  # var.kms_key_arns (secrets.tf). Nothing changes while kms_key_arns is empty.
  existing_secret_arn_list = distinct(values(local.existing_secret_arns))
  lambda_policy_documents_final = {
    for k, doc in local.lambda_policy_documents_with_filter : k => merge(doc, {
      # slice, not a conditional: the two branches would be tuples of different lengths.
      Statement = concat(doc.Statement, slice(local.existing_secret_kms_statements, 0, (
        length(setintersection(toset(local.existing_secret_arn_list), toset(flatten([for st in doc.Statement : try(tolist(st.Resource), [st.Resource])])))) > 0
        ? length(local.existing_secret_kms_statements) : 0
      )))
    })
  }

  service_role_policies = merge([
    for k, r in local.service_roles : { for n, doc in r.policies : "${k}/${n}" => { role = k, name = n, doc = doc } }
  ]...)

  service_role_managed = merge([
    for k, r in local.service_roles : { for i, arn in r.managed_policies : "${k}/${i}" => { role = k, arn = arn } }
  ]...)
}

resource "aws_iam_role" "service" {
  for_each = local.service_roles

  name               = local.service_role_names[each.key]
  assume_role_policy = data.aws_iam_policy_document.assume[each.value.service].json
  tags               = local.tags
}

resource "aws_iam_role_policy" "service" {
  for_each = local.service_role_policies

  name   = each.value.name
  role   = aws_iam_role.service[each.value.role].id
  policy = jsonencode(each.value.doc)
}

resource "aws_iam_role_policy_attachment" "service" {
  for_each = local.service_role_managed

  role       = aws_iam_role.service[each.value.role].name
  policy_arn = each.value.arn
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
locals {
  # AWS managed policies attached to each Lambda role (CDK: ServiceRole ManagedPolicyArns)
  lambda_managed_policies_all = {
    mimir-details-handler-infra           = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    mimir-asset-handler-infra             = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    summarizer-handler-infra              = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    mimir-update-handler-infra            = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    chapterize-handler                    = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    mimir-logging-handler                 = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    video-to-s3-handler                   = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    transcribe-handler                    = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    mimir-handler                         = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    saga-action-handler                   = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    webhook-authorizer                    = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    item-change-webhook                   = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    item-create-webhook                   = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    story-context-handler                 = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    invoke-rough-cut-agent                = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    classify-clip-handler                 = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    embedding-trigger-handler             = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    embedding-store-handler               = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    story-research-handler                = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    live-flatten-handler                  = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    stability-analysis-handler            = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    vertical-reframe-handler              = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    classify-category-handler             = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    graphics-overlay-handler              = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    reframe-custom-cmaf-handler           = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    reframe-custom-ei-handler             = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    reframe-custom-scene-analysis-handler = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    reframe-custom-mediaconvert-handler   = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    reframe-custom-stitch-handler         = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    reframe-custom-tile-handler           = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    register-mimir-integrations           = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    move-file-to-processed                = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    parse-xml-feeddata                    = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    get-agentcore-parameters              = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    invoke-xml-processor-agent            = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    mimir-asset-handler                   = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    mimir-details-handler                 = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    update-mimir-title                    = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
    saga-feed-handler                     = ["arn:${local.partition}:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"]
  }

  # CDK DefaultPolicy statements per Lambda role
  lambda_policy_documents_all = {
    mimir-details-handler-infra = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    mimir-asset-handler-infra = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
        {
          Action   = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
      ]
    }
    summarizer-handler-infra = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = "bedrock:InvokeModel"
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    mimir-update-handler-infra = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    chapterize-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = "bedrock:InvokeModel"
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    mimir-logging-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    video-to-s3-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = [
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    transcribe-handler = {
      Version = "2012-10-17"
      Statement = [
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action = [
            "transcribe:StartTranscriptionJob",
            "transcribe:GetTranscriptionJob",
            "transcribe:DeleteTranscriptionJob",
            # StartTranscriptionJob with Tags (cost allocation) also authorizes this.
            "transcribe:TagResource",
          ]
          Effect   = "Allow"
          Resource = "*"
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    mimir-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = "states:StartExecution"
          Effect   = "Allow"
          Resource = local.state_machine_arns["summarize-content"]
        },
        {
          Action   = "states:StartExecution"
          Effect   = "Allow"
          Resource = local.state_machine_arns["chapterize-content"]
        },
        {
          Action   = "states:StartExecution"
          Effect   = "Allow"
          Resource = local.state_machine_arns["vertical-reframe"]
        },
        {
          Action   = "states:StartExecution"
          Effect   = "Allow"
          Resource = local.state_machine_arns["reframe-with-graphics"]
        },
        {
          Action   = "states:StartExecution"
          Effect   = "Allow"
          Resource = local.state_machine_arns["reframe-custom"]
        },
      ]
    }
    saga-action-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["saga-actions-api-key"]
        },
        {
          Action   = "states:StartExecution"
          Effect   = "Allow"
          Resource = local.state_machine_arns["rough-cut-timeline"]
        },
        {
          Action   = "states:StartExecution"
          Effect   = "Allow"
          Resource = local.state_machine_arns["story-research"]
        },
      ]
    }
    webhook-authorizer = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-webhook-token"]
        },
      ]
    }
    item-change-webhook = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    item-create-webhook = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    story-context-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["saga-api-key"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["saga-api-url"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
        {
          Action   = ["s3vectors:QueryVectors", "s3vectors:ListVectors", "s3vectors:GetVectors"]
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    invoke-rough-cut-agent = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = "bedrock-agentcore:InvokeAgentRuntime"
          Effect   = "Allow"
          Resource = "arn:${local.partition}:bedrock-agentcore:${local.region}:${local.account_id}:runtime/*"
        },
        {
          Action   = "ssm:GetParameter"
          Effect   = "Allow"
          Resource = "arn:${local.partition}:ssm:${local.region}:${local.account_id}:parameter${var.ssm_prefix}/agentcore/*"
        },
        {
          Action   = "states:SendTaskFailure"
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    classify-clip-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    embedding-trigger-handler = {
      Version = "2012-10-17"
      Statement = [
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["bedrock:InvokeModel", "bedrock:StartAsyncInvoke", "bedrock:GetAsyncInvoke"]
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    embedding-store-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = "s3vectors:PutVectors"
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    story-research-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["saga-api-key"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["saga-api-url"]
        },
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["bedrock:InvokeModel", "bedrock:Converse"]
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    # HeadObject (cache check) and PutObject on its own staging prefix only;
    # the media bucket read is added from source_media_read.
    live-flatten-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["s3:GetObject", "s3:PutObject"]
          Effect   = "Allow"
          Resource = "${aws_s3_bucket.this["video-embedding-staging"].arn}/live-flat/*"
        },
      ]
    }
    stability-analysis-handler = {
      Version = "2012-10-17"
      Statement = [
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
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
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["media-analysis"].arn, "${aws_s3_bucket.this["media-analysis"].arn}/*"]
        },
        {
          Action   = "s3:GetObject"
          Effect   = "Allow"
          Resource = "arn:${local.partition}:s3:::*/*"
        },
      ]
    }
    vertical-reframe-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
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
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
        {
          # TagResource: CreateJob with Tags (cost allocation) also authorizes it.
          Action   = ["mediaconvert:CreateJob", "mediaconvert:GetJob", "mediaconvert:DescribeEndpoints", "mediaconvert:TagResource"]
          Effect   = "Allow"
          Resource = "*"
        },
        {
          Action   = "iam:PassRole"
          Effect   = "Allow"
          Resource = aws_iam_role.service["media-convert-role"].arn
        },
      ]
    }
    classify-category-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = "bedrock:InvokeModel"
          Effect   = "Allow"
          Resource = "*"
        },
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    graphics-overlay-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["lottie-templates"].arn, "${aws_s3_bucket.this["lottie-templates"].arn}/*"]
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
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
      ]
    }
    reframe-custom-cmaf-handler = {
      Version = "2012-10-17"
      Statement = [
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
        {
          Action = ["s3:DeleteObject", "s3:ListBucket"]
          Effect = "Allow"
          Resource = [
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["rekognition:StartSegmentDetection", "rekognition:GetSegmentDetection"]
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    reframe-custom-ei-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action = [
            "elemental-inference:CreateFeed",
            "elemental-inference:DeleteFeed",
            "elemental-inference:GetFeed",
            "elemental-inference:UpdateFeed",
            "elemental-inference:AssociateFeed",
            "elemental-inference:DisassociateFeed",
            "elemental-inference:PutMedia",
            "elemental-inference:GetMetadata",
          ]
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    reframe-custom-scene-analysis-handler = {
      Version = "2012-10-17"
      Statement = [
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
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
          ]
        },
        {
          Action   = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
        {
          Action   = "bedrock:InvokeModel"
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    reframe-custom-mediaconvert-handler = {
      Version = "2012-10-17"
      Statement = [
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
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
        {
          # TagResource: CreateJob with Tags (cost allocation) also authorizes it.
          Action   = ["mediaconvert:CreateJob", "mediaconvert:GetJob", "mediaconvert:DescribeEndpoints", "mediaconvert:TagResource"]
          Effect   = "Allow"
          Resource = "*"
        },
        {
          Action   = "iam:PassRole"
          Effect   = "Allow"
          Resource = aws_iam_role.service["media-convert-role"].arn
        },
      ]
    }
    reframe-custom-stitch-handler = {
      Version = "2012-10-17"
      Statement = [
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
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
      ]
    }
    reframe-custom-tile-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            aws_s3_bucket.this["video-embedding-staging"].arn,
            "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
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
          Effect   = "Allow"
          Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
        },
      ]
    }
    register-mimir-integrations = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-webhook-token"]
        },
      ]
    }
    move-file-to-processed = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            local.feeds_bucket_arns["saga-feeds-abc-source"],
            "${local.feeds_bucket_arns["saga-feeds-abc-source"]}/*",
          ]
        },
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            local.feeds_bucket_arns["saga-feeds-fox-source"],
            "${local.feeds_bucket_arns["saga-feeds-fox-source"]}/*",
          ]
        },
        {
          Action   = "s3:DeleteObject*"
          Effect   = "Allow"
          Resource = "${local.feeds_bucket_arns["saga-feeds-abc-source"]}/*"
        },
        {
          Action   = "s3:DeleteObject*"
          Effect   = "Allow"
          Resource = "${local.feeds_bucket_arns["saga-feeds-fox-source"]}/*"
        },
        {
          Action = [
            "s3:DeleteObject*",
            "s3:PutObject",
            "s3:PutObjectLegalHold",
            "s3:PutObjectRetention",
            "s3:PutObjectTagging",
            "s3:PutObjectVersionTagging",
            "s3:Abort*",
          ]
          Effect   = "Allow"
          Resource = [local.feeds_bucket_arns["saga-feeds-processed"], "${local.feeds_bucket_arns["saga-feeds-processed"]}/*"]
        },
      ]
    }
    parse-xml-feeddata = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            local.feeds_bucket_arns["saga-feeds-abc-source"],
            "${local.feeds_bucket_arns["saga-feeds-abc-source"]}/*",
          ]
        },
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            local.feeds_bucket_arns["saga-feeds-fox-source"],
            "${local.feeds_bucket_arns["saga-feeds-fox-source"]}/*",
          ]
        },
        {
          Action   = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect   = "Allow"
          Resource = [local.feeds_bucket_arns["saga-feeds-processed"], "${local.feeds_bucket_arns["saga-feeds-processed"]}/*"]
        },
      ]
    }
    get-agentcore-parameters = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = "ssm:GetParameter"
          Effect = "Allow"
          Resource = [
            "arn:${local.partition}:ssm:${local.region}:${local.account_id}:parameter${var.ssm_prefix}/agentcore/shared/memory-id",
            "arn:${local.partition}:ssm:${local.region}:${local.account_id}:parameter${var.ssm_prefix}/agentcore/xml_processor_agent/runtime-arn",
          ]
        },
      ]
    }
    invoke-xml-processor-agent = {
      Version = "2012-10-17"
      Statement = [
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            local.feeds_bucket_arns["saga-feeds-abc-source"],
            "${local.feeds_bucket_arns["saga-feeds-abc-source"]}/*",
          ]
        },
        {
          Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect = "Allow"
          Resource = [
            local.feeds_bucket_arns["saga-feeds-fox-source"],
            "${local.feeds_bucket_arns["saga-feeds-fox-source"]}/*",
          ]
        },
        {
          Action   = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect   = "Allow"
          Resource = [local.feeds_bucket_arns["saga-feeds-processed"], "${local.feeds_bucket_arns["saga-feeds-processed"]}/*"]
        },
        {
          Action = [
            "bedrock-agentcore:InvokeAgentRuntime",
            "states:SendTaskSuccess",
            "states:SendTaskFailure",
            "ssm:GetParameter",
          ]
          Effect   = "Allow"
          Resource = "*"
        },
      ]
    }
    mimir-asset-handler = {
      Version = "2012-10-17"
      Statement = [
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
          Effect   = "Allow"
          Resource = [local.feeds_bucket_arns["saga-feeds-processed"], "${local.feeds_bucket_arns["saga-feeds-processed"]}/*"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    mimir-details-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    update-mimir-title = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.secret_arns["mimir-api-key"]
        },
      ]
    }
    saga-feed-handler = {
      Version = "2012-10-17"
      Statement = [
        {
          Action   = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
          Effect   = "Allow"
          Resource = [local.feeds_bucket_arns["saga-feeds-processed"], "${local.feeds_bucket_arns["saga-feeds-processed"]}/*"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.feeds_secret_arns["saga-feeds-saga-api-key"]
        },
        {
          Action   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
          Effect   = "Allow"
          Resource = local.feeds_secret_arns["saga-feeds-saga-api-url"]
        },
      ]
    }
  }
}

locals {
  # Roles assumed by services other than Lambda and Step Functions
  service_roles_all = {
    transcribe-service-role = {
      service          = "transcribe.amazonaws.com"
      managed_policies = []
      policies = {
        DefaultPolicy = {
          Statement = [
            {
              Action = ["s3:GetObject*", "s3:GetBucket*", "s3:List*"]
              Effect = "Allow"
              Resource = [
                aws_s3_bucket.this["video-embedding-staging"].arn,
                "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
              ]
            },
            {
              Action = [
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
                aws_s3_bucket.this["video-embedding-staging"].arn,
                "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
              ]
            },
          ]
          Version = "2012-10-17"
        }
      }
    }
    api-gateway-step-functions-role = {
      service          = "apigateway.amazonaws.com"
      managed_policies = []
      policies = {
        StepFunctionsAccess = {
          Statement = [
            {
              Action   = "states:StartSyncExecution"
              Effect   = "Allow"
              Resource = local.state_machine_arns["saga-feeds-webhook"]
            },
          ]
          Version = "2012-10-17"
        }
      }
    }
    embedding-api-gateway-role = {
      service          = "apigateway.amazonaws.com"
      managed_policies = []
      policies = {
        StepFunctionsAccess = {
          Statement = [
            {
              Action   = "states:StartExecution"
              Effect   = "Allow"
              Resource = local.state_machine_arns["embed-video-content"]
            },
          ]
          Version = "2012-10-17"
        }
      }
    }
    media-convert-role = {
      service          = "mediaconvert.amazonaws.com"
      managed_policies = []
      policies = {
        S3Access = {
          Statement = concat([
            {
              Action = ["s3:GetObject", "s3:PutObject"]
              Effect = "Allow"
              Resource = [
                "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
                "${aws_s3_bucket.this["reframed-videos"].arn}/*",
              ]
            },
            {
              Action   = "s3:GetObjectVersion"
              Effect   = "Allow"
              Resource = "${aws_s3_bucket.this["reframed-videos"].arn}/*"
            },
            {
              Action   = "s3:ListBucket"
              Effect   = "Allow"
              Resource = [aws_s3_bucket.this["video-embedding-staging"].arn, aws_s3_bucket.this["reframed-videos"].arn]
            },
          ], local.source_media_read)
          Version = "2012-10-17"
        }
        ElementalInference = {
          Statement = [
            {
              Action = [
                "elemental-inference:CreateFeed",
                "elemental-inference:AssociateFeed",
                "elemental-inference:PutMedia",
                "elemental-inference:GetMetadata",
                "elemental-inference:DeleteFeed",
                "elemental-inference:TagResource",
              ]
              Effect   = "Allow"
              Resource = "*"
            },
          ]
          Version = "2012-10-17"
        }
      }
    }
    saga-feeds-ingestion-state-machine-events-role = {
      service          = "events.amazonaws.com"
      managed_policies = []
      policies = {
        DefaultPolicy = {
          Statement = [
            {
              Action   = "states:StartExecution"
              Effect   = "Allow"
              Resource = local.state_machine_arns["saga-feeds-ingestion-state-machine"]
            },
          ]
          Version = "2012-10-17"
        }
      }
    }
  }
}

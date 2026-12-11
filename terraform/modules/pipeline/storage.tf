# S3 buckets, DynamoDB, S3 Vectors and the Lottie templates (CDK CoreStack + SagaFeedsStack).
# Bucket keys are the CDK bucket name minus "msai-" and "-<account>-<region>".
# CDK DeletionPolicy Retain has no Terraform equivalent; force_destroy stays
# false for those buckets unless var.force_destroy is set.

resource "aws_s3_bucket" "this" {
  for_each = local.bucket_definitions

  bucket        = local.bucket_physical_names[each.key]
  force_destroy = each.value.auto_delete_objects || var.force_destroy
  tags          = local.bucket_tags[each.key]
}

# Optional S3 server access logging (var.log_bucket_id), one prefix per bucket.
resource "aws_s3_bucket_logging" "this" {
  for_each = var.log_bucket_id == null ? {} : local.bucket_definitions

  bucket        = aws_s3_bucket.this[each.key].id
  target_bucket = var.log_bucket_id
  target_prefix = "${var.log_prefix}${each.key}/"
}

resource "aws_s3_bucket_versioning" "this" {
  for_each = { for k, b in local.bucket_definitions : k => b if b.versioning }

  bucket = aws_s3_bucket.this[each.key].id
  versioning_configuration {
    status = "Enabled"
  }
}

# Staging bucket prefixes that hold staged video copies (CDK
# STAGED_MEDIA_PREFIXES): they expire after var.staged_media_retention_days.
# transcripts/, embeddings/ and other derived data keep the 7-day rule (S3
# honours the shorter of two overlapping expirations).
locals {
  staged_media_prefixes = ["videos/", "summarizer/", "chapterize/", "vertical-reframe/", "reframe-custom/", "live-flat/"]
}

resource "aws_s3_bucket_lifecycle_configuration" "this" {
  for_each = { for k, b in local.bucket_definitions : k => b if b.expiration_days != null || k == "reframed-videos" }

  bucket = aws_s3_bucket.this[each.key].id

  dynamic "rule" {
    for_each = each.value.expiration_days != null ? [each.value.expiration_days] : []
    content {
      id     = "expire-objects"
      status = "Enabled"
      filter {}
      expiration {
        days = rule.value
      }
    }
  }

  dynamic "rule" {
    for_each = each.key == "video-embedding-staging" ? local.staged_media_prefixes : []
    content {
      id     = "expire-staged-media-${trimsuffix(rule.value, "/")}"
      status = "Enabled"
      filter {
        prefix = rule.value
      }
      expiration {
        days = var.staged_media_retention_days
      }
    }
  }

  # reframed-videos holds only reframe outputs; Mimir keeps the uploaded copy.
  # Versioned, so noncurrent versions expire too.
  dynamic "rule" {
    for_each = each.key == "reframed-videos" ? [var.staged_media_retention_days] : []
    content {
      id     = "expire-staged-reframe-outputs"
      status = "Enabled"
      filter {}
      expiration {
        days = rule.value
      }
      noncurrent_version_expiration {
        noncurrent_days = rule.value
      }
    }
  }

  depends_on = [aws_s3_bucket_versioning.this]
}

resource "aws_s3_bucket_policy" "this" {
  for_each = local.bucket_policy_statements

  bucket = aws_s3_bucket.this[each.key].id
  policy = jsonencode({ Version = "2012-10-17", Statement = each.value })
}

# CDK Custom::S3BucketNotifications (EventBridge on the Saga feed source buckets).
resource "aws_s3_bucket_notification" "this" {
  for_each = { for k, b in local.bucket_definitions : k => b if b.eventbridge }

  bucket      = aws_s3_bucket.this[each.key].id
  eventbridge = true
}

# CDK Custom::CDKBucketDeployment: Lottie templates under templates/ (Prune = false).
resource "aws_s3_object" "lottie_template" {
  for_each = fileset(local.lottie_templates_dir, "*.json")

  bucket       = aws_s3_bucket.this["lottie-templates"].id
  key          = "templates/${each.value}"
  source       = "${local.lottie_templates_dir}/${each.value}"
  etag         = filemd5("${local.lottie_templates_dir}/${each.value}")
  content_type = "application/json"
  tags         = local.tags
}

resource "aws_dynamodb_table" "this" {
  for_each = local.table_definitions

  name         = "${var.name_prefix}-${each.key}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = each.value.hash_key

  attribute {
    name = each.value.hash_key
    type = "S"
  }

  point_in_time_recovery {
    enabled = true
  }

  tags = local.table_tags[each.key]
}

resource "aws_s3vectors_vector_bucket" "this" {
  vector_bucket_name = local.vector_bucket_name
  force_destroy      = var.force_destroy
  tags               = local.s3vectors_tags.bucket
}

# The CDK index sets no metadata configuration, so none is set here either
# (the index arguments are ForceNew).
resource "aws_s3vectors_index" "this" {
  for_each = {
    "video-embeddings-index" = { data_type = "float32", dimension = 1024, distance_metric = "cosine" }
  }

  index_name         = each.key
  vector_bucket_name = aws_s3vectors_vector_bucket.this.vector_bucket_name
  data_type          = each.value.data_type
  dimension          = each.value.dimension
  distance_metric    = each.value.distance_metric
  tags               = local.s3vectors_tags.index
}

# ---- Generated from the CDK synth of db5153b (see MAPPING.md) ----
locals {
  bucket_definitions_all = {
    reframed-videos = {
      versioning          = true
      auto_delete_objects = false
      expiration_days     = null
      eventbridge         = false
    }
    video-embedding-staging = {
      versioning          = false
      auto_delete_objects = true
      expiration_days     = 7
      eventbridge         = false
    }
    media-analysis = {
      versioning          = false
      auto_delete_objects = true
      expiration_days     = null
      eventbridge         = false
    }
    lottie-templates = {
      versioning          = true
      auto_delete_objects = false
      expiration_days     = null
      eventbridge         = false
    }
    saga-feeds-abc-source = {
      versioning          = false
      auto_delete_objects = false
      expiration_days     = null
      eventbridge         = true
    }
    saga-feeds-fox-source = {
      versioning          = false
      auto_delete_objects = false
      expiration_days     = null
      eventbridge         = true
    }
    saga-feeds-processed = {
      versioning          = false
      auto_delete_objects = false
      expiration_days     = null
      eventbridge         = false
    }
  }

  bucket_policy_statements_all = {
    reframed-videos = [
      {
        Action = "s3:*"
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
        Effect = "Deny"
        Principal = {
          AWS = "*"
        }
        Resource = [aws_s3_bucket.this["reframed-videos"].arn, "${aws_s3_bucket.this["reframed-videos"].arn}/*"]
      },
    ]
    video-embedding-staging = [
      {
        Action = "s3:*"
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
        Effect = "Deny"
        Principal = {
          AWS = "*"
        }
        Resource = [
          aws_s3_bucket.this["video-embedding-staging"].arn,
          "${aws_s3_bucket.this["video-embedding-staging"].arn}/*",
        ]
      },
    ]
    media-analysis = [
      {
        Action = "s3:*"
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
        Effect = "Deny"
        Principal = {
          AWS = "*"
        }
        Resource = [aws_s3_bucket.this["media-analysis"].arn, "${aws_s3_bucket.this["media-analysis"].arn}/*"]
      },
    ]
    lottie-templates = [
      {
        Action = "s3:*"
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
        Effect = "Deny"
        Principal = {
          AWS = "*"
        }
        Resource = [aws_s3_bucket.this["lottie-templates"].arn, "${aws_s3_bucket.this["lottie-templates"].arn}/*"]
      },
    ]
    saga-feeds-abc-source = [
      {
        Action = "s3:*"
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
        Effect = "Deny"
        Principal = {
          AWS = "*"
        }
        Resource = [
          local.feeds_bucket_arns["saga-feeds-abc-source"],
          "${local.feeds_bucket_arns["saga-feeds-abc-source"]}/*",
        ]
      },
    ]
    saga-feeds-fox-source = [
      {
        Action = "s3:*"
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
        Effect = "Deny"
        Principal = {
          AWS = "*"
        }
        Resource = [
          local.feeds_bucket_arns["saga-feeds-fox-source"],
          "${local.feeds_bucket_arns["saga-feeds-fox-source"]}/*",
        ]
      },
    ]
    saga-feeds-processed = [
      {
        Action = "s3:*"
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
        Effect = "Deny"
        Principal = {
          AWS = "*"
        }
        Resource = [local.feeds_bucket_arns["saga-feeds-processed"], "${local.feeds_bucket_arns["saga-feeds-processed"]}/*"]
      },
    ]
  }
}

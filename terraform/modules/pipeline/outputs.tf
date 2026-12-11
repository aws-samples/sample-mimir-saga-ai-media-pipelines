output "api_urls" {
  description = "Invoke URLs of the REST API stages, keyed by API key (mimir-custom-actions-api, item-change-webhook-api)."
  value       = local.api_urls
}

output "lambda_function_names" {
  description = "App Lambda function names keyed by Lambda key."
  value       = local.lambda_names
}

output "lambda_function_arns" {
  description = "App Lambda function ARNs keyed by Lambda key."
  value       = local.lambda_arns
}

output "summarizer_handler_role_arn" {
  description = "Role of the Summarize Lambda (<name_prefix>-summarizer-handler-infra); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["summarizer-handler-infra"].arn
}

output "chapterize_handler_role_arn" {
  description = "Role of the Chapterize Lambda (<name_prefix>-chapterize-handler); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["chapterize-handler"].arn
}

output "video_to_s3_handler_role_arn" {
  description = "Role of the video-to-s3 Lambda (<name_prefix>-video-to-s3-handler; HeadObject on the proxy or original for Embed and Rough Cut); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["video-to-s3-handler"].arn
}

output "transcribe_handler_role_arn" {
  description = "Role of the Transcribe Lambda (<name_prefix>-transcribe-handler; Amazon Transcribe reads the proxy or original as this role); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["transcribe-handler"].arn
}

output "embedding_trigger_handler_role_arn" {
  description = "Role of the embedding trigger Lambda (<name_prefix>-embedding-trigger-handler; Bedrock reads the proxy or original as this role); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["embedding-trigger-handler"].arn
}

output "live_flatten_handler_role_arn" {
  description = "Role of the live-flatten Lambda (<name_prefix>-live-flatten-handler; reads the MPEG-TS segments of a segmented live recording); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["live-flatten-handler"].arn
}

output "vertical_reframe_handler_role_arn" {
  description = "Role of the Reframe Lambda (<name_prefix>-vertical-reframe-handler; HeadObject on the original for Reframe and Reframe + Graphics); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["vertical-reframe-handler"].arn
}

output "reframe_custom_cmaf_handler_role_arn" {
  description = "Role of the Reframe Custom CMAF Lambda (<name_prefix>-reframe-custom-cmaf-handler; HeadObject on the original for the scene encodes); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.lambda["reframe-custom-cmaf-handler"].arn
}

output "media_convert_role_arn" {
  description = "MediaConvert service role (<name_prefix>-media-convert-role; MediaConvert reads the original in place as this role for Reframe, Reframe + Graphics and Reframe Custom); grant it s3:GetObject in a media bucket policy that names roles."
  value       = aws_iam_role.service["media-convert-role"].arn
}

output "bucket_names" {
  description = "S3 bucket names keyed by bucket key."
  value       = local.bucket_names
}

output "table_names" {
  description = "DynamoDB table names keyed by table key."
  value       = local.table_names
}

output "secret_arns" {
  description = "Secrets Manager secret ARNs keyed by secret key. Values are never output."
  value       = local.secret_arns
}

output "ssm_parameter_names" {
  description = "SSM parameter names keyed by path without the leading \"/\"."
  value       = local.ssm_parameter_names
}

output "vector_bucket_name" {
  description = "S3 Vectors bucket holding the video embeddings index."
  value       = local.vector_bucket_name
}

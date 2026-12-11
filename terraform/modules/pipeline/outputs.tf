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

# Mimir integrations registration. Replaces the MimirIntegrationsRegistration
# CloudFormation custom resource with an aws_lambda_invocation of the same
# lambda/register-mimir-integrations function (stream C deploys it as
# local.lambda_arns["register-mimir-integrations"]).
#
# lifecycle_scope = "CRUD": apply invokes it with tf.action "create" or
# "update" (register custom actions + webhooks), destroy invokes it with
# tf.action "delete" (remove them). The input carries only ARNs, URLs, names
# and flags; the Lambda reads the Mimir API key and webhook token itself from
# Secrets Manager, so no secret reaches state. The input and the Lambda's
# result are stored in state.
#
# The handler maps a Terraform event (event.tf.action create|update|delete)
# to its CloudFormation RequestType, takes the same properties from the top of
# the event, returns a JSON result instead of calling a ResponseURL, and
# applies ActionSuffix to externalIds and labels (see the handler and its
# terraform-invocation test). Delete tolerates missing items, so a destroy
# never blocks on Mimir.

locals {
  mimir_registration_enabled = var.register_mimir_integrations

  mimir_embeddings_filter = var.embeddings_filter_field == "" ? "" : jsonencode({
    field  = var.embeddings_filter_field
    values = var.embeddings_filter_values
  })

  mimir_registration_input = {
    MimirApiKeySecretArn     = local.secret_arns["mimir-api-key"]
    WebhookTokenSecretArn    = local.secret_arns["mimir-webhook-token"]
    MimirBaseUrl             = "https://${var.mimir_instance}.mjoll.no"
    ActionsApiUrl            = "${local.api_urls["mimir-custom-actions-api"]}/actions/"
    WebhookApiUrl            = "${local.api_urls["item-change-webhook-api"]}/"
    EmbeddingsFilter         = local.mimir_embeddings_filter
    EmbeddingsWebhookEnabled = tostring(var.enable_embeddings_webhook)
    ActionSuffix             = var.mimir_action_suffix
  }
}

resource "aws_lambda_invocation" "register_mimir_integrations" {
  count = local.mimir_registration_enabled ? 1 : 0

  function_name   = local.lambda_names["register-mimir-integrations"]
  input           = jsonencode(local.mimir_registration_input)
  lifecycle_scope = "CRUD"

  # The CDK app re-registers on every deploy (DeployTimestamp). Here it re-runs
  # when the input changes or when mimir_registration_trigger changes.
  triggers = {
    trigger = var.mimir_registration_trigger
  }

  # The Lambda reads these secrets, so their values must exist first (the CDK
  # path needed a second deploy for this).
  depends_on = [
    aws_secretsmanager_secret_version.mimir_api_key,
    aws_secretsmanager_secret_version.mimir_webhook_token,
  ]
}

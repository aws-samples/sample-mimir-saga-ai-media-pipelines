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
# CONTRACT-GAP (stream B, lambda/register-mimir-integrations/index.js):
#   1. Accept a Terraform event: when event.tf is present, map tf.action
#      create|update|delete to RequestType Create|Update|Delete, read the
#      properties from the top level of the event (same keys as the CFN
#      ResourceProperties below), skip sendResponse (no ResponseURL), and
#      return a JSON result instead.
#   2. Support ActionSuffix: append "-<suffix>" to every custom action
#      externalId and " (<suffix>)" to its label, and insert " (<suffix>)"
#      after "Embed Video Content" in embed webhook labels (before the
#      " [field=value]" part), in register AND delete paths, so two copies in
#      one tenant never match each other's items. Empty suffix = today's names.
#   3. Delete already tolerates missing items (non-2xx responses are not
#      errors, a failed list is treated as empty, and the handler reports
#      success on any error), so a destroy never blocks on Mimir. Keep that
#      for tf.action "delete". For create/update the handler also reports
#      success on errors (CDK: "don't fail the stack"); with Terraform that
#      hides a failed registration, so returning {"warning": "..."} in the
#      result (visible in state) is the minimum; throwing would fail apply.
#
# CONTRACT-GAP (stream C): the invocation must run after the Mimir API key and
# webhook token secret VERSIONS exist (CDK needed a second deploy for this).
# Add the version resources to depends_on below at integration.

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

  # CONTRACT-GAP: add the secret version resources here, e.g.
  # depends_on = [aws_secretsmanager_secret_version.mimir_api_key, aws_secretsmanager_secret_version.mimir_webhook_token]
}

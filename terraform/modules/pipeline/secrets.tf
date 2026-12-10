# Secrets Manager (CDK CoreStack + SagaFeedsStack). Values are write-only
# (secret_string_wo), so neither the inputs nor the generated tokens reach
# state or plan. CDK leaves the secrets unnamed; here they are named
# "<prefix>-<key>". SagaFeedsStack creates its own Saga key/URL pair; its keys
# carry a "saga-feeds-" prefix.
#
# mimir_api_key_secret_arn, saga_api_key_secret_arn and saga_api_url_secret_arn
# replace a module-created secret (and its value) with an existing one; the
# Saga ARNs also replace the saga-feeds- pair. Consumers read every ARN from
# local.secret_arns. The generated secrets (saga-actions-api-key,
# mimir-webhook-token) are always created here.

locals {
  secret_definitions_all = {
    "mimir-api-key"           = "API key for calling Mimir API"
    "saga-api-key"            = "API key for calling Saga API"
    "saga-api-url"            = "Base URL for Saga API"
    "saga-actions-api-key"    = "Shared x-api-key for authenticating Saga story action requests. Set this value in Saga Configure Auth."
    "mimir-webhook-token"     = "Shared token Mimir sends in the x-mimir-webhook-token header on every webhook call. Set automatically on Mimir webhooks by the Mimir integrations registration."
    "saga-feeds-saga-api-key" = "API key for calling Saga API"
    "saga-feeds-saga-api-url" = "Base URL for Saga API"
  }

  # Existing secrets given by ARN, keyed like the secrets they replace.
  existing_secret_arns_all = {
    "mimir-api-key"           = var.mimir_api_key_secret_arn
    "saga-api-key"            = var.saga_api_key_secret_arn
    "saga-api-url"            = var.saga_api_url_secret_arn
    "saga-feeds-saga-api-key" = var.saga_api_key_secret_arn
    "saga-feeds-saga-api-url" = var.saga_api_url_secret_arn
  }
  existing_secret_arns = {
    for k, arn in local.existing_secret_arns_all : k => arn
    if arn != null && !contains(local.feeds_off.secret, k)
  }

  secret_definitions = {
    for k, d in local.secret_definitions_all : k => d
    if lookup(local.existing_secret_arns_all, k, null) == null && !contains(local.feeds_off.secret, k)
  }

  # kms:Decrypt for roles that read an existing secret encrypted with a
  # customer managed key, through Secrets Manager only.
  existing_secret_kms_statements = length(var.kms_key_arns) == 0 ? [] : [{
    Effect    = "Allow"
    Action    = "kms:Decrypt"
    Resource  = var.kms_key_arns
    Condition = { StringEquals = { "kms:ViaService" = "secretsmanager.${local.region}.${local.dns_suffix}" } }
  }]
}

resource "aws_secretsmanager_secret" "this" {
  # Without the keys an existing ARN replaces (feeds.tf: existing_secret_arns)
  # and, with enable_saga_feeds = false, the feeds pair.
  for_each = local.secret_definitions

  name        = "${var.name_prefix}-${each.key}"
  description = each.value
  # force_destroy deletes at once (no recovery window) so a test copy can be
  # recreated with the same names; otherwise the Secrets Manager default (30 days).
  recovery_window_in_days = var.force_destroy ? 0 : null
  tags                    = local.secret_tags[each.key]
}

# ---------------------------------------------------------------- input values
# Ephemeral inputs cannot drive for_each, so each secret has its own resource.

resource "aws_secretsmanager_secret_version" "mimir_api_key" {
  count = var.manage_secret_values && var.mimir_api_key_secret_arn == null ? 1 : 0

  secret_id                = aws_secretsmanager_secret.this["mimir-api-key"].id
  secret_string_wo         = var.mimir_api_key
  secret_string_wo_version = var.secret_values_version
}

resource "aws_secretsmanager_secret_version" "saga_api_key" {
  count = var.manage_secret_values && var.saga_api_key_secret_arn == null ? 1 : 0

  secret_id                = aws_secretsmanager_secret.this["saga-api-key"].id
  secret_string_wo         = var.saga_api_key
  secret_string_wo_version = var.secret_values_version
}

resource "aws_secretsmanager_secret_version" "saga_api_url" {
  count = var.manage_secret_values && var.saga_api_url_secret_arn == null ? 1 : 0

  secret_id                = aws_secretsmanager_secret.this["saga-api-url"].id
  secret_string_wo         = var.saga_api_url
  secret_string_wo_version = var.secret_values_version
}

resource "aws_secretsmanager_secret_version" "saga_feeds_saga_api_key" {
  count = var.manage_secret_values && var.enable_saga_feeds && var.saga_api_key_secret_arn == null ? 1 : 0

  secret_id                = aws_secretsmanager_secret.this["saga-feeds-saga-api-key"].id
  secret_string_wo         = var.saga_api_key
  secret_string_wo_version = var.secret_values_version
}

resource "aws_secretsmanager_secret_version" "saga_feeds_saga_api_url" {
  count = var.manage_secret_values && var.enable_saga_feeds && var.saga_api_url_secret_arn == null ? 1 : 0

  secret_id                = aws_secretsmanager_secret.this["saga-feeds-saga-api-url"].id
  secret_string_wo         = var.saga_api_url
  secret_string_wo_version = var.secret_values_version
}

# ---------------------------------------------------------------- generated values
# CDK GenerateSecretString: ExcludePunctuation, length 32 (as {"apiKey": ...}) and 64.

# hashicorp/random rather than aws_secretsmanager_random_password: same
# character set (letters and digits), and it works under terraform test mock
# providers, which do not support ephemeral resources yet.
ephemeral "random_password" "saga_actions_api_key" {
  length  = 32
  special = false
}

ephemeral "random_password" "mimir_webhook_token" {
  length  = 64
  special = false
}

resource "aws_secretsmanager_secret_version" "saga_actions_api_key" {
  secret_id                = aws_secretsmanager_secret.this["saga-actions-api-key"].id
  secret_string_wo         = jsonencode({ apiKey = ephemeral.random_password.saga_actions_api_key.result })
  secret_string_wo_version = var.generated_secrets_version
}

resource "aws_secretsmanager_secret_version" "mimir_webhook_token" {
  secret_id                = aws_secretsmanager_secret.this["mimir-webhook-token"].id
  secret_string_wo         = ephemeral.random_password.mimir_webhook_token.result
  secret_string_wo_version = var.generated_secrets_version
}

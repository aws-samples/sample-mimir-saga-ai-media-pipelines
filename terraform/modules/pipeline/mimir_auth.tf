# Issuer and audience of Mimir custom-action JWTs (mimir-handler checks them).
# Replaces scripts/derive-mimir-auth.js: when a value is left empty, it is read
# from Mimir's public, unauthenticated service document
# https://<mimir_instance>.mjoll.no/api/v1 (clientConfig). Explicit values win.
#
# Fail closed: the plan stops if the issuer is still empty or is not a Cognito
# user pool URL, so a deployment never runs without the JWT issuer check.

locals {
  mimir_auth_needs_discovery = var.mimir_allowed_issuer == "" || var.mimir_allowed_audience == ""
}

data "http" "mimir_client_config" {
  count = local.mimir_auth_needs_discovery ? 1 : 0

  url             = "${local.mimir_api_base}/api/v1"
  request_headers = { Accept = "application/json" }
}

locals {
  _mimir_client_config = local.mimir_auth_needs_discovery ? try(
    jsondecode(data.http.mimir_client_config[0].response_body).clientConfig, {}
  ) : {}

  _mimir_discovered_issuer = try(
    coalesce(
      try(local._mimir_client_config.cognitoEndpoint, ""),
      try("https://cognito-idp.${local._mimir_client_config.authRegion}.amazonaws.com/${local._mimir_client_config.userPoolId}", ""),
    ),
    "",
  )

  mimir_allowed_issuer = var.mimir_allowed_issuer != "" ? var.mimir_allowed_issuer : local._mimir_discovered_issuer

  # Same rule as derive-mimir-auth.js: take the discovered audience only when
  # the issuer in use is the discovered one.
  mimir_allowed_audience = var.mimir_allowed_audience != "" ? var.mimir_allowed_audience : (
    local.mimir_allowed_issuer == local._mimir_discovered_issuer &&
    can(regex("^[A-Za-z0-9]{1,128}$", try(local._mimir_client_config.appClientId, "")))
    ? local._mimir_client_config.appClientId : ""
  )
}

resource "terraform_data" "mimir_auth_check" {
  input = local.mimir_allowed_issuer

  lifecycle {
    precondition {
      condition     = can(regex("^https://cognito-idp\\.[a-z0-9-]+\\.amazonaws\\.com/[A-Za-z0-9_-]+$", local.mimir_allowed_issuer))
      error_message = "No usable Mimir JWT issuer: set mimir_allowed_issuer (https://cognito-idp.<region>.amazonaws.com/<pool id>), or make https://<mimir_instance>.mjoll.no/api/v1 reachable so it can be read from clientConfig. Without it every Mimir custom action would be rejected."
    }
  }
}

#!/usr/bin/env bash
# Mimir API smoke test, run by the one-click pipeline (scripts/deploy-pipeline.yaml,
# post_build) from the project directory, after deploy.sh, after the config is
# saved to SSM and after the Saga API smoke test.
#
# Two things the deploy itself never checks, each of which only shows when a
# producer runs a custom action:
#
# 1. The Mimir API key. GET <Mimir base URL>/api/v1/mdfs/default with the key,
#    read-only, the call the embeddings filter makes
#    (lambda/embedding-trigger-handler/filter.js). Every tenant has a default
#    metadata form, so a working key answers 2xx with JSON. A JSON 404 "not
#    found" also passes: the key was accepted. 401/403 (key rejected, or
#    missing permissions), a network or DNS error for the tenant URL, a non-JSON
#    answer and any other status fail.
# 2. The Mimir token issuer. With MimirAllowedIssuer blank, deploy.sh reads it
#    from <Mimir base URL>/api/v1 (scripts/derive-mimir-auth.js) and on failure
#    only warns; mimir-handler then rejects every custom action with 401. This
#    runs the same lookup through that script's exports and fails when it
#    yields no issuer.
#    shortcut: this repeats the lookup after the deploy, so a lookup that failed
#    during deploy.sh and works here passes; have deploy.sh record its result
#    if that ever shows up in practice.
#
# The base URL follows the stack's rule (MIMIR_API_BASE, else
# https://<MimirInstance>.mjoll.no). Reads MimirApiKey from parameters.json; a
# key kept in an existing secret comes from MSAI_MIMIR_API_KEY, which CodeBuild
# resolved for this build (masked in the log). The key is never printed and
# never put on a command line (curl reads the header from a file). No response
# body is printed. MimirAllowedTenant is only reported here: the key is not a
# user token, so the tenant pin cannot be checked with it. Exit 1 on failure.
set -u

param() { node -p "(JSON.parse(require('fs').readFileSync('parameters.json')).find(p=>p.ParameterKey==='$1')||{}).ParameterValue||''" 2>/dev/null; }
MIMIR_KEY=$(param MimirApiKey)
if [ -z "$MIMIR_KEY" ] && [ -n "${MSAI_MIMIR_API_KEY_SECRET_ARN:-}" ]; then MIMIR_KEY="${MSAI_MIMIR_API_KEY:-}"; fi
TENANT=$(param MimirAllowedTenant)
SSM_CONFIG_PARAM="${SSM_CONFIG_PARAM:-the SSM config}"
PROBE_PATH=/api/v1/mdfs/default
FAILED=""

if ! BASE=$(node -p "const m = require('./scripts/derive-mimir-auth.js'); m.mimirBaseUrl(m.readParams('parameters.json'), process.env)" 2>/dev/null); then
  echo "❌ Mimir smoke test FAILED: MimirInstance (or MIMIR_API_BASE) does not give an https://<host> Mimir URL."
  echo "   Fix MimirInstance in $SSM_CONFIG_PARAM, then re-run the build."
  exit 1
fi

fail_fix() {
  echo "   Fix the secret, or the value in $SSM_CONFIG_PARAM (or delete that"
  echo "   parameter to re-seed it from the stack), then re-run the build."
  FAILED=1
}

# --- 1. The Mimir API key -----------------------------------------------------
if [ -z "$MIMIR_KEY" ]; then
  echo "⚠  Skipping the Mimir API key check — MimirApiKey not set in parameters.json"
else
  out=$(mktemp -d)
  trap 'rm -rf "$out"' EXIT
  ( umask 077; printf 'x-mimir-cognito-id-token: Bearer %s\n' "$MIMIR_KEY" > "$out/auth" )
  echo "🔍 Smoke-testing the Mimir API key at $BASE$PROBE_PATH ..."
  HTTP_CODE=$(curl -sS -o "$out/body" -D "$out/headers" -w "%{http_code}" --max-time 15 \
    -H "Accept: application/json" -H @"$out/auth" "$BASE$PROBE_PATH" 2>/dev/null)
  CURL_RC=$?
  [ -n "$HTTP_CODE" ] || HTTP_CODE=000
  IS_JSON=""
  grep -qiE "^content-type:[[:space:]]*application/([a-z0-9.+-]*\+)?json" "$out/headers" 2>/dev/null && IS_JSON=1
  # The answer's own message, never the rest of the body: it could echo the request.
  MSG=""
  [ -n "$IS_JSON" ] && MSG=$(node -p "const j = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); String(j.message || j.error || j.statusText || '').slice(0, 60)" "$out/body" 2>/dev/null || true)
  MSG=${MSG//"$MIMIR_KEY"/***}

  if [ "$CURL_RC" -ne 0 ] || [ "$HTTP_CODE" = 000 ]; then
    case "$CURL_RC" in
      6) WHY="could not resolve the host ${BASE#https://}" ;;
      7) WHY="could not connect to ${BASE#https://}" ;;
      28) WHY="no answer from ${BASE#https://} within 15 s" ;;
      35|51|58|60) WHY="TLS error talking to ${BASE#https://}" ;;
      *) WHY="network error (curl exit $CURL_RC) talking to ${BASE#https://}" ;;
    esac
    echo "❌ Mimir smoke test FAILED: $WHY."
    echo "   Check MimirInstance in $SSM_CONFIG_PARAM: the Mimir URL is"
    echo "   https://<MimirInstance>.mjoll.no (MIMIR_API_BASE for other hosts)."
    FAILED=1
  elif [ -n "$IS_JSON" ] && { [[ "$HTTP_CODE" = 2?? ]] || { [ "$HTTP_CODE" = 404 ] && printf '%s' "$MSG" | grep -qi 'not found'; }; }; then
    echo "✅ Mimir API key check passed (HTTP $HTTP_CODE, JSON response)"
  elif [ "$HTTP_CODE" = 401 ]; then
    echo "❌ Mimir smoke test FAILED: HTTP 401${MSG:+ ($MSG)} from $BASE$PROBE_PATH."
    echo "   The Mimir API key was rejected. Check that it is the key of the tenant on"
    echo "   $BASE. With MimirApiKeySecretArn, the secret must hold the bare key as"
    echo "   a plain string: a JSON secret or the wrong key fails here."
    fail_fix
  elif [ "$HTTP_CODE" = 403 ]; then
    echo "❌ Mimir smoke test FAILED: HTTP 403${MSG:+ ($MSG)} from $BASE$PROBE_PATH."
    echo "   Mimir accepted the API key but it lacks permissions: the stack reads and"
    echo "   updates items and reads metadata forms. Give the key's Mimir user those"
    echo "   permissions, or use another key."
    fail_fix
  elif [ -z "$IS_JSON" ]; then
    echo "❌ Mimir smoke test FAILED: HTTP $HTTP_CODE with no JSON answer from $BASE$PROBE_PATH."
    echo "   The Mimir URL likely points at the wrong service. Check MimirInstance in"
    echo "   $SSM_CONFIG_PARAM (MIMIR_API_BASE for other hosts)."
    FAILED=1
  else
    echo "❌ Mimir smoke test FAILED: HTTP $HTTP_CODE${MSG:+ ($MSG)} from $BASE$PROBE_PATH."
    echo "   Expected 2xx or a JSON 404 \"not found\"."
    FAILED=1
  fi
fi

# --- 2. The Mimir token issuer --------------------------------------------------
if ISSUER=$(node -e "
  const m = require('./scripts/derive-mimir-auth.js');
  const p = m.readParams('parameters.json');
  (async () => p.MimirAllowedIssuer || (await m.deriveContext(p, process.env)).mimirAllowedIssuer || '')()
    .then((i) => { if (!i) throw new Error('the lookup returned no issuer'); console.log(i); })
    .catch((e) => { console.log(e.message); process.exit(1); });
" 2>/dev/null); then
  echo "✅ Mimir token issuer set: $ISSUER"
else
  echo "❌ Mimir smoke test FAILED: MimirAllowedIssuer is blank and could not be read"
  echo "   from Mimir's public config: ${ISSUER:-unknown error}."
  echo "   mimir-handler rejects every Mimir custom action (401) until it is set."
  echo "   Make $BASE/api/v1 reachable and re-run the build, or set it once"
  echo "   (not a secret) with MSAI_PARAM_OVERRIDES, e.g."
  echo "   '{\"MimirAllowedIssuer\":\"https://cognito-idp.<region>.amazonaws.com/<pool id>\"}'."
  FAILED=1
fi

if [ -z "$TENANT" ]; then
  echo "⚠  MimirAllowedTenant is blank: any Mimir user in this region can run your custom actions."
fi

[ -z "$FAILED" ] || exit 1
echo "✅ Mimir smoke test passed"

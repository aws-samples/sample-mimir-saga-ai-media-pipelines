#!/usr/bin/env bash
# Saga API smoke test, run by the one-click pipeline (scripts/deploy-pipeline.yaml,
# post_build) from the project directory, after deploy.sh and after the config
# is saved to SSM.
#
# The Saga API URL has repeatedly been set to a value that looks right at a
# glance (e.g. the Mimir base URL) but points at something else. The deploy
# itself succeeds because no CDK resource depends on Saga being reachable, so
# the failure would only surface when a user triggers a rough cut. Catch it
# here: GET <SagaApiUrl>/stories/msai-smoke-check with the key, from the
# /stories/{id} routes the app calls (Saga has no GET /stories). A JSON "not
# found" for that dummy id passes: Saga answers 400 "Entity ... not found",
# other APIs 404. So does a 2xx with JSON. API Gateway also answers JSON for a
# rejected key (401 "Unauthorized", 403 "Forbidden") and for a wrong path or
# stage (403 "Missing Authentication Token"), so JSON alone is no pass.
#
# Reads SagaApiUrl and SagaApiKey from parameters.json. Values kept in existing
# secrets come from the variables CodeBuild resolved for this build
# (MSAI_SAGA_API_URL / MSAI_SAGA_API_KEY, masked in the log), and their URL is
# never printed. The key is never printed. Exit 1 on failure.
set -u

param() { node -p "(JSON.parse(require('fs').readFileSync('parameters.json')).find(p=>p.ParameterKey==='$1')||{}).ParameterValue||''" 2>/dev/null; }
SAGA_URL=$(param SagaApiUrl)
SAGA_KEY=$(param SagaApiKey)
SAGA_URL_SHOWN="$SAGA_URL"
if [ -z "$SAGA_URL" ] && [ -n "${MSAI_SAGA_API_URL_SECRET_ARN:-}" ]; then SAGA_URL="${MSAI_SAGA_API_URL:-}"; SAGA_URL_SHOWN="(from $MSAI_SAGA_API_URL_SECRET_ARN)"; fi
if [ -z "$SAGA_KEY" ] && [ -n "${MSAI_SAGA_API_KEY_SECRET_ARN:-}" ]; then SAGA_KEY="${MSAI_SAGA_API_KEY:-}"; fi
SSM_CONFIG_PARAM="${SSM_CONFIG_PARAM:-the SSM config}"
PROBE_PATH=/stories/msai-smoke-check

if [ -z "$SAGA_URL" ] || [ -z "$SAGA_KEY" ]; then
  echo "⚠  Skipping Saga API smoke test — SagaApiUrl or SagaApiKey not set in parameters.json"
  exit 0
fi

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
echo "🔍 Smoke-testing Saga API at $SAGA_URL_SHOWN ..."
HTTP_CODE=$(curl -sS -o "$out/body" -D "$out/headers" -w "%{http_code}" --max-time 15 \
  -H "x-api-key: $SAGA_KEY" "${SAGA_URL%/}$PROBE_PATH" 2>/dev/null) || true
[ -n "$HTTP_CODE" ] || HTTP_CODE=000
IS_JSON=""
grep -qiE "^content-type:[[:space:]]*application/json" "$out/headers" 2>/dev/null && IS_JSON=1
# The answer's own message (API Gateway's "message", Saga's "statusText"),
# never the rest of the body: it could echo the request.
MSG=""
[ -n "$IS_JSON" ] && MSG=$(node -p "const j = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); String(j.message || j.statusText || '').slice(0, 60)" "$out/body" 2>/dev/null || true)

fail_fix() {
  echo "   Fix the secret, or the value in $SSM_CONFIG_PARAM (or delete that"
  echo "   parameter to re-seed it from the stack), then re-run the build."
  exit 1
}

if [ -n "$IS_JSON" ]; then
  case "$HTTP_CODE" in
    2??|404)
      echo "✅ Saga API smoke test passed (HTTP $HTTP_CODE, JSON response)"
      exit 0
      ;;
    400)
      if printf '%s' "$MSG" | grep -qi 'not found'; then
        echo "✅ Saga API smoke test passed (HTTP 400 \"not found\" for the dummy story, JSON response)"
        exit 0
      fi
      ;;
    401|403)
      echo "❌ Saga API smoke test FAILED: HTTP $HTTP_CODE${MSG:+ ($MSG)} from $SAGA_URL_SHOWN$PROBE_PATH."
      if [ "$HTTP_CODE" = 403 ] && printf '%s' "$MSG" | grep -qi 'Missing Authentication Token'; then
        echo "   The URL path or stage is wrong: API Gateway has no such route."
        echo "   SagaApiUrl is the API Gateway invoke URL with its stage, e.g."
        echo "   https://<id>.execute-api.<region>.amazonaws.com/v1 (no trailing path)."
      else
        echo "   The Saga API key was rejected. With SagaApiKeySecretArn, the secret must"
        echo "   hold the bare key as a plain string: a JSON secret or the wrong key fails here."
      fi
      fail_fix
      ;;
  esac
  echo "❌ Saga API smoke test FAILED: HTTP $HTTP_CODE${MSG:+ ($MSG)} from $SAGA_URL_SHOWN$PROBE_PATH."
  echo "   Expected 2xx, 404 or 400 \"not found\" for the dummy story."
  fail_fix
fi

echo "❌ Saga API smoke test FAILED: no JSON answer. SagaApiUrl likely points at the wrong service."
echo "   URL:         $SAGA_URL_SHOWN"
echo "   HTTP status: $HTTP_CODE"
if [ -z "${MSAI_SAGA_API_URL_SECRET_ARN:-}" ]; then
  echo "   Response headers (first 5):"
  head -5 "$out/headers" 2>/dev/null | sed 's/^/     /'
  echo "   Response body (first 200 chars):"
  head -c 200 "$out/body" 2>/dev/null | sed 's/^/     /'
  echo ""
fi
echo "   Fix: update the SagaApiUrl parameter on the pipeline"
echo "   CloudFormation stack to the correct Saga REST API URL"
echo "   (an API Gateway invoke URL in the form"
echo "   https://<id>.execute-api.<region>.amazonaws.com/v1),"
echo "   delete the SSM parameter $SSM_CONFIG_PARAM to force"
echo "   a re-seed, then re-run the build."
exit 1

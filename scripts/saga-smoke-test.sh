#!/usr/bin/env bash
# Saga API smoke test, run by the one-click pipeline (scripts/deploy-pipeline.yaml,
# post_build) from the project directory, after deploy.sh.
#
# The Saga API URL has repeatedly been set to a value that looks right at a
# glance (e.g. the Mimir base URL) but points at something else. The deploy
# itself succeeds because no CDK resource depends on Saga being reachable, so
# the failure would only surface when a user triggers a rough cut. Catch it
# here: GET <SagaApiUrl>/stories with the key must answer 2xx with JSON.
# API Gateway also answers JSON for a bad key and for a wrong path or stage
# (403 "Forbidden" / "Missing Authentication Token"), so JSON alone is no pass.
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

if [ -z "$SAGA_URL" ] || [ -z "$SAGA_KEY" ]; then
  echo "⚠️  Skipping Saga API smoke test — SagaApiUrl or SagaApiKey not set in parameters.json"
  exit 0
fi

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
echo "🔍 Smoke-testing Saga API at $SAGA_URL_SHOWN ..."
HTTP_CODE=$(curl -sS -o "$out/body" -D "$out/headers" -w "%{http_code}" --max-time 15 \
  -H "x-api-key: $SAGA_KEY" "$SAGA_URL/stories" 2>/dev/null) || true
[ -n "$HTTP_CODE" ] || HTTP_CODE=000
IS_JSON=""
grep -qiE "^content-type:[[:space:]]*application/json" "$out/headers" 2>/dev/null && IS_JSON=1

case "$HTTP_CODE" in
  2??)
    if [ -n "$IS_JSON" ]; then
      echo "✅ Saga API smoke test passed (HTTP $HTTP_CODE, JSON response)"
      exit 0
    fi
    ;;
  401|403)
    # API Gateway's own message ("Forbidden", "Missing Authentication Token"),
    # never the body otherwise: it could echo the request.
    MSG=$(node -p "String(JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).message || '').slice(0, 60)" "$out/body" 2>/dev/null || true)
    echo "❌ Saga API smoke test FAILED: HTTP $HTTP_CODE${MSG:+ ($MSG)} from $SAGA_URL_SHOWN/stories."
    echo "   Likely causes:"
    echo "   - The Saga API key is wrong. With SagaApiKeySecretArn, the secret must hold"
    echo "     the bare key as a plain string: a JSON secret or the wrong key fails here."
    echo "   - The URL path or stage is wrong (\"Missing Authentication Token\" usually"
    echo "     means a wrong path). SagaApiUrl is the API Gateway invoke URL with its"
    echo "     stage, e.g. https://<id>.execute-api.<region>.amazonaws.com/v1."
    echo "   Fix the secret, or the value in $SSM_CONFIG_PARAM (or delete that"
    echo "   parameter to re-seed it from the stack), then re-run the build."
    exit 1
    ;;
esac

echo "❌ Saga API smoke test FAILED. SagaApiUrl likely points at the wrong service."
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

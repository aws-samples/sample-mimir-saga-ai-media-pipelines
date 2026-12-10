#!/usr/bin/env bash
# CDK vs Terraform drift check, offline (no AWS credentials, no account).
#
#   scripts/tf-drift-check.sh [--saga-feeds-off | --existing-secrets | --account-settings-off] [cdk.out dir]
#
# --saga-feeds-off checks the deployment without the Saga wire feeds: synth with
# -c enableSagaFeeds=false and the run block "pipeline_without_saga_feeds"
# (enable_saga_feeds = false). A cdk.out dir given with it must be synthesized
# with that context.
#
# --existing-secrets checks the deployment with the Mimir API key, Saga API key
# and Saga API URL in existing secrets: synth with the mimirApiKeySecretArn,
# sagaApiKeySecretArn, sagaApiUrlSecretArn and secretsKmsKeyArns context below
# and the run block "pipeline_with_existing_secrets", which sets the same ARNs.
#
# --account-settings-off checks the deployment without the account-wide
# settings: synth with -c manageAccountSettings=false against the run block
# "pipeline_from_a_manifest" (manage_account_settings = false), with the
# allowlist entries for those settings removed, so neither side may create them.
#
# 1. cdk.out: the directory given, else a credential-free `npx cdk synth` into a
#    temporary directory (placeholder account, empty FFmpeg placeholders if the
#    layer binaries are missing; the result is not deployable).
# 2. Terraform: `terraform test -json -verbose` runs the run block
#    "pipeline_from_a_manifest" (or "pipeline_without_saga_feeds") of
#    terraform/tests/standalone.tftest.hcl, which
#    plans examples/standalone against mock_provider "aws". -verbose puts that
#    run's whole plan (the `terraform show -json` format) in the output.
# 3. scripts/tf-parity.js --mocked-plan --fail-on-unknown compares the two with
#    terraform/tests/parity-allowlist.json. Exit 1 on any difference outside the
#    allowlist, or on any value the plan leaves unknown.
#
# Needs node, npm dependencies installed (npm ci) and terraform >= 1.11.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

synth_context=()
run="pipeline_from_a_manifest"
if [ "${1:-}" = "--saga-feeds-off" ]; then
  synth_context=(-c enableSagaFeeds=false)
  run="pipeline_without_saga_feeds"
  shift
elif [ "${1:-}" = "--existing-secrets" ]; then
  # Same values as run "pipeline_with_existing_secrets" in standalone.tftest.hcl.
  synth_context=(
    -c mimirApiKeySecretArn=arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-mimir-api-key-AbCdEf
    -c sagaApiKeySecretArn=arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-key-GhIjKl
    -c sagaApiUrlSecretArn=arn:aws:secretsmanager:us-east-1:123456789012:secret:existing-saga-api-url-MnOpQr
    -c secretsKmsKeyArns=arn:aws:kms:us-east-1:123456789012:key/11111111-2222-3333-4444-555555555555
  )
  run="pipeline_with_existing_secrets"
  shift
elif [ "${1:-}" = "--account-settings-off" ]; then
  synth_context=(-c manageAccountSettings=false)
  account_settings_off=1
  shift
fi

cdk_out="${1:-}"
if [ -z "$cdk_out" ]; then
  cdk_out="$work/cdk.out"
  if [ ! -e "$root/layers/ffmpeg/bin/ffmpeg" ] || [ ! -e "$root/layers/ffmpeg/bin/ffprobe" ]; then
    mkdir -p "$root/layers/ffmpeg/bin"
    touch "$root/layers/ffmpeg/bin/ffmpeg" "$root/layers/ffmpeg/bin/ffprobe"
  fi
  mkdir -p "$work/home"
  echo "== cdk synth (credential-free) -> $cdk_out"
  (cd "$root" && env -i PATH="$PATH" HOME="$work/home" \
    AWS_CONFIG_FILE=/dev/null AWS_SHARED_CREDENTIALS_FILE=/dev/null AWS_EC2_METADATA_DISABLED=true \
    CDK_DEFAULT_ACCOUNT=123456789012 CDK_DEFAULT_REGION=us-east-1 \
    npx cdk synth --quiet ${synth_context[@]+"${synth_context[@]}"} -o "$cdk_out" >"$work/synth.log" 2>&1) || { tail -n 40 "$work/synth.log"; exit 2; }
fi

echo "== terraform test run $run (mock_provider \"aws\") -> plan JSON"
(cd "$root/terraform" && terraform init -backend=false -input=false -no-color >/dev/null)
if ! (cd "$root/terraform" && terraform test -no-color -json -verbose -filter=tests/standalone.tftest.hcl >"$work/test.jsonl"); then
  node -e 'for (const l of require("fs").readFileSync(process.argv[1], "utf8").split("\n")) { if (!l) continue; const m = JSON.parse(l); if (m["@level"] === "error" || m.type === "diagnostic") console.log(m["@message"]); }' "$work/test.jsonl"
  echo "terraform test failed; fix it before the drift check can run" >&2
  exit 2
fi
node -e '
const fs = require("fs");
const run = process.argv[2];
const plans = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map(JSON.parse)
  .filter((m) => m.type === "test_plan" && m["@testrun"] === run);
if (plans.length !== 1) { console.error(`expected one plan for run ${run}, found ${plans.length}`); process.exit(2); }
fs.writeFileSync(process.argv[3], JSON.stringify(plans[0].test_plan));
 ' "$work/test.jsonl" "$run" "$work/plan.json"

allowlist="$root/terraform/tests/parity-allowlist.json"
if [ -n "${account_settings_off:-}" ]; then
  # Drop the entries that allow the CDK-only account-wide settings (their notes
  # name manage_account_settings); any of them on either side is then a diff.
  allowlist="$work/allowlist.json"
  node -e '
const fs = require("fs");
const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const drop = a.ignore.filter((id) => /manage_account_settings/.test(a.notes[id] || ""));
if (drop.length === 0) { console.error("no manage_account_settings allowlist entries found"); process.exit(2); }
a.ignore = a.ignore.filter((id) => !drop.includes(id));
console.log("without allowlist entries: " + drop.join(", "));
fs.writeFileSync(process.argv[2], JSON.stringify(a));
 ' "$root/terraform/tests/parity-allowlist.json" "$allowlist"
fi

# TF prefixes are the ones standalone.tftest.hcl sets (name_prefix, ssm_prefix);
# the CDK SSM root is /<PascalCase of the default productName>.
echo "== tf-parity"
node "$root/scripts/tf-parity.js" --cdk-out "$cdk_out" --tf-json "$work/plan.json" \
  --tf-prefix msaitest --tf-ssm-prefix /msaitest --cdk-ssm-prefix /MimirSagaAI \
  --allowlist "$allowlist" --mocked-plan --fail-on-unknown

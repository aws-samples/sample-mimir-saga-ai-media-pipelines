#!/usr/bin/env bash
# Build every deployable artifact that is not a container image.
#
#   scripts/build-artifacts.sh <version> <out-dir>
#
# Writes, under <out-dir>:
#   lambda/<lambda-key>.zip   one zip per Lambda function (Node.js with its
#                             production node_modules, Python with its
#                             requirements installed for the Lambda platform)
#   layers/<layer-key>.zip    Lambda layers (ffmpeg-layer: FFmpeg static build)
#   manifest.json             {version, lambdas, layers, images} with each zip's
#                             S3 key under <version>/ and its base64 SHA-256
#                             (the Terraform source_code_hash format). "images"
#                             is empty: the artifacts module's CodeBuild project
#                             adds the image digests after it pushes them.
#
# Keys follow terraform-contract naming: the CDK FunctionName without the
# "msai-" prefix (test/build-artifacts.test.js checks this list against a
# cdk synth). The same source directory can back two functions.
#
# Runs on Linux (x86_64 or ARM64; the Lambdas are x86_64 and carry no native
# Node modules) and needs bash, node 24 + npm, python3 + pip, zip, tar, xz,
# curl and sha256sum (or shasum). Zips are reproducible: fixed timestamps and
# file order, so an unchanged source gives the same hash.
#
# Environment:
#   FFMPEG_VERSION, FFMPEG_ARCH, FFMPEG_SHA256, FFMPEG_URL, FFMPEG_TARBALL
#                    passed to scripts/fetch-ffmpeg.sh, which downloads the
#                    pinned FFmpeg static build (the one deploy.sh uses) and
#                    verifies its SHA-256. See that script for the defaults.
#   SKIP_FFMPEG=1    do not build the FFmpeg layer (local testing only).
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: $0 <version> <out-dir>" >&2
  exit 2
fi
VERSION="$1"
OUT="$2"
if ! [[ "$VERSION" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
  echo "error: version must be one S3 key segment (letters, digits, . _ -), got: $VERSION" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# <lambda-key> <source dir under lambda/> <runtime family>
LAMBDAS="
chapterize-handler                    chapterize-handler                    node
classify-category-handler             classify-category-handler             node
classify-clip-handler                 classify-clip-handler                 node
embedding-store-handler               embedding-store-handler               node
embedding-trigger-handler             embedding-trigger-handler             node
get-agentcore-parameters              get-agentcore-parameters              node
invoke-rough-cut-agent                invoke-rough-cut-agent                node
invoke-xml-processor-agent            invoke-xml-processor-agent            python
item-change-webhook                   item-change-webhook                   node
item-create-webhook                   item-create-webhook                   node
live-flatten-handler                  live-flatten-handler                  node
mimir-asset-handler                   mimir-asset-handler                   node
mimir-asset-handler-infra             mimir-asset-handler                   node
mimir-details-handler                 mimir-details-handler                 node
mimir-details-handler-infra           mimir-details-handler                 node
mimir-handler                         mimir-handler                         node
mimir-logging-handler                 mimir-logging-handler                 node
mimir-update-handler-infra            mimir-update-handler                  node
move-file-to-processed                move-file-to-processed                node
parse-xml-feeddata                    parse-xml-feeddata                    node
reframe-custom-cmaf-handler           reframe-custom-cmaf-handler           node
reframe-custom-ei-handler             reframe-custom-ei-handler             node
reframe-custom-mediaconvert-handler   reframe-custom-mediaconvert-handler   node
reframe-custom-scene-analysis-handler reframe-custom-scene-analysis-handler node
reframe-custom-stitch-handler         reframe-custom-stitch-handler         node
reframe-custom-tile-handler           reframe-custom-tile-handler           node
register-mimir-integrations           register-mimir-integrations           node
saga-action-handler                   saga-action-handler                   node
saga-feed-handler                     saga-feed-handler                     node
stability-analysis-handler            stability-analysis-handler            node
story-context-handler                 story-context-handler                 node
story-research-handler                story-research-handler                node
summarizer-handler-infra              summarizer-handler                    node
transcribe-handler                    transcribe-handler                    node
update-mimir-title                    update-mimir-title                    node
vertical-reframe-handler              vertical-reframe-handler              node
video-to-s3-handler                   video-to-s3-handler                   node
webhook-authorizer                    webhook-authorizer                    node
"
# Python runtime of the Python Lambdas (lib/saga-feeds-stack.ts).
PYTHON_VERSION="3.14"

sha256_b64() { openssl dgst -sha256 -binary "$1" | openssl base64 -A; }

mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/build-artifacts.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT/lambda" "$OUT/layers" "$WORK/staged"

# zip_dir <dir> <zip>: reproducible zip of a directory's contents.
zip_dir() {
  local dir="$1" zipfile="$2"
  rm -f "$zipfile"
  find "$dir" -exec touch -h -d '1980-01-01 00:00:00' {} +
  (cd "$dir" && find . -mindepth 1 \( -type f -o -type l \) -print | LC_ALL=C sort | sed 's|^\./||' \
    | zip -q -X -y -9 -@ "$zipfile")
}

# stage_source <src> <dest>: copy a Lambda source dir without local build output.
stage_source() {
  mkdir -p "$2"
  tar -C "$1" --exclude=./node_modules --exclude='__pycache__' --exclude='*.pyc' --exclude=.pytest_cache -cf - . \
    | tar -C "$2" -xf -
}

declare -A BUILT
declare -A LAMBDA_ZIP
while read -r key dir family; do
  [ -z "$key" ] && continue
  src="$ROOT/lambda/$dir"
  [ -d "$src" ] || { echo "error: $src not found (lambda key $key)" >&2; exit 1; }
  if [ -z "${BUILT[$dir]:-}" ]; then
    stage="$WORK/staged/$dir"
    stage_source "$src" "$stage"
    case "$family" in
      node)
        if [ -f "$stage/package.json" ]; then
          if [ -f "$stage/package-lock.json" ]; then
            (cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null)
          else
            (cd "$stage" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null)
          fi
        fi
        ;;
      python)
        if [ -f "$stage/requirements.txt" ]; then
          python3 -m pip install --quiet --disable-pip-version-check --no-compile \
            --platform manylinux2014_x86_64 --implementation cp --python-version "$PYTHON_VERSION" \
            --only-binary=:all: -r "$stage/requirements.txt" -t "$stage"
        fi
        ;;
      *) echo "error: unknown runtime family $family" >&2; exit 1 ;;
    esac
    zip_dir "$stage" "$WORK/$dir.zip"
    BUILT[$dir]="$WORK/$dir.zip"
  fi
  cp "${BUILT[$dir]}" "$OUT/lambda/$key.zip"
  LAMBDA_ZIP[$key]="$OUT/lambda/$key.zip"
  echo "lambda $key ($dir)"
done <<< "$LAMBDAS"

declare -A LAYER_ZIP
if [ "${SKIP_FFMPEG:-}" != "1" ]; then
  layer="$WORK/layer-ffmpeg"
  stage_source "$ROOT/layers/ffmpeg" "$layer"
  rm -rf "$layer/bin"
  # Pinned version + SHA-256, shared with deploy.sh.
  "$ROOT/scripts/fetch-ffmpeg.sh" "$layer/bin"
  zip_dir "$layer" "$OUT/layers/ffmpeg-layer.zip"
  LAYER_ZIP[ffmpeg-layer]="$OUT/layers/ffmpeg-layer.zip"
  echo "layer ffmpeg-layer"
fi

# manifest.json
{
  printf '{\n  "version": "%s",\n  "lambdas": {' "$VERSION"
  sep=""
  for key in $(printf '%s\n' "${!LAMBDA_ZIP[@]}" | LC_ALL=C sort); do
    printf '%s\n    "%s": { "s3_key": "%s/lambda/%s.zip", "sha256_b64": "%s" }' "$sep" "$key" "$VERSION" "$key" "$(sha256_b64 "${LAMBDA_ZIP[$key]}")"
    sep=","
  done
  printf '\n  },\n  "layers": {'
  sep=""
  for key in $(printf '%s\n' "${!LAYER_ZIP[@]}" | LC_ALL=C sort); do
    printf '%s\n    "%s": { "s3_key": "%s/layers/%s.zip", "sha256_b64": "%s" }' "$sep" "$key" "$VERSION" "$key" "$(sha256_b64 "${LAYER_ZIP[$key]}")"
    sep=","
  done
  printf '\n  },\n  "images": {}\n}\n'
} > "$OUT/manifest.json"
node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$OUT/manifest.json"
echo "wrote $OUT/manifest.json (${#LAMBDA_ZIP[@]} lambdas, ${#LAYER_ZIP[@]} layers)"

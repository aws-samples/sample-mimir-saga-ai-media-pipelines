#!/usr/bin/env bash
# One job of the artifacts CodeBuild batch. Rendered into the buildspec by the
# Terraform artifacts module; JOB selects what this job does.
#
#   JOB=zips      scripts/build-artifacts.sh, upload the zips and their manifest
#   JOB=image     build IMAGE_KEY from IMAGE_CONTEXT for this host's CPU, push
#                 <repo>:<version>, write images/<key>.json with its digest
#   JOB=manifest  merge the fragments into <version>/manifest.json
#
# Environment (set by the module): ARTIFACT_BUCKET, ARTIFACT_VERSION,
# SOURCE_REPOSITORY_URL, SOURCE_VERSION, REPOSITORY_URLS (JSON map image key ->
# repository URL), PRE_PUSH_SCAN_COMMAND (optional), IMAGE_KEYS (JSON list).
set -euo pipefail

: "${ARTIFACT_BUCKET:?}" "${JOB:?}"
VERSION="${ARTIFACT_VERSION:-${SOURCE_VERSION:-}}"
if ! [[ "$VERSION" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]]; then
  echo "error: ARTIFACT_VERSION must be one S3 key segment, got: '$VERSION'" >&2
  exit 1
fi
PREFIX="s3://${ARTIFACT_BUCKET}/${VERSION}"

# Source: CodePipeline puts it in CODEBUILD_SRC_DIR; otherwise fetch the
# public repository at SOURCE_VERSION (a tag, branch or commit). No credentials.
SRC="${CODEBUILD_SRC_DIR:-$PWD}"
if [ ! -f "$SRC/scripts/build-artifacts.sh" ]; then
  : "${SOURCE_REPOSITORY_URL:?}" "${SOURCE_VERSION:?}"
  SRC="$(mktemp -d)/src"
  git init -q "$SRC"
  git -C "$SRC" remote add origin "$SOURCE_REPOSITORY_URL"
  git -C "$SRC" fetch -q --depth 1 origin "$SOURCE_VERSION"
  git -C "$SRC" checkout -q FETCH_HEAD
fi
echo "source $(git -C "$SRC" rev-parse HEAD 2>/dev/null || echo '(no git metadata)') version $VERSION"

case "$JOB" in
  zips)
    if aws s3api head-object --bucket "$ARTIFACT_BUCKET" --key "${VERSION}/manifest.json" >/dev/null 2>&1; then
      echo "error: ${PREFIX}/manifest.json exists; version $VERSION is already published" >&2
      exit 1
    fi
    out="$(mktemp -d)"
    "$SRC/scripts/build-artifacts.sh" "$VERSION" "$out"
    aws s3 cp --recursive --only-show-errors "$out/lambda" "${PREFIX}/lambda"
    aws s3 cp --recursive --only-show-errors "$out/layers" "${PREFIX}/layers"
    aws s3 cp --only-show-errors "$out/manifest.json" "${PREFIX}/parts/zips.json"
    ;;

  image)
    : "${IMAGE_KEY:?}" "${IMAGE_CONTEXT:?}"
    repo="$(jq -er --arg k "$IMAGE_KEY" '.[$k]' <<< "$REPOSITORY_URLS")"
    registry="${repo%%/*}"
    ref="${repo}:${VERSION}"
    aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$registry" >/dev/null
    name="${repo#*/}"
    if digest="$(aws ecr describe-images --repository-name "$name" --image-ids "imageTag=${VERSION}" \
        --query 'imageDetails[0].imageDigest' --output text 2>/dev/null)" && [ -n "$digest" ] && [ "$digest" != "None" ]; then
      # Tags are immutable: a rerun keeps the image already published.
      echo "$ref already exists ($digest); not rebuilt"
    else
      docker build --pull -t "$ref" "$SRC/$IMAGE_CONTEXT"
      if [ -n "${PRE_PUSH_SCAN_COMMAND:-}" ]; then
        echo "pre-push scan of $ref"
        IMAGE_REF="$ref" bash -c "$PRE_PUSH_SCAN_COMMAND"
      fi
      docker push "$ref"
      digest="$(aws ecr describe-images --repository-name "$name" --image-ids "imageTag=${VERSION}" \
        --query 'imageDetails[0].imageDigest' --output text)"
    fi
    jq -n --arg u "$repo" --arg t "$VERSION" --arg d "$digest" '{repository_url: $u, tag: $t, digest: $d}' \
      | aws s3 cp --only-show-errors - "${PREFIX}/parts/image-${IMAGE_KEY}.json"
    ;;

  manifest)
    parts="$(mktemp -d)"
    aws s3 cp --recursive --only-show-errors "${PREFIX}/parts" "$parts"
    images='{}'
    for key in $(jq -r '.[]' <<< "$IMAGE_KEYS"); do
      [ -f "$parts/image-${key}.json" ] || { echo "error: no image part for $key" >&2; exit 1; }
      images="$(jq --arg k "$key" --slurpfile v "$parts/image-${key}.json" '. + {($k): $v[0]}' <<< "$images")"
    done
    jq --argjson images "$images" '.images = $images' "$parts/zips.json" > "$parts/manifest.json"
    aws s3 cp --only-show-errors "$parts/manifest.json" "${PREFIX}/manifest.json"
    echo "published ${PREFIX}/manifest.json"
    ;;

  *)
    echo "error: unknown JOB $JOB" >&2
    exit 1
    ;;
esac

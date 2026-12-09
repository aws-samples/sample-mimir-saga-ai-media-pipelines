#!/usr/bin/env bash
# Download the pinned FFmpeg static build, verify its SHA-256 and install
# ffmpeg + ffprobe into <bin-dir>.
#
#   scripts/fetch-ffmpeg.sh <bin-dir>
#
# Used by deploy.sh (CDK: layers/ffmpeg/bin) and scripts/build-artifacts.sh
# (Terraform artifacts: ffmpeg-layer). lambda/graphics-overlay-handler/Dockerfile
# pins the same version and hash (test/ffmpeg-pin.test.js keeps them in sync).
#
# The pinned build is John Van Sickle's static release FFMPEG_VERSION. It is
# fetched from the current-release path first; on a download error (404) or a
# SHA-256 mismatch (upstream has moved on to a newer release) it falls back to
# the versioned old-releases path, where upstream keeps superseded builds as
# old-releases/ffmpeg-<version>-<arch>-static.tar.xz. Every download is checked
# against the same FFMPEG_SHA256, so nothing but the pinned build is installed.
#
# Environment (all optional):
#   FFMPEG_VERSION   pinned version (default below).
#   FFMPEG_ARCH      amd64 (default, the Lambda layer is x86_64) or arm64.
#   FFMPEG_SHA256    expected SHA-256 of the .tar.xz (default: the pin for
#                    FFMPEG_ARCH below). Set it together with FFMPEG_VERSION or
#                    FFMPEG_URL to move the pin.
#   FFMPEG_URL       try this URL first, before the default locations.
#   FFMPEG_TARBALL   use this local .tar.xz instead of downloading (still
#                    checked against FFMPEG_SHA256).
set -euo pipefail

FFMPEG_VERSION="${FFMPEG_VERSION:-7.0.2}"
FFMPEG_ARCH="${FFMPEG_ARCH:-amd64}"
# SHA-256 of the 7.0.2 tarballs (upstream publishes only MD5; these were
# computed from downloads whose MD5 matched the published .md5 files).
FFMPEG_SHA256_AMD64=abda8d77ce8309141f83ab8edf0596834087c52467f6badf376a6a2a4c87cf67
FFMPEG_SHA256_ARM64=f4149bb2b0784e30e99bdda85471c9b5930d3402014e934a5098b41d0f7201b1
case "$FFMPEG_ARCH" in
  amd64) default_sha="$FFMPEG_SHA256_AMD64" ;;
  arm64) default_sha="$FFMPEG_SHA256_ARM64" ;;
  *) echo "error: FFMPEG_ARCH must be amd64 or arm64" >&2; exit 2 ;;
esac
FFMPEG_SHA256="${FFMPEG_SHA256:-$default_sha}"

if [ $# -ne 1 ]; then
  echo "usage: $0 <bin-dir>" >&2
  exit 2
fi
BIN_DIR="$1"
if ! [[ "$FFMPEG_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "error: FFMPEG_SHA256 must be 64 lowercase hex characters" >&2
  exit 2
fi

sha256_hex() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/fetch-ffmpeg.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

tarball="${FFMPEG_TARBALL:-}"
if [ -n "$tarball" ]; then
  actual="$(sha256_hex "$tarball")"
  if [ "$actual" != "$FFMPEG_SHA256" ]; then
    echo "error: FFmpeg tarball SHA-256 $actual does not match FFMPEG_SHA256 $FFMPEG_SHA256" >&2
    exit 1
  fi
else
  urls=()
  [ -n "${FFMPEG_URL:-}" ] && urls+=("$FFMPEG_URL")
  urls+=(
    "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-${FFMPEG_ARCH}-static.tar.xz"
    "https://johnvansickle.com/ffmpeg/old-releases/ffmpeg-${FFMPEG_VERSION}-${FFMPEG_ARCH}-static.tar.xz"
  )
  tarball="$WORK/ffmpeg.tar.xz"
  ok=""
  for url in "${urls[@]}"; do
    rm -f "$tarball"
    if ! curl -fsSL --retry 3 -o "$tarball" "$url" 2>/dev/null; then
      echo "fetch-ffmpeg: not available: $url" >&2
      continue
    fi
    actual="$(sha256_hex "$tarball")"
    if [ "$actual" = "$FFMPEG_SHA256" ]; then
      ok=1
      echo "fetch-ffmpeg: FFmpeg $FFMPEG_VERSION verified from $url" >&2
      break
    fi
    echo "fetch-ffmpeg: SHA-256 mismatch for $url (got $actual)" >&2
  done
  if [ -z "$ok" ]; then
    echo "error: no download matched FFmpeg $FFMPEG_VERSION SHA-256 $FFMPEG_SHA256." >&2
    echo "       Set FFMPEG_URL and FFMPEG_SHA256 (or FFMPEG_TARBALL) to a verified build." >&2
    exit 1
  fi
fi

mkdir -p "$WORK/x" "$BIN_DIR"
tar -xJf "$tarball" -C "$WORK/x"
for bin in ffmpeg ffprobe; do
  found="$(find "$WORK/x" -type f -name "$bin" | head -n 1)"
  [ -n "$found" ] || { echo "error: $bin not in FFmpeg tarball" >&2; exit 1; }
  # Same guard as lib/infrastructure-stack.ts: never publish an empty layer.
  [ "$(wc -c < "$found")" -gt 1000000 ] || { echo "error: $bin is too small" >&2; exit 1; }
  install -m 0755 "$found" "$BIN_DIR/$bin"
done

# FFmpeg Lambda Layer

Static FFmpeg build for use in Lambda functions that need FFmpeg/FFprobe.

## Setup

`deploy.sh` does this for you. To do it by hand, run from the repo root:

```bash
./scripts/fetch-ffmpeg.sh layers/ffmpeg/bin
```

The script downloads the pinned FFmpeg static release (version and SHA-256 at
the top of `scripts/fetch-ffmpeg.sh`), refuses any file whose SHA-256 does not
match, and installs `ffmpeg` and `ffprobe` into `bin/`. To move the pin, set
`FFMPEG_VERSION` and `FFMPEG_SHA256` (or `FFMPEG_URL` + `FFMPEG_SHA256`, or a
local `FFMPEG_TARBALL`), and update the same values in
`lambda/graphics-overlay-handler/Dockerfile`.

## Usage in Lambda

Binaries are available at `/opt/bin/ffmpeg` and `/opt/bin/ffprobe`.

Set `FFMPEG_PATH=/opt/bin/ffmpeg` in Lambda environment variables.

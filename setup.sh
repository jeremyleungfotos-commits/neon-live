#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Install Node.js 22 or newer."; exit 1; }
node -e 'if (+process.versions.node.split(".")[0] < 22) { console.error("Install Node.js 22 or newer."); process.exit(1); }'
for tool in "${NEON_FFMPEG:-ffmpeg}" "${NEON_FFPROBE:-ffprobe}"; do
  command -v "$tool" >/dev/null || { echo "Install FFmpeg and FFprobe and add them to PATH."; exit 1; }
done
npm ci --omit=dev
mkdir -p "${NEON_DATA:-data}"

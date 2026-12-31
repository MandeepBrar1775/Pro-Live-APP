#!/bin/sh
set -eu
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo 'Install Node.js 22 or newer first.'; exit 1; }
node -e 'if (+process.versions.node.split(".")[0] < 22) { console.error("Node.js 22 or newer is required."); process.exit(1); }'
command -v ffmpeg >/dev/null 2>&1 || { echo 'Install FFmpeg first.'; exit 1; }
export PRO_LIVE_LOW_POWER=1
echo 'Open http://localhost:3000 in Chrome on this phone.'
echo 'Keep Termux and Chrome running. Press Ctrl+C here to stop the server.'
exec node server.js

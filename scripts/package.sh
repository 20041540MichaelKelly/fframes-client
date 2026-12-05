#!/usr/bin/env bash
# Build the downloadable release zip: dist/fframes-client-<version>.zip
#   app/            static web app (includes the WASM rasterizer if web/src/wasm exists)
#   start.*         one-click launchers for Windows / macOS / Linux
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${1:-$(node -p "require('./package.json').version")}"
NAME="fframes-client-${VERSION}"
STAGE="dist/${NAME}"
rm -rf "$STAGE" "dist/${NAME}.zip"
mkdir -p "$STAGE"
cp -R web "$STAGE/app"
rm -f "$STAGE/app/src/wasm/.gitignore" "$STAGE/app/src/wasm/package.json" "$STAGE/app/src/wasm/README.md" 2>/dev/null || true
cp packaging/start.sh packaging/start.command packaging/start.bat packaging/serve.mjs packaging/README.txt LICENSE "$STAGE/"
chmod +x "$STAGE/start.sh" "$STAGE/start.command"
(cd dist && zip -qr "${NAME}.zip" "${NAME}")
echo "✔ dist/${NAME}.zip ($(du -h "dist/${NAME}.zip" | cut -f1))"

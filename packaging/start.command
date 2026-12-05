#!/usr/bin/env sh
# Start fframes-client locally (Linux / macOS). Needs Python 3 or Node.js.
cd "$(dirname "$0")/app" || exit 1
PORT="${PORT:-8080}"
URL="http://localhost:$PORT/"
echo "fframes-client → $URL   (Ctrl+C to stop)"
( sleep 1; (command -v xdg-open >/dev/null && xdg-open "$URL") || (command -v open >/dev/null && open "$URL") ) >/dev/null 2>&1 &
if command -v python3 >/dev/null 2>&1; then exec python3 -m http.server "$PORT" --bind 127.0.0.1
elif command -v node >/dev/null 2>&1; then exec node ../serve.mjs "$PORT"
else echo "Please install Python 3 or Node.js, or use the hosted app."; exit 1; fi

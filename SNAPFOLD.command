#!/bin/bash
# Snapfold launcher — double-click to start the poker lab.
cd "$(dirname "$0")"

# already running? just open it
if curl -s --max-time 1 http://localhost:4321/api/data > /dev/null 2>&1; then
  echo "Snapfold is already running — opening browser."
  open http://localhost:4321
  exit 0
fi

# first run: install dependencies
if [ ! -d node_modules ]; then
  echo "First launch — installing dependencies (one-time)…"
  npm install
fi

echo "Building Snapfold…"
npm run build

# open the browser once the server is up
( sleep 1.5; open http://localhost:4321 ) &

echo ""
echo "  Snapfold is running at http://localhost:4321"
echo "  Keep this window open while you use it — close it (or press Ctrl+C) to stop."
echo ""
exec node server/index.mjs

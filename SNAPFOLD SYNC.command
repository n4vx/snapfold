#!/bin/bash
# Snapfold Sync — double-click after a session to put your hands online.
#
# Sends the raw Winamax files and nothing else; the server grades them. The Mac
# used to grade here first — minutes of solid CPU per tournament, most of an hour
# with the fans going on a full regrade, and it overheated once. Grading now
# happens in /api/grade with the same routine (scripts/grade-online.mjs only
# sends requests), so this takes seconds of the Mac and a few minutes of waiting.
#
# Why this exists at all: Chrome will not let a web page open a folder under
# ~/Library, which is where Winamax keeps its hands, so the browser cannot fetch
# them itself. A script of your own has no such restriction.
cd "$(dirname "$0")"

ACCOUNTS="$HOME/Library/Application Support/winamax/documents/accounts"

echo ""
SITE="${SNAPFOLD_URL:-$(sed -n 's/^SNAPFOLD_URL=//p' .env .env.local 2>/dev/null | tail -1 | tr -d "\"'" || true)}"
if [ -z "$SITE" ]; then
  echo "  ✗ SNAPFOLD_URL is not set. Put the address of your site in .env.local."
  echo ""
  echo "  Press any key to close."
  read -n 1 -s
  exit 1
fi
export SNAPFOLD_URL="$SITE"

echo "  Snapfold — sending your hands to $SITE"
echo ""

if [ ! -d "$ACCOUNTS" ]; then
  echo "  ✗ Can't find your Winamax folder at:"
  echo "    $ACCOUNTS"
  echo ""
  echo "  Press any key to close."
  read -n 1 -s
  exit 1
fi

echo "  Uploading your hands…"
if ! node scripts/upload-hands.mjs; then
  echo ""
  echo "  ✗ Upload failed. If it mentions DATABASE_URL, run:"
  echo "      vercel env pull .env.local --environment=production"
  echo ""
  echo "  Press any key to close."
  read -n 1 -s
  exit 1
fi

echo ""
echo "  Grading on the server (your Mac just waits)…"
# No --model: grade-online.mjs grades and publishes its default, v2. Going
# back to v1 is documented in its header and in scripts/CLAUDE.md.
if node scripts/grade-online.mjs --publish; then
  echo ""
  echo "  ✓ Done — your hands are live and graded at $SITE"
else
  echo ""
  echo "  ✗ Your hands are online, but grading did not finish."
  echo "    The site still shows the previous grades. Double-click again to finish."
fi

echo ""
echo "  Press any key to close."
read -n 1 -s

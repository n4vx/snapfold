#!/bin/bash
# The engine behind "Snapfold Sync.app" (built by scripts/build-mac-app.sh).
#
#   sync.sh --start    start a sync in the background, unless one is running
#   sync.sh --status   where it stands, as six lines the menu bar app reads:
#                      percent, headline, detail line, state
#                      (running | ok | failed | never), the log's path, and
#                      when the last sync ended
#
# The sync is the same two steps as SNAPFOLD SYNC.command (keep them in step),
# run with SNAPFOLD_PROGRESS=1 so both print `@@progress key=value …` lines.
# It runs on its own, apart from the app: quitting the app does not stop it,
# and a notification says when it ends.

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="$HOME/Library/Caches/snapfold-sync"
LOCK="$DIR/lock"
RUN="$DIR/run.log"
LOG="$HOME/Library/Logs/Snapfold Sync.log"
mkdir -p "$DIR"

running() { [ -f "$LOCK/pid" ] && kill -0 "$(cat "$LOCK/pid")" 2>/dev/null; }

notify() {
  osascript -e 'on run argv' -e 'display notification (item 1 of argv) with title "Snapfold"' -e 'end run' "$1" >/dev/null 2>&1
}

status() {
  if [ ! -s "$RUN" ] && ! running; then
    printf '0\nNot synced from this app yet\n\nnever\n%s\n\n' "$LOG"
    return
  fi
  local state=running when
  running || state=stopped
  when="$(date -r "$RUN" '+%a %H:%M' 2>/dev/null)"
  awk -v state="$state" -v logpath="$LOG" -v when="$when" '
    /^@@progress / {
      delete v
      for (i = 2; i <= NF; i++) { eq = index($i, "="); v[substr($i, 1, eq - 1)] = substr($i, eq + 1) }
      s = v["step"]
      if (s == "read")      { read = 1; hands = v["hands"] }
      if (s == "new")       { nw = 1; upF = v["files"] + 0; upH = v["hands"] + 0 }
      if (s == "uploaded")  { up = 1; upF = v["files"] + 0; upH = v["hands"] + 0 }
      if (s == "grading")   { gr = 1; gT = v["total"] + 0; gH = v["hands"] + 0 }
      if (s == "graded")    { gD = v["done"] + 0; gHands = v["hands"] + 0 }
      if (s == "published") { pub = 1 }
      if (s == "finished")  { fin = 1; ok = v["ok"] + 0; at = v["at"] }
    }
    END {
      plural = upF == 1 ? "" : "s"
      news = !up ? "" : (upF == 0 ? "Nothing new to upload" : upH " hands uploaded, from " upF " new or updated file" plural)
      if (fin && ok) {
        print 100
        print (upF > 0 ? "Done. Your hands are live and graded." : "Done. Nothing new: the site is up to date.")
        print news; print "ok"
      } else if (fin || state == "stopped") {
        print (gr ? 10 + int(85 * gD / (gT ? gT : 1)) : 5)
        if (!fin) print "The sync stopped before it finished."
        else if (at == "settings") print "Your site address is missing: set SNAPFOLD_URL in .env.local."
        else if (at == "upload") print "The upload did not go through."
        else print "Hands are online, but grading did not finish. Sync again to finish."
        print "Details are in Snapfold Sync.log"; print "failed"
      } else if (pub) {
        print 98; print "Putting them on the site…"; print news; print "running"
      } else if (gr) {
        if (gT == 0) { print 95; print "Nothing needed grading. Updating the site…"; print news }
        else {
          print 10 + int(85 * gD / gT)
          print "Grading on the server: " gD " of " gT " part" (gT == 1 ? "" : "s") " done"
          print gHands " of about " gH " hands graded  ·  " news
        }
        print "running"
      } else if (up) {
        print 10; print "Asking the server what needs grading…"; print news; print "running"
      } else if (nw) {
        print 7
        print (upF == 0 ? "Nothing new. Checking the site is up to date…" : "Uploading " upH " new hands…")
        print (upF == 0 ? hands " hands on this Mac, all already online" : "From " upF " new or updated file" plural "  ·  " hands " hands on this Mac in all")
        print "running"
      } else if (read) {
        print 5; print "Uploading the new hands…"; print hands " hands on this Mac"; print "running"
      } else {
        print 1; print "Reading your hands…"; print ""; print "running"
      }
      print logpath
      print when
    }' "$RUN" 2>/dev/null
}

case "$1" in
  --start)
    running && exit 0
    rm -rf "$LOCK"
    : >"$RUN"
    nohup /bin/bash "$0" --run >/dev/null 2>&1 &
    # Wait until the run holds the lock, so a --status right after this one
    # does not read "stopped".
    for _ in 1 2 3 4 5 6 7 8 9 10; do running && break; sleep 0.2; done
    exit 0
    ;;
  --status)
    status
    exit 0
    ;;
  --run) ;;
  *) echo "usage: sync.sh --start | --status"; exit 1 ;;
esac

# --run: the sync itself.
mkdir "$LOCK" 2>/dev/null || exit 0
echo $$ >"$LOCK/pid"
trap 'rm -rf "$LOCK"' EXIT

# Node comes from nvm, which only an interactive login shell sets up.
step() { /bin/zsh -ilc "cd \"$REPO\" && SNAPFOLD_PROGRESS=1 $1" </dev/null >>"$RUN" 2>&1; }

if ! grep -qsE '^SNAPFOLD_URL=.+' "$REPO/.env.local" "$REPO/.env"; then
  echo "SNAPFOLD_URL is not set. Put the address of your site in .env.local." >>"$RUN"
  echo "@@progress step=finished ok=0 at=settings" >>"$RUN"
elif step "node scripts/upload-hands.mjs"; then
  if step "node scripts/grade-online.mjs --publish"; then
    echo "@@progress step=finished ok=1" >>"$RUN"
  else
    echo "@@progress step=finished ok=0 at=grade" >>"$RUN"
  fi
else
  echo "@@progress step=finished ok=0 at=upload" >>"$RUN"
fi

{ echo ""; echo "=== $(date '+%Y-%m-%d %H:%M:%S') ==="; grep -v '^@@progress' "$RUN"; } >>"$LOG"

s="$(status)"
notify "$(echo "$s" | sed -n 2p) $(echo "$s" | sed -n 3p)"

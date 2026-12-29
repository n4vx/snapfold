#!/bin/bash
# The owner's OLD sync app, Winamax only. The app for everyone is in mac/ and is the one to use.
#
# Builds "Snapfold Sync Legacy.app" into /Applications: a spade in the Mac's menu bar.
# No Claude, no Terminal window, no Dock icon.
#
# Opening it does nothing but put the spade up. "Sync now" in its menu starts
# scripts/mac-app/sync.sh; while that runs the spade turns into a percentage
# and the menu says which step it is on and how many hands are new. A
# notification says when it's done. Quitting the app does not stop a sync.
#
#   bash scripts/build-mac-app.sh
#
# AppleScript (with AppKit) rather than Swift: no compiler needed (his command
# line tools' Swift did not match their SDK, November 2026). Rebuild after
# moving the snapfold folder, because the app stores where it is.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
SYNC="$REPO/scripts/mac-app/sync.sh"
SITE="${SNAPFOLD_URL:-$(sed -n 's/^SNAPFOLD_URL=//p' "$REPO/.env" "$REPO/.env.local" 2>/dev/null | tail -1 | tr -d "\"'" || true)}"
if [ -z "$SITE" ]; then
  echo "SNAPFOLD_URL is not set. Put the address of your site in .env.local." >&2
  exit 1
fi
APP="/Applications/Snapfold Sync Legacy.app"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cat >"$WORK/main.applescript" <<EOF
use AppleScript version "2.4"
use framework "Foundation"
use framework "AppKit"
use scripting additions

property syncScript : "$SYNC"
property statusItem : missing value
property line1 : missing value
property line2 : missing value
property syncItem : missing value
property logPath : ""

-- Opening the app only puts the spade in the menu bar. Nothing syncs until
-- "Sync now" is clicked.
on run
	my performSelectorOnMainThread:"buildMenu:" withObject:(missing value) waitUntilDone:true
	my refresh()
end run

on buildMenu:x
	set statusItem to current application's NSStatusBar's systemStatusBar()'s statusItemWithLength:(current application's NSVariableStatusItemLength)
	set m to current application's NSMenu's alloc()'s initWithTitle:"Snapfold"
	m's setAutoenablesItems:false
	set line1 to my addItem(m, "Snapfold Sync Legacy", missing value)
	set line2 to my addItem(m, "", missing value)
	m's addItem:(current application's NSMenuItem's separatorItem())
	set syncItem to my addItem(m, "Sync now", "syncNow:")
	my addItem(m, "Open Snapfold", "openSite:")
	my addItem(m, "Show details", "showLog:")
	m's addItem:(current application's NSMenuItem's separatorItem())
	my addItem(m, "Quit Snapfold Sync Legacy", "quitApp:")
	statusItem's setMenu:m
	my setIcon("suit.spade.fill", "")
end buildMenu:

on addItem(m, t, act)
	if act is missing value then
		set i to current application's NSMenuItem's alloc()'s initWithTitle:t action:(missing value) keyEquivalent:""
		i's setEnabled:false
	else
		set i to current application's NSMenuItem's alloc()'s initWithTitle:t action:act keyEquivalent:""
		i's setTarget:me
	end if
	m's addItem:i
	return i
end addItem

on setIcon(symbolName, t)
	set img to current application's NSImage's imageWithSystemSymbolName:symbolName accessibilityDescription:"Snapfold Sync"
	img's setTemplate:true
	set b to statusItem's button()
	b's setImage:img
	b's setImagePosition:(current application's NSImageLeft)
	b's setTitle:t
end setIcon

-- Reads where the sync stands and redraws the menu bar item and its menu.
on refresh()
	set s to paragraphs of (do shell script "/bin/bash " & quoted form of syncScript & " --status")
	if (count of s) < 4 then return
	set syncState to item 4 of s
	if (count of s) ≥ 5 then set logPath to item 5 of s
	set lastWhen to ""
	if (count of s) ≥ 6 then set lastWhen to item 6 of s
	if syncState is "running" then
		my setIcon("arrow.triangle.2.circlepath", " " & (item 1 of s) & "%")
		line1's setTitle:(item 2 of s)
		line2's setTitle:(item 3 of s)
		line2's setHidden:((item 3 of s) is "")
		syncItem's setTitle:"Syncing…"
		syncItem's setEnabled:false
	else
		if syncState is "failed" then
			my setIcon("exclamationmark.triangle", "")
		else
			my setIcon("suit.spade.fill", "")
		end if
		if syncState is "never" then
			line1's setTitle:(item 2 of s)
		else
			line1's setTitle:("Last sync " & lastWhen & ": " & (item 2 of s))
		end if
		line2's setTitle:(item 3 of s)
		line2's setHidden:((item 3 of s) is "")
		syncItem's setTitle:"Sync now"
		syncItem's setEnabled:true
	end if
end refresh

on idle
	try
		my refresh()
	end try
	return 2
end idle

on syncNow:sender
	do shell script "/bin/bash " & quoted form of syncScript & " --start"
	my refresh()
end syncNow:

on openSite:sender
	open location "$SITE"
end openSite:

on showLog:sender
	if logPath is "" then return
	do shell script "touch " & quoted form of logPath & "; open -a Console " & quoted form of logPath
end showLog:

on quitApp:sender
	quit
end quitApp:
EOF
rm -rf "$APP"
# -s: stays open (it lives in the menu bar). LSUIElement: no Dock icon.
osacompile -s -o "$APP" "$WORK/main.applescript"
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist"

# Icon: two cards on Snapfold's felt green, the front one gold with an up arrow.
cat >"$WORK/icon.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <rect x="80" y="80" width="864" height="864" rx="190" fill="#1c4434"/>
  <g transform="translate(512 520)">
    <rect x="-170" y="-240" width="340" height="480" rx="44" fill="#e9e6da" transform="rotate(-16)"/>
    <g transform="rotate(12)">
      <rect x="-170" y="-240" width="340" height="480" rx="44" fill="#d3aa60"/>
      <path d="M0 120 V-110 M-85 -25 L0 -110 L85 -25" stroke="#1c4434" stroke-width="46" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    </g>
  </g>
</svg>
EOF
qlmanage -t -s 1024 -o "$WORK" "$WORK/icon.svg" >/dev/null 2>&1 || true
PNG="$WORK/icon.svg.png"
if [ -f "$PNG" ]; then
  SET="$WORK/icon.iconset"; mkdir "$SET"
  for s in 16 32 128 256 512; do
    sips -z $s $s "$PNG" --out "$SET/icon_${s}x${s}.png" >/dev/null
    sips -z $((s*2)) $((s*2)) "$PNG" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$SET" -o "$APP/Contents/Resources/applet.icns"
  # osacompile also ships its stock icon in Assets.car, which wins over the
  # .icns while CFBundleIconName points at it.
  rm -f "$APP/Contents/Resources/Assets.car"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleIconName" "$APP/Contents/Info.plist" 2>/dev/null || true
else
  echo "(couldn't draw the icon — the app works, it just has the default one)"
fi

# Changing the icon broke osacompile's signature; sign it again (locally, no
# developer account) so macOS opens it without complaint.
codesign --force --deep -s - "$APP"
touch "$APP"
echo "Built: $APP"

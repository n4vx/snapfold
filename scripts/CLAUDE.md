# scripts

Things run by hand, or by a double-clicked `.command` file.

| script | what it is for |
|---|---|
| `../server/analyze.mjs` | precompute every report to `.analysis/`, so no browser has to. Covers every account folder, or one with `--dir` |
| `upload-hands.mjs` | push the raw exports and the parsed history to Postgres. Not the grades (the server makes those) and not the coach's memory (online only) |
| `build-functions.mjs` | bundle `online/functions/**` → `api/**`, with the grading key baked in. Runs inside `npm run build` |
| `grade-online.mjs` | have the server grade every stale file (`/api/grade`), four grading at a time, files over 30 hands in parts; each request is answered at once and followed through `plan`; `--publish` to make it live |
| `build-mac-app.sh` | LEGACY, Winamax only (the real app is `mac/`). Builds `/Applications/Snapfold Sync Legacy.app`: a spade in the menu bar; "Sync now" syncs, the spade shows a percentage and the menu the step and new-hand count. AppleScript with AppKit, no compiler. Rebuild if the repo moves |
| `mac-app/sync.sh` | what that app runs: the same two steps as `SNAPFOLD SYNC.command` (keep them in step), with `SNAPFOLD_PROGRESS=1` so both scripts print `@@progress key=value` lines; `--status` turns them into the window's text. Log: `~/Library/Logs/Snapfold Sync.log` |
| `compare-grades.mjs` | read-only: the server's stored grades against `.analysis/`, hand by hand |
| `compare-models.mjs` | read-only: v1 against v2 (the line-reading range model) on the last `--recent` hands, both graded on the server first with `grade-online.mjs --recent N --model v1` and the same with `--model v2` |
| `eval-opener.mjs` | does the coach say the same thing twice about one tournament? |
| `coach-brief.mjs` | the player's current numbers in a terminal |
| `coach-chat.mjs` | talk to the coach without a browser — the loop, the tools and the notebook, testable before any UI |
| `coach-migrate.mjs`, `coach-reindex.mjs` | notebook maintenance |
| `build-lessons-page.mjs` | the standalone reading page |
| `demo.mjs` | the app on invented hands, with a fake API. Takes the front page's screenshots |

The Mac does not need `analyze.mjs`: `SNAPFOLD SYNC.command` uploads and has the
server grade. It is for the local version, and for comparisons.

## Where they send things

Nothing here has a default site. `SNAPFOLD_URL` (or `--base`) says which one, and a
script without it stops: hands sent to somebody else's site cannot be unsent.

## Which range model is live, and going back

`grade-online.mjs` grades and publishes **v2** unless told otherwise: a postflop
bettor read from the whole line (`src/lib/rangeLine.ts`). v1, the bettor read from
the board alone, is still graded and stored apart, so going back is one command:

```sh
node scripts/grade-online.mjs --model v1 --publish
```

That lasts until the next sync, which publishes v2 again. To stay on v1, change the
default `MODEL` in `grade-online.mjs`. The `meta.model` of the `analysis.json.gz`
payload says which model was published last.

## The two that write to production

`upload-hands.mjs` refuses to run without `DATABASE_URL`, because the database is
what the site reads. Get the environment with:

```sh
vercel env pull .env.local --environment=production
```

`eval-opener.mjs` runs turns against the **real** deployment and the real thread,
deleting the thread either side of each run. It sends `readOnly`, because an eval
that lets the coach write is measuring a system it is changing — the second run
used to read a note the first run wrote. It refuses a tournament that already has
a conversation unless you pass `--force`.

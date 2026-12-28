# test

`node --test`, no framework, no config. About ten seconds.

```sh
npm test
npm test -- test/handId.test.mjs        # one file
```

## How they reach the engine

`src/lib` is TypeScript and `node:test` is not, so `helpers/engine.mjs` bundles it
once with esbuild — the same trick `server/analyze.mjs` and `server/coach/data.mjs`
use, which keeps `npm test` free of any new dependency on a laptop.

**`ENTRY` in that file is a third copy of the engine export list**, alongside
`ENGINE_ENTRY` in `server/coach/data.mjs` and `online/lib/engine.ts`. Adding a test
for something new usually means adding it there first. Additions are cheap; the
bundle is cached and keyed on the contents of `src/lib`.

It builds to a private path and renames into place, because `node --test` runs each
file in its own process in parallel: after any edit to `src/lib` every one of them
finds the cache missing and esbuilds to the same path at once, and some import it
half-written. That surfaced once as two unrelated tests failing on a run where only
a regex had changed — the worst kind of red, because it points at innocent code.

## What is worth testing here

The suite is not about coverage. Almost every file exists because something was
wrong in a way that did not throw, and the header says which:

- `handId.test.mjs` — identity surviving re-imports and a renamed file.
- `accounts.test.mjs` — two account folders are one player.
- `tournamentEntry.test.mjs` — a bust and a re-entry are two runs, and a knockout
  bounty is not one.
- `facingAllInPostflop.test.mjs` — you cannot raise someone who is out of chips.
- `measurements.test.mjs` — what the coach may not write into its notebook.
- `session.test.mjs` — a night is not a date.
- `gameFormat.test.mjs` — which games this app claims to model.
- `game.test.mjs` — a game (what he sat down to play) and a format (a chart pool)
  are independent axes. Deriving one from the other called a 795-player MTT dealt
  on 3-max tables an expresso.
- `showdownStat.test.mjs` — WTSD's numerator and denominator have to count the
  same thing. They did not, and it could exceed 100% on any pool with enough
  preflop all-ins in it — which is to say, on expressos.
- `trends.test.mjs` — the rolling charts, and mostly their refusals: no line
  under 150 hands, null rather than a number when a window's denominator is too
  thin, and a slice too small to be a percentage dropped instead of drawn.
- `onlineEngine.test.mjs` — the hosted engine list matches the local one.
- `gradeOnline.test.mjs` — the server grades a file into byte-identical reports
  to the Mac's worker threads, carries the Mac's grading key, and its engine list
  matches the Mac's. What makes it safe to stop grading on the laptop. Also: a
  file graded in parts merges to the file graded whole, and a half-finished
  split never displaces the grades a file already had.
- `gradeAsync.test.mjs` — a grade answers 202 and grades afterwards, and how it
  ended always reaches `plan`: a failure reads as failed with its reason, and a
  function the platform stopped reads as failed rather than running forever.
- `rangeLine.test.mjs` — the second range model (v2). A river shove which v1 read as a range that widened every street and graded a 42% call; v2
  reads it from the line. And raises: v2 read them as big bets and was worse
  than v1 there against showdowns, so a check-raise must be mostly strong hands.
  Also pins that v2 never moves a v1 grade or the v1 grading key, and that both
  models stay publishable — v1 is the rollback.
- `raiseOverShove.test.mjs` — a raise is read on a raising range, and a shove in
  front of it is not two random cards. A K8 fold on 8-5-J was graded a mistake.
- `pastMidnight.test.mjs` — a tournament that runs past 00:00 is two files and
  one tournament. The night report counted one twice, once at 0€.
- `gradingVersion.test.mjs` — a rule change is a new grading version, not a
  regrade: stored grades count while their hands are unchanged, whatever code
  made them. Every edit used to queue the whole history for regrading.
- `bbOption.test.mjs` — 5c3s checked in the big blind behind a limp, graded
  debatable because the spot fell through the chart. Grading 1.1.
- `coachVerdict.test.mjs` — a verdict the coach changed counts everywhere, keeps
  the app's grade beside it, and cannot overrule a solve.
- `blindRaise.test.mjs` — a preflop raise from the blinds was charged the blind twice,
  so the result shown was one blind below what the replayer did to the stack.
- `firstToAct.test.mjs` — first to act before the flop, the pot was 0 and nothing was
  to call: the blinds were not in yet. And heads-up the small blind has the button, so
  "complete or fold" does not judge it. Grading 1.2.
- `emailLogin.test.mjs` — the emailed-code login: a code works only in the
  browser that asked for it, a stranger's guesses never burn his, and the lock
  reads the path the router serves. `/%61pi/data` once walked past it.
- `functionGuard.test.mjs` — every built function checks credentials itself, so
  a gap in the middleware is no longer a gap in the app.
- `accountIsolation.test.mjs` — a friend's account reads and writes only its
  own data id, through the real built bundles: data, analysis, grading, upload
  and every coach route, on a store stub that logs whose rows each call named.
  Also: his pre-accounts cookie still works, a new account is empty rather than
  a 404, and a friend's history past the size cap is a 413 with nothing written.
  And the size cap: over it the newest files that fit are kept and the rest named,
  a full account loses nothing, and left-out files are not asked for again.
  And grading by itself: newest first, the newest 1,000 hands only, carrying on in
  a fresh run when time is up — which only the server can ask for, and not forever.
- `historyFiles.test.mjs` — which files stay when an account is full. A clean cut
  by date, a tournament never without its summary, the same answer every time.
- `importerAccount.test.mjs` — one file, one name, however it was handed over:
  accounts folder, bare `history`, zip or loose file.
- `zip.test.mjs` — the zip reader does not believe the zip: names that climb out,
  sizes that lie, and a small file that unpacks to a huge one.
- `readPage.test.mjs` — the coach's link reader is not a way into a private
  network: disguised addresses, names and redirects that lead inside, endless pages.
- `coachPrompt.test.mjs` — the coach's prompt repeats byte for byte from one
  message to the next, which is what providers discount.
- `aiKey.test.mjs` — an account's own AI key. A friend's coach turn must never
  run on his env key (it would not throw; he would just pay), the key is sealed
  at rest and bound to its account, never in a response or the log even when the
  provider echoes it back, and set-key is capped per hour. Providers are faked
  at `fetch`, so the key asserted is the one that reached the network.

So: when you fix something that failed quietly, the test that comes with it should
say what the wrong behaviour *was*. A test named after the bug is worth three named
after the function.

Fixtures are hand-written Winamax text where the format matters, and plain objects
where it does not. Nothing here reads anyone's real history: a test that depends on the
contents of a folder passes on one machine, and hand histories name real people.
Invent the names and the hand numbers.

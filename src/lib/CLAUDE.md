# src/lib — the engine

Everything that decides what a hand *was*. Parsing output in, verdicts out. This
is the part of the app worth having, and it is shared by every surface: the
browser, the local server, the serverless functions and the coach all import from
here. None of them fork it.

**Pure.** No DOM, no `fetch`, no `node:*`. It is bundled by esbuild into three
different runtimes and anything environment-specific breaks one of them. The two
exceptions announce themselves: `equity.ts` constructs a Worker (its Node twin is
`equityNode.ts`), and `units.ts` exports a React hook — which is why the bundlers
stub React.

## The pipeline

```
server/parser.mjs        Winamax text → Hand[]          (the only file that knows the format)
  ↓
replay.ts                Hand → Snapshot[]              positions, stacks, who is live, per action
  ↓
report.ts                the whole-hand analysis        one DecisionPoint per hero action
  ├── gto.ts             charts + heuristic advice
  ├── nashSpot.ts        is this a solvable shove/fold? → pushfold.ts, a real equilibrium
  ├── foldEquity.ts      what betting is worth when they can still fold
  ├── equity.ts          Monte Carlo, seeded          → preflopEquity.ts for exact heads-up
  ├── postflopRange.ts   what a player who bet, called or raised holds
  │   └── rangeLine.ts   v2 of that, read from his whole line — what the site shows
  │                      (server-graded; v1 kept for rollback);
  │                      outside the v1 grading key on purpose (keyFor, analyze.mjs)
  └── opponentStats.ts   how much of a read to apply  ← villains.ts
  ↓
solution.ts              one shape for "what should have happened", whoever computed it
  ↓
analysisCache.ts         how it is stored, and when it must be thrown away
```

Above that: `stats.ts` (per-hand hero stats) → `sessionStats.ts` (a night, or one
tournament) → `session.ts` / `tournamentEntry.ts` (what a night and a buy-in are).

## The rules

**A rule change bumps `GRADING_VERSION`** (`gradingVersion.ts`), with a line in
`GRADING_CHANGES` — and regrades nothing. Old grades stay, labelled with the
version that made them, until someone presses Regrade on that tournament. Only bump
`ANALYSIS_VERSION` (`analysisCache.ts`) when stored grades can no longer be read
correctly; it forces a regrade of every hand anyone has stored.

**A verdict carries its source and they are not equal.** `solved`/`nash` is a real
equilibrium with real EV. `ev-estimate` is arithmetic over *assumed* fold
frequencies. `heuristic` is a chart opinion with no EV behind it. `unsolved` means
the app had nothing. Everything downstream — the panel, the coach, the session
review — presents these differently on purpose. Never let a heuristic acquire an
EV number, and never upgrade a chart to a solve because its wording says "Nash".

**A game and a format are two INDEPENDENT things.** `gameFormat.ts` holds both. A
**format** is a chart pool — the hands that share correct answers — and seat count
decides it, because seat count is what moves ranges. A **game** is what he sat down
to play (cash, tournaments, expressos) and the *name* decides it, because a table
size is not a game. Neither derives from the other: "TRIDENT SPACE KO" is a
795-player knockout MTT dealt 3-handed, so it is game `mtt` and format `short`,
and it was filed as an expresso for as long as seats were allowed to answer.
The app rotates on the game (`game` in `nav.ts`, the picker in the top bar); the
graded panels split by format, and `poolsIn()` reads which pools exist from the
hands rather than declaring them per game. `chartPosition()` in `gto.ts` reads a
seat through the table size — an 8-max UTG is not a 6-max UTG.

The structural truth for expressos is in the summary (`Mode : sng`, `Registered
players : 3` vs `Mode : tt` and 795) and is better evidence than the name — but a
running tournament has no summary, which is why the name is what `gameOf` uses.

**Nothing is excluded any more, and that took two different arguments.** Cash
joined once it was measured: a chart with no stack depth in it is a 100bb chart,
and 100bb without ICM is a cash game. Expressos joined by a better route — no
chart describes 3-max and none was written, because `nashSpot.ts` had been
solving those spots *exactly* all along, ungated by format. `pushfoldStats.ts`
reads that record back out of stored analyses; it computes no solves. If you add
a format, give it a bench or a solver, or `excludedNote()` will say on screen
that it is ungraded — which is the point of it.

**A stat's denominator has to mean what its numerator means.** WTSD divided
showdowns by hands hero played postflop, while counting preflop all-ins in the
numerator — so it could exceed 100%. Invisible in 6-max, catastrophic in
expressos, where jamming is the game. Adding a format re-tests every stat against
a distribution nobody had tried; `test/showdownStat.test.mjs` pins this one.

**Hero can have several names**, one per account. `hero.ts` — every "was this my hand" test takes the
whole alias list, or half a career silently stops counting.

## Identity

A hand is `wx:<the room's own hand number>` (`server/parser.mjs`; `gg:` and `cp:` for the other sites). Stable across
re-imports, renamed files and re-parses, which `<file>#<index>` was not.

The digits inside it are **the room's counter, not this app's hand number** —
which is `index + 1`. They usually agree and nothing guarantees they will. Never
scrape a label out of an id: build a `HandCard` (`handCard.ts`), which computes
number, cards and result from the hand itself.

A *tournament* is an entry id, not a file — see `tournamentEntry.ts`. One file can
hold several buy-ins.

## Preflop, solved rather than looked up

`pushfold.ts` is the only part of preflop this app genuinely solves. `nashSpot.ts`
feeds it a real hand; `rangeSpot.ts` feeds it a spot described in words — table
size, seat, stack, ante — for the Ranges page and the coach's `range` tool.

Both get the same thing back: a per-hand strategy with a **chip EV in big
blinds**, which is why the page can show an EV on every square and a chart
cannot. It works for 3 to 10 handed because "who is behind you" is just a list.

Two things about it that are easy to get wrong:

- **A `range_` scope IS its parameters**, not an identity. It is the one scope in
  the app built to be parsed back (`parseRangeScope`), because the coach
  re-solves from it rather than being handed numbers that would go stale.
- **The ante style changes the game, not the decoration.** "12.5% ante" is every
  player anteing; a big-blind ante is one player's money in front of one player.
  Solved as the wrong one, the same hand came out +0.06bb instead of +0.37bb.

## The quiet ones

- `spaceTokens.ts` — Winamax Space KO: which multiplier each knockout drew, read back
  from how much hero's own bounty grew. The history never states it; what does not
  add up is counted as unread. The buy-in split tells a Space KO from an ordinary
  knockout, the name does not.
- `measurements.ts` — what counts as a figure the coach may not write down.
- `verdictOverride.ts` — verdicts the coach changed with his agreement, applied
  on read (never stored in the analysis, which is recomputed). Counts follow the
  changed verdict; the app's grade rides along as `coachVerdict`. A `solved` or
  `nash` verdict cannot be changed.
- `adviceText.ts` — advice is cached with `{amt:N}` tokens and resolved at render,
  so one stored sentence can print in bb or chips.
- `ranges.ts` — the notation parser everything chart-shaped goes through.
- `analysisCache.ts` — has a compile-time guard that fails the build if a
  non-serialisable field ever enters a cached report.

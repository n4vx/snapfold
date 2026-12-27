# server/coach — the coach

An agent with the app's engine as its tools and a notebook it keeps itself. The
same coach answers in the hand panel, the session review and the terminal; only
what it is looking at changes.

```
persona.mjs   who it is. One definition, in git, no override.
agent.mjs     one turn: the system prompt, the tool loop, what gets appended.
tools.mjs     what it can do — looking things up, and remembering.
data.mjs      the seam to the app: the engine, the hands, the reports.
memory.mjs    the notebook on disk: journal, front page, focus, threads.
search.mjs    FTS over the notebook, so `recall` works.
routes.mjs    the local Express endpoints. The hosted twins are online/functions/coach/.
```

## The one rule

**The app does the maths. The coach does the thinking.**

Every figure it quotes was computed by `src/lib` at the moment it was quoted.
Nothing here does arithmetic — the tools reach into the engine (`data.mjs`) so a
number the coach says is the number on the screen beside it.

It does not select its own facts either. A tournament or a session arrives as a
finished reading, injected into the prompt, with the instruction not to re-rank or
re-select from it. That is not stylistic: asked the same question twice about one
tournament it answered twice differently, ranking by chips lost one time and by
what the chart graded the next, and quoting the 300-hand baseline as though it
were the session. Both fluent, one wrong.

## Two kinds of tool

**Looking up** — `brief`, `session`, `tournament`, `hand`, `find_hands`,
`metric_over_time`. Computed from his actual hands, every time, never remembered.
Plus `read_link`, the one tool that looks outside: a page he pasted a link to,
as text. No search — it cannot go looking — and the result is framed as quoted
material because a page can carry text aimed at models and this coach writes to
his notebook. It exists because he pasted the room's own description of the
format he plays and was told "I can't open links".

What he plays is context, not a look-up: `FORMAT_NOTE` in `tools.mjs` goes into
the system prompt (`# The games he plays`) as well as into tool results. Inside
a tool result alone it reached the model only after a `brief` call, and a
question about Escape — the format most of his cash is — got "I don't know what
Escape is" from a coach with six hundred Escape hands in its history.

**Re-grading** — `change_verdict`, `restore_verdict`. When he and the coach agree
the app graded a decision wrong, the coach changes it — only on his yes, offered
first like a lesson. Stored in `.coach/verdicts.json` and applied on read by
`src/lib/verdictOverride.ts`, in the browser and in `appData()` here, so his
review and the coach's tournament reading count the same verdicts. `appData()`
needs the engine loaded for that, which is why `runTurn` awaits `engine()` first.

**Remembering** — `note`, `establish`, `unestablish`, `propose_focus`. These write
to the coach's memory (`.coach/` locally), and they hold *conclusions only*. A number written down is true
today and a lie in six weeks with nothing to detect it.

That rule was a sentence in the persona for months and every one of the eight
diary entries broke it. It is a gate now: `screen()` in `tools.mjs` refuses a body
containing figures and tells the model what would have been accepted. A figure
that genuinely matters goes in `measurements` — metric, value, window, date — and
is rendered against today's value whenever it is read (`annotateMemory` in
`data.mjs`). Entries written before the gate existed are stamped on read rather
than rewritten: they are the record of what was actually said.

## `index.db` is derived, and somebody has to derive it

`search.mjs` builds an FTS5 index over the notebook, and it is the only way the
coach reaches anything outside the current thread. It is **not stored** — not in
git, not in Postgres, skipped by `upload-hands.mjs` — because it is rebuilt
from the files in a few milliseconds. So every host has to build its own:

| host | who calls `reindex()` |
|---|---|
| local server | `registerCoachRoutes` at boot |
| scripts | each script, at the top |
| **hosted** | `hydrateCoach()` in `online/lib/coach.ts`, after the files land |

That last row was missing for as long as the site has been hosted. `open()`
creates the table when it is absent, so nothing failed: `recall` ran against an
empty index and answered "found nothing" to every question ever asked of it. The
coach appeared to have forgotten months of conversation, and the way it surfaced
was worse than an error — it denied advice it had given, in a spot where he had
already played the hand.

Anything that unpacks `.coach/` somewhere new has to reindex, and the way to
check is `stats()`: an empty index and a broken one look identical from a query.

## When he quotes you back

`findQuoted()` in `search.mjs` searches his message as a **phrase**, and
`agent.mjs` injects what it finds. Bag-of-words is not good enough for this job
and the difference is not marginal: "you said i shoud either raise or fold so i
raised" scored eight terms equally and returned three unrelated conversations,
where the phrase `"raise or fold"` returns exactly one — the right one, matched
across the hyphen in the original "decide raise-or-fold".

It returns nothing rather than something approximate. A snippet under the
heading *"what you actually said"* is evidence, and the model has no way to doubt
it — a wrong one is worse than the silence that makes the persona say "I can't
find where I said that."

## `range` needs a 585KB file that is not in the bundle by default

The `range` tool solves a preflop spot with `src/lib/pushfold.ts`, which needs
`public/preflop-equity.bin`. In the browser that is a fetch; here it is a file on
disk, and a serverless function only contains what it was told to contain. So
`vercel.json` carries:

```json
"functions": { "api/coach/chat.js": { "includeFiles": "public/preflop-equity.bin" } }
```

Without it the tool is the only thing in the app that breaks, and it breaks in
production only. Any new function that solves a range needs the same line.

Solves are cached per process and cost five to fifteen seconds cold, so a turn
that opens with one is slow — which is also why the Ranges page runs its copy in
a worker.

## The seams

`data.mjs` has two, and both exist so nothing here is ever a second
implementation:

- **`setDataSource(fns)`** — the hands and reports come from whoever is hosting,
  so the coach and the screen cannot disagree about what has been played.
- **`setEngine(mod)`** — the hosted side injects an engine compiled at build time.
  On a laptop, `engine()` esbuilds `src/lib` and caches it under `node_modules`.

`ENGINE_ENTRY` in `data.mjs` is one of **three copies of the same export list** —
the others are `online/lib/engine.ts` and `ENTRY` in `test/helpers/engine.mjs`.
Add an export to one and the others fail at the exact tool that needed it.

## The turn

`runTurn()` in `agent.mjs`. The user's message is appended to the thread *before*
the model runs, so a question survives a crash mid-answer. Three options worth
knowing:

- **`openingOnly`** — for the question a thread asks itself. The server checks the
  thread and refuses if anything has been said, because the client's view of
  "empty" is a fetch that finished a minute ago and a turn takes about that long
  to answer. One tournament opened itself twice, 2.5 seconds apart.
- **`afterAsk`** — awaited once the question is stored, so a hosted caller can make
  it durable before the answer exists.
- **`readOnly`** — drops the write tools. For evals: a measurement of a system must
  not change it, and without this the second run read a note the first run wrote.

## Scopes

A thread is named after what it is about, and the name is its file:
`global`, `chat_<timestamp>`, `hand_<id>`, `session_<night>`, `tournament_<entry>`.
The spelling must match `SCOPES` in `memory.mjs` and `coachScopeFor` in
`src/lib/scope.ts` — that string *is* the filename.

`hand_`, `session_` and `tournament_` scopes get their subject injected into every
turn rather than fetched, for the same reason: told to fetch it, the model
sometimes answered from the conversation instead, in confident detail, about the
wrong hand.

## Checking it

```sh
npm run eval:opener        # runs the opener N times, same facts each time?
```

It grades two things: every figure in the reply appears in what the app computed
for that run, and the same hands come back. It runs read-only against the real
thread, deleting it either side — an earlier version graded a scope production
never uses and passed while measuring nothing.

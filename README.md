# Snapfold

**Bad luck, or bad play?** Snapfold reads the poker hands you played, grades your
decisions and tells you why. Free, no strings attached: **[snapf0ld.app](https://snapf0ld.app)**

![A hand in the replayer, with each decision graded](public/front/replayer.webp)

- **Replayer.** Any hand, action by action, with your decisions graded and the
  reasoning shown: equity, pot odds, the range assumed for your opponent.
- **Reports.** How a night or a tournament went, what cost you chips, and
  whether it is a habit.
- **Solver.** Heads-up after the flop, solve your exact hand.
- **Coach.** An AI that has read your history and keeps notes. It runs on your
  own AI key (Anthropic or DeepSeek), and everything else works without one.
- **Ranges, lessons and a quiz.**

Verdicts say where they come from. One from a solve and one from a chart are
labelled differently, because they are not the same claim.

## Limits

- **Three sites.** It reads Winamax, GGPoker and CoinPoker hand histories, and nothing else yet.
- **The Mac app is Mac only, for now.** It uploads new hands to snapf0ld.app when you
  click "Sync now". Its code and how to install it: [mac/](mac/README.md).
- **The sync script is Mac only.** On anything else, upload files
  on the hosted site, or point `HISTORY_DIR` at your history folder when running
  locally.
- No limit hold'em only.

## Run it on your computer

You need Node 22.13 or newer.

```sh
git clone https://github.com/n4vx/snapfold.git
cd snapfold
npm ci
npm start          # http://localhost:4321
```

On a Mac it finds the Winamax folder by itself, every account in it. Elsewhere,
copy `.env.example` to `.env` and set `HISTORY_DIR` to the folder that holds the
`.txt` files. For the coach, set `ANTHROPIC_API_KEY`, or
`DEEPSEEK_API_KEY` with `COACH_MODEL=deepseek:deepseek-chat`.

The local version has no login and only answers this computer. It does not keep
solved hands: a solve lasts until you leave the page, and the report says it could
not load them. The hosted version saves them.

No hands of your own? `node scripts/demo.mjs` opens the app on invented ones.

## Host your own

The hosted version runs on Vercel, with Postgres (Neon) for storage and Resend
for the emailed login codes. Follow **[online/README.md](online/README.md)**.

## What leaves your computer

| | Running locally | Hosted |
|---|---|---|
| Your hand histories | stay on your computer | stored in the site's database |
| The coach | the hands you discuss, some of your statistics, its notes and your messages go to the AI company whose key you use | the same |
| Solving a hand | runs in your browser | in your browser, or on Modal if the site has it set up |
| Your email | not used | sent to Resend to deliver the login code |
| Links you paste to the coach | fetched by your computer | fetched by the server |

Hand histories contain other players' screen names. If you host this for
friends, you hold that data for them.

## Working on it

```sh
npm test               # the tests, about ten seconds
npx tsc --noEmit       # typecheck
npm run dev            # server on :4321, Vite on :5173
npm run build          # the site and its functions
```

```
src/lib/       the engine: positions, equity, charts, verdicts. Pure, shared.
src/views/     the screens
server/        the local server, and the hand history parser
server/coach/  the coach
online/        the hosted version
solver/        the postflop solver (Rust, runs in the browser)
scripts/       sync, grading, evals
test/          node:test, no framework
```

Read [CLAUDE.md](CLAUDE.md) first, whether or not you use an AI: it is the map,
the rules, and the list of things that will bite you. Most folders have their own.
The comments are the documentation, and nearly every file opens with the failure
it exists to prevent.

## Licence

Copyright (C) 2026 n4vx. [AGPL-3.0-or-later](LICENSE): use it, change it, share
it. If you run a changed version for other people, you must offer them its source.

Other people's work included here is listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

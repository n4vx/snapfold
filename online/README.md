# Snapfold online

The hosted version: Vercel functions, Postgres (Neon) for storage, Resend for the
emailed login codes, and Modal for fast solves if you want them.

## Setting up your own

1. **Vercel.** Fork the repository, then in a clone of it run `npm ci`,
   `npm i -g vercel` and `vercel link` to make a project. Do not rely on deploys from git: see below.
2. **Database.** Add Neon to the project from Vercel's Storage tab. It sets
   `DATABASE_URL`. Tables are created on first use.
3. **Email.** Make a [Resend](https://resend.com) account, verify a domain, and
   create a key.
4. **Settings.** Add these to the project's production environment. Every setting
   is explained in [`.env.example`](../.env.example).

   | Setting | |
   |---|---|
   | `DATABASE_URL` | required, set by Neon |
   | `SESSION_SECRET` | required. `openssl rand -hex 32` |
   | `SNAPFOLD_OWNER_EMAIL` | required. Your address; this account opens the admin page |
   | `SNAPFOLD_NOTIFY_EMAIL` | optional. Where access requests are emailed; your address above when empty |
   | `RESEND_API_KEY`, `RESEND_FROM` | required to send login codes |
   | `SNAPFOLD_URL` | required. The site's address |
   | `SNAPFOLD_API_TOKEN` | required by the sync and grading scripts |
   | `KEY_ENCRYPTION_SECRET` | needed before anyone can save an AI key |
   | `ANTHROPIC_API_KEY` or `DEEPSEEK_API_KEY`, `COACH_MODEL` | optional: a coach key for the owner's account |
   | `SNAPFOLD_INVITE_CODE` | optional: lets anyone with the code sign up |
   | `SNAPFOLD_FRIEND_MAX_BYTES`, `SNAPFOLD_ADMIN_URL`, `HISTORY_SINCE` | optional |
   | `SOLVER_URL`, `SOLVER_TOKEN` | optional: the Modal solver. Without them, hands are solved in the browser |

5. **Deploy.** `vercel deploy --prod --yes --archive=tgz`
6. **Log in** at your address with the owner's email. The admin page is at `/admin`.
7. **Your hands.** On a Mac, run `vercel env pull .env.local --environment=production`
   once (settings marked Sensitive in Vercel come back empty: type those into
   `.env.local` yourself), then double-click `SNAPFOLD SYNC.command` after a session. It uploads
   new hands and has the server grade them. Elsewhere, upload the files in the app.

`vercel.json` allows some functions to run for 800 seconds. If your Vercel plan
has a lower limit the deploy is refused; lower `maxDuration` there. Grading a long
tournament may then take more than one request.

If you changed the code and other people use your site, set `VITE_SOURCE_URL` to
your repository: the AGPL asks you to offer them the source.

### The Modal solver

`modal/solver_app.py` runs the solver on faster machines. Its header has the deploy
command and the secret it needs. Modal bills by use, and every solve costs money.

## The one rule

**The poker engine is shared, never copied.** `src/lib` is the evaluator, the
equity solver, the charts and the report builder. The hosted version imports it.
Two copies of a poker engine diverge silently, and then two versions of the app
disagree about the same hand. Anything that needs fixing is fixed there, for both.

## How it fits together

**Identity.** A hand is `wx:<the room's own hand number>`: stable across
re-uploads, renamed files and re-parses, which is what makes importing the same
folder twice safe.

**Storage** is Postgres, all of it through `online/lib/store.ts`.

| What | Where | Why |
|---|---|---|
| raw `.txt` exports | `history_files`, and one payload of them all | the source of truth: re-parsing needs the originals |
| parsed history | `data.json.gz` in `payloads` | exactly what `/api/data` returns |
| grades | `analysis.json.gz` in `payloads` | every report, keyed by hand id |
| coach memory | `coach_files` | one row per file |

Each payload carries a small `meta`, so a question about it never costs a
download. Free database plans meter transfer: count a request's bytes times how
often it runs before adding one that repeats.

**The lock** is `middleware.ts`, and then again inside every function
(`scripts/build-functions.mjs` wraps each one). It lets through a signed session
cookie or `Authorization: Bearer $SNAPFOLD_API_TOKEN`, which acts as the owner.

**Accounts.** Every row is read and written under the caller's data id
(`users.data_id`: `me` for the owner, `u<id>` for anyone else), carried in the
signed cookie. See `online/lib/account.ts`. New people either have the access code
or ask for access and are approved on the admin page. Each brings their own AI
key, which is encrypted and never sent back to the browser (`online/lib/aiKey.ts`).

**Grading** happens on the server, in `/api/grade`, with the same routine the
local version uses. A request is answered at once and followed through `plan`.
For the owner a script asks for it. Everyone else's newest 1,000 hands are graded
by themselves after an upload, newest first; when a run is out of time the server
asks itself for the next one, at `SNAPFOLD_URL`, signed with `SESSION_SECRET`.
Older hands are graded in the browser when opened.

**The coach** is `server/coach/`, unmodified: its memory is unpacked into `/tmp`,
it runs, and what changed is written back.

## Ways this fails quietly, all met at least once

**`vercel deploy` without `--prod` makes a preview** and leaves the site on the
previous build.

**A `git push` must not deploy.** Vercel reads `api/` from the source it is given
*before* running the build, and `api/` is generated and not in git. A deploy
triggered by git builds every function and routes none of them, while looking
healthy. `git.deploymentEnabled: false` in `vercel.json` prevents it.

**A type error under `online/functions/` does not fail Vercel's own build.** The
route is simply missing. `scripts/build-functions.mjs` compares its output with
its input and fails for this reason.

**Vercel transpiles functions, it does not bundle them.** An import of `src/lib`
would survive into the output and point at nothing, and the function dies before
its first line. Hence the build step.

**There is room for 12 functions** on Vercel's free plan. New routes are folded
into existing functions with rewrites in `vercel.json`.

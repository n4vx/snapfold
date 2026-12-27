// Point the coach's per-hand threads at the new hand ids.
//
// A hand used to be identified by where it sat on disk — `<file>#<index>` — and
// is now identified by the room's own hand number. Threads are named after the
// hand they are about:
//
//   hand_20260731_CYGNUS_1149454713__real_holdem_no-limit.txt_14.jsonl
//   -> hand_wx_4745694566756121926-15-1778421209.jsonl
//
// Analysis is derived and simply recomputes. Threads are not: they are the
// conversations he has actually had about specific hands, and a thread whose name
// no hand answers to any more is invisible in the app and gone in practice. This
// is the one part of the id change that needs a migration rather than a cache bust.
//
// Non-destructive and idempotent, in the manner of coach-migrate.mjs: nothing is
// deleted, nothing already-correct is touched, and an existing target is reported
// rather than overwritten. Run it twice and the second run says there is nothing
// left to do.
//
//   node scripts/coach-rekey.mjs [--dry]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseHistoryDirs } from '../server/parser.mjs'
import { PATHS } from '../server/coach/memory.mjs'
import { resolveHand } from '../server/coach/data.mjs'
import { reindex } from '../server/coach/search.mjs'

const DRY = process.argv.includes('--dry')
const say = (...a) => console.log(...a)

/** Same spelling threads are written with — see threadFile in memory.mjs. */
const fileSafe = id => String(id).replace(/[^\w.-]/g, '_')

/**
 * Where the hands are. Mirrors server/index.mjs, including the HISTORY_DIR
 * override, because a migration that reads a different history than the app does
 * is a migration that silently half-applies.
 */
function historyDirs() {
  if (process.env.HISTORY_DIR) {
    return process.env.HISTORY_DIR.split(',').map(s => s.trim()).filter(Boolean)
  }
  const root = path.join(process.env.HOME || '', 'Library/Application Support/winamax/documents/accounts')
  try {
    return fs
      .readdirSync(root)
      .map(a => path.join(root, a, 'history'))
      .filter(p => fs.existsSync(p))
      .sort()
  } catch {
    return []
  }
}

const dirs = historyDirs()
if (!dirs.length) {
  say('No history directory found — nothing to resolve hand ids against.')
  process.exit(1)
}

const { hands } = parseHistoryDirs(dirs)
say(`${hands.length} hands, from ${dirs.length} history folder(s).`)

if (!fs.existsSync(PATHS.threads)) {
  say('No threads directory — nothing to do.')
  process.exit(0)
}

const threads = fs.readdirSync(PATHS.threads).filter(f => f.startsWith('hand_') && f.endsWith('.jsonl'))
say(`${threads.length} per-hand thread(s).`)

let moved = 0
let already = 0
const stuck = []

for (const f of threads) {
  const scope = f.slice(0, -'.jsonl'.length)
  const ref = scope.slice('hand_'.length)

  // resolveHand understands both spellings, old and new, so this run is also the
  // check that the legacy fallback actually works on his real threads.
  const hand = resolveHand(hands, ref)
  if (!hand) {
    stuck.push([f, 'no hand matches this thread'])
    continue
  }

  const target = `hand_${fileSafe(hand.id)}.jsonl`
  if (target === f) {
    already++
    continue
  }
  const to = path.join(PATHS.threads, target)
  if (fs.existsSync(to)) {
    stuck.push([f, `target already exists (${target}) — merge by hand`])
    continue
  }

  say(`  ${f}\n    -> ${target}`)
  if (!DRY) fs.renameSync(path.join(PATHS.threads, f), to)
  moved++
}

say('')
say(`${moved} thread(s) ${DRY ? 'would be' : ''} renamed · ${already} already correct · ${stuck.length} left alone.`)
for (const [f, why] of stuck) say(`  ! ${f} — ${why}`)

if (moved && !DRY) {
  // The index is rebuilt from the files rather than patched, so it cannot end up
  // describing a half-migrated state.
  reindex()
  say('Search index rebuilt.')
}
if (DRY) say('\nDry run — nothing was written. Re-run without --dry to apply.')

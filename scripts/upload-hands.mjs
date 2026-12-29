// Push the local Snapfold state up to the hosted one.
//
// Two things, and they are not the same kind of thing:
//
//   history/*.txt   the raw Winamax exports. Kept forever and never derived from
//                   anything, because the parser keeps improving and re-parsing
//                   is only possible if the originals survived.
//   data.json.gz    the parsed history — what /api/data serves. Derived, and
//                   regenerated here rather than uploaded from a cache, so it
//                   cannot be older than the parser that made it.
//
// Not the grades (the server makes those, see scripts/grade-online.mjs) and not
// the coach's memory (that lives online only, in Postgres).
//
// Everything is gzipped on the way up: the parsed history is 2.8MB of JSON that
// compresses to about 210KB, and a function that has to pull it on every cold
// start should pull the small one.
//
//   node scripts/upload-hands.mjs [--dry]
//
// Needs DATABASE_URL, which `vercel env pull` writes into .env.local.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

import { parseHistoryDirs } from '../server/parser.mjs'
import { changedHistoryFiles, contentHash, guardQuota, otherSiteFile, uploadHistoryFiles, writePayloadIfChanged } from './syncPayloads.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const DRY = process.argv.includes('--dry')
const WATCH = process.argv.includes('--watch')

// .env.local first (that is where `vercel env pull` puts it), then .env.
for (const f of ['.env.local', '.env']) {
  const p = path.join(ROOT, f)
  if (!fs.existsSync(p)) continue
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const eq = t.indexOf('=')
    if (eq < 1) continue
    const k = t.slice(0, eq).trim()
    if (process.env[k] === undefined) {
      process.env[k] = t.slice(eq + 1).trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
    }
  }
}

// The database is where the site reads from, so there is no sync without it.
if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL && !DRY) {
  console.error('DATABASE_URL missing — run `vercel env pull` first. The site reads Postgres.')
  process.exit(1)
}

// For the Snapfold Sync Mac app (scripts/mac-app/): one machine-readable line
// per step (`@@progress step=read hands=12729`), only when it asks. Its
// progress bar reads these; people read the rest. Values never hold spaces.
const progress = o => process.env.SNAPFOLD_PROGRESS && console.log('@@progress ' + Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' '))

const gz = json => zlib.gzipSync(Buffer.from(json), { level: 9 })
const kb = n => (n / 1024).toFixed(0) + 'KB'

/** Where the hands are. Mirrors server/index.mjs, HISTORY_DIR override included. */
function historyDirs() {
  if (process.env.HISTORY_DIR) {
    return process.env.HISTORY_DIR.split(',').map(s => s.trim()).filter(Boolean)
  }
  const root = path.join(process.env.HOME || '', 'Library/Application Support/winamax/documents/accounts')
  try {
    return fs.readdirSync(root).map(a => path.join(root, a, 'history')).filter(p => fs.existsSync(p)).sort()
  } catch {
    return []
  }
}

/** Postgres, opened once, or null when there is none (a dry run). */
let pgOnce = null
function pg() {
  if (pgOnce === null) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || null
    pgOnce = url
      ? import('@neondatabase/serverless').then(async ({ neon }) => {
          // Every query stops the sync on a quota error — see guardQuota.
          const sql = guardQuota(neon(url))
          // Same definition as online/lib/store.ts. Created here too because
          // this script usually runs before any function has touched the
          // database — a first sync into an empty project must work.
          await sql.query(`
            create table if not exists payloads (
              user_id    text        not null default 'me',
              name       text        not null,
              content    text        not null,
              meta       jsonb       not null default '{}'::jsonb,
              updated_at timestamptz not null default now(),
              primary key (user_id, name)
            )
          `)
          // Same definition as HISTORY_FILES_SCHEMA in online/lib/store.ts,
          // for the same reason as the one above.
          await sql.query(`
            create table if not exists history_files (
              user_id    text        not null default 'me',
              file       text        not null,
              source_key text        not null,
              hand_count int         not null,
              bytes      int         not null,
              content    text        not null,
              updated_at timestamptz not null default now(),
              primary key (user_id, file)
            )
          `)
          return sql
        })
      : Promise.resolve(null)
  }
  return pgOnce
}

/**
 * Facts kept beside a payload, so a question about it never costs a download.
 *
 * `/api/analysis/status` is polled every twenty seconds by every open tab and
 * used to answer by fetching the whole 594KB analysis and counting its keys.
 */
function metaFor(pathname, value) {
  const at = new Date().toISOString()
  if (pathname === 'analysis.json.gz') return { at, hands: Object.keys(value?.reports ?? {}).length, files: value?.files ?? 0 }
  if (pathname === 'data.json.gz') return { at, hands: value?.hands?.length ?? 0, tournaments: value?.tournaments?.length ?? 0 }
  return { at }
}

const uploaded = []
/**
 * One payload, from its JSON: written only if it changed since the last sync
 * — see writePayloadIfChanged.
 */
async function upload(pathname, json, value = null) {
  const body = gz(json)
  const hash = contentHash(json)
  if (DRY) {
    uploaded.push([pathname, body.length])
    console.log(`  ${pathname.padEnd(34)} ${kb(body.length).padStart(8)}`)
    return
  }

  const sql = await pg()
  if (sql) {
    const user = process.env.SNAPFOLD_USER_ID || 'me'
    const wrote = await writePayloadIfChanged(sql, { user, name: pathname, gz: body, meta: metaFor(pathname, value), hash })
    if (!wrote) {
      console.log(`  ${pathname.padEnd(34)} ${'unchanged'.padStart(8)}`)
      return
    }
  }
  uploaded.push([pathname, body.length])
  console.log(`  ${pathname.padEnd(34)} ${kb(body.length).padStart(8)}`)
}

const dirs = historyDirs()
if (!dirs.length) {
  console.error('No history directory found.')
  process.exit(1)
}

/**
 * This replaces the stored history with what is in the Winamax folder, so hands from
 * another site would be lost. The Mac app in mac/ adds hands instead: use that one.
 */
async function winamaxOnly() {
  const sql = DRY ? null : await pg()
  if (!sql) return
  const user = process.env.SNAPFOLD_USER_ID || 'me'
  if (!(await otherSiteFile(sql, user))) return
  console.error('Stopped, nothing was changed. This account also has GGPoker or CoinPoker hands, and this old sync would delete them.')
  console.error('Use the Snapfold Sync app instead: it adds your new hands and keeps the others.')
  process.exit(1)
}

async function push() {
  await winamaxOnly()
  uploaded.length = 0
  // ——— 1. the parsed history ———
  console.log(`Reading ${dirs.length} history folder(s)…`)
const data = parseHistoryDirs(dirs)
console.log(`${data.hands.length} hands, ${data.tournaments.length} tournaments, heroes: ${data.heroNames.join(', ')}`)
if (data.duplicates) console.log(`(${data.duplicates} duplicate hands collapsed)`)
progress({ step: 'read', hands: data.hands.length, tournaments: data.tournaments.length })

// ——— 2. the raw exports, so a better parser can be run over them later ———
//
// One object rather than one per file. They are re-read together — the import
// endpoint reparses the whole history whenever a new session arrives — and
// fifty-three reads to do that is fifty-two more than the job needs.
const raw = {}
for (const dir of dirs) {
  const account = path.basename(path.dirname(dir))
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.txt')) continue
    raw[`${account}/${f}`] = fs.readFileSync(path.join(dir, f), 'utf8')
  }
}
const rawCount = Object.keys(raw).length
// What the server does not have yet, worked out before anything is uploaded,
// so the Mac app can say how many hands are new while the upload runs.
const changed = await changedHistoryFiles(DRY ? null : await pg(), process.env.SNAPFOLD_USER_ID || 'me', raw)
progress({ step: 'new', files: changed.length, hands: changed.reduce((n, f) => n + f.hands, 0) })

console.log('\nUploading:')
await upload('data.json.gz', JSON.stringify(data), data)

await upload('history.json.gz', JSON.stringify(raw))
console.log(`  (${rawCount} raw exports)`)
await uploadHistoryFiles(DRY ? null : await pg(), process.env.SNAPFOLD_USER_ID || 'me', raw, changed)
const changedBytes = changed.reduce((n, f) => n + Buffer.byteLength(f.text, 'utf8'), 0)
console.log(`  history_files: ${changed.length} new or changed of ${rawCount} (${kb(changedBytes)} before gzip)`)
progress({ step: 'uploaded', files: changed.length, hands: changed.reduce((n, f) => n + f.hands, 0) })

// The grades are not uploaded from here either. The server grades the raw
// exports itself (/api/grade, driven by scripts/grade-online.mjs) and publishes
// analysis.json.gz from its own results. The Mac's .analysis/ is no longer the
// source: pushing it would overwrite the server's grades with older ones —
// exactly the mistake the coach's memory upload made.

// The coach's memory is not touched here. It lives in Postgres, written by the
// hosted coach, and nowhere else: this used to push a laptop copy of .coach/ up
// and overwrite the hosted one with it, which reverted his notes to August on
// every sync. There is no laptop copy any more (removed 5 October 2026).

  const total = uploaded.reduce((n, [, s]) => n + s, 0)
  console.log(`\n${uploaded.length} payload(s) written, ${kb(total)} total${DRY ? ' (dry run — nothing written)' : ''}.`)
  console.log(`Raw exports kept: ${rawCount}.`)
}

await push()

/**
 * --watch: keep pushing as he plays.
 *
 * Chrome refuses to let a web page open a folder under ~/Library — the picker
 * says "contains system files" and there is no flag for it — so the browser
 * cannot read the Winamax history where it actually lives. A process of his own
 * has no such restriction, which makes this, not the folder picker, the way new
 * hands reach the hosted app.
 *
 * Debounced because Winamax writes a hand at a time and a tournament is a few
 * hundred writes; the delay is what turns a session into one push rather than
 * three hundred.
 */
if (WATCH) {
  const DEBOUNCE_MS = 20_000
  let timer = null
  let busy = false
  let again = false

  const run = async () => {
    if (busy) {
      again = true
      return
    }
    busy = true
    try {
      await push()
    } catch (err) {
      // Never exit: a laptop that slept, or wifi that dropped mid-tournament,
      // must not leave the watcher dead and the pushing silently stopped.
      console.error('push failed —', err?.message ?? err)
    } finally {
      busy = false
      if (again) {
        again = false
        setTimeout(run, 1000)
      }
    }
  }

  for (const dir of dirs) {
    fs.watch(dir, { persistent: true }, () => {
      clearTimeout(timer)
      timer = setTimeout(run, DEBOUNCE_MS)
    })
  }
  console.log(`\nWatching ${dirs.length} folder(s). New hands push ${DEBOUNCE_MS / 1000}s after Winamax stops writing.`)
  console.log('Leave this running while you play. Ctrl+C to stop.')
}

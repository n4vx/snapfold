// What the sync writes to Postgres, and when it does not need to.
//
// scripts/upload-hands.mjs used to rewrite everything on every sync: the
// parsed history (1.2MB gzipped), every raw export in one payload (1.3MB), and
// then each file again. A sync with nothing new still wrote 2.5MB and made the
// database do the work — on a plan whose free allowance has already run out
// once. These are the two decisions that stop it, kept apart from the script so
// test/syncPayloads.test.mjs can hold them to it with a counting stand-in for
// the database:
//
//   a payload is written only when its content hash differs from the one
//   stored in its meta — read alone, a few dozen bytes;
//   an export's row is written only when its sourceKey moved — read as the
//   list of keys, never the text.
//
// `sql` is anything with the Neon driver's `query(text, params)`.
import crypto from 'node:crypto'
import zlib from 'node:zlib'

import { parseHandFile } from '../server/parser.mjs'
import { sourceKeyOf } from '../server/analyze.mjs'
import { QUOTA_RE, stopForQuota } from './snapfoldApi.mjs'

/**
 * The database, with the quota tripwire on every query: an error that says a
 * plan limit was hit stops the process — the same stop, and the same reasons,
 * as scripts/snapfoldApi.mjs applies to every request to the app. The sync's
 * --watch mode catches errors and carries on; this is the one it cannot.
 */
export function guardQuota(sql) {
  return {
    query: (text, params) =>
      sql.query(text, params).catch(err => {
        if (QUOTA_RE.test(String(err?.message ?? err))) stopForQuota(`database: ${err?.message ?? err}`)
        throw err
      }),
  }
}

/** The hash a payload's meta carries: of its JSON, before gzip. */
export const contentHash = json => crypto.createHash('sha1').update(json).digest('hex')

/**
 * Store a payload unless the stored one already has this content. True when
 * it wrote.
 *
 * An unchanged payload keeps its old meta, `at` included — which is right:
 * `at` is the ETag /api/data and /api/analysis answer 304 with, and a
 * rewrite that changed nothing would send every open tab the whole payload
 * again for nothing.
 */
export async function writePayloadIfChanged(sql, { user, name, gz, meta, hash }) {
  const r = await sql.query(`select meta->>'hash' as hash from payloads where user_id = $1 and name = $2`, [user, name])
  if ((Array.isArray(r) ? r : r.rows)[0]?.hash === hash) return false
  await sql.query(
    `insert into payloads (user_id, name, content, meta, updated_at)
     values ($1, $2, $3, $4::jsonb, now())
     on conflict (user_id, name) do update set content = excluded.content, meta = excluded.meta, updated_at = now()`,
    [user, name, gz.toString('base64'), JSON.stringify({ ...meta, hash })]
  )
  return true
}

/**
 * The raw exports, one row per file in history_files — what the server grades
 * from. Returns which files were new or changed.
 *
 * Grading used to read history.json.gz, the whole 1.5MB, for every file and
 * every progress check, and that is what used up Neon's monthly transfer and
 * got the project suspended. A row per file lets a grade read only its own.
 *
 * Only files whose sourceKey moved are sent, so a nightly sync sends the three
 * files he played and not the other 360. Asking which keys are already there
 * reads the keys only — a few dozen KB — never the text. Nothing is deleted:
 * an export missing from this Mac is still his history. The statement is the
 * same as saveHistoryFiles in online/lib/store.ts, the table's other writer.
 *
 * Without `sql` (a dry run) every file is reported, since there is nothing to
 * compare against.
 */
export async function uploadHistoryFiles(sql, user, raw, changed = null) {
  changed ??= await changedHistoryFiles(sql, user, raw)
  if (!sql) return changed
  return writeHistoryFiles(sql, user, changed)
}

/**
 * Which exports the server does not have yet, without writing anything. Split
 * out so the sync can say "8 new hands" before it spends time uploading.
 */
export async function changedHistoryFiles(sql, user, raw) {
  const have = new Map()
  if (sql) {
    const r = await sql.query('select file, source_key from history_files where user_id = $1', [user])
    for (const row of Array.isArray(r) ? r : r.rows) have.set(row.file, row.source_key)
  }
  const changed = []
  for (const [file, text] of Object.entries(raw)) {
    const sourceKey = sourceKeyOf(Buffer.from(text, 'utf8'))
    if (have.get(file) === sourceKey) continue
    const name = file.slice(file.indexOf('/') + 1)
    const hands = name.endsWith('_summary.txt') ? 0 : parseHandFile(text, name).hands.length
    changed.push({ file, text, sourceKey, hands })
  }
  return changed
}

async function writeHistoryFiles(sql, user, changed) {
  // In batches, so a first sync of every file is several modest statements
  // rather than one very large one.
  for (let i = 0; i < changed.length; i += 40) {
    const batch = changed.slice(i, i + 40)
    await sql.query(
      `insert into history_files (user_id, file, source_key, hand_count, bytes, content, updated_at)
       select $1, f, k, h, b, c, now() from unnest($2::text[], $3::text[], $4::int[], $5::int[], $6::text[]) as t(f, k, h, b, c)
       on conflict (user_id, file) do update set
         source_key = excluded.source_key, hand_count = excluded.hand_count, bytes = excluded.bytes,
         content = excluded.content, updated_at = now()
       where history_files.source_key <> excluded.source_key`,
      [
        user,
        batch.map(f => f.file),
        batch.map(f => f.sourceKey),
        batch.map(f => f.hands),
        batch.map(f => Buffer.byteLength(f.text, 'utf8')),
        batch.map(f => zlib.gzipSync(Buffer.from(f.text, 'utf8'), { level: 9 }).toString('base64')),
      ]
    )
  }
  return changed
}

/** A stored hand file from a site other than Winamax, or null. The script that asks would delete it. */
export async function otherSiteFile(sql, user) {
  const [row] = await sql.query(`select file from history_files where user_id = $1 and (file like 'ggpoker/%' or file like 'coinpoker/%') limit 1`, [user])
  return row?.file ?? null
}

// New sessions, arriving from the browser.
//
// Two steps, because sending the whole history every time would work and would
// also be wasteful in a way that grows:
//
//   POST { manifest: { "account/file.txt": bytes } }  -> { need: [...] }
//   POST { files:    { "account/file.txt": text } }   -> { hands, added, ... }
//
// The manifest step compares sizes against what is already stored. Winamax only
// ever appends to a history file, so a size that moved means new hands in a
// tournament already known, and a name that is absent means a tournament that is
// new. Either way the file is asked for whole — they are a few KB each, and
// reasoning about byte ranges to save nothing would be its own kind of bug.
//
// The parsed history is then rebuilt from every raw file rather than patched with
// the new ones. It costs a second and it means the hosted data is always exactly
// what this parser makes of these files — never the accumulated result of a
// series of merges, each correct at the time.
//
// Per account: everything is read and written under the caller's data id
// (online/lib/account.ts). For anyone but him, two more things happen:
//
//   - a size cap. The whole raw history of a friend's account may not pass
//     SNAPFOLD_FRIEND_MAX_BYTES (5 MB unless set) — measured on history_files,
//     the per-file rows, before anything is written, and answered 413 with a
//     sentence a person can act on. Storage and grading CPU are paid from one
//     free plan, and the quota has run out before.
//   - grading. His Mac's script drives grading for him (scripts/grade-online.mjs);
//     nobody else has one, so after answering, this grades whatever of their
//     history is not graded yet (online/lib/gradeRun.ts, gradePending): after
//     the last batch of an upload (batches carry `final: false`, the last one
//     `final: true`; a client that sends no `final` grades after every batch,
//     and the grading lease keeps that to one run at a time),
//     and after a manifest that needs nothing — at most once in ten minutes —
//     so an upload whose grading ran out of time is finished by a later visit.
//
// A `files` step is one upload at a time per account, for everyone: it reads
// the whole stored history, merges, and writes it back, and two of those
// running together lose whichever wrote first — and each measured the cap
// against a history without the other's files. The 'import' lease
// (store.ts, acquireLease) serialises them across instances; a second upload
// waits for the first, briefly, then is told to try again.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

import { randomUUID } from 'node:crypto'

import {
  acquireLease,
  listHistoryFiles,
  readPayload,
  releaseLease,
  saveHistoryFiles,
  savePayload,
  type DataId,
} from '../lib/store'
import { requireAccount } from '../lib/account'
import { afterResponse } from '../lib/afterResponse'
import { gradePending } from '../lib/gradeRun'
import { parseHandFile, parseHistoryDirs } from '../../server/parser.mjs'
import { sourceKeyOf } from '../../server/analyze.mjs'

const HISTORY = 'history.json.gz'
const DATA = 'data.json.gz'

type Files = Record<string, string>

/** A friend's whole raw history may not pass this. Env-overridable; his has no cap. */
export const FRIEND_MAX_BYTES_DEFAULT = 5 * 1024 * 1024
const friendMaxBytes = () => {
  const n = Number(process.env.SNAPFOLD_FRIEND_MAX_BYTES)
  return Number.isFinite(n) && n > 0 ? n : FRIEND_MAX_BYTES_DEFAULT
}

/**
 * How long grading after an upload may keep starting new files. Under the
 * function's 800s limit (vercel.json) by the length of a typical tournament,
 * so the last file started usually finishes; one that does not is recorded as
 * failed and left for the browser.
 */
const GRADE_BUDGET_MS = 600_000

/** Grade after answering, if the platform will keep the function alive for it. */
const gradeLater = (dataId: DataId) => afterResponse(() => gradePending(dataId, GRADE_BUDGET_MS))

/** A manifest that needs nothing starts grading at most this often per account. */
const KICK_EVERY_SECONDS = 10 * 60

/**
 * The 'import' lease: long enough for any rebuild (a second, for his whole
 * history), short enough that a function that died holding it frees the
 * account soon. A second upload waits up to IMPORT_WAIT_MS for it.
 */
const IMPORT_LEASE_SECONDS = 120
export const IMPORT_WAIT_MS = 15_000
const IMPORT_RETRY_MS = 300
const BUSY = { error: 'Another upload to this account is still being saved — try again in a moment.' }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** Take the account's import lease, waiting a little for it. Null when it stayed taken. */
async function lockImports(dataId: DataId): Promise<string | null> {
  const holder = randomUUID()
  const until = Date.now() + IMPORT_WAIT_MS
  for (;;) {
    if (await acquireLease(dataId, 'import', holder, IMPORT_LEASE_SECONDS)) return holder
    if (Date.now() >= until) return null
    await sleep(IMPORT_RETRY_MS)
  }
}

/**
 * Store a payload where /api/data will read it. Same meta as
 * scripts/upload-hands.mjs writes, so /api/data's ETag and the coach's change
 * check both see the new upload.
 */
function writePayload(dataId: DataId, pathname: string, value: unknown, meta: Record<string, unknown>) {
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(value)), { level: 9 })
  return savePayload(dataId, pathname, gz, { at: new Date().toISOString(), ...meta })
}

/**
 * Rebuild the parsed history from the raw exports.
 *
 * By writing them to /tmp and calling parseHistoryDirs — the same function the
 * local server calls — rather than reimplementing what it does. The first
 * attempt here did reimplement it, and quietly owned a second copy of the rules
 * that decide which hands are in the window, how duplicates across two account
 * folders collapse, and which alias hero plays under now. Two copies of that is
 * the drift rule 02 exists to prevent, and it is worth a few file writes to not
 * have one.
 *
 * The layout matters: parseHistoryDirs reads the account name from the directory
 * above the history folder, so a key of `novaplays/x.txt` has to land at
 * <root>/novaplays/history/x.txt for the account to survive the round trip.
 */
function reparse(raw: Files) {
  // A fresh directory per call. It was `reparse-<pid>`, which two imports on
  // one warm instance shared — harmless with one user, and with two it is one
  // account's files parsed into another's history.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reparse-'))
  const dirs = new Set<string>()
  for (const [key, text] of Object.entries(raw)) {
    const slash = key.indexOf('/')
    const account = slash > 0 ? key.slice(0, slash) : 'default'
    const name = slash > 0 ? key.slice(slash + 1) : key
    const dir = path.join(root, account, 'history')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
    dirs.add(dir)
  }
  try {
    return parseHistoryDirs([...dirs].sort())
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

export default async function handler(req: any, res: any) {
  try {
    if (String(req.method ?? '').toUpperCase() !== 'POST') {
      return res.status(405).json({ error: 'POST only' })
    }
    const { dataId, owner } = requireAccount(req)
    const body = req.body ?? {}

    // ——— step one: what is missing or has grown ———
    if (body.manifest && typeof body.manifest === 'object') {
      const stored = (await readPayload<Files>(dataId, HISTORY)) ?? {}
      const need: string[] = []
      for (const [key, size] of Object.entries(body.manifest as Record<string, number>)) {
        const have = stored[key]
        if (have === undefined || Buffer.byteLength(have, 'utf8') !== Number(size)) need.push(key)
      }
      // Nothing to send means nothing new — but maybe grading that the last
      // upload ran out of time for. Picked up here, quietly.
      if (
        !owner &&
        !need.length &&
        Object.keys(stored).length &&
        (await acquireLease(dataId, 'grade-kick', 'kick', KICK_EVERY_SECONDS))
      ) {
        gradeLater(dataId)
      }
      return res.status(200).json({ need, known: Object.keys(stored).length })
    }

    // ——— step two: take the files and rebuild ———
    const incoming = body.files as Files | undefined
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      return res.status(400).json({ error: 'Send { manifest } or { files }.' })
    }

    const lock = await lockImports(dataId)
    if (!lock) return res.status(409).json(BUSY)
    try {
      return await takeFiles(dataId, owner, incoming, body.final, res)
    } finally {
      await releaseLease(dataId, 'import', lock).catch(() => {})
    }
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message ?? err) })
  }
}

/** Step two, under the account's import lease: merge, check the cap, rebuild, store. */
async function takeFiles(dataId: DataId, owner: boolean, incoming: Files, final: unknown, res: any) {
  // Read inside the lease: a copy read before it could predate the upload
  // that held it, and writing that back would drop its files.
  const stored = (await readPayload<Files>(dataId, HISTORY)) ?? {}

  let added = 0
  const changed: { file: string; text: string; sourceKey: string; hands: number }[] = []
  for (const [key, text] of Object.entries(incoming)) {
    // The key becomes a storage path and a hand id's file field, so it is
    // checked rather than trusted.
    if (typeof text !== 'string' || key.includes('..') || key.startsWith('/')) continue
    if (stored[key] !== text) {
      added++
      const name = key.slice(key.indexOf('/') + 1)
      changed.push({
        file: key,
        text,
        sourceKey: sourceKeyOf(Buffer.from(text, 'utf8')),
        hands: name.endsWith('_summary.txt') ? 0 : parseHandFile(text, name).hands.length,
      })
    }
    stored[key] = text
  }
  if (!added) {
    return res.status(200).json({ added: 0, note: 'nothing changed' })
  }

  if (!owner) {
    // The history as it would stand after this upload, measured before any
    // of it is written: over the cap, nothing is stored. Measured on the
    // per-file rows — what is graded and kept — with this upload's files in
    // place of the rows they replace.
    const sizes = new Map((await listHistoryFiles(dataId)).map(f => [f.file, f.bytes]))
    for (const [key, text] of Object.entries(stored)) {
      if (key in incoming || !sizes.has(key)) sizes.set(key, Buffer.byteLength(text, 'utf8'))
    }
    const total = [...sizes.values()].reduce((n, b) => n + b, 0)
    const max = friendMaxBytes()
    if (total > max) {
      const mb = (b: number) => (b / 1024 / 1024).toFixed(1)
      return res.status(413).json({
        error: `That would make your history ${mb(total)} MB, and an account can hold ${mb(max)} MB. Upload fewer files — your most recent sessions first.`,
        bytes: total,
        maxBytes: max,
      })
    }
  }

  const data = reparse(stored)
  await writePayload(dataId, HISTORY, stored, {})
  // One row per changed file too: the server grades from history_files,
  // never from the payload above — see online/lib/store.ts.
  await saveHistoryFiles(dataId, changed)
  await writePayload(dataId, DATA, data, { hands: data.hands.length, tournaments: data.tournaments.length })

  // His Mac grades his. Anyone else's upload is graded here, after the
  // answer — once per upload when the client marks its last batch.
  const grading = !owner && (typeof final === 'boolean' ? final : true) && gradeLater(dataId)

  return res.status(200).json({
    added,
    files: Object.keys(stored).length,
    hands: data.hands.length,
    tournaments: data.tournaments.length,
    duplicates: data.duplicates,
    ...(owner ? {} : { grading }),
  })
}

// New sessions, arriving from the browser.
//
// Two steps, because sending the whole history every time would work and would
// also be wasteful in a way that grows:
//
//   POST { manifest: { "account/file.txt": bytes } }  -> { need: [...] }
//   POST { files:    { "account/file.txt": text } }   -> { hands, added, ... }
//
// And one question, for a file that arrives without its account folder (a bare
// `history` folder, a loose .txt). The account is part of its key, so guessing it
// would store the same file twice:
//
//   POST { accounts: true }  -> { accounts: { "<player>": "<account>" } }
//
// is the folder each player's files are already stored under. The client reads the
// player from the file ("Dealt to X [", "Player : X") and uses that folder, or the
// player's own name when it is not listed — which is what Winamax names it.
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
//     SNAPFOLD_FRIEND_MAX_BYTES (5 MB unless set) nor FRIEND_MAX_FILES files,
//     measured on history_files, the per-file rows, before anything is written.
//     Storage and grading CPU are paid from one free plan, and the quota has run out before.
//     Over it, the most recent files that fit are kept and the rest left out
//     (src/lib/historyFiles.ts, fitMostRecent). Nothing stored is ever removed
//     to make room, so a full account takes no new files and says so.
//     The choice is made in step one: `need` lists only files that fit, newest
//     first, so a client that just sends what is needed is already right. Step
//     two makes the same choice again on the real bytes. Either answer then has
//       cap: { maxBytes, usedBytes, keptFiles, leftOut, leftOutRecent, note }
//     — `note` is a sentence to show as it is; `cap` is absent when everything
//     fit. A `files` step where nothing at all fits is a 413 with the same `cap`
//     beside `error`, and stores nothing.
//   - grading. His Mac's script drives grading for him (scripts/grade-online.mjs);
//     nobody else has one, so after answering, this grades what is not graded
//     yet of their newest 1,000 hands, newest first (online/lib/gradeRun.ts,
//     gradePending), and carries on in fresh runs until that is done: after
//     the last batch of an upload (batches carry `final: false`, the last one
//     `final: true`; a client that sends no `final` grades after every batch,
//     and the grading lease keeps that to one run at a time),
//     and after a manifest that needs nothing — at most once in ten minutes —
//     so grading that was cut off is finished by a later visit. An account
//     gets a fixed amount of it a day (online/lib/limits.ts).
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
  addUsedToday,
  listHistoryFiles,
  readPayload,
  releaseLease,
  saveHistoryFiles,
  savePayload,
  staleGrades,
  type DataId,
} from '../lib/store'
import { requireAccount } from '../lib/account'
import { afterResponse } from '../lib/afterResponse'
import { GRADE_BUDGET_MS, gradePending } from '../lib/gradeRun'
import { FRIEND_MAX_FILES, FRIEND_UPLOADS_PER_DAY, friendMaxBytes } from '../lib/limits'
import { parseHandFile, parseHistoryDirs, parseTournamentSummary } from '../../server/parser.mjs'
import { sourceKeyOf } from '../../server/analyze.mjs'
import { accountsByHero, capReport, fitMostRecent, isCpText, markOf, megabytes, mergeCpDay, siteOfKey } from '../../src/lib/historyFiles'

const HISTORY = 'history.json.gz'
const DATA = 'data.json.gz'

type Files = Record<string, string>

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

/**
 * A stored GGPoker or CoinPoker file that today's parser reads more hands in than it did when
 * it was sent. Those formats are undocumented, so the parser learns new lines; dropping
 * the same download again is then how the missing hands get in.
 */
const readsMore = (key: string, text: string, handsThen: number | undefined) =>
  handsThen !== undefined && (otherSiteRead(key, text)?.hands.length ?? 0) > handsThen

const entriesOf = (summary: string) => parseTournamentSummary(summary, '')?.entries.length ?? 0

const readsCp = (block: string) => parseHandFile(block, '').hands.length > 0

/** A GGPoker or CoinPoker hands file through today's parser; null for anything else. */
const otherSiteRead = (key: string, text: string) =>
  siteOfKey(key) !== 'winamax' && !key.endsWith('_summary.txt') ? parseHandFile(text, key.slice(key.indexOf('/') + 1)) : null

/**
 * Hands per stored file. Read only for the upload page, which says what was in an
 * upload (`counts: true`), or when files from another site than Winamax are offered: the Mac app syncs often and needs neither.
 */
const storedHands = async (dataId: DataId, keys: string[], counts: boolean): Promise<Map<string, number>> =>
  counts || keys.some(k => siteOfKey(k) !== 'winamax') ? new Map((await listHistoryFiles(dataId)).map(f => [f.file, f.hands])) : new Map()

/** Bytes per stored file: the per-file rows, plus anything only the payload has. */
async function heldBytes(dataId: DataId, stored: Files): Promise<Map<string, number>> {
  const held = new Map((await listHistoryFiles(dataId)).map(f => [f.file, f.bytes]))
  for (const [key, text] of Object.entries(stored)) {
    if (!held.has(key)) held.set(key, Buffer.byteLength(text, 'utf8'))
  }
  return held
}

export default async function handler(req: any, res: any) {
  try {
    if (String(req.method ?? '').toUpperCase() !== 'POST') {
      return res.status(405).json({ error: 'POST only' })
    }
    const { dataId, owner } = requireAccount(req)
    const body = req.body ?? {}

    // ——— whose files are under which account ———
    if (body.accounts === true) {
      const stored = (await readPayload<Files>(dataId, HISTORY)) ?? {}
      return res.status(200).json({ accounts: accountsByHero(stored) })
    }

    // ——— step one: what is missing or has grown ———
    if (body.manifest && typeof body.manifest === 'object') {
      const stored = (await readPayload<Files>(dataId, HISTORY)) ?? {}
      const manifest = body.manifest as Record<string, number>
      const handsOf = await storedHands(dataId, Object.keys(body.manifest), body.counts === true)
      let need: string[] = []
      // Hands in the offered files that are already here unchanged, and how many of them cannot be read
      // (known off Winamax only: those are few enough to read again here).
      let knownHands = 0
      let knownUnread = 0
      for (const [key, size] of Object.entries(manifest)) {
        const have = stored[key]
        const mark = body.marks?.[key]
        if (have === undefined || Buffer.byteLength(have, 'utf8') !== Number(size) || (typeof mark === 'string' && mark !== markOf(have)) || readsMore(key, have, handsOf.get(key))) need.push(key)
        else {
          const read = otherSiteRead(key, have)
          knownHands += read ? read.hands.length + read.unread : handsOf.get(key) ?? 0
          knownUnread += read?.unread ?? 0
        }
      }
      // Ask only for what the account has room for.
      let cap = null
      if (!owner && need.length) {
        const max = friendMaxBytes()
        const held = await heldBytes(dataId, stored)
        const offered = Object.fromEntries(need.map(k => [k, Math.max(0, Number(manifest[k]) || 0)]))
        const fit = fitMostRecent(held, offered, max, Date.now(), FRIEND_MAX_FILES)
        need = fit.keep
        cap = capReport(held, fit, max, FRIEND_MAX_FILES)
      }
      // Nothing to send means nothing new — but maybe grading that was cut
      // off and never carried on. Picked up here, quietly.
      if (
        !owner &&
        !need.length &&
        Object.keys(stored).length &&
        (await acquireLease(dataId, 'grade-kick', 'kick', KICK_EVERY_SECONDS))
      ) {
        gradeLater(dataId)
      }
      return res.status(200).json({ need, known: Object.keys(stored).length, ...(knownHands ? { knownHands, knownUnread } : {}), ...(cap ? { cap } : {}) })
    }

    // ——— step two: take the files and rebuild ———
    const incoming = body.files as Files | undefined
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      return res.status(400).json({ error: 'Send { manifest } or { files }.' })
    }

    const lock = await lockImports(dataId)
    if (!lock) return res.status(409).json(BUSY)
    try {
      return await takeFiles(dataId, owner, incoming, body.final, sentBy(req), res, body.counts === true)
    } finally {
      await releaseLease(dataId, 'import', lock).catch(() => {})
    }
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message ?? err) })
  }
}

/** The Mac app names itself (mac/Sources/Core.swift); anything else is the website. */
const sentBy = (req: any): 'app' | 'site' => (/^Snapfold-Mac\//.test(String(req.headers?.['user-agent'] ?? '')) ? 'app' : 'site')

/** Step two, under the account's import lease: merge, check the cap, rebuild, store. */
async function takeFiles(dataId: DataId, owner: boolean, incoming: Files, final: unknown, via: 'app' | 'site', res: any, counts: boolean) {
  // Read inside the lease: a copy read before it could predate the upload
  // that held it, and writing that back would drop its files.
  const stored = (await readPayload<Files>(dataId, HISTORY)) ?? {}

  const handsOf = await storedHands(dataId, Object.keys(incoming), false)
  const reread: string[] = []
  let texts: [string, string][] = []
  let seenBefore = 0 // hands in files that bring nothing: what the upload is told it held
  let unreadBefore = 0
  for (const [key, sent] of Object.entries(incoming)) {
    // The key becomes a storage path and a hand id's file field, so it is
    // checked rather than trusted.
    if (typeof sent !== 'string' || key.includes('..') || key.startsWith('/')) continue
    let text = siteOfKey(key) === 'coinpoker' && isCpText(stored[key] ?? '') ? mergeCpDay(stored[key], sent, readsCp) : sent
    // CoinPoker's log forgets its oldest days, so a result sent again can have lost an entry.
    if (siteOfKey(key) === 'coinpoker' && key.endsWith('_summary.txt') && stored[key] && entriesOf(stored[key]) > entriesOf(sent)) text = stored[key]
    if (stored[key] !== text) texts.push([key, text])
    else if (readsMore(key, text, handsOf.get(key))) {
      texts.push([key, text])
      reread.push(key)
    } else if (counts) {
      const read = otherSiteRead(key, sent)
      seenBefore += read ? read.hands.length + read.unread : 0
      unreadBefore += read?.unread ?? 0
    }
  }
  // The last batch can bring nothing new and still be the one that was to start
  // the grading of those before it.
  const gradeEarlierBatches = () => !owner && final === true && gradeLater(dataId)
  if (!texts.length) {
    gradeEarlierBatches()
    return res.status(200).json({ added: 0, note: 'nothing changed', ...(seenBefore ? { seenHands: seenBefore, unreadHands: unreadBefore, unread: unreadBefore } : {}) })
  }

  if (!owner && (await addUsedToday(dataId, 'uploads', 1)) > FRIEND_UPLOADS_PER_DAY) {
    gradeEarlierBatches()
    return res.status(429).json({
      error: `That is more than ${FRIEND_UPLOADS_PER_DAY} uploads today, which is the limit. These hands were not added; everything already saved is still there. Try again tomorrow.`,
    })
  }

  let cap = null
  if (!owner) {
    // Chosen before any of it is written, with this upload's files in place of
    // the rows they replace.
    const max = friendMaxBytes()
    const held = await heldBytes(dataId, stored)
    const offered = Object.fromEntries(texts.map(([key, text]) => [key, Buffer.byteLength(text, 'utf8')]))
    const fit = fitMostRecent(held, offered, max, Date.now(), FRIEND_MAX_FILES)
    cap = capReport(held, fit, max, FRIEND_MAX_FILES)
    if (!fit.keep.length) {
      gradeEarlierBatches()
      const total = [...new Map([...held, ...Object.entries(offered)]).values()].reduce((n, b) => n + b, 0)
      return res.status(413).json({
        error: total <= max && cap ? cap.note : `That would make your history ${megabytes(total)}, and an account can hold ${megabytes(max)}. Nothing was added; everything already saved is still there.`,
        bytes: total,
        maxBytes: max,
        cap,
      })
    }
    const keep = new Set(fit.keep)
    texts = texts.filter(([key]) => keep.has(key))
  }

  // Hands and results that could not be read, so the upload can say so.
  let unread = unreadBefore
  let unreadHands = unreadBefore
  let seenHands = seenBefore // every hand in these files, read or not
  const ids = new Set<string>()
  const changed = texts.map(([key, text]) => {
    const name = key.slice(key.indexOf('/') + 1)
    const summary = name.endsWith('_summary.txt')
    const read = summary ? null : parseHandFile(text, name)
    // What was sent, which is less than what is stored when a day was merged.
    const was = read && incoming[key] !== text ? parseHandFile(incoming[key], name) : read
    if (was) {
      unreadHands += was.unread
      seenHands += was.hands.length + was.unread
      if (counts) for (const h of was.hands) ids.add(h.id)
    }
    unread += was ? was.unread : parseTournamentSummary(text, name) ? 0 : 1
    return {
      file: key,
      text,
      sourceKey: sourceKeyOf(Buffer.from(text, 'utf8')),
      hands: read?.hands.length ?? 0,
    }
  })
  for (const [key, text] of texts) stored[key] = text

  // Which of these hands are new. By id: the total also grows when an older file
  // is read better than it was, and those hands were not in this upload.
  if (ids.size) for (const h of (await readPayload<{ hands: { id: string }[] }>(dataId, DATA))?.hands ?? []) ids.delete(h.id)
  const data = reparse(stored)
  await writePayload(dataId, HISTORY, stored, { via }) // `via` is what the admin page shows as the last upload
  // One row per changed file too: the server grades from history_files,
  // never from the payload above — see online/lib/store.ts.
  await staleGrades(dataId, reread) // first: once the new count is saved, nothing would ask for this again
  await saveHistoryFiles(dataId, changed)
  await writePayload(dataId, DATA, data, { hands: data.hands.length, tournaments: data.tournaments.length })

  // His Mac grades his. Anyone else's upload is graded here, after the
  // answer — once per upload when the client marks its last batch.
  const grading = !owner && (typeof final === 'boolean' ? final : true) && gradeLater(dataId)

  return res.status(200).json({
    added: texts.length,
    files: Object.keys(stored).length,
    hands: data.hands.length,
    tournaments: data.tournaments.length,
    duplicates: data.duplicates,
    unread,
    ...(counts ? { unreadHands, seenHands, newHands: data.hands.filter((h: { id: string }) => ids.has(h.id)).length } : {}),
    ...(owner ? {} : { grading }),
    ...(cap ? { cap } : {}),
  })
}

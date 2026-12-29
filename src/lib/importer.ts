// Sending Winamax hand histories to the hosted app: a dropped folder, zip or .txt
// files (readDrop), or the same from a button (readPicked).
//
// Only what somebody hands over is read, once. This used to remember a folder and
// re-read it on every refresh; browsers refuse the folder Winamax keeps its hands
// in, so that never worked for most people. The Mac app (mac/) is that job now.

import { cpDays, ggKey, heroInText, isCpText, markOf, mergeCpDay, pairOf, siteOfKey } from './historyFiles'
import { errorSaid } from './errorSaid'
import { SITES, type Site } from './site'

export interface ImportResult {
  scanned: number
  sent: number
  hands?: number
  tournaments?: number
  note?: string
  /** The site the sent files came from; when there were several, the one with the most files. */
  site?: Site
  /** Hands or results in those files that the server could not read. */
  unread?: number
  /** Hands in everything handed over: new to the account, already there, and not readable. */
  counts?: { total: number; added: number; already: number; unread: number; /** Of `unread`, those in files sent just now. */ unreadSent: number; /** Tournament results sent just now and read. */ results: number }
  /** The server started grading them. Not so for the owner's account, which his Mac grades. */
  grading?: boolean
  /** Set when the account's size limit left files out: the server's own sentence. */
  capNote?: string
}

/** A .txt somebody handed over, however they did it. */
export interface Found {
  /** The folders above it, outermost first; empty for a loose file. */
  trail: string[]
  name: string
  size: number
  /** The first part of the text — enough to hold the first hand. */
  head(): Promise<string>
  text(): Promise<string>
}

const fromFile = (file: File, trail: string[]): Found => ({
  trail,
  name: file.name,
  size: file.size,
  head: () => file.slice(0, 65_536).text(),
  text: () => file.text(),
})

/** More than any Winamax folder holds: someone dropped their whole disk. */
const MAX_FILES = 100_000
const TOO_MANY = 'That folder is far too big. Drop only the folder with your hands.'

/**
 * Which account a file belongs to, from the folders above it.
 *
 * Winamax stores hands at `accounts/<account>/history/<file>.txt`, and the
 * account is part of a file's identity — two accounts can hold a tournament of
 * the same name, and the store keys on `<account>/<file>`. So the account has to
 * survive being read through whatever folder he happened to choose.
 *
 * Only a `history` folder says which folder is the account: the one above it. A
 * bare `history`, a renamed copy or a loose file gives no such thing, and that is
 * null — never the name of whatever folder it was in, which would store the same
 * file twice under two names. nameFiles() then reads the player out of the file.
 */
export function accountFor(trail: string[]): string | null {
  const i = trail.lastIndexOf('history')
  return i > 0 ? trail[i - 1] : null
}

/** An account name the server will take as a key: no separators, no `..`. */
const asFolder = (name: string) => name.replace(/[/\\]/g, '_').replace(/\.\./g, '__')

/**
 * Give every file the key the store knows it by: `<account>/<file>`.
 *
 * From its folders when they say. When they do not, from the player named inside
 * the file, which is what Winamax calls the account folder. `accounts` is asked
 * for then: the folder that player's files are ALREADY stored under, so a file
 * the account holds keeps its name even if that folder was called something else.
 * A file from another player never lands on top of one with the same file name.
 *
 * A file that names nobody (he was dealt no hand in it) takes the name from its
 * tournament's other file, then from its folder if everything there agrees.
 * Failing that it is not sent, and is counted in `skipped`.
 */
export async function nameFiles(
  found: Found[],
  accounts: () => Promise<Record<string, string>>
): Promise<{ files: Record<string, Found>; skipped: number }> {
  const files: Record<string, Found> = {}
  const put = (account: string, f: Found) => {
    const key = `${asFolder(account)}/${f.name}`
    // The same file twice in one drop: Winamax only appends, so longer is newer.
    if (!files[key] || files[key].size < f.size) files[key] = f
  }

  const bare: { f: Found; hero: string | null; dir: string; pair: string }[] = []
  let skipped = 0
  const cp = new Map<string, string>()
  for (const f of found) {
    const gg = /^GG\d{8}/.test(f.name) ? ggKey(f.name, await f.head()) : null
    if (gg) {
      if (!files[gg] || files[gg].size < f.size) files[gg] = f
      continue
    }
    // Winamax's names all start with a date. Asked first, or a CoinPoker file in a folder called history would pass for one.
    if (!/^\d{8}_/.test(f.name) && isCpText(await f.head())) {
      for (const [key, text] of Object.entries(cpDays(await f.text()))) cp.set(key, cp.has(key) ? mergeCpDay(cp.get(key)!, text) : text)
      continue
    }
    const account = accountFor(f.trail)
    if (account) {
      put(account, f)
      continue
    }
    const head = await f.head()
    if (!head.includes('Winamax Poker - ')) continue // some other .txt
    const dir = f.trail.join('/')
    bare.push({ f, hero: heroInText(head), dir, pair: `${dir}/${pairOf(f.name)}` })
  }
  for (const [key, text] of cp) {
    const read = async () => text
    files[key] = { trail: [], name: key.slice(key.indexOf('/') + 1), size: new TextEncoder().encode(text).length, head: read, text: read }
  }
  if (!bare.length) return { files, skipped }

  const byPair = new Map<string, string>()
  const byDir = new Map<string, Set<string>>()
  for (const { hero, dir, pair } of bare) {
    if (!hero) continue
    byPair.set(pair, hero)
    byDir.set(dir, (byDir.get(dir) ?? new Set<string>()).add(hero))
  }
  const known = byPair.size ? await accounts() : {}
  for (const { f, hero, dir, pair } of bare) {
    const there = byDir.get(dir)
    const player = hero ?? byPair.get(pair) ?? (there?.size === 1 ? [...there][0] : null)
    if (player) put(Object.hasOwn(known, player) ? known[player] : player, f)
    else skipped++
  }
  return { files, skipped }
}

/** The .txt files inside a zip, as if its folders had been dropped. */
async function unzip(file: File): Promise<Found[]> {
  const { readZip } = await import('./zip')
  return (await readZip(file)).map(z => ({
    trail: z.path.slice(0, -1),
    name: z.path[z.path.length - 1],
    size: z.size,
    head: z.head,
    text: z.text,
  }))
}

const isZip = (name: string) => /\.zip$/i.test(name)

/** What a file or folder button gave: a zip, loose .txt files, or a whole folder. */
export async function readPicked(files: File[]): Promise<Found[]> {
  const out: Found[] = []
  for (const file of files) {
    // "accounts/novaplays/history/x.txt" from a folder button; empty from a file one.
    const trail = (file.webkitRelativePath || file.name).split('/').slice(0, -1)
    if (file.name.endsWith('.txt')) out.push(fromFile(file, trail))
    else if (!trail.length && isZip(file.name)) out.push(...(await unzip(file)))
  }
  return out
}

/**
 * What was dropped on the page: folders, zips, loose .txt files, or a mix.
 *
 * webkitGetAsEntry is the one way to read a dropped folder that Chrome, Safari
 * and Firefox share. The browser empties the drop as soon as the event handler
 * returns, so every entry is taken before the first await.
 */
export async function readDrop(drop: DataTransfer): Promise<Found[]> {
  const entries = [...drop.items].map(i => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e)
  const out: Found[] = []
  let seen = 0
  const walk = async (entry: FileSystemEntry, trail: string[]): Promise<void> => {
    if (++seen > MAX_FILES) throw new Error(TOO_MANY)
    if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      for (;;) {
        // A hundred or so at a time; an empty answer is the end.
        const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no))
        if (!some.length) return
        for (const child of some) await walk(child, [...trail, entry.name])
      }
    }
    const zip = !trail.length && isZip(entry.name)
    if (!zip && !entry.name.endsWith('.txt')) return
    const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no))
    out.push(...(zip ? await unzip(file) : [fromFile(file, trail)]))
  }
  for (const entry of entries) await walk(entry, [])
  return out
}

/**
 * Send whatever the server does not already have.
 *
 * Two round trips: sizes first, then only the files that moved. Winamax appends
 * to a tournament's file while it is being played, so a file already sent can
 * legitimately come back bigger — size is what notices that, and re-sending the
 * whole file is what handles it.
 *
 * An account with a size limit is asked only for the files that fit; which ones
 * is the server's decision (online/functions/import.ts), and `capNote` says so.
 */
export async function sendFiles(found: Found[]): Promise<ImportResult> {
  const { files, skipped } = await nameFiles(found, async () => (await post({ accounts: true })).accounts ?? {})
  const names = Object.keys(files)
  if (!names.length) {
    return {
      scanned: 0,
      sent: 0,
      note: skipped
        ? 'Those files do not say which player they belong to. Drop the folder with your Winamax name instead.'
        : 'No Winamax, GGPoker or CoinPoker hands found there.',
    }
  }

  const manifest: Record<string, number> = {}
  for (const [key, file] of Object.entries(files)) manifest[key] = file.size

  const marks: Record<string, string> = {}
  for (const key of names) if (siteOfKey(key) === 'coinpoker') marks[key] = markOf(await files[key].text())

  const plan = await post({ manifest, marks, counts: true })
  const need: string[] = plan.need ?? []
  let capNote: string | undefined = plan.cap?.note
  const known: number = plan.knownHands ?? 0
  const knownUnread: number = plan.knownUnread ?? 0
  const site = mostlyFrom(names)
  if (!need.length) {
    return { scanned: names.length, sent: 0, note: capNote ? undefined : 'Already up to date.', capNote, site, counts: { total: known, added: 0, already: known - knownUnread, unread: knownUnread, unreadSent: 0, results: 0 } }
  }

  // Batched, because a serverless request body has a ceiling and a season's
  // history will eventually exceed it. Small enough to stay well under, large
  // enough that a normal night is one round trip.
  const LIMIT = 3_000_000
  let sent = 0
  let unread = 0
  let unreadHands = knownUnread
  let seen = 0
  let added = 0
  const results = need.filter(k => k.endsWith('_summary.txt')).length
  let last: any = null
  let grading = false
  let batch: Record<string, string> = {}
  let bytes = 0
  const flush = async (final: boolean) => {
    const answer = await post({ files: batch, final, counts: true })
    // The limit can still bite here: another upload took the room meanwhile.
    if (answer.cap) capNote = answer.cap.note
    sent += Object.keys(batch).length - (answer.cap?.leftOut ?? 0)
    if (answer.hands != null) last = answer
    grading ||= !!answer.grading
    unread += answer.unread ?? 0
    unreadHands += answer.unreadHands ?? 0
    seen += answer.seenHands ?? 0
    added += answer.newHands ?? 0
    batch = {}
    bytes = 0
  }
  for (const key of need) {
    const text = await files[key].text()
    if (bytes && bytes + text.length > LIMIT) await flush(false)
    batch[key] = text
    bytes += text.length
  }
  await flush(true)

  return {
    scanned: names.length,
    sent,
    hands: last?.hands,
    grading,
    tournaments: last?.tournaments,
    unread,
    counts: { total: known + seen, added, already: Math.max(0, known + seen - added - unreadHands), unread: unreadHands, unreadSent: unreadHands - knownUnread, results: Math.max(0, results - (unread - (unreadHands - knownUnread))) },
    site: mostlyFrom(need),
    capNote,
  }
}

const mostlyFrom = (keys: string[]): Site => {
  const count = (s: Site) => keys.filter(k => siteOfKey(k) === s).length
  return SITES.reduce((most, s) => (count(s) > count(most) ? s : most))
}

async function post(body: unknown): Promise<any> {
  const res = await fetch('/api/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  // 413 with a `cap` is "none of these fit", which is an answer, not a failure.
  if (!res.ok && !json.cap) throw new Error(errorSaid(json, res.status) || `Import failed (HTTP ${res.status})`)
  return json
}

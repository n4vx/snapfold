// Picking the Winamax folder once, and re-reading it on every refresh after.
//
// Only matters on the hosted app. The local server has the folder on its own disk
// and watches it; a browser cannot, and cannot be given a path either. What it can
// be given is a directory *handle* — and a handle survives being stored in
// IndexedDB, so the folder is chosen once and re-read with a click from then on.
//
// Chromium only: Safari and Firefox have no showDirectoryPicker. There, `canPick`
// is false and the app says so rather than offering a button that does nothing.
//
// Nothing here runs unless the app is hosted, and nothing here changes what the
// Refresh button means — it still refreshes. It just has more to do first.

const DB = 'snapfold'
const STORE = 'handles'
const KEY = 'history-folder'

/** Whether this browser can hold on to a folder at all. */
export const canPick = typeof (globalThis as any).showDirectoryPicker === 'function'

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await idb()
  return new Promise(resolve => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key)
    req.onsuccess = () => resolve((req.result as T) ?? null)
    req.onerror = () => resolve(null)
  })
}

async function idbPut(key: string, value: unknown): Promise<void> {
  const db = await idb()
  await new Promise<void>(resolve => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
  })
}

/** The stored folder, if one was chosen and permission still stands. */
export async function savedFolder(): Promise<any | null> {
  if (!canPick) return null
  const handle = await idbGet<any>(KEY)
  if (!handle) return null
  try {
    // Browsers drop the grant between sessions and hand it back on a gesture, so
    // "not granted" is the normal state on a fresh visit, not a failure.
    const state = await handle.queryPermission?.({ mode: 'read' })
    return state === 'granted' || state === 'prompt' ? handle : null
  } catch {
    return null
  }
}

/**
 * Ask for the folder. Must be called from a click — browsers require a gesture.
 *
 * Chrome refuses some folders outright, and Winamax's is one of them: anything
 * under ~/Library is answered with "can't open this folder because it contains
 * system files". There is no flag and no workaround from a page, so the useful
 * thing to do is name the alternative rather than repeat the browser's wording.
 */
export async function pickFolder(): Promise<any | null> {
  if (!canPick) return null
  try {
    const handle = await (globalThis as any).showDirectoryPicker({ id: 'winamax-history', mode: 'read' })
    await idbPut(KEY, handle)
    return handle
  } catch (err: any) {
    // AbortError is him closing the dialog, which is not a failure.
    if (err?.name === 'AbortError') return null
    throw new Error(
      "Chrome would not open that folder — it refuses some folders Winamax keeps its files in. " +
        'Copy your account folder (the one named after you) to your Desktop, then choose the copy here.'
    )
  }
}

/** Re-grant if the browser has let the permission lapse. Also needs a gesture. */
async function ensureRead(handle: any): Promise<boolean> {
  const state = await handle.queryPermission?.({ mode: 'read' })
  if (state === 'granted') return true
  const asked = await handle.requestPermission?.({ mode: 'read' })
  return asked === 'granted'
}

export interface ImportResult {
  scanned: number
  sent: number
  hands?: number
  tournaments?: number
  note?: string
}

/**
 * Which account a file belongs to, from the folders above it.
 *
 * Winamax stores hands at `accounts/<account>/history/<file>.txt`, and the
 * account is part of a file's identity — two accounts can hold a tournament of
 * the same name, and the store keys on `<account>/<file>`. So the account has to
 * survive being read through whatever folder he happened to choose.
 *
 * The trail includes the chosen folder's own name, which is what makes picking
 * one account folder work as well as picking `accounts`. Picking a bare `history`
 * folder cannot work — the account is the folder above it, and the browser gives
 * no way to look upward — so that returns null and is reported rather than
 * guessed. Guessing would key the same files twice under two different names.
 */
export function accountFor(trail: string[]): string | null {
  const i = trail.lastIndexOf('history')
  if (i > 0) return trail[i - 1]
  if (i === 0) return null // picked the history folder itself; the account is above it
  return trail.length ? trail[trail.length - 1] : null
}

/** Every .txt under the chosen folder, keyed the way the store keys them. */
async function collect(dir: any, trail: string[] = [dir.name]): Promise<Record<string, File>> {
  const out: Record<string, File> = {}
  for await (const [name, entry] of dir.entries()) {
    if (entry.kind === 'directory') {
      Object.assign(out, await collect(entry, [...trail, name]))
      continue
    }
    if (!name.endsWith('.txt')) continue
    const account = accountFor(trail)
    if (!account) {
      throw new Error(
        'Choose the "accounts" folder (the one holding your account names), not a "history" folder inside it.'
      )
    }
    out[`${account}/${name}`] = await entry.getFile()
  }
  return out
}

/**
 * Send whatever the server does not already have.
 *
 * Two round trips: sizes first, then only the files that moved. Winamax appends
 * to a tournament's file while it is being played, so a file already sent can
 * legitimately come back bigger — size is what notices that, and re-sending the
 * whole file is what handles it.
 */
export async function syncFolder(handle: any): Promise<ImportResult> {
  if (!(await ensureRead(handle))) throw new Error('Permission to read the folder was declined.')

  const files = await collect(handle)
  const names = Object.keys(files)
  if (!names.length) {
    return { scanned: 0, sent: 0, note: 'No .txt files found in that folder.' }
  }

  const manifest: Record<string, number> = {}
  for (const [key, file] of Object.entries(files)) manifest[key] = file.size

  const plan = await post({ manifest })
  const need: string[] = plan.need ?? []
  if (!need.length) return { scanned: names.length, sent: 0, note: 'Already up to date.' }

  // Batched, because a serverless request body has a ceiling and a season's
  // history will eventually exceed it. Small enough to stay well under, large
  // enough that a normal night is one round trip.
  const LIMIT = 3_000_000
  let sent = 0
  let last: any = null
  let batch: Record<string, string> = {}
  let bytes = 0
  for (const key of need) {
    const text = await files[key].text()
    if (bytes && bytes + text.length > LIMIT) {
      last = await post({ files: batch, final: false })
      batch = {}
      bytes = 0
    }
    batch[key] = text
    bytes += text.length
    sent++
  }
  if (Object.keys(batch).length) last = await post({ files: batch })

  return {
    scanned: names.length,
    sent,
    hands: last?.hands,
    tournaments: last?.tournaments,
  }
}

async function post(body: unknown): Promise<any> {
  const res = await fetch('/api/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || `Import failed (HTTP ${res.status})`)
  return json
}

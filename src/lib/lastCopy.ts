// What this browser was shown last time, on screen before the server answers.
//
// The database sleeps after a few minutes without a request, and waking it has
// taken nine seconds (29 Dec 2026), with "Reading your hands…" on screen the
// whole time, usually to be told nothing had changed. So the page opens on the
// last copy and asks the server behind it.
//
// The two big payloads are already in the browser's own HTTP cache (they are
// sent `no-cache`, "keep it but ask", see online/lib/send.ts), so they are read
// from there, not stored twice. The two small lists that change grades are sent
// `no-store`, so they are kept here: without them the first screen would show
// counts that ignore the grades he changed.
//
// Only for whoever is logged in on this browser: logging out, or the server
// saying so, forgets it. An upload forgets it too, since "Open my hands" must
// not open on the hands from before.
const MARK = 'snapfold.lastCopy'
const small = (name: string) => `${MARK}.${name}`
const SMALL = ['verdicts', 'solves'] as const
export type SmallList = (typeof SMALL)[number]

const store = (): Storage | null => {
  try {
    return window.localStorage
  } catch {
    return null // blocked: the page simply waits for the server, as it used to
  }
}

/** The server has just answered this browser with his hands. */
export function rememberCopy() {
  try {
    store()?.setItem(MARK, '1')
  } catch {
    /* full: no early screen next time */
  }
}

export function forgetCopy() {
  const s = store()
  s?.removeItem(MARK)
  for (const name of SMALL) s?.removeItem(small(name))
}

const known = () => store()?.getItem(MARK) === '1'

/** The browser's own copy of an address, however old. Never touches the network. Null when there is none. */
export async function lastCopy(url: string): Promise<Response | null> {
  if (!known()) return null
  try {
    const res = await fetch(url, { cache: 'only-if-cached', mode: 'same-origin' })
    return res.ok ? res : null
  } catch {
    return null
  }
}

export function keepList(name: SmallList, items: unknown[]) {
  try {
    store()?.setItem(small(name), JSON.stringify(items))
  } catch {
    store()?.removeItem(small(name)) // an old list is worse than none
  }
}

export function lastList<T>(name: SmallList): T[] {
  if (!known()) return []
  try {
    const v = JSON.parse(store()?.getItem(small(name)) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

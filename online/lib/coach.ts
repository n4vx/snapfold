// The coach, hosted — by giving the existing coach a filesystem rather than
// rewriting it around not having one.
//
// server/coach/ is 1,900 lines of memory, tools, agent and search, all of it
// reading and writing files under .coach/. The obvious move is to port it to a
// database. The better one is to notice that memory.mjs already reads its root from
// COACH_DIR, and that a serverless sandbox has exactly one writable directory.
//
// So on a cold start the coach's memory is unpacked from Postgres into
// /tmp/coach, and every module above it runs unmodified. The coach that answers
// here is the coach that answers on his laptop — same tools, same persona, same
// journal, same rules about what may be written down. That is rule 02 applied to
// the part of the app where a second implementation would do the most damage,
// because the coach's memory is the one thing here that cannot be recomputed.
//
// Writes go back the other way: whatever changed under /tmp is re-uploaded after
// the request that changed it.
//
// ONE ACCOUNT AT A TIME. The coach's modules read one directory, fixed when
// memory.mjs first loads, and everything held here — the tree in /tmp, its
// stamp, the search index, the hands and reports handed to the coach — belongs
// to whichever account last used it. So an instance serves one account's coach
// at a time: withCoach(dataId, …) waits until no request of another account is
// inside, and on a change of account empties /tmp/coach and forgets everything
// held before hydrating the new account's memory from its own rows. Requests of
// the same account still overlap, as they always did. Every read and write of
// storage below names the account, and persistCoach refuses to save a tree on
// behalf of an account that is not the one holding it — the failure this
// prevents is one person's journal saved into another's rows.
import fs from 'node:fs'
import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'

import { listSolves, readPayload, readPayloadMeta, readSolve, solvesStamp } from './store'
import { coachTreeStamp, loadTree, OWNER_DATA_ID, saveChanged, type CoachFiles, type DataId } from './store'
import * as engineModule from './engine'
import { readCookie } from './session'
import { onSite, pickSite, SITE_COOKIE, type Site } from '../../src/lib/site'
import { collectSolves, pollSolve, startSolve } from './solveRun'

/**
 * Where the coach's memory lives while this instance is warm.
 *
 * memory.mjs computes its root once, from this variable, the first time it is
 * loaded — so this has to be set before that happens. It is, because every coach
 * module below is reached through `await import(...)` inside a function, and
 * esbuild wraps those in lazy initialisers that do not run until first use.
 * Checked in the built bundle rather than assumed: memory.mjs comes out inside an
 * `__esm()` closure, not at the top level.
 *
 * The fallback in memory.mjs is <repo>/.coach, which on a serverless instance
 * resolves under /var/task and is read-only — so getting this wrong fails loudly
 * at the first write rather than quietly losing his journal.
 */
const COACH_DIR = process.env.COACH_DIR || '/tmp/coach'
process.env.COACH_DIR = COACH_DIR
const MARKER = '.hydrated'

// ———————————————————————————————————————————————————————— the account gate

/** The account whose memory /tmp/coach and every cache below hold, or null for none yet. */
let heldAccount: DataId | null = null
/** Requests of heldAccount currently inside withCoachAccount. */
let inside = 0
/**
 * Requests waiting to get in: of another account (until `inside` reaches zero),
 * or of the holder's own account held back while another account waits.
 */
let waiting: { dataId: DataId; wake: () => void }[] = []

/** How long a request waits for the coach before it is told the coach is busy. */
export const COACH_WAIT_MS = 20_000

/** Waited COACH_WAIT_MS and the coach was still serving someone else: answer 503. */
export class CoachBusyError extends Error {
  readonly status = 503
  constructor() {
    super('The coach is busy — try again in a moment.')
  }
}

/** The status a coach route answers an error with: 503 for busy, else 500. */
export const coachErrorStatus = (err: unknown): number => (err instanceof CoachBusyError ? 503 : 500)

/**
 * Whether a request of `dataId` may go in now. With nobody inside, anyone.
 * Otherwise only the holder's account — and not even that once another
 * account is waiting: without that drain, a holder whose requests overlap
 * keeps `inside` above zero forever and the other account never gets in.
 */
const mayEnter = (dataId: DataId) =>
  inside === 0 || (heldAccount === dataId && !waiting.some(w => w.dataId !== heldAccount))
/** The switch to heldAccount: requests of the same account wait for it too. */
let switched: Promise<void> = Promise.resolve()

/**
 * Forget the previous account entirely: the files, the search index over them,
 * and every stamp and payload held in this module. Runs only with nobody inside.
 */
async function switchAccount(): Promise<void> {
  try {
    const search = await import('../../server/coach/search.mjs')
    search.close()
  } catch {
    /* never opened */
  }
  fs.rmSync(COACH_DIR, { recursive: true, force: true })
  fs.mkdirSync(COACH_DIR, { recursive: true })
  heldStamp = null
  indexedTree = null
  cachedData = EMPTY_DATA()
  perSite = { from: null, bySite: new Map() }
  cachedReports = {}
  heldAt = null
}

/**
 * Run `fn` with this instance's coach holding `dataId`'s memory — and no other
 * account's request able to change that until it returns.
 *
 * The check-and-claim below is synchronous, so two requests cannot both see
 * the gate free and claim it for different accounts. A request that cannot get
 * in within `waitMs` (COACH_WAIT_MS) throws CoachBusyError, which the routes
 * answer 503: a turn can take a minute, and a request hung behind it until the
 * platform kills it is worse than "try again". The very first request an
 * instance serves switches too: /tmp can outlive a process, and what is in it
 * is nobody's until this module put it there.
 */
export async function withCoachAccount<T>(
  dataId: DataId,
  fn: () => Promise<T>,
  { waitMs = COACH_WAIT_MS }: { waitMs?: number } = {}
): Promise<T> {
  if (!dataId) throw new Error('coach: no account')
  const deadline = Date.now() + waitMs
  while (!mayEnter(dataId)) {
    const left = deadline - Date.now()
    if (left <= 0) throw new CoachBusyError()
    await new Promise<void>(resolve => {
      const me = {
        dataId,
        wake: () => {
          clearTimeout(timer)
          resolve()
        },
      }
      const timer = setTimeout(() => {
        // Gone from the queue — and if it was the account the holder was
        // draining for, the holder's own held-back requests may go in now:
        // everyone still waiting looks again.
        const rest = waiting.filter(w => w !== me)
        waiting = []
        for (const w of rest) w.wake()
        resolve()
      }, left)
      waiting.push(me)
    })
  }
  if (heldAccount !== dataId) {
    heldAccount = dataId
    switched = switchAccount().catch(err => {
      // Half-switched is unsafe to use: make the next request switch again.
      heldAccount = null
      throw err
    })
  }
  inside++
  try {
    await switched
    return await fn()
  } finally {
    inside--
    if (inside === 0) {
      const wake = waiting
      waiting = []
      for (const w of wake) w.wake()
    }
  }
}

/** Throws unless `dataId` is the account inside the gate right now. */
function assertHeld(dataId: DataId) {
  if (!dataId || heldAccount !== dataId || inside === 0) {
    throw new Error(`coach: memory of ${String(dataId)} used outside its own withCoach`)
  }
}

/**
 * What came out of storage, only if it is actually a coach memory tree.
 *
 * A plain object of path → text, where every path looks like a relative path.
 * Anything else is refused loudly instead of unpacked, because the failure it
 * guards against already happened once: an upload wrote the comparison snapshot —
 * an array of [path, text] pairs — in place of the file map, and an array is a
 * perfectly good object whose keys are "0", "1", "2". Hydration would have
 * cheerfully written files with those names over the coach's memory.
 *
 * Refusing means the coach starts empty and says so, which is recoverable. The
 * alternative corrupts the one thing here that cannot be recomputed.
 */
function readCoachFiles(raw: unknown): CoachFiles {
  if (!raw || typeof raw !== 'object') return {}
  if (Array.isArray(raw)) throw new Error('coach memory in storage is an array, not a file map — refusing to unpack it')
  const entries = Object.entries(raw as Record<string, unknown>)
  const bad = entries.filter(([k, v]) => typeof v !== 'string' || /^\d+$/.test(k))
  if (bad.length) {
    throw new Error(
      `coach memory in storage is not a file map (${bad.length}/${entries.length} bad entries, e.g. "${bad[0][0]}") — refusing to unpack it`
    )
  }
  return Object.fromEntries(entries) as CoachFiles
}

let hydrating: Promise<void> | null = null
/**
 * The stored tree's stamp as this instance last read or wrote it — see
 * coachTreeStamp in ./store.
 *
 * Every coach request used to read the whole coach_files table to hydrate,
 * the thread list and the Lessons page included, almost always to find what
 * the warm instance already held — and Postgres transfer is metered: Neon's
 * free plan suspended the project once already. Now a request asks for the
 * stamp, a few dozen bytes, and reads the tree only when it moved. Null when
 * nothing has been read yet.
 */
let heldStamp: string | null = null
/** The notebook as it was when the search index was last built. */
let indexedTree: string | null = null

/**
 * Unpack the coach's memory out of storage, and keep doing it when storage moves.
 *
 * This used to hydrate once per instance and never again, which is wrong in a way
 * that reads as working: an instance that unpacked /tmp at ten o'clock served the
 * coach's memory as of ten o'clock for as long as it stayed warm. A conversation
 * written by one instance was invisible to every other instance already running —
 * which is exactly what "I clicked, refreshed, clicked again, and my conversation
 * was gone" looks like from the outside.
 *
 * Worse than losing the display: a stale instance that later *wrote* would upload
 * its stale tree over the top, and the newer conversation would be gone for real.
 *
 * So hydration merges: files from storage are written, and a file that exists
 * here but not there is left alone. A conversation this instance has just had
 * cannot be deleted by a copy of storage that predates it.
 *
 * Deletion is handled where deletion belongs: deleteThread removes the file and
 * persists immediately, so an intentional delete still propagates. What cannot
 * happen any more is an accidental one.
 *
 * That last paragraph was only true of deletions made THROUGH this instance. A
 * file removed from storage anywhere else — another instance, a script, a hand
 * edit — came straight back, because merging writes what storage has and never
 * removes what it does not. Worse, the resurrected file went back UP on the next
 * persist, so a delete undid itself and looked like the delete had silently
 * failed. Found deleting a note and watching it reappear.
 *
 * So hydration also prunes — but only
 * files older than the marker written by the previous hydrate. A file this
 * instance created since then has not reached storage yet, and its absence there
 * means "not saved", never "deleted". That is the same never-destroy-on-a-stale-
 * read rule as above, applied to the one case that can be decided safely.
 */
/**
 * Rebuild the search index over what was just unpacked.
 *
 * The hosted coach could not search its own memory. `index.db` is derived and is
 * deliberately not stored — the local server rebuilds it at boot
 * (`registerCoachRoutes`) and the scripts rebuild it on demand, but nothing here
 * ever did. `open()` creates the table if it is missing, so every query ran
 * against an empty one and returned nothing: no error, no empty-index warning,
 * just a coach whose `recall` had been answering "found nothing" to every
 * question since the day it was hosted.
 *
 * Which is the real reason it denied advice it had given. It was not that it
 * failed to look — on this side there was nothing to find.
 *
 * After hydration, not before: the index is derived from the files, and every
 * hydrate replaces them. Cheap at this scale — the whole notebook is a hundred
 * documents — and failure is survivable, because a coach that cannot search is
 * still a coach, while one that will not answer is not.
 */
async function buildIndex(): Promise<boolean> {
  try {
    const { reindex } = await import('../../server/coach/search.mjs')
    reindex()
    return true
  } catch (err: any) {
    console.error('coach: could not build the notebook index —', err?.message ?? err)
    return false
  }
}

export function hydrateCoach(dataId: DataId): Promise<void> {
  assertHeld(dataId)
  if (hydrating) return hydrating
  hydrating = (async () => {
    try {
      fs.mkdirSync(COACH_DIR, { recursive: true })
      // Asked before reading, so a write landing in between leaves the older
      // stamp held: the next request sees a stamp it does not hold and reads
      // again. Reading once too often is the only way this can be wrong.
      const stamp = await coachTreeStamp(dataId)
      if (stamp !== null && stamp === heldStamp) {
        // Storage has not moved since this instance last read or wrote it, so
        // there is nothing to merge and nothing to prune. The marker still
        // moves, as it did when every request read the tree: it is what tells
        // the next real hydrate which local files storage has already seen.
        fs.writeFileSync(path.join(COACH_DIR, MARKER), new Date().toISOString())
        await reindexIfMoved()
        return
      }
      const files = readCoachFiles(await loadTree(dataId))
      for (const [rel, body] of Object.entries(files)) {
        // A key from storage becomes a path here, so it is checked rather than
        // trusted: anything climbing out of COACH_DIR is dropped.
        const full = path.join(COACH_DIR, rel)
        if (!full.startsWith(COACH_DIR + path.sep)) continue
        fs.mkdirSync(path.dirname(full), { recursive: true })
        fs.writeFileSync(full, body)
      }
      pruneDeleted(files)
      fs.writeFileSync(path.join(COACH_DIR, MARKER), new Date().toISOString())
      heldStamp = stamp
      await reindexIfMoved()
    } finally {
      hydrating = null
    }
  })()
  return hydrating
}

/**
 * Rebuilt only when the notebook moved since the last build — it ran on every
 * coach request, the Lessons page included, over files that had not changed.
 * Compared on the tree as it now stands, so a write a turn made here since the
 * last build counts as a change too.
 */
async function reindexIfMoved() {
  const tree = snapshotOf(readTree())
  // Marked built only when it was: a failed build is retried next request,
  // not skipped until the notebook happens to change.
  if (tree !== indexedTree && (await buildIndex())) indexedTree = tree
}

/**
 * Drop local files that storage no longer has, so a delete stays deleted.
 *
 * The cutoff is the previous hydrate's marker. Anything older than it was last
 * touched by a hydrate, so storage is the authority on whether it should still
 * exist; anything newer was written by this instance during a request that has
 * not persisted yet, and deleting it would throw away the exchange in progress.
 * Without a marker — a cold instance — nothing is pruned, because there is no
 * way to tell the two apart.
 */
function pruneDeleted(files: CoachFiles) {
  let cutoff = 0
  try {
    cutoff = fs.statSync(path.join(COACH_DIR, MARKER)).mtimeMs
  } catch {
    return
  }
  for (const rel of Object.keys(readTree())) {
    if (rel in files) continue
    const full = path.join(COACH_DIR, rel)
    try {
      if (fs.statSync(full).mtimeMs > cutoff) continue
      fs.rmSync(full)
    } catch {
      /* already gone, or unreadable — either way there is nothing to do */
    }
  }
}

/** Everything under COACH_DIR, as the upload script would have written it. */
function readTree(): CoachFiles {
  const out: CoachFiles = {}
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        walk(full)
        continue
      }
      const rel = path.relative(COACH_DIR, full)
      // index.db is the SQLite search index, rebuilt from these files on demand,
      // and the marker is this module's own bookkeeping. Neither is memory.
      if (rel === MARKER || rel === 'index.db' || rel.endsWith('.bak')) continue
      out[rel] = fs.readFileSync(full, 'utf8')
    }
  }
  walk(COACH_DIR)
  return out
}

/**
 * Push the coach's memory back up: only what this request changed.
 *
 * Compared before writing because most requests read: a chat turn that answers
 * without establishing anything should not cost an upload.
 *
 * Only the files this request changed, and never the whole tree. It used to
 * send the whole tree, which made every save a claim about every file — and a
 * request that had loaded the memory before someone else saved overwrote that
 * save with its older copy. A grade he corrected in the replayer was there,
 * then gone after a refresh (20 Dec 2026): the list it lives in was written
 * back empty by a save that had nothing to do with it. Now a save can only
 * undo what it changed itself.
 *
 * `before` is the snapshot taken when the request began (serializeTree), so
 * "changed" means changed by this request, on this instance.
 */
export async function persistCoach(dataId: DataId, before: string): Promise<boolean> {
  assertHeld(dataId)
  const files = readTree()
  if (snapshotOf(files) === before) return false
  // The map, not the snapshot. Writing the comparison string instead of the files
  // is a mistake that reads as success — storage updates, the byte count looks
  // right, and the damage only appears on the next cold start when hydration
  // writes a file called "0". It happened once; readCoachFiles above is there so
  // it cannot happen quietly again.
  const prev = new Map<string, string>(JSON.parse(before) as [string, string][])
  const changed: CoachFiles = {}
  for (const [rel, body] of Object.entries(files)) if (prev.get(rel) !== body) changed[rel] = body
  const removed = [...prev.keys()].filter(rel => !(rel in files))
  const size = (bodies: Iterable<string>) => [...bodies].reduce((n, b) => n + b.length, 0)
  const total = size(Object.values(files))
  if (dataId !== OWNER_DATA_ID && total > FRIEND_MEMORY_CHARS && total > size(prev.values()))
    throw new Error("The coach's memory for this account is full, so this was not saved.")
  // Whether storage is still exactly what this instance last read or wrote.
  // If so, after this save it is exactly what this instance holds, and the
  // stamp can be held — the next request does not read back its own write
  // (a quarter of a megabyte of metered transfer per save). If anyone else
  // saved meanwhile, storage now holds their change and ours together, which
  // this instance has not seen: hold nothing, and read it all on the next
  // request. The window between this check and the save is one round trip;
  // a write landing inside it is missed until the stamp next moves, and since
  // saves are partial it can no longer be overwritten from here, only read late.
  const untouched = heldStamp !== null && (await coachTreeStamp(dataId)) === heldStamp
  await saveChanged(dataId, changed, removed)
  heldStamp = untouched ? await coachTreeStamp(dataId) : null
  return true
}

/** A stable string for one tree, used only to answer "did anything change?". */
function snapshotOf(files: CoachFiles): string {
  return JSON.stringify(Object.keys(files).sort().map(k => [k, files[k]]))
}

/** The current tree, in the form the before/after comparison expects. */
export function serializeTree(dataId: DataId): string {
  assertHeld(dataId)
  return snapshotOf(readTree())
}

/** The most a friend's coach memory may hold: dozens of times a heavy player's. */
const FRIEND_MEMORY_CHARS = 10_000_000

let wired: Promise<any> | null = null

/**
 * The coach's own modules, with the app's engine and data wired into them.
 *
 * Imported dynamically so this runs after hydrateCoach has put a filesystem
 * underneath them — and so a route that only needs to read a thread does not pay
 * to load the agent and its tools.
 */
async function coachModules() {
  if (wired) return wired
  wired = (async () => {
    const data = await import('../../server/coach/data.mjs')

    // The engine, compiled at build time — see online/lib/engine.ts.
    data.setEngine(engineModule)

    // The hands and reports the coach reasons about: the same ones /api/data and
    // /api/analysis serve, so the coach and the screen cannot disagree.
    data.setDataSource({
      getData: () => shownData(),
      getReports: () => cachedReports,
      // His solves' summaries: each grades the decision it solved, the same
      // way the screen does (src/lib/solveVerdict.ts).
      getSolves: () => cachedSolves.list,
      getSolvesError: () => cachedSolves.error,
      // His saved postflop solves, for read_solve and solve_spot. Read for whichever account
      // holds the gate at the moment of the call — the same account the hands
      // above belong to — and never for one that does not.
      solves: {
        // A solve that landed after the coach stopped waiting is collected
        // (saved) first, so read_solve finds it.
        read: async (key: string) => {
          const id = heldAccount as DataId
          assertHeld(id)
          await collectSolves(id)
          return readSolve(id, key)
        },
        list: (handId: string) => {
          const id = heldAccount as DataId
          assertHeld(id)
          return listSolves(id, handId)
        },
        // solve_spot: the same start and poll as /api/solves ?run / ?call —
        // limits, clamps and the save on completion included.
        start: (body: unknown) => {
          const id = heldAccount as DataId
          assertHeld(id)
          return startSolve(id, body, Buffer.byteLength(JSON.stringify(body ?? null)))
        },
        // A solve that lands mid-turn grades its decision for the rest of the
        // turn too, not from the next request on.
        poll: async (call: string) => {
          const id = heldAccount as DataId
          assertHeld(id)
          const out = await pollSolve(id, call)
          if (out.state === 'done' && !out.saveError) await loadSolves(id, true)
          return out
        },
      },
    })

    const memory = await import('../../server/coach/memory.mjs')
    memory.ensureLayout()
    return { data, memory }
  })().catch((err: unknown) => {
    wired = null
    throw err
  })
  return wired
}

/**
 * The site each request is looking at (src/lib/site.ts). Kept per request, not
 * in a variable: two requests of one account overlap here, and switching site in
 * one tab must not change the hands under an answer being written in another.
 */
const wantedSite = new AsyncLocalStorage<string | null>()
export const siteWanted = (req: any): string | null => readCookie(req?.headers?.cookie ?? null, SITE_COOKIE)
let perSite: { from: any; bySite: Map<Site, any> } = { from: null, bySite: new Map() }
/** The held history, narrowed to that site. The same object until an upload, as the coach's caches expect. */
function shownData() {
  if (perSite.from !== cachedData) perSite = { from: cachedData, bySite: new Map() }
  const site = pickSite(cachedData.hands, wantedSite.getStore())
  if (!perSite.bySite.has(site)) perSite.bySite.set(site, onSite(cachedData, site))
  return perSite.bySite.get(site)
}

const EMPTY_DATA = () => ({ hands: [], tournaments: [], heroNames: [] })
let cachedData: any = EMPTY_DATA()
let cachedReports: any = {}
/** His saved solves' summaries, re-read only when solvesStamp moves. Per instance, so per account in turn. */
let cachedSolves: { id: DataId | null; stamp: string | null; list: any[]; error: string | null } = {
  id: null,
  stamp: null,
  list: [],
  error: null,
}
/** Upload times of what is held above, so an unchanged upload is not re-read. */
let heldAt: { data: string | null; analysis: string | null } | null = null

/**
 * setDataSource hands back whatever these hold, and both are synchronous — so the
 * payloads are pulled here, before anything asks.
 *
 * Only when an upload has landed since the last pull. This ran in full on every
 * coach request — listing threads, opening the Lessons page — so each one read
 * 3.3MB of gzip out of Postgres and unpacked it to ~45MB of objects, almost
 * always identical to what the warm instance already held. That was a large
 * share of the CPU the Hobby plan counts, for routes that mostly never touch a
 * hand. The meta rows answer "has it changed?" for a few hundred bytes.
 */
export async function loadAppData(dataId: DataId): Promise<void> {
  assertHeld(dataId)
  const [dataMeta, analysisMeta] = await Promise.all([
    readPayloadMeta(dataId, 'data.json.gz'),
    readPayloadMeta(dataId, 'analysis.json.gz'),
  ])
  const at = { data: dataMeta?.at ?? null, analysis: analysisMeta?.at ?? null }
  // No upload time means no way to tell — read it, as before.
  // Decided once, before the await. Two requests on one warm instance overlap,
  // and asking again after the read could find heldAt moved by the other —
  // then a skipped read (null) would be stored as an empty history and marked
  // current, and the coach would see no hands until the next upload.
  const fresh = (k: 'data' | 'analysis') => heldAt != null && at[k] != null && heldAt[k] === at[k]
  const keepData = fresh('data')
  const keepAnalysis = fresh('analysis')
  const [data, analysis] = await Promise.all([
    keepData ? null : readPayload<any>(dataId, 'data.json.gz'),
    keepAnalysis ? null : readPayload<{ reports: Record<string, unknown> }>(dataId, 'analysis.json.gz'),
  ])
  if (!keepData) cachedData = data ?? EMPTY_DATA()
  if (!keepAnalysis) cachedReports = analysis?.reports ?? {}
  heldAt = at
  await loadSolves(dataId)
}

/**
 * The solves, when they changed. A failure keeps what is held for the same
 * account and holds none for another — the coach then counts the app's own
 * grades for an unsolved-looking hand, never another account's solves.
 */
async function loadSolves(dataId: DataId, force = false): Promise<void> {
  try {
    const stamp = await solvesStamp(dataId)
    if (!force && cachedSolves.id === dataId && cachedSolves.stamp === stamp && !cachedSolves.error) return
    cachedSolves = { id: dataId, stamp, list: await listSolves(dataId), error: null }
  } catch (e: any) {
    const error = String(e?.message ?? e)
    cachedSolves = cachedSolves.id === dataId ? { ...cachedSolves, error } : { id: dataId, stamp: null, list: [], error }
  }
}

/**
 * Everything a coach route needs, in the order it has to happen.
 *
 * hydrateCoach is called here rather than left to coachModules, which memoises —
 * and memoising the wiring is right, but it meant hydration ran exactly once per
 * instance no matter what hydrateCoach itself did about staleness. Making
 * hydration follow storage achieved nothing while the only call to it was behind
 * a promise that resolved instantly for the rest of the instance's life. Wiring
 * once and re-reading storage every time are different needs; they now happen in
 * different places.
 */
async function coachReady(dataId: DataId) {
  await hydrateCoach(dataId)
  const [mods] = await Promise.all([coachModules(), loadAppData(dataId)])
  return mods
}

/**
 * What every coach route runs inside: this account's memory hydrated, its
 * hands and reports loaded, the coach's modules wired — and the gate held for
 * the whole of `fn`, persisting included.
 */
export function withCoach<T>(
  { dataId, site }: { dataId: DataId; site: string | null },
  fn: (mods: { data: any; memory: any }) => Promise<T>
): Promise<T> {
  return wantedSite.run(site, () => withCoachAccount(dataId, async () => fn(await coachReady(dataId))))
}

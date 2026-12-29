// The browser's side of the server: the history, and the precomputed analysis.
//
// The history is a plain fetch, with the browser's last copy shown first (see
// lastCopy.ts). Everything below it is the analysis, which is a
// subscription rather than a request — the server finishes tournaments while the
// page is open, so views watch a store that polls and re-renders only when
// something they care about actually moved. See the comments on `adopt` and
// `useAnalysisReports` for why identity is preserved so carefully: views drive
// expensive work off these objects.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { errorSaid } from './errorSaid'
import { forgetCopy, keepList, lastCopy, lastList, rememberCopy } from './lastCopy'
import type { HistoryData } from './types'
import type { CachedReport } from './analysisCache'
import { fromCached } from './analysisCache'
import type { HandReport } from './report'
import { applyVerdictOverrides, overridesByHand, type VerdictOverride } from './verdictOverride'
import { applySolveVerdicts, solvesByHand, type SolvedSpotRef } from './solveVerdict'
import { SOLVE_SAVED } from './solveEvents'
import type { Verdict } from './solution'

/**
 * Locked, as opposed to broken.
 *
 * These are the same shape — no data — and they are not the same fact, which is
 * a distinction this app has had to learn more than once. "Could not load hand
 * histories. Is the server running?" is the wrong thing to say to someone who
 * simply has not typed the password yet.
 */
export class LockedError extends Error {
  constructor() {
    super('This part is his. It needs the password.')
    this.name = 'LockedError'
  }
}

export interface History {
  data: HistoryData
  /** Which upload it is; null when the server does not say. */
  tag: string | null
}

const readHistory = async (res: Response): Promise<History> => {
  const data = await res.json()
  // The hosted server sends the stored history untouched (gzipped, never
  // unpacked), so it says "hosted" in a header rather than in the body.
  if (res.headers.get('x-snapfold-hosted')) data.hosted = true
  return { data, tag: res.headers.get('etag') }
}

/** The history as this browser last had it, or null. */
export async function lastHistory(): Promise<History | null> {
  const res = await lastCopy('/api/data')
  return res ? readHistory(res).catch(() => null) : null
}

/** The history from the server. Null when it is still the one `held`. */
export async function fetchHistory(held: string | null = null): Promise<History | null> {
  const res = await fetch('/api/data')
  if (res.status === 401) {
    forgetCopy()
    throw new LockedError()
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(errorSaid(body, res.status) || `API error ${res.status}`)
  }
  rememberCopy()
  // Unpacking it again would redraw every screen with the same hands.
  if (held && res.headers.get('etag') === held) return null
  return readHistory(res)
}

// ——————————————————————————————————————————————— precomputed analysis
//
// The server analyses a tournament once, when it finishes, and serves the
// reports from /api/analysis. A hand that has one needs no equity simulation, no
// Nash solve and no re-advise in the browser — the verdicts arrive final.
//
// Every failure here is silent on purpose. A server without the route, a bumped
// ANALYSIS_VERSION, an analysis still running: all mean the same thing to a
// view, which is that it gets null back and computes the hand itself exactly as
// it always did. The cache may only make the app faster, never different and
// never broken.

export interface AnalysisStatus {
  state: 'starting' | 'running' | 'idle' | 'error'
  file: string | null
  filesTotal: number
  filesDone: number
  handsTotal: number
  handsDone: number
  handsRemaining: number
  handsCached: number
  revision: number
  /** 'uploaded' from the hosted server: nothing is computed there, ever. */
  source?: string
  /**
   * Fingerprint of the hand histories on disk.
   *
   * Changes when he finishes a hand, so a page left open can notice and refetch
   * instead of showing the history as it was when he opened it. Null from a
   * server too old to send it.
   */
  historyKey?: string | null
  version: number | null
  error: string | null
}

interface AnalysisPayload {
  status: AnalysisStatus
  files: { file: string; sourceKey: string; state: string; hands: number }[]
  reports: Record<string, CachedReport>
}

interface Snapshot {
  status: AnalysisStatus | null
  /** as the server computed them — views read finalReports() instead */
  reports: Record<string, CachedReport>
  /** mirrors the server's; tells the poll whether the payload is worth fetching */
  revision: number
  /** the verdicts the coach changed, by hand */
  verdicts: Map<string, VerdictOverride[]>
  /**
   * Set when the coach's changes could not be read. The counts then show the
   * app's own grades, and a screen that counts must say so rather than present
   * them as the final ones.
   */
  verdictsError: string | null
  /** his saved solves, by hand — each grades its decision (solveVerdict.ts) */
  solves: Map<string, SolvedSpotRef[]>
  /** set when his solves could not be read: solved decisions then show the app's grades, and must say so */
  solvesError: string | null
}

const EMPTY: Snapshot = { status: null, reports: {}, revision: -1, verdicts: new Map(), verdictsError: null, solves: new Map(), solvesError: null }

let snapshot: Snapshot = EMPTY
const listeners = new Set<() => void>()

function emit(next: Snapshot) {
  snapshot = next
  for (const l of listeners) l()
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

/** Serialised form of a report, remembered, so a merge stringifies each once. */
const asJson = new WeakMap<object, string>()
function jsonOf(o: object): string {
  let s = asJson.get(o)
  if (s === undefined) {
    s = JSON.stringify(o)
    asJson.set(o, s)
  }
  return s
}

/**
 * Take a freshly downloaded payload while keeping the objects already held.
 *
 * A poll that sees a new revision downloads everything, including the five
 * sessions that did not change — and JSON.parse hands back new objects for all
 * of them. Views key their whole browser-side pipeline off these identities, so
 * without this, one tournament finishing on the server would restart the live
 * computation of the tournament the user is actually looking at, over and over,
 * and its counts would never settle.
 */
function adopt(prev: Record<string, CachedReport>, next: Record<string, CachedReport>) {
  const out: Record<string, CachedReport> = {}
  for (const k of Object.keys(next)) {
    const p = prev[k]
    out[k] = p && jsonOf(p) === jsonOf(next[k]) ? p : next[k]
  }
  return out
}

/**
 * One poll: status first, payload only when it moved.
 *
 * The payload is a few hundred kB and the status a few hundred bytes, so a page
 * left open while a tournament is analysed re-downloads only when there is
 * genuinely something new to show.
 */
async function poll() {
  if (!openedOnLast) {
    openedOnLast = true
    // His grades as this browser last had them. The status below then says
    // whether they moved, and only a new revision is downloaded.
    const last = (await (await lastCopy('/api/analysis'))?.json().catch(() => null)) as AnalysisPayload | null | undefined
    if (last?.reports && last.status && snapshot.revision === -1) {
      emit({ ...snapshot, status: last.status, reports: last.reports, revision: last.status.revision })
    }
  }
  const status = await getJson<AnalysisStatus>('/api/analysis/status')
  if (!status) {
    // No such route (older server) or it is down — stop pretending we know.
    // The coach's changes are not the analysis and did not go down with it.
    if (snapshot.status || snapshot.revision !== -1 || Object.keys(snapshot.reports).length) {
      emit({ ...EMPTY, verdicts: snapshot.verdicts, verdictsError: snapshot.verdictsError, solves: snapshot.solves, solvesError: snapshot.solvesError })
    }
    return
  }
  if (status.revision !== snapshot.revision) {
    const full = await getJson<AnalysisPayload>('/api/analysis')
    if (full) {
      emit({
        ...snapshot,
        status: full.status,
        reports: adopt(snapshot.reports, full.reports ?? {}),
        revision: full.status.revision,
      })
      return
    }
  }
  // Only when something actually moved: a new snapshot object every second is a
  // re-render of every view for nothing.
  if (JSON.stringify(status) !== JSON.stringify(snapshot.status)) {
    emit({ ...snapshot, status })
  }
}

let openedOnLast = false
let timer: ReturnType<typeof setTimeout> | null = null

/** A poll is in flight — so coming back to the tab cannot start a second loop. */
let polling = false

/**
 * The hosted server has been read once, and that is all it will ever have.
 *
 * Polling exists for the local server, which grades hands in the background
 * while he plays and needs the screen to follow. Hosted, nothing is graded
 * there — new hands and reports arrive only when he runs his upload, and he
 * reloads the page after one. So the hosted app reads once on load and never
 * asks again. Asking cost the plan, once: see online/lib/send.ts.
 */
let settled = false
const isHosted = () => snapshot.status?.source === 'uploaded'

function tick() {
  if (polling) return
  polling = true
  poll().finally(() => {
    polling = false
    if (isHosted()) settled = true
    if (settled || !listeners.size) {
      timer = null
      return
    }
    // Fast while there is something to report, lazy otherwise: an idle server
    // only changes when another tab's /api/data hit finds new hands.
    // Not while the tab is out of sight. A Snapfold tab left open in the
    // background polled every 20s all day — 4,300 server calls a day each, and a
    // database that never got to sleep — to refresh a screen nobody was looking
    // at. The visibility listener below picks it up again the moment he is.
    if (typeof document !== 'undefined' && document.hidden) {
      timer = null
      return
    }
    const s = snapshot.status
    const busy = s?.state === 'running' || s?.state === 'starting'
    timer = setTimeout(tick, busy ? 1000 : 20000)
  })
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    // Coming back: poll at once rather than wait out an interval, so anything
    // that changed while he was away is on screen when he looks.
    if (!document.hidden && listeners.size && !timer && !settled) tick()
  })
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  // Settled means hosted and already read: a view opening later gets what is
  // held, not another round trip for the same answer.
  if (!timer && !settled) {
    // Once per page, not once per view mounting during the first poll.
    const first = !solvesAsked
    // Before the reports, so no count is drawn without the grades he changed.
    if (first) {
      snapshot = { ...snapshot, verdicts: overridesByHand(lastList<VerdictOverride>('verdicts')), solves: solvesByHand(lastList<SolvedSpotRef>('solves')) }
    }
    tick()
    refreshVerdicts()
    if (first) {
      solvesAsked = true
      void refreshSolves()
    }
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size && timer) {
      clearTimeout(timer)
      timer = null
    }
  }
}

/**
 * A cached report with the coach's changed verdicts applied, remembered per
 * report so identity holds across polls — `adopt` keeps the raw object stable,
 * and this must not undo that by handing back a fresh copy every time.
 */
const withVerdicts = new WeakMap<
  CachedReport,
  { list: VerdictOverride[] | undefined; solves: SolvedSpotRef[] | undefined; out: CachedReport }
>()
function finalOf(c: CachedReport, list: VerdictOverride[] | undefined, solves: SolvedSpotRef[] | undefined): CachedReport {
  const held = withVerdicts.get(c)
  if (held && held.list === list && held.solves === solves) return held.out
  // The coach's changes, then the solves: a solve outranks a coach's change.
  const out = applySolveVerdicts(applyVerdictOverrides(c, list), solves)
  withVerdicts.set(c, { list, solves, out })
  return out
}

let finalsMemo: {
  reports: Record<string, CachedReport> | null
  verdicts: Map<string, VerdictOverride[]> | null
  solves: Map<string, SolvedSpotRef[]> | null
  out: Record<string, CachedReport>
} = { reports: null, verdicts: null, solves: null, out: {} }
/**
 * Every report as the views should see it: the coach's verdicts applied.
 *
 * Keyed on the two inputs, not the snapshot — a status-only poll makes a new
 * snapshot every second while the server works, and a new map each time would
 * restart every summary screen for nothing.
 */
function finalReports(snap: Snapshot): Record<string, CachedReport> {
  if (!snap.verdicts.size && !snap.solves.size) return snap.reports
  if (finalsMemo.reports !== snap.reports || finalsMemo.verdicts !== snap.verdicts || finalsMemo.solves !== snap.solves) {
    const out = { ...snap.reports }
    const ids = new Set([...snap.verdicts.keys(), ...snap.solves.keys()])
    for (const id of ids) if (out[id]) out[id] = finalOf(out[id], snap.verdicts.get(id), snap.solves.get(id))
    finalsMemo = { reports: snap.reports, verdicts: snap.verdicts, solves: snap.solves, out }
  }
  return finalsMemo.out
}

/**
 * Re-read his saved solves, which grade the decisions they solved. On first
 * subscribe and whenever a solve is saved (SOLVE_SAVED: the card, or a solve
 * the coach ran). A failed read keeps what was applied — the grades then
 * lag, they are never reset to the app's own as if nothing were solved.
 */
let solvesAsked = false
/** Each read is numbered: a slow answer to an older read never overwrites a newer one. */
let solvesSeq = 0
export async function refreshSolves(): Promise<void> {
  const mine = ++solvesSeq
  try {
    const res = await fetch('/api/solves')
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const j = (await res.json()) as { items?: SolvedSpotRef[] }
    if (mine !== solvesSeq) return
    keepList('solves', Array.isArray(j.items) ? j.items : [])
    const lists = solvesByHand(Array.isArray(j.items) ? j.items : [])
    let same = lists.size === snapshot.solves.size
    for (const [id, list] of lists) {
      const prev = snapshot.solves.get(id)
      if (prev && JSON.stringify(prev) === JSON.stringify(list)) lists.set(id, prev)
      else same = false
    }
    if (same && !snapshot.solvesError) return
    emit({ ...snapshot, solves: lists, solvesError: null })
  } catch (err: any) {
    // Keep what is held, and say the read failed — not "nothing is solved".
    if (mine === solvesSeq) emit({ ...snapshot, solvesError: String(err?.message ?? err) })
  }
}
if (typeof window !== 'undefined') window.addEventListener(SOLVE_SAVED, () => void refreshSolves())

/**
 * Re-read the verdicts the coach changed. Called on first subscribe and again
 * whenever the coach finishes changing one, so the screen follows immediately.
 */
export async function refreshVerdicts(): Promise<void> {
  try {
    const res = await fetch('/api/coach/verdicts')
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const j = (await res.json()) as { items?: VerdictOverride[] }
    keepList('verdicts', Array.isArray(j.items) ? j.items : [])
    const lists = overridesByHand(Array.isArray(j.items) ? j.items : [])
    // Keep each hand's array if its contents did not move: finalOf keys on it.
    for (const [id, list] of lists) {
      const prev = snapshot.verdicts.get(id)
      if (prev && JSON.stringify(prev) === JSON.stringify(list)) lists.set(id, prev)
    }
    emit({ ...snapshot, verdicts: lists, verdictsError: null })
  } catch (err: any) {
    // Keep whatever was already applied — a failed refresh is not "the coach
    // changed nothing" — and say that it failed.
    emit({ ...snapshot, verdictsError: String(err?.message ?? err) })
  }
}

let verdictsDirty = false

/**
 * Called as each coach tool finishes. Only marks the verdicts stale: on the
 * hosted side a tool's write sits in that instance's /tmp until the turn ends
 * and is saved, so reading back now would fetch the list from before the change
 * and show him nothing moved. afterCoachTurn does the read.
 */
export function afterCoachTool(name: string): void {
  if (name === 'change_verdict' || name === 'restore_verdict') verdictsDirty = true
  // A marked quiz answer moves the skill map above the conversation. Same
  // reason to wait for the turn's end: the write is not saved until then.
  if (name === 'quiz_plan' || name === 'quiz_record') notesDirty = true
}

let notesDirty = false
/** Every mounted useCoachNotes, re-read when a coach turn changed the quiz. */
const notesListeners = new Set<() => void>()

/**
 * Called once a coach turn has ended, whichever way. A changed verdict is on
 * every screen that counts verdicts, not only the panel the coach answered in,
 * so the store re-reads rather than leaving each caller to know which tools
 * matter.
 */
export function afterCoachTurn(): void {
  if (notesDirty) {
    notesDirty = false
    for (const reload of notesListeners) reload()
  }
  if (!verdictsDirty) return
  verdictsDirty = false
  verdictsChanged()
}

/** Window event: the coach changed a grade; re-read the verdicts. */
const VERDICTS_CHANGED = 'snapfold:verdicts-changed'

/**
 * Re-read the coach's verdicts here AND in the window that opened this one.
 * The popped-out coach is its own page with its own copy of this store: a
 * grade it changed used to reach only itself, and the replayer beside it kept
 * the old grade until he reloaded. Same hand-over as solveEvents.ts.
 */
export function verdictsChanged(): void {
  void refreshVerdicts()
  if (typeof window === 'undefined') return
  try {
    const opener = window.opener as Window | null
    if (opener && opener !== window && opener.location.origin === window.location.origin) {
      opener.dispatchEvent(new Event(VERDICTS_CHANGED))
    }
  } catch {
    // Closed, or another origin: nothing to tell.
  }
}
if (typeof window !== 'undefined') window.addEventListener(VERDICTS_CHANGED, () => void refreshVerdicts())

/** The coach's changes for one hand, for reports computed in the browser. */
export function useVerdictOverrides(handId: string | null): VerdictOverride[] | undefined {
  const snap = useSnapshot()
  return handId ? snap.verdicts.get(handId) : undefined
}

/** Every hand's changes, for screens that re-grade many hands live. */
export function useAllVerdictOverrides(): Map<string, VerdictOverride[]> {
  return useSnapshot().verdicts
}

/** Why his solves' grades are missing, or null when they are applied. */
export function useSolvesError(): string | null {
  return useSnapshot().solvesError
}

/** One hand's saved solves, which grade its decisions (solveVerdict.ts). */
export function useHandSolves(handId: string | null): SolvedSpotRef[] | undefined {
  const snap = useSnapshot()
  return handId ? snap.solves.get(handId) : undefined
}

/** Every hand's saved solves, for screens that re-grade many hands live. */
export function useAllSolves(): Map<string, SolvedSpotRef[]> {
  return useSnapshot().solves
}

/** Why the coach's changes are missing, or null when they are applied. */
export function useVerdictsError(): string | null {
  return useSnapshot().verdictsError
}

/**
 * `fromCached` allocates; without this the Review page would rebuild every
 * report on every render. Keyed on the cached object, whose identity `adopt`
 * keeps stable, so these stay stable too.
 */
const restored = new WeakMap<CachedReport, HandReport>()
function restore(c: CachedReport): HandReport {
  let r = restored.get(c)
  if (!r) {
    r = fromCached(c)
    restored.set(c, r)
  }
  return r
}

const useSnapshot = () => useSyncExternalStore(subscribe, () => snapshot, () => EMPTY)

/** How the precompute is going, or null when the server has nothing to say. */
export function useAnalysisStatus(): AnalysisStatus | null {
  return useSnapshot().status
}

/** The finished report for one hand, or null — compute it yourself. */
export function useAnalysisReport(handId: string | null): HandReport | null {
  const snap = useSnapshot()
  const c = handId ? finalReports(snap)[handId] : undefined
  return c ? restore(c) : null
}

/**
 * Every cached report, keyed by hand id.
 *
 * For screens that summarise a whole set of hands (the session review) rather
 * than render one at a time. Returns the stored `CachedReport`s rather than
 * restored `HandReport`s: a summary reads fields, and restoring hundreds of
 * reports to read a verdict off each would allocate for nothing.
 */
export function useAnalysisCache(): Record<string, CachedReport> {
  return finalReports(useSnapshot())
}

const NONE: (HandReport | null)[] = []

/**
 * Reports for many hands, as an array whose identity survives everything that
 * is not a change to one of *these* hands.
 *
 * Callers drive `useMemo`/`useEffect` off it, and those must not fire because an
 * unrelated session finished. The ref is a derived-value cache, not state: the
 * value written is a pure function of the arguments, so recomputing it during a
 * discarded render costs nothing and changes nothing.
 */
export function useAnalysisReports(handIds: string[]): (HandReport | null)[] {
  const reports = finalReports(useSnapshot())
  const held = useRef(NONE)
  const next = handIds.map(id => {
    const c = reports[id]
    return c ? restore(c) : null
  })
  const prev = held.current
  if (prev.length !== next.length || next.some((r, i) => r !== prev[i])) held.current = next
  return held.current
}

/** One line the user can believe, or null when there is nothing worth saying. */
export function analysisNote(status: AnalysisStatus | null): string | null {
  if (!status) return null
  if (status.state === 'error') return 'Analysis failed — computing in the browser'
  if (status.state === 'starting') return 'Preparing analysis…'
  if (status.state !== 'running') return null
  const left = status.handsRemaining
  return `Analysing ${left} hand${left === 1 ? '' : 's'}…`
}

// ————————————————————————————————————————————————————————— the notebook
//
// What the coach has written, for the screens that show it.
//
// Three of them read this now — the night report scores his focus points, the
// career page puts them on the front, and the lessons page renders the ones the
// coach wrote — and one fetch spelled three times is three chances for them to
// disagree about the shape. It is one small GET; the duplication would buy
// nothing.
//
// `error` is the point of the hook. A notebook that failed to load and a
// notebook with nothing in it are the same shape and are not the same fact:
// rendering the first as the second told him his coaching history was gone when
// it was sitting safely in Postgres. Callers must say which one they have.

/** A figure the coach recorded properly — see lib/measurements.ts. */
export interface NoteMeasurement {
  metric: string
  value: number
  hands: number
  at: string
}

/** A lesson the coach wrote, as opposed to the coded ones in src/lessons. */
export interface CoachLesson {
  id: string
  title: string
  blurb: string
  /** `YYYY-MM-DD`. `updated` differs once it has been revised. */
  added: string
  updated: string
  /** ISO time it was first written; empty on lessons older than the field. */
  at?: string
  /** Placed in the body as {{m1}}, {{m2}} — never spelled out in the prose. */
  measurements: NoteMeasurement[]
  /** The hands the lesson draws on — rendered under it as replayer links. */
  hands: string[]
  body: string
}

/** Something to work on that no metric can score. Focus points are the rest. */
export interface WorkOnItem {
  id: string
  text: string
  why: string
  at: string
}

/** One answer the coach marked, against one idea. */
export interface QuizCheck {
  date: string
  result: 'right' | 'after-hint' | 'wrong' | 'taught-it'
  moved: number
  note: string
}

/** One idea on a topic's skill map. Level 0 (never heard of it) to 5 (can teach it). */
export interface QuizIdea {
  id: string
  name: string
  level: number
  /** `YYYY-MM-DD` the next review is due; null until it has been tested once. */
  due: string | null
  checks: QuizCheck[]
}

export interface QuizTopic {
  title: string
  /** The lesson id for a lesson topic; null for one he typed. */
  lesson: string | null
  ideas: QuizIdea[]
  misconceptions: string[]
  started: string
  last: string | null
}

export interface QuizState {
  topics: Record<string, QuizTopic>
}

export interface CoachNotes {
  focus: {
    setAt?: string
    baseline?: Record<string, number>
    items?: { rule: string; metric: string; target?: number }[]
  } | null
  journal: { id: string; date: string; title: string; body: string }[]
  established: string | null
  sessions: Record<string, string>
  lessons: CoachLesson[]
  workOn: WorkOnItem[]
  quiz: QuizState
}

export interface NotesState {
  notes: CoachNotes | null
  /** True once the request has settled, whichever way it went. */
  loaded: boolean
  /** Set when it could not be read. Never render this as "nothing written". */
  error: string | null
}

const quizOf = (raw: any): QuizState => ({
  topics: raw?.topics && typeof raw.topics === 'object' ? raw.topics : {},
})

/**
 * Add or remove a quiz topic he typed. Returns the quiz as the server now holds
 * it; throws with the server's reason, which the caller shows.
 */
async function postQuiz(body: Record<string, string>): Promise<{ id?: string; removed?: boolean; quiz: QuizState }> {
  const res = await fetch('/api/coach/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(errorSaid(j, res.status) || `HTTP ${res.status}`)
  return { ...j, quiz: quizOf(j.quiz) }
}

export const addQuizTopic = (title: string) => postQuiz({ action: 'add-topic', title })
export const removeQuizTopic = (id: string) => postQuiz({ action: 'remove-topic', id })

/**
 * `reload` re-reads the notebook; it also runs on its own when a coach turn
 * marked a quiz answer. A failed RE-read keeps what was showing and sets
 * `error`, rather than blanking a map that was loaded fine a minute ago.
 */
export function useCoachNotes(): NotesState & { reload: () => void } {
  const [state, setState] = useState<NotesState>({ notes: null, loaded: false, error: null })
  const [nonce, setNonce] = useState(0)
  const reload = useCallback(() => setNonce(n => n + 1), [])
  useEffect(() => {
    notesListeners.add(reload)
    return () => {
      notesListeners.delete(reload)
    }
  }, [reload])
  useEffect(() => {
    let live = true
    fetch('/api/coach/notes')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(j => {
        if (!live) return
        setState({
          notes: {
            focus: j.focus ?? null,
            journal: Array.isArray(j.journal) ? j.journal : [],
            established: j.established ?? null,
            sessions: j.sessions ?? {},
            // Absent from a server that predates them, which is not an error —
            // it is a deploy that has not happened yet.
            lessons: (Array.isArray(j.lessons) ? j.lessons : []).map((l: CoachLesson) => ({
              ...l,
              hands: Array.isArray(l.hands) ? l.hands : [],
            })),
            workOn: Array.isArray(j.workOn) ? j.workOn : [],
            // Absent before the Quiz tab shipped: no topics yet, not an error.
            quiz: quizOf(j.quiz),
          },
          loaded: true,
          error: null,
        })
      })
      .catch(err => {
        if (live) setState(s => ({ notes: s.notes, loaded: true, error: String(err?.message ?? err) }))
      })
    return () => {
      live = false
    }
  }, [nonce])
  return { ...state, reload }
}

/**
 * His own correction of one grade, from the replayer — no coach involved.
 *
 * Written to the same list the coach's change_verdict writes (verdicts.json in
 * his coach memory), through the coach's own lock, so the two can never
 * disagree and either can undo the other. `verdict: null` hands the decision
 * back to the app. Nothing is regraded: the correction is applied on read.
 */
export async function correctVerdict(req: {
  hand: string
  step: number
  action: string
  was: Verdict
  source: string
  verdict: Verdict | null
}): Promise<void> {
  // On screen first, saved second. Waiting for the save — the coach's memory
  // loaded and written back, a second or two — made every click feel stuck.
  // If the save fails, the list is read back from the server, which puts the
  // old grade back, and the caller shows why.
  const before = snapshot.verdicts.get(req.hand) ?? []
  const kept = before.filter(o => o.step !== req.step)
  const next =
    req.verdict && req.verdict !== req.was
      ? [
          ...kept,
          {
            hand: req.hand,
            step: req.step,
            action: req.action,
            verdict: req.verdict,
            was: req.was,
            why: 'Corrected by you.',
            at: new Date().toISOString().slice(0, 10),
          },
        ]
      : kept
  const verdicts = new Map(snapshot.verdicts)
  if (next.length) verdicts.set(req.hand, next)
  else verdicts.delete(req.hand)
  emit({ ...snapshot, verdicts })

  try {
    await saveCorrection(req)
  } catch (err) {
    await refreshVerdicts()
    throw err
  }
}

async function saveCorrection(req: { hand: string; step: number; action: string; was: Verdict; source: string; verdict: Verdict | null }) {
  const res = await fetch('/api/coach/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'verdict',
      hand: req.hand,
      step: req.step,
      label: req.action,
      was: req.was,
      source: req.source,
      verdict: req.verdict,
    }),
  })
  const j = (await res.json().catch(() => null)) as { error?: string } | null
  if (!res.ok) throw new Error(errorSaid(j, res.status) || `Could not save the correction (HTTP ${res.status}).`)
}

// ——— close calls he has marked reviewed ———
//
// The report's Close calls page. Saved on his account (reviewed.json in the
// coach memory, beside verdicts.json — see editReviewed in
// server/coach/memory.mjs) and keyed by hand id and step, the way a grade
// correction is. Same shape as correctVerdict: on screen first, saved second,
// and a failed save reads the list back so the mark he did not get disappears.

export interface ReviewedMark {
  hand: string
  step: number
  at: string
}

export interface ReviewedState {
  items: ReviewedMark[]
  /** True once the list has been read, whichever way it went. */
  loaded: boolean
  /** Set when it could not be read: never render that as "nothing reviewed". */
  error: string | null
}

let reviewedSnap: ReviewedState = { items: [], loaded: false, error: null }
const reviewedListeners = new Set<() => void>()
/** A read is in flight or has succeeded. Reset by a failed read, so the next screen tries again. */
let reviewedRequested = false
/** The list as the server last said it — what is shown is this plus `pendingMarks`. */
let reviewedBase: ReviewedMark[] = []
/** Clicks not yet confirmed, by `<hand>#<step>`: the latest wanted state and which click set it. */
const pendingMarks = new Map<string, { on: boolean; seq: number }>()
let markSeq = 0
/** Saves go one at a time, so replies cannot land out of order. */
let markQueue: Promise<unknown> = Promise.resolve()

const markKey = (hand: string, step: number) => `${hand}#${step}`

function emitReviewed(next: ReviewedState) {
  reviewedSnap = next
  for (const l of reviewedListeners) l()
}

/** The server's list with every unconfirmed click laid over it. */
function withPending(base: ReviewedMark[]): ReviewedMark[] {
  if (!pendingMarks.size) return base
  const out = base.filter(i => !pendingMarks.has(markKey(i.hand, i.step)))
  const today = new Date().toISOString().slice(0, 10)
  for (const [key, { on }] of pendingMarks) {
    if (!on) continue
    const at = key.lastIndexOf('#')
    const kept = base.find(i => markKey(i.hand, i.step) === key)
    out.push(kept ?? { hand: key.slice(0, at), step: Number(key.slice(at + 1)), at: today })
  }
  return out
}

const reviewedOf = (raw: unknown): ReviewedMark[] =>
  Array.isArray(raw)
    ? raw.filter((r: any) => r && typeof r.hand === 'string' && Number.isInteger(r.step))
    : []

/** Read the marks again from his account. Also the retry after a failed read. */
export async function refreshReviewed(): Promise<void> {
  reviewedRequested = true
  try {
    const res = await fetch('/api/coach/notes')
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const j = await res.json()
    reviewedBase = reviewedOf(j?.reviewed)
    emitReviewed({ items: withPending(reviewedBase), loaded: true, error: null })
  } catch (err: any) {
    // Unknown, not empty: the next screen to subscribe asks again.
    reviewedRequested = false
    emitReviewed({ ...reviewedSnap, loaded: true, error: String(err?.message ?? err) })
  }
}

function subscribeReviewed(cb: () => void) {
  reviewedListeners.add(cb)
  if (!reviewedRequested) void refreshReviewed()
  return () => {
    reviewedListeners.delete(cb)
  }
}

/** Every close call marked reviewed, read once and shared by every screen. */
export function useReviewed(): ReviewedState {
  return useSyncExternalStore(subscribeReviewed, () => reviewedSnap)
}

/** Mark one decision reviewed, or take the mark off. Throws with the reason if it could not be saved. */
export function markReviewed(hand: string, step: number, reviewed: boolean): Promise<void> {
  const key = markKey(hand, step)
  const seq = ++markSeq
  pendingMarks.set(key, { on: reviewed, seq })
  emitReviewed({ ...reviewedSnap, items: withPending(reviewedBase) })
  const run = markQueue.then(async () => {
    try {
      const res = await fetch('/api/coach/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reviewed', hand, step, reviewed }),
      })
      const j = (await res.json().catch(() => null)) as { error?: string; items?: unknown } | null
      if (!res.ok) throw new Error(errorSaid(j, res.status) || `Could not save that (HTTP ${res.status}).`)
      // A later click on the same decision is still queued: leave it showing.
      if (pendingMarks.get(key)?.seq === seq) pendingMarks.delete(key)
      if (j?.items) reviewedBase = reviewedOf(j.items)
      emitReviewed({ items: withPending(reviewedBase), loaded: true, error: null })
    } catch (err) {
      if (pendingMarks.get(key)?.seq === seq) pendingMarks.delete(key)
      await refreshReviewed()
      throw err
    }
  })
  markQueue = run.catch(() => undefined)
  return run
}

/** Read the analysis again now, rather than at the next poll — after a regrade. */
export async function reloadAnalysis(): Promise<void> {
  await poll()
}

/** The grading model the site shows. The sync's default; see scripts/grade-online.mjs. */
const LIVE_MODEL = 'v2'
/** Hands per grade request — the sync's --split default, sized to the function's time limit. */
const REGRADE_SPLIT = 30

async function gradeCall<T = any>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/grade', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: LIVE_MODEL, ...body }),
  })
  const j = (await res.json().catch(() => null)) as any
  if (!res.ok) throw new Error(errorSaid(j, res.status) || `The server refused (HTTP ${res.status}).`)
  return j as T
}

/**
 * Regrade some tournaments with today's rules, and put the result on screen.
 *
 * The Regrade button on an older-graded tournament. What scripts/grade-online.mjs
 * does for a whole sync, for just these files: find each file's stored name in
 * the plan, split a long one into parts the way the sync does, start every part
 * (each answers at once and grades afterwards), ask how they are going every
 * few seconds, then publish. Nothing else is regraded.
 *
 * The cost is the grading of these hands, plus one publish — which reads every
 * graded row back to assemble the payload, a few MB of database transfer. Fine
 * for a click; it is why this is a button and not something done for him.
 */
export async function regradeFiles(
  files: string[],
  onProgress: (p: { done: number; total: number }) => void
): Promise<void> {
  const plan = await gradeCall<{
    files: { file: string }[]
    outside: string[]
    orphans: string[]
    handCounts?: Record<string, number>
  }>({ action: 'plan' })
  const known = [...plan.files.map(f => f.file), ...plan.outside, ...plan.orphans]
  // A hand names its file bare, or `account/name` when two accounts hold the
  // same name; the plan always qualifies it. Same matching as the sync's byName.
  const keyOf = (name: string) => known.filter(k => k === name || k.slice(k.indexOf('/') + 1) === name)
  const jobs: { file: string; part: number; parts: number; startedAt?: string }[] = []
  for (const name of files) {
    const keys = keyOf(name)
    if (!keys.length) throw new Error(`The server has no history file called ${name}.`)
    for (const file of keys) {
      const n = plan.handCounts?.[file] ?? 0
      const parts = n > REGRADE_SPLIT ? Math.ceil(n / REGRADE_SPLIT) : 1
      for (let part = 0; part < parts; part++) jobs.push({ file, part, parts })
    }
  }
  onProgress({ done: 0, total: jobs.length })
  for (const j of jobs) {
    const body = j.parts > 1 ? { action: 'grade', file: j.file, part: j.part, parts: j.parts } : { action: 'grade', file: j.file }
    j.startedAt = (await gradeCall<{ startedAt: string }>(body)).startedAt
  }

  // Each part answered 202 and is grading on the server. Ask how they are going.
  for (;;) {
    await new Promise(r => setTimeout(r, 5000))
    const { jobs: now } = await gradeCall<{ jobs: { file: string; part: number; state: string; startedAt: string; error?: string }[] }>({
      action: 'status',
      jobs: jobs.map(({ file, part, parts }) => ({ file, part, parts })),
    })
    const mine = jobs.map(j => now.find(x => x.file === j.file && x.part === j.part && x.startedAt === j.startedAt))
    const failed = mine.find(x => x?.state === 'failed')
    if (failed) throw new Error(`Grading failed: ${failed.error ?? 'no reason given'}. The site still shows the old grades.`)
    const done = mine.filter(x => x?.state === 'done').length
    onProgress({ done, total: jobs.length })
    if (done === jobs.length) break
  }
  // Partial: a file nobody has graded yet would hold the publish back, and it
  // has no grades to lose — publishing is what the sync does after its own run.
  await gradeCall({ action: 'publish', partial: true })
  await reloadAnalysis()
}

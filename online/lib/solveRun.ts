// Starting, polling and cancelling a solve on the solver service — the one
// implementation, used by two callers that must behave the same:
//
//   /api/solves ?run / ?call / ?cancel   (online/functions/analysis/status.ts)
//   the coach's solve_spot tool          (server/coach/tools.mjs, through the
//                                          data source online/lib/coach.ts wires)
//
// Solves run on the solver service (modal/solver_app.py), not in a function
// here: a deep flop wants 32 cores for a minute, and a function gets one or two
// for a few. This only forwards, polls and — when the solve is done — saves it,
// so the library is written by the server and never posted back by a browser.
//
// The service is reached with SOLVER_URL and SOLVER_TOKEN, read when needed.
// Missing, down or refusing → `unreachable`. A call carries the account it was
// started for; another account polling its id is told there is no such solve.
// The spot is bounded before it is forwarded (checkSolveRequest: effort, line,
// sizes) and starts are rate-limited per account (SOLVE_LIMITS, solve_runs).
import { finishSolveRun, OWNER_DATA_ID, openSolveCalls, reserveSolveRun, runningCallFor, saveSolve, setSolveRunCall, type DataId } from './store'
import {
  checkSolveRequest,
  checkSolveUpload,
  compactResult,
  summarizeSolve,
  type SolveRequest,
  type SolveSummary,
} from '../../src/lib/solveRecord'
import type { SolverResult } from '../../src/lib/solverTypes'

export class SolverUnreachable extends Error {}

/** Per account: solves at once, and starts per hour. Every start is paid compute. */
export const SOLVE_LIMITS = { running: 2, perHour: 30 }
/** A friend's solves in any 24 hours, and everyone's together. The owner has only the hourly limit. */
export const FRIEND_SOLVES_PER_DAY = 40
export const SITE_SOLVES_PER_DAY = 100

export function solverEnv(): { url: string; token: string } {
  const url = process.env.SOLVER_URL?.replace(/\/+$/, '')
  const token = process.env.SOLVER_TOKEN
  if (!url || !token) throw new SolverUnreachable('The solver service is not set up on this site (SOLVER_URL / SOLVER_TOKEN missing).')
  return { url, token }
}

async function solverFetch(path: string, init: { method?: string; body?: unknown } = {}): Promise<any> {
  const { url, token } = solverEnv()
  let r: Response
  try {
    r = await fetch(url + path, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(20_000),
    })
  } catch (e: any) {
    throw new SolverUnreachable(`The solver service could not be reached (${e?.message ?? e}).`)
  }
  if (r.status === 401 || r.status === 403) throw new SolverUnreachable('The solver service refused this site (its token does not match).')
  if (r.status === 404) return null
  if (!r.ok) throw new SolverUnreachable(`The solver service answered ${r.status}.`)
  return r.json()
}

interface SolveMeta extends SolveRequest {
  dataId: string
}

/** The service's view of a call, or null when it is not this account's. */
async function ownedStatus(dataId: DataId, call: string): Promise<any | null> {
  const st = await solverFetch(`/status?id=${encodeURIComponent(call)}`)
  return st?.meta?.dataId === dataId ? st : null
}

export type StartOutcome =
  | { ok: true; callId: string }
  | { ok: false; status: 400 | 413 | 429 | 503; error: string; unreachable?: true }

/** Check, count and start one solve. `body` is {handId, step, game, spot}. */
/**
 * Collect solves nobody is watching any more: a card that was closed, a coach
 * reply that was stopped or ran out of time. A finished solve is saved only
 * when something polls it, so this polls each unfinished run once — saving the
 * finished ones and releasing their slot. Still-running ones are left alone.
 * Run before a list and before a start; never fails the caller.
 */
export async function collectSolves(dataId: DataId): Promise<void> {
  let calls: string[]
  try {
    calls = await openSolveCalls(dataId)
  } catch {
    return
  }
  await Promise.all(
    calls.map(async call => {
      try {
        const st = await pollSolve(dataId, call)
        // The service no longer knows it: nothing left to collect.
        if (st.state === 'missing') await finishSolveRun(dataId, { callId: call })
      } catch {
        // Unreachable or a storage hiccup: try again next time.
      }
    })
  )
}

export async function startSolve(dataId: DataId, body: unknown, bytes: number): Promise<StartOutcome> {
  const checked = checkSolveRequest(body, bytes)
  if (!checked.ok) return { ok: false, status: /too large/.test(checked.error) ? 413 : 400, error: checked.error }
  const meta: SolveMeta = { ...checked.request, dataId }
  try {
    solverEnv() // a site with no service says so before it counts a start
  } catch (e: any) {
    return { ok: false, status: 503, error: e.message, unreachable: true }
  }
  await collectSolves(dataId)
  // Already solving this exact spot: hand back that call (no second charge, no slot used).
  const joining = await runningCallFor(dataId, checked.request.spot.key)
  if (joining) return { ok: true, callId: joining }
  const run = await reserveSolveRun(dataId, {
    ...SOLVE_LIMITS,
    perDay: dataId === OWNER_DATA_ID ? null : FRIEND_SOLVES_PER_DAY,
    siteDay: dataId === OWNER_DATA_ID ? null : SITE_SOLVES_PER_DAY,
  })
  if ('refused' in run)
    return {
      ok: false,
      status: 429,
      error:
        run.refused === 'running'
          ? `${SOLVE_LIMITS.running} solves are already running. Wait for one to finish.`
          : run.refused === 'hourly'
            ? `That is ${SOLVE_LIMITS.perHour} solves this hour, the limit. Try again later.`
            : run.refused === 'daily'
              ? `That is ${FRIEND_SOLVES_PER_DAY} solves in 24 hours, the limit. Try again later.`
              : 'The solver has reached its limit for today. Try again tomorrow.',
    }
  let started: string | null = null
  try {
    const out = await solverFetch('/solve', { method: 'POST', body: { input: checked.request.spot.input, meta } })
    if (typeof out?.callId !== 'string') throw new SolverUnreachable('The solver service did not start the solve.')
    started = out.callId
    await setSolveRunCall(dataId, run.id, out.callId, checked.request.spot.key)
    return { ok: true, callId: out.callId }
  } catch (e: any) {
    // Accepted by the service but not recorded here: stop it, or it runs on
    // paid compute outside his limits with nothing able to collect it.
    if (started) await solverFetch(`/cancel?id=${encodeURIComponent(started)}`, { method: 'POST' }).catch(() => undefined)
    await finishSolveRun(dataId, { runId: run.id }).catch(() => undefined)
    if (e instanceof SolverUnreachable) return { ok: false, status: 503, error: e.message, unreachable: true }
    throw e
  }
}

export type PollOutcome =
  | { state: 'missing' }
  | { state: 'unreachable'; error: string }
  | { state: 'running'; progress: any }
  | { state: 'cancelled' }
  | { state: 'failed'; error: string }
  | { state: 'done'; result: SolverResult; summary?: SolveSummary; saveError?: string }

/** Where one call stands; when it has finished, it is saved here (once per poll that finds it done). */
export async function pollSolve(dataId: DataId, call: string): Promise<PollOutcome> {
  let st: any
  try {
    st = await ownedStatus(dataId, call)
  } catch (e: any) {
    if (e instanceof SolverUnreachable) return { state: 'unreachable', error: e.message }
    throw e
  }
  if (!st) return { state: 'missing' }
  if (st.state === 'running') return { state: 'running', progress: st.progress ?? null }
  // Ended, one way or another: it stops counting against his running limit.
  await finishSolveRun(dataId, { callId: call })
  if (st.state === 'cancelled') return { state: 'cancelled' }
  if (st.state !== 'done') return { state: 'failed', error: String(st.error ?? 'The solve failed.') }

  const meta = st.meta as SolveMeta
  // Compacted BEFORE the size check: the raw result is full-precision floats
  // for every combo and can pass the limit that the stored form is far under.
  const result =
    st.result && typeof st.result === 'object' && st.result.node && typeof st.result.node.strategy === 'object'
      ? compactResult(st.result, meta.spot.heroCombo)
      : st.result
  const upload = { handId: meta.handId, step: meta.step, game: meta.game, spot: meta.spot, result }
  const checked = checkSolveUpload(upload, Buffer.byteLength(JSON.stringify(upload)))
  if (!checked.ok) return { state: 'failed', error: `The solver sent back a result that cannot be stored: ${checked.error}` }
  const summary = summarizeSolve(checked.upload, new Date().toISOString())
  try {
    await saveSolve(dataId, summary, checked.upload.spot, checked.upload.result)
    return { state: 'done', result: checked.upload.result, summary }
  } catch (e: any) {
    // The solve is good; only keeping it failed. Say both.
    return { state: 'done', result: checked.upload.result, saveError: String(e?.message ?? e) }
  }
}

/** Stop a call on the service. False when it is not this account's. */
export async function cancelSolve(dataId: DataId, call: string): Promise<boolean> {
  if (!(await ownedStatus(dataId, call))) return false
  await solverFetch(`/cancel?id=${encodeURIComponent(call)}`, { method: 'POST' })
  await finishSolveRun(dataId, { callId: call })
  return true
}

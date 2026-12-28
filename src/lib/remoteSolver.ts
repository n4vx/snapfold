// Solve a spot on the solver service, through /api/solves — the default path.
//
// Same shape as postflopSolver.solve (the in-browser solver, which stays as the
// fallback): SolverInput in, SolverResult out, `onProgress` and `signal`. The
// difference is where the result is kept: the SERVER saves a remote solve when
// it collects it (online/functions/analysis/status.ts), so a caller passes the
// hand it belongs to in `record` and must not save it again; `onSaved` reports
// how that went.
//
// Browser-only (fetch with his session cookie). The service itself is
// modal/solver_app.py; nothing here knows it exists beyond /api/solves.
import { LockedError } from './api'
import { errorSaid } from './errorSaid'
import type { SolveRequest, SolveSummary } from './solveRecord'
import type { SolverInput, SolverResult } from './solverTypes'
import type { SolverProgress } from './solverWorker'

/** The solver service could not be used — not a failed solve. The caller may offer the device instead. */
export class SolverUnreachableError extends Error {
  readonly unreachable = true
}

export interface RemoteSolveOptions {
  onProgress?: (p: SolverProgress) => void
  signal?: AbortSignal
  /** the hand this solve belongs to; the server files the result under it */
  record: SolveRequest
  /** how keeping the solve went: the library row, or why it was not stored */
  onSaved?: (outcome: { summary: SolveSummary } | { error: string }) => void
  /** ms between polls (tests) */
  pollMs?: number
  /**
   * A solve already started elsewhere — the coach's solve_spot, when it ran
   * out of time in the conversation. Polled (and saved) here, never started again.
   */
  callId?: string
  /**
   * Whether an abort also stops the solve on the server. Yes for his Stop;
   * no when the card merely went away — the server collects and saves a solve
   * nobody is watching (collectSolves in online/lib/solveRun.ts). Default yes.
   */
  cancelOnAbort?: () => boolean
}

/** consecutive failed polls tolerated before giving up — a dropped request on a phone is not a failed solve */
const POLL_RETRIES = 3

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(done, ms)
    function done() {
      signal?.removeEventListener('abort', abort)
      resolve()
    }
    function abort() {
      clearTimeout(t)
      reject(abortError())
    }
    signal?.addEventListener('abort', abort, { once: true })
  })

function abortError(): Error {
  return new DOMException('The solve was cancelled.', 'AbortError')
}

async function failure(res: Response): Promise<Error> {
  if (res.status === 401) return new LockedError()
  const body = await res.json().catch(() => ({}))
  const msg = errorSaid(body, res.status) || `the server answered ${res.status}`
  return body.unreachable ? new SolverUnreachableError(msg) : new Error(msg)
}

/** POST ?run=1 for a fresh solve; the call id to poll. */
async function startRemote(input: SolverInput, opts: RemoteSolveOptions): Promise<string> {
  const { onProgress, signal, record } = opts
  const maxIterations = input.maxIterations ?? 1000
  onProgress?.({ phase: 'loading', iteration: 0, maxIterations, exploitability: Infinity, target: 0, threads: 0 })
  let start: Response
  try {
    start = await fetch('/api/solves?run=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...record, spot: { ...record.spot, input } }),
      signal,
    })
  } catch (e) {
    if (signal?.aborted) throw abortError()
    throw new SolverUnreachableError(`The solver could not be reached: ${(e as Error).message}`)
  }
  if (!start.ok) throw await failure(start)
  return ((await start.json()) as { callId: string }).callId
}

export async function solveRemote(input: SolverInput, opts: RemoteSolveOptions): Promise<SolverResult> {
  const { onProgress, signal, onSaved, pollMs = 1500 } = opts
  if (signal?.aborted) throw abortError()
  const callId = opts.callId ?? (await startRemote(input, opts))
  const maxIterations = input.maxIterations ?? 1000

  const cancel = () => {
    if (opts.cancelOnAbort && !opts.cancelOnAbort()) return
    // Fire and forget: he stopped it.
    void fetch(`/api/solves?cancel=${encodeURIComponent(callId)}`, { method: 'POST' }).catch(() => undefined)
  }
  signal?.addEventListener('abort', cancel, { once: true })

  try {
    let misses = 0
    for (;;) {
      await sleep(pollMs, signal)
      let res: Response
      try {
        res = await fetch(`/api/solves?call=${encodeURIComponent(callId)}`, { signal })
      } catch (e) {
        if (signal?.aborted) throw abortError()
        if (++misses > POLL_RETRIES) throw new Error(`Lost touch with the solve: ${(e as Error).message}`)
        continue
      }
      if (!res.ok) {
        if (res.status >= 500 && ++misses <= POLL_RETRIES) continue
        throw await failure(res)
      }
      misses = 0
      const st = await res.json()
      if (st.state === 'running') {
        const p = st.progress
        if (p) {
          onProgress?.({
            phase: 'solving',
            iteration: p.iteration ?? 0,
            maxIterations,
            exploitability: p.exploitability ?? Infinity,
            target: p.target ?? 0,
            threads: p.threads ?? 0,
          })
        } else {
          onProgress?.({ phase: 'building', iteration: 0, maxIterations, exploitability: Infinity, target: 0, threads: 0 })
        }
        continue
      }
      if (st.state === 'done') {
        onSaved?.(st.summary ? { summary: st.summary } : { error: st.saveError ?? 'the server did not say' })
        return st.result as SolverResult
      }
      if (st.state === 'cancelled') throw abortError()
      throw new Error(st.error || 'The solve failed.')
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}

// Solve a postflop spot in the browser: SolverInput -> SolverResult.
//
// ENVIRONMENT-SPECIFIC, like equity.ts: this constructs a Web Worker
// (solverWorker.ts), which runs b-inary's postflop-solver compiled to
// WebAssembly from public/solver/. Browser only — the server, the coach and the
// hosted functions must not import this file or its worker.
//
// One worker, reused across solves while it stays healthy, one solve at a time
// (a second call waits for the first). Cancelling through `signal` terminates
// the worker — the solve loop is synchronous and would not read a message — so
// the next solve starts a fresh one, which also returns the memory at once.
// Errors reject with the solver's own sentence, which is meant to be shown.
import type { SolverInput, SolverResult } from './solverTypes'
import type { SolverMessage, SolverProgress, SolverRequest } from './solverWorker'

export type { SolverProgress } from './solverWorker'

export interface SolveOptions {
  onProgress?: (p: SolverProgress) => void
  signal?: AbortSignal
}

let worker: Worker | null = null
let nextId = 1
let queue: Promise<unknown> = Promise.resolve()

function getWorker(): Worker {
  worker ??= new Worker(new URL('./solverWorker.ts', import.meta.url), { type: 'module' })
  return worker
}

function dropWorker() {
  worker?.terminate()
  worker = null
}

function abortError(): Error {
  return new DOMException('The solve was cancelled.', 'AbortError')
}

function run(input: SolverInput, { onProgress, signal }: SolveOptions): Promise<SolverResult> {
  if (signal?.aborted) return Promise.reject(abortError())
  const id = nextId++
  const w = getWorker()
  return new Promise<SolverResult>((resolve, reject) => {
    const finish = () => {
      w.removeEventListener('message', onMessage)
      w.removeEventListener('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    const onMessage = (e: MessageEvent<SolverMessage>) => {
      const m = e.data
      if (m.id !== id) return
      if (m.type === 'progress') { onProgress?.(m.progress); return }
      finish()
      if (m.type === 'done') resolve(m.result)
      else {
        if (m.fatal) dropWorker()
        reject(new Error(m.message))
      }
    }
    const onError = (e: ErrorEvent) => {
      finish()
      dropWorker()
      reject(new Error(`The solver could not start: ${e.message || 'the worker failed to load'}.`))
    }
    const onAbort = () => {
      finish()
      dropWorker()
      reject(abortError())
    }
    w.addEventListener('message', onMessage)
    w.addEventListener('error', onError)
    signal?.addEventListener('abort', onAbort)
    const req: SolverRequest = { id, input }
    w.postMessage(req)
  })
}

export function solve(input: SolverInput, options: SolveOptions = {}): Promise<SolverResult> {
  // Turn and river starts run here too: public/solver/ was rebuilt from the
  // source that supports them (27 Dec 2026; test/solver.test.mjs solves one
  // spot from the flop, the turn and the river to the same answer).
  const p = queue.then(() => run(input, options))
  queue = p.catch(() => undefined)
  return p
}

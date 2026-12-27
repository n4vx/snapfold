// Web Worker that runs the postflop solver (solver/, compiled to WebAssembly).
//
// ENVIRONMENT-SPECIFIC, like equityWorker.ts: this file is a Worker and loads
// /solver/{mt,st}/solver.js from the site's public folder at runtime. Nothing
// on the server, the coach or the hosted functions may import it — they have
// no Worker and no public folder. Its only door is postflopSolver.ts.
//
// Two builds sit in public/solver/ (scripts/build-solver.sh):
//   mt  multithreaded (wasm-bindgen-rayon). Needs SharedArrayBuffer, which the
//       browser only gives a cross-origin-isolated page (COOP + COEP headers).
//   st  single-threaded. Works everywhere. Used whenever mt cannot start.
//
// The solve loop is synchronous WebAssembly: while it runs this worker reads no
// messages. Cancelling therefore terminates the worker from outside
// (postflopSolver.ts), which also hands the memory back at once.
import type { SolverInput, SolverResult } from './solverTypes'

export type SolverRequest = { id: number; input: SolverInput }

export interface SolverProgress {
  phase: 'loading' | 'building' | 'solving' | 'reading'
  iteration: number
  maxIterations: number
  /** bb; Infinity before the first measurement */
  exploitability: number
  /** bb */
  target: number
  threads: number
}

export type SolverMessage =
  | { id: number; type: 'progress'; progress: SolverProgress }
  | { id: number; type: 'done'; result: SolverResult }
  /** fatal: the WebAssembly instance is dead; the worker must be replaced */
  | { id: number; type: 'error'; message: string; fatal: boolean }

interface WasmSolve {
  memory_bytes(compressed: boolean): number
  allocate(budgetBytes: number): boolean
  run(n: number): boolean
  iterations(): number
  exploitability_bb(): number
  target_bb(): number
  result(): string
  free(): void
}
interface SolverModule {
  default(init: { module_or_path: string }): Promise<unknown>
  initThreadPool?(threads: number): Promise<unknown>
  last_panic(): string
  WasmSolve: new (inputJson: string) => WasmSolve
}

/** iterations between progress reports (and exploitability measurements) */
const CHUNK = 10
const GB = 1024 ** 3

/** Below this (32-bit estimate) the thread pool costs more than it saves:
 *  the 3-combo toy river in test/solver.test.mjs took 25s on 10 threads and
 *  1s on one. Small trees go to the single-threaded build. */
const SMALL_TREE_BYTES = 64 * 1024 ** 2

interface Builds { st: SolverModule; mt: SolverModule | null; threads: number }
let loaded: Promise<Builds> | null = null

async function loadBuild(kind: 'mt' | 'st'): Promise<SolverModule> {
  const base = new URL(`/solver/${kind}/`, self.location.origin)
  const mod = (await import(/* @vite-ignore */ new URL('solver.js', base).href)) as SolverModule
  await mod.default({ module_or_path: new URL('solver_bg.wasm', base).href })
  return mod
}

function load(): Promise<Builds> {
  loaded ??= (async () => {
    const st = await loadBuild('st')
    if (self.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined') {
      try {
        const mt = await loadBuild('mt')
        const threads = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 16))
        await mt.initThreadPool!(threads)
        return { st, mt, threads }
      } catch (err) {
        // Single-threaded only — slower, still exact.
        console.warn('Solver: multithreaded build unavailable, using one thread.', err)
      }
    }
    return { st, mt: null, threads: 1 }
  })()
  return loaded
}

/** How much memory the solver may take on this device, in bytes.
 *  wasm32 addresses 4GB at most; a phone gives a tab far less. */
function memoryBudget(): number {
  const ua = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)
  let budget = ios ? 1.5 * GB : 3.5 * GB
  const deviceGB = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  if (deviceGB) budget = Math.min(budget, (deviceGB * GB) / 2)
  return budget
}

function post(msg: SolverMessage) {
  ;(self as unknown as Worker).postMessage(msg)
}

self.onmessage = async (e: MessageEvent<SolverRequest>) => {
  const { id, input } = e.data
  const t0 = performance.now()
  const maxIterations = input.maxIterations ?? 1000
  const progress = (p: Omit<SolverProgress, 'maxIterations'>) =>
    post({ id, type: 'progress', progress: { ...p, maxIterations } })
  let mod: SolverModule | null = null
  let solve: WasmSolve | null = null
  let allocating = false
  try {
    progress({ phase: 'loading', iteration: 0, exploitability: Infinity, target: 0, threads: 0 })
    const builds = await load()
    const json = JSON.stringify(input)
    mod = builds.st
    solve = new mod.WasmSolve(json)
    let threads = 1
    if (builds.mt && solve.memory_bytes(false) >= SMALL_TREE_BYTES) {
      solve.free()
      mod = builds.mt
      solve = new mod.WasmSolve(json)
      threads = builds.threads
    }
    progress({ phase: 'building', iteration: 0, exploitability: Infinity, target: 0, threads })
    allocating = true
    solve.allocate(memoryBudget())
    allocating = false
    const target = solve.target_bb()
    for (;;) {
      const done = solve.run(CHUNK)
      progress({ phase: 'solving', iteration: solve.iterations(), exploitability: solve.exploitability_bb(), target, threads })
      if (done) break
    }
    progress({ phase: 'reading', iteration: solve.iterations(), exploitability: solve.exploitability_bb(), target, threads })
    const result = JSON.parse(solve.result()) as Omit<SolverResult, 'ms'>
    solve.free()
    post({ id, type: 'done', result: { ...result, ms: Math.round(performance.now() - t0) } as SolverResult })
  } catch (err) {
    // A WebAssembly.RuntimeError is a trap: an engine panic or a failed
    // allocation. The instance is unusable afterwards.
    const trap = err instanceof WebAssembly.RuntimeError
    let message = err instanceof Error ? err.message : String(err)
    if (trap) {
      const panic = mod?.last_panic() ?? ''
      message = panic
        ? `The solver stopped on an internal error: ${panic}`
        : allocating || /memory|unreachable/i.test(message)
          ? 'The solver ran out of memory on this device before it could finish. This spot is too big to solve here.'
          : `The solver stopped on an internal error (${message}).`
    } else if (!mod) {
      message = `The solver could not be loaded: ${message}`
    } else {
      try { solve?.free() } catch { /* already gone */ }
    }
    post({ id, type: 'error', message, fatal: trap || !mod })
  }
}

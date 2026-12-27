// Asking the worker for a solve, and not asking twice.
//
// Two things beyond the promise wrapper, both because a solve costs seconds:
//
//   It is cached, keyed by the spot. Flipping from CO back to BTN is instant the
//   second time, which is how the page is actually used — comparing seats, not
//   reading one.
//
//   In-flight requests are shared. He clicks through four seats in a second, and
//   without this the worker queues four full solves and the one he is looking at
//   arrives last.
import type { RangeParams, RangeSolution } from './rangeSpot'
import type { RangeRequest, RangeResponse } from './rangeWorker'

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, { resolve: (r: RangeSolution) => void; reject: (e: Error) => void }>()

/** Solved, or being solved. Keyed by `keyOf` — the spot, not the request. */
const cache = new Map<string, Promise<RangeSolution>>()

export const keyOf = (p: RangeParams): string =>
  `${p.seats}|${p.seat}|${p.bb}|${p.anteStyle}|${p.ante}`

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./rangeWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<RangeResponse>) => {
      const p = pending.get(e.data.id)
      if (!p) return
      pending.delete(e.data.id)
      if (e.data.solution) p.resolve(e.data.solution)
      else p.reject(new Error(e.data.error || 'That spot could not be solved.'))
    }
    worker.onerror = () => {
      // The worker itself died — fail everything waiting rather than leave the
      // page spinning on promises that will never settle.
      for (const [, p] of pending) p.reject(new Error('The solver stopped unexpectedly.'))
      pending.clear()
      worker?.terminate()
      worker = null
    }
  }
  return worker
}

export function solved(params: RangeParams): Promise<RangeSolution> {
  const key = keyOf(params)
  const hit = cache.get(key)
  if (hit) return hit

  const id = nextId++
  const req: RangeRequest = { id, params }
  const run = new Promise<RangeSolution>((resolve, reject) => {
    pending.set(id, { resolve, reject })
    getWorker().postMessage(req)
  }).catch(err => {
    // A failed solve must not be remembered as the answer — the table may simply
    // not have loaded yet, and the next attempt should be allowed to work.
    cache.delete(key)
    throw err
  })

  cache.set(key, run)
  return run
}

/** Already worked out, so a render can use it without waiting. */
export const isSolved = (params: RangeParams): boolean => cache.has(keyOf(params))

// Promise wrapper around the Monte Carlo equity worker.
import type { EquityRequest, EquityResult, VillainSpec } from './equityWorker'

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, (r: EquityResult) => void>()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./equityWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<EquityResult>) => {
      const resolve = pending.get(e.data.id)
      if (resolve) { pending.delete(e.data.id); resolve(e.data) }
    }
  }
  return worker
}

export function computeEquity(
  hero: number[],
  board: number[],
  villains: VillainSpec[],
  iters = 20000
): Promise<EquityResult> {
  const id = nextId++
  const req: EquityRequest = { id, hero, board, villains, iters }
  return new Promise(resolve => {
    pending.set(id, resolve)
    getWorker().postMessage(req)
  })
}

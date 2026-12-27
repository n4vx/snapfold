// Monte Carlo equity engine. The solver itself is pure and is also called
// directly from Node (see equityNode.ts); only the glue at the bottom is
// worker-specific.
import { evaluate7 } from './evaluator'

export interface VillainSpec {
  random?: boolean
  combos?: [number, number][]
  hand?: [number, number]
}

export interface EquityRequest {
  id: number
  hero: number[]
  board: number[]
  villains: VillainSpec[]
  iters: number
  /**
   * Fixes the RNG stream. Without it the seed comes from `id`, which is a
   * per-session counter — fine for a throwaway browser run, useless for a
   * persisted cache, where the same hand must yield the same number forever.
   * Callers that persist results must derive this from the input (hand id +
   * step), never from call order.
   */
  seed?: number
}

export interface EquityResult {
  id: number
  equity: number
  win: number
  tie: number
  iters: number
}

// deterministic xorshift32
function makeRng(seed: number) {
  let x = seed || 88675123
  return () => {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5
    return (x >>> 0) / 4294967296
  }
}

/** Pure solver — no worker, no globals. Same input, same output, always. */
export function runEquity(req: EquityRequest): EquityResult {
  const { hero, board, villains, iters } = req
  // `?? id` preserves the browser's existing per-request stream exactly
  const rng = makeRng((req.seed ?? req.id) * 2654435761 + 1)
  const baseUsed = new Uint8Array(52)
  for (const c of hero) baseUsed[c] = 1
  for (const c of board) baseUsed[c] = 1
  for (const v of villains) if (v.hand) { baseUsed[v.hand[0]] = 1; baseUsed[v.hand[1]] = 1 }

  let winSum = 0
  let done = 0
  const used = new Uint8Array(52)
  const vCards: number[][] = villains.map(() => [0, 0])
  const fullBoard = new Array(5).fill(0)

  outer: for (let it = 0; it < iters; it++) {
    used.set(baseUsed)
    // assign villain hands
    for (let vi = 0; vi < villains.length; vi++) {
      const v = villains[vi]
      if (v.hand) { vCards[vi][0] = v.hand[0]; vCards[vi][1] = v.hand[1]; continue }
      if (v.combos) {
        let placed = false
        for (let attempt = 0; attempt < 50; attempt++) {
          const [a, b] = v.combos[(rng() * v.combos.length) | 0]
          if (!used[a] && !used[b]) { used[a] = 1; used[b] = 1; vCards[vi][0] = a; vCards[vi][1] = b; placed = true; break }
        }
        if (!placed) continue outer // dead combo collision; skip iteration
      } else {
        // random hand
        for (let k = 0; k < 2; k++) {
          let c
          do { c = (rng() * 52) | 0 } while (used[c])
          used[c] = 1
          vCards[vi][k] = c
        }
      }
    }
    // complete board
    let bn = 0
    for (; bn < board.length; bn++) fullBoard[bn] = board[bn]
    for (; bn < 5; bn++) {
      let c
      do { c = (rng() * 52) | 0 } while (used[c])
      used[c] = 1
      fullBoard[bn] = c
    }

    const heroScore = evaluate7([hero[0], hero[1], ...fullBoard])
    let best = heroScore
    let tiedWithHero = 1
    for (let vi = 0; vi < villains.length; vi++) {
      const s = evaluate7([vCards[vi][0], vCards[vi][1], ...fullBoard])
      if (s > best) { best = s; tiedWithHero = 0 }
      else if (s === best && best === heroScore) tiedWithHero++
    }
    if (best === heroScore) winSum += 1 / tiedWithHero
    done++
  }

  return {
    id: req.id,
    equity: done ? winSum / done : 0,
    win: done ? winSum / done : 0,
    tie: 0,
    iters: done,
  }
}

// Worker glue, attached only inside a real worker scope: Node has no `self` at
// all, and on the main thread `self` is the window — hooking onmessage there
// would hijack cross-window messaging for nobody's benefit.
const workerScope =
  typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope
    ? (self as unknown as Worker)
    : null

if (workerScope) {
  workerScope.onmessage = (e: MessageEvent<EquityRequest>) => {
    workerScope.postMessage(runEquity(e.data))
  }
}

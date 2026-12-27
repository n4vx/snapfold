// Node-side twin of computeEquity, for precomputation on the server.
//
// Deliberately does NOT import ./equity — that module constructs a Web Worker on
// first use. Here the solver runs inline and the caller owns concurrency, which
// is what keeps the fan quiet: one worker_thread per job at most, never a pool
// spun up behind the caller's back.
import { runEquity, type EquityResult, type VillainSpec } from './equityWorker'

/**
 * `seed` is mandatory in spirit even though it has a default: results get
 * persisted, so the caller must derive it from the hand (id + street + spot) so
 * a re-run of the same hand reproduces the same number bit for bit.
 */
export async function computeEquityNode(
  hero: number[],
  board: number[],
  villains: VillainSpec[],
  iters = 20000,
  seed = 1
): Promise<EquityResult> {
  // synchronous under the hood; async keeps the signature swappable with computeEquity
  return runEquity({ id: seed, hero, board, villains, iters, seed })
}

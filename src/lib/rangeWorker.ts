// The equilibrium solve, off the main thread.
//
// A full-table solve is five to fifteen seconds of solid arithmetic. On the main
// thread that is a frozen page — no scrolling, no clicking the button you just
// realised you wanted instead. `pushfold.ts` yields to the event loop as it goes,
// which keeps a page technically alive, but "technically alive" is a page that
// stutters for ten seconds and that is not what this one should feel like.
//
// So it runs here, exactly like the Monte Carlo equity worker beside it, and the
// page stays a page while it thinks.
import { loadPreflopEquity } from './preflopEquity'
import { solveRange, type RangeParams, type RangeSolution } from './rangeSpot'

export interface RangeRequest {
  id: number
  params: RangeParams
}

export interface RangeResponse {
  id: number
  solution: RangeSolution | null
  /** What went wrong, if the table would not load or the spot made no sense. */
  error?: string
}

self.onmessage = async (e: MessageEvent<RangeRequest>) => {
  const { id, params } = e.data
  try {
    await loadPreflopEquity()
    const solution = await solveRange(params)
    const res: RangeResponse = { id, solution }
    self.postMessage(res)
  } catch (err) {
    // Reported rather than swallowed: a page that says "solving…" forever is the
    // failure this app keeps writing down — never render a failure as absence.
    const res: RangeResponse = { id, solution: null, error: err instanceof Error ? err.message : String(err) }
    self.postMessage(res)
  }
}

// How hard a solve tries — shared by the spot builder (solveSpot.ts), which
// sets it, and the solve store's request check (solveRecord.ts), which clamps
// what arrives to it.
//
// Its own file so solveRecord.ts need not import solveSpot.ts: solveRecord is
// in the v1 grading fingerprint's import graph (server/analyze.mjs keyFor),
// and solveSpot now reads rangeLine.ts for turn/river starts — which must stay
// out of that graph (test/rangeLine.test.mjs).

/**
 * Precision: stop at 1% of the starting pot, but never chase below 0.1bb — in
 * a 2bb limped pot 1% is 0.02bb, hundreds of iterations for nothing a 2€ game
 * can feel. And stop at 300 iterations regardless; the card shows the
 * exploitability actually reached.
 */
export const TARGET_SHARE = 0.01
export const TARGET_FLOOR_BB = 0.1
export const MAX_ITERATIONS = 300

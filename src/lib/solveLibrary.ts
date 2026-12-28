// The browser's side of /api/solves: the library of solves he has run.
//
// Unlike the analysis cache in api.ts, nothing here fails silently. A list that
// could not be loaded throws; it never comes back as an empty list, because "you
// have not solved this hand" and "the solves could not be read" are different
// facts and only one of them is true (CLAUDE.md: never report a failure as
// absence). The one null is fetchSolve's, and it means the server answered 404 —
// it looked, and there is no solve under that key.
//
// Served hosted by online/functions/analysis/status.ts (`?part=solves`, through
// a rewrite in vercel.json). Shapes and compaction: src/lib/solveRecord.ts.
import { LockedError } from './api'
import { errorSaid } from './errorSaid'
import { compactResult, type SolveSummary, type SolveUpload } from './solveRecord'
import type { SolveSpot, SolverResult } from './solverTypes'

export type { SolveSummary } from './solveRecord'

async function failure(res: Response, what: string): Promise<Error> {
  if (res.status === 401) return new LockedError()
  const body = await res.json().catch(() => ({}))
  return new Error(`${what}: ${errorSaid(body, res.status) || `server answered ${res.status}`}`)
}

/** Save a finished solve (replacing any earlier one of the same spot). */
export async function saveSolve(up: SolveUpload): Promise<SolveSummary> {
  // Compacted here as well as on the server: it is the same result, a third the size to send.
  const body: SolveUpload = { ...up, result: compactResult(up.result, up.spot.heroCombo) }
  const res = await fetch('/api/solves', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw await failure(res, 'Could not save the solve')
  return (await res.json()).summary
}

/** The account's solves as summaries, newest first — or one hand's. Throws when they could not be read. */
export async function listSolves(handId?: string): Promise<SolveSummary[]> {
  const res = await fetch(handId ? `/api/solves?hand=${encodeURIComponent(handId)}` : '/api/solves')
  if (!res.ok) throw await failure(res, 'Could not load your solves')
  const items = (await res.json()).items
  if (!Array.isArray(items)) throw new Error('Could not load your solves: the server sent no list')
  return items
}

/** One solve in full. Null only when the server says there is none under that key. */
export async function fetchSolve(
  key: string
): Promise<{ summary: SolveSummary; spot: SolveSpot; result: SolverResult } | null> {
  const res = await fetch(`/api/solves?key=${encodeURIComponent(key)}`)
  if (res.status === 404) return null
  if (!res.ok) throw await failure(res, 'Could not load the solve')
  return res.json()
}

/** Remove one solve from the library. True when there was one. */
export async function deleteSolve(key: string): Promise<boolean> {
  const res = await fetch(`/api/solves?key=${encodeURIComponent(key)}`, { method: 'DELETE' })
  if (!res.ok) throw await failure(res, 'Could not delete the solve')
  return !!(await res.json()).deleted
}

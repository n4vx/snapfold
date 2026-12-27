// "A solve was saved" and "show me that solve", between the parts of the page
// that never hold each other: the coach (a side column, or a popout window),
// the replayer and the report store (api.ts). No imports, on purpose — api.ts
// and solveLibrary.ts both use it, and solveLibrary already imports api.ts.
//
// Browser only; harmless anywhere else (every function checks for `window`).

/** Window event: a solve landed in his library. detail: { handId, step }. */
export const SOLVE_SAVED = 'snapfold:solve-saved'
/** Window event: open this solve in the replayer. detail: { handId, step }. */
export const OPEN_SOLVE = 'snapfold:open-solve'

export interface SolveRef {
  handId: string
  step: number
}

function fire(name: string, ref: SolveRef) {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(name, { detail: ref }))
  // The popped-out coach: tell the main window too, where the replayer is.
  try {
    const opener = window.opener as Window | null
    if (opener && opener !== window && opener.location.origin === window.location.origin) {
      opener.dispatchEvent(new CustomEvent(name, { detail: ref }))
    }
  } catch {
    // Another origin's window, or closed: nothing to tell.
  }
}

/** The report store re-reads the solves (grades move), the replayer marks it solved. */
export function announceSolveSaved(ref: SolveRef): void {
  fire(SOLVE_SAVED, ref)
}

/**
 * The replayer shows this solve: the hand, at that decision, with its solve open.
 * Kept until a replayer takes it, so a request made while the replayer is not on
 * screen (it is navigated to first) is still waiting when it mounts.
 */
let pending: SolveRef | null = null
export function requestOpenSolve(ref: SolveRef): void {
  pending = ref
  fire(OPEN_SOLVE, ref)
}
export function takeOpenSolve(): SolveRef | null {
  const p = pending
  pending = null
  return p
}

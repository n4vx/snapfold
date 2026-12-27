// The coach's own window, for a second screen.
//
// On one laptop screen the coach is a column beside the page, and that is the
// default way in. This window is what "Pop out" opens; once it is up, every
// "open in coach" in the app goes to it rather than opening the column as well
// (see `coachWindowIsOpen`), until it is closed or popped back in.
//
// Not in src/lib: that is bundled into node and a worker as well as the browser,
// and everything in it has to be free of the DOM.
import { popoutHref } from '../lib/nav'

/**
 * One name, so a second click takes over the window already on his other screen
 * rather than opening a third one. Passing the same name to `window.open` aims
 * the existing window at the new address instead of making one.
 */
export const COACH_WINDOW = 'snapfold-coach'

/** The popout asking to come back into the page it was opened from. */
export const DOCK_COACH_MESSAGE = 'snapfold:dock-coach'

const FEATURES = 'width=560,height=920,menubar=no,toolbar=no,location=no,status=no'

/**
 * Open the coach's own window on `scope`, or return null if the browser refused.
 *
 * Refusal is normal rather than exceptional — a popup blocker, or a click the
 * browser did not count as a gesture — so every caller has to have somewhere
 * else to put the conversation. Losing it entirely because a window did not
 * open is worse than showing it in the wrong place.
 */
let opened: Window | null = null

export function openCoachWindow(scope: string): Window | null {
  const win = window.open(`${window.location.pathname}${popoutHref(scope)}`, COACH_WINDOW, FEATURES)
  if (!win) return null
  win.focus()
  opened = win
  return win
}

/**
 * Whether a window this page popped out is still up.
 *
 * Only one this page opened, held by reference: a reload forgets it, and the
 * coach then opens in the column — a second copy he can close, which is better
 * than a stale "it is open somewhere" note aiming every click at a window that
 * was closed hours ago and spawning a new one.
 */
export function coachWindowIsOpen(): boolean {
  return !!opened && !opened.closed
}

const SCOPE_KEY = 'snapfold-coach-window-scope'

/**
 * The coach window saying which conversation it is showing, or that it closed.
 *
 * The main window needs this to answer "Open in coach" on a hand: if the coach
 * is already on that hand's tournament, the answer is to bring it forward, not
 * to start a new thread (see coachScopeForHandIn in lib/scope.ts). Storage
 * rather than a channel because it is read at the moment of a click and a
 * channel would need asking and waiting; and the window switches conversations
 * inside itself, so what it was opened on says nothing about what it is on now.
 */
export function rememberCoachWindowScope(scope: string | null): void {
  try {
    if (scope) localStorage.setItem(SCOPE_KEY, scope)
    else localStorage.removeItem(SCOPE_KEY)
  } catch {
    /* private mode — "Open in coach" on a hand just opens the hand's thread */
  }
}

/** What the coach window has open, or null if there is no coach window. */
export function coachWindowScope(): string | null {
  try {
    return localStorage.getItem(SCOPE_KEY)
  } catch {
    return null
  }
}

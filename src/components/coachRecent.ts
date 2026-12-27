// Which conversation the Coach button opens.
//
// It opened `global` — "Everything you have played", the oldest thread there
// is — on every fresh page, because the page had no memory of what he had been
// talking about. He reads that as the coach dragging up a conversation from
// weeks ago. What he means by the button is "the coach": the conversation he
// is in, if he is in one, and a clean page if he is not.
//
// "In one" is decided by time: a conversation opened, switched to or written
// in within the last two hours is the current one, in whichever window it
// happened (the popout shares this storage). Past that, the button starts a
// new conversation — which costs nothing, since a thread only exists once
// something has been said in it.
//
// Not in src/lib: localStorage is the browser's, and src/lib must not need one.
import { newChatScope } from '../lib/coachChat'

const KEY = 'snapfold-coach-current'
/** A gap longer than this and the conversation is over. Roughly a break between sessions. */
const CURRENT_FOR_MS = 2 * 60 * 60 * 1000

/** Mark a conversation as the one he is in, as of now. */
export function touchCoachScope(scope: string | null | undefined): void {
  if (!scope) return
  try {
    localStorage.setItem(KEY, JSON.stringify({ scope, at: Date.now() }))
  } catch {
    /* private mode — the button just starts a new conversation each time */
  }
}

/** The conversation he is in, or null if he has not been in one lately. */
export function currentCoachScope(now = Date.now()): string | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (raw && typeof raw.scope === 'string' && typeof raw.at === 'number' && now - raw.at < CURRENT_FOR_MS) {
      return raw.scope
    }
  } catch {
    /* unreadable — treat as no current conversation */
  }
  return null
}

/** What the Coach button should open: the current conversation, else a new one. */
export function coachScopeForButton(): string {
  return currentCoachScope() ?? newChatScope()
}

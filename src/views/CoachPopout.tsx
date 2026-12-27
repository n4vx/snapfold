// The coach running as its own window, on the second screen.
//
// Its own root: no hand history, no top bar, and none of the main window's
// tab/scope/step URL machinery, which is about a screen this window does not
// have. It keeps exactly one thing in its address — which conversation is open —
// so that a reload lands where he was. What it cannot know on its own is which
// hand the main window is showing; that arrives over a channel rather than
// through props, see lib/viewedHand.ts.
import { useEffect, useState } from 'react'
import Coach, { headingFor } from './Coach'
import { parseHash, popoutHref } from '../lib/nav'
import { useViewedHand } from '../lib/viewedHand'
import { rememberCoachWindowScope } from '../components/coachWindow'

export default function CoachPopout() {
  // Read once, then written back on every change. Reading once is right — the
  // window opens on whatever was showing when it was popped and owns where it
  // goes after that — but it used never to write, so the address stayed frozen
  // on that first conversation. This window lives on his second screen all
  // evening, and every refresh threw him back to whichever thread he happened
  // to have open hours earlier.
  const [scope, setScope] = useState(() => parseHash().item)
  const viewed = useViewedHand()

  /**
   * Someone aimed this window somewhere new.
   *
   * "Open in coach" reuses the window by name, so a second hand does not open a
   * third window — it points this one at a new address. That is a hash change in
   * a document that never reloads, so without this the window comes to the front
   * still showing the conversation it had before, which reads as the button
   * having done nothing.
   */
  useEffect(() => {
    const onHash = () => setScope(parseHash().item)
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // For the main window's "Open in coach" — see rememberCoachWindowScope.
  // Cleared on the way out, or a closed window would keep claiming a thread.
  useEffect(() => {
    rememberCoachWindowScope(scope || 'global')
  }, [scope])
  useEffect(() => {
    const gone = () => rememberCoachWindowScope(null)
    window.addEventListener('pagehide', gone)
    return () => window.removeEventListener('pagehide', gone)
  }, [])

  // Named in the window switcher and on the dock. It is one of several windows
  // he is holding at once, and "Snapfold" told him nothing about which.
  useEffect(() => {
    document.title = `Coach — ${headingFor(scope || 'global')}`
  }, [scope])

  return (
    <Coach
      standalone
      scope={scope}
      viewing={viewed.id}
      viewingCard={viewed.card}
      onScopeChange={next => {
        setScope(next)
        // replace, not push: switching conversations inside the window is
        // moving around one thing, not navigating, and a Back button that walks
        // through every thread he glanced at is not what Back is for.
        window.history.replaceState(null, '', popoutHref(next))
      }}
    />
  )
}

// Telling a coach in another window which hand is on screen.
//
// The docked coach follows the replayer because App hands it the id straight
// down the tree. A popped-out coach is a different window with its own React
// root, and the only wire between the two ran the other way: the popout posts
// to `window.opener` when you click a hand it has named. So the second-screen
// setup the popout exists for — replayer on one monitor, coach on the other —
// was the one place the coach could not see what you were looking at.
//
// BroadcastChannel rather than postMessage on the handle window.open returns:
// either window can be reloaded independently, and a stored reference does not
// survive that. A channel is addressed by name, so both sides simply rejoin.
// Same-origin by definition, so there is nothing here to origin-check.
import { useEffect, useRef, useState } from 'react'
import type { HandCard } from './handCard'

const CHANNEL = 'snapfold:viewing'

/**
 * The hand, and how to say its name.
 *
 * The card travels with the id because only the main window has the history to
 * build one from — the popout is a root with no hand data at all, and a header
 * that reads `wx:4969711164441688497-27-1786911870` is the id leaking onto the
 * screen. See src/lib/handCard.ts.
 */
export interface Viewed {
  id: string | null
  card: HandCard | null
}

type Msg =
  /** The main window, saying what the replayer is on. Null when it is elsewhere. */
  | { type: 'viewing'; id: string | null; card?: HandCard | null }
  /** A window that has just opened, asking. Channels do not replay. */
  | { type: 'ask' }

function open(): BroadcastChannel | null {
  try {
    return 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null
  } catch {
    // Nothing here is load-bearing: without it the popout simply does not
    // follow, exactly as it did before.
    return null
  }
}

/**
 * Publish the hand on screen, from the window that owns the replayer.
 *
 * A channel never delivers to its own sender, so this cannot hear itself.
 */
export function usePublishViewedHand(id: string | null, card: HandCard | null = null): void {
  const chan = useRef<BroadcastChannel | null>(null)
  const latest = useRef<Viewed>({ id, card })
  latest.current = { id, card }

  useEffect(() => {
    const ch = open()
    chan.current = ch
    if (!ch) return
    // A popout opened ten minutes after the last hand change has missed every
    // message. It asks on mount; this answers.
    const onMessage = (e: MessageEvent<Msg>) => {
      if (e.data?.type === 'ask') ch.postMessage({ type: 'viewing', ...latest.current })
    }
    ch.addEventListener('message', onMessage)
    return () => {
      ch.removeEventListener('message', onMessage)
      ch.close()
      chan.current = null
    }
  }, [])

  // Separate, so moving to the next hand republishes without tearing down the
  // channel. Effects run in order, so the first publish lands after the open.
  useEffect(() => {
    chan.current?.postMessage({ type: 'viewing', id, card })
  }, [id, card])
}

const NOTHING: Viewed = { id: null, card: null }

/** The hand the main window is showing, for a coach that is not in it. */
export function useViewedHand(): Viewed {
  const [seen, setSeen] = useState<Viewed>(NOTHING)

  useEffect(() => {
    const ch = open()
    if (!ch) return
    const onMessage = (e: MessageEvent<Msg>) => {
      if (e.data?.type === 'viewing') setSeen({ id: e.data.id, card: e.data.card ?? null })
    }
    ch.addEventListener('message', onMessage)
    // Either order works: ask, and if the main window is not up yet it will
    // publish of its own accord the moment it mounts.
    ch.postMessage({ type: 'ask' })
    return () => {
      ch.removeEventListener('message', onMessage)
      ch.close()
    }
  }, [])

  return seen
}

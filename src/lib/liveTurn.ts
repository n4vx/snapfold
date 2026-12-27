// An answer being written in one window, shown in another.
//
// The coach's answer is a stream held open by the page that asked — and the
// coach lives in its own window on his second screen, opened from the main
// one. "Pop back in" used to close that window on the spot. Mid-answer, that
// meant the stream died with the page, the server stopped the model, and the
// dock that opened in the main window read the thread before the cut-off text
// had been written down: his question, and nothing under it. Forty seconds of
// answer, gone, because he moved it to the other screen.
//
// So the window that asked keeps the stream until the answer is finished, and
// while it is finishing it publishes what it has here. A coach in another
// window on the same conversation shows that text live, exactly as if it were
// its own, and reads the thread back once the turn has settled. Stop works from
// either side: the window that is not holding the stream asks the one that is.
//
// Same wire as lib/viewedHand.ts, for the same reason: BroadcastChannel is
// addressed by name, so either window can be reloaded and both simply rejoin.
// Same-origin by definition, so nothing here is origin-checked. Browser-only,
// like its sibling — nothing in the engine bundle imports it.
import { useEffect, useRef, useState } from 'react'
import type { CoachAction } from './coachChat'

const CHANNEL = 'snapfold:turn'

/** What another window has written so far on one conversation. */
export interface LiveTurn {
  scope: string
  text: string
  actions: CoachAction[]
}

type Msg =
  /**
   * The window holding the stream, saying where it is. `busy: false` closes it.
   * `from` is the coach that sent it — see `useLiveTurn` for why it matters.
   */
  | { type: 'turn'; from: string; scope: string; busy: boolean; text: string; actions: CoachAction[] }
  /** A window that has just opened a conversation, asking whether anyone is writing on it. */
  | { type: 'ask'; from: string; scope: string }
  /** The coach holding the stream was closed mid-answer. The answer still lands in the thread. */
  | { type: 'gone'; from: string; scope: string }
  /** The Stop button, pressed in a window that is not holding the stream. */
  | { type: 'stop'; scope: string }

function open(): BroadcastChannel | null {
  try {
    return 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null
  } catch {
    // Without it the two windows simply do not see each other's answers, which
    // is how it was before.
    return null
  }
}

/**
 * A name for one coach on screen, handed to both hooks below.
 *
 * A channel never delivers to the object that sent — but it DOES deliver to
 * every other channel of the same name in the same window, and one coach holds
 * two: the one it publishes on and the one it listens on. So every coach heard
 * its own answer as one "being written elsewhere", and read the thread back from
 * the server to catch up — before his question had been written there. The
 * question he had just sent vanished off the screen until the answer finished.
 */
export function useTurnSource(): string {
  const [id] = useState(() => Math.random().toString(36).slice(2))
  return id
}

interface Own {
  busy: boolean
  text: string
  actions: CoachAction[]
}

/**
 * Publish this window's turn, from the window that holds the stream.
 *
 * Republished on every change, which is every chunk — a few kilobytes at most,
 * and a channel copy is cheap. `busy` going false is the signal that the turn
 * has settled and the thread can be read back; nothing else says so.
 */
export function usePublishTurn(from: string, scope: string, own: Own, onStop: () => void): void {
  const chan = useRef<BroadcastChannel | null>(null)
  const latest = useRef({ from, scope, ...own })
  latest.current = { from, scope, ...own }
  const stop = useRef(onStop)
  stop.current = onStop

  useEffect(() => {
    const ch = open()
    chan.current = ch
    if (!ch) return
    const onMessage = (e: MessageEvent<Msg>) => {
      const m = e.data
      if (!m || m.scope !== latest.current.scope || ('from' in m && m.from === latest.current.from)) return
      // A dock that opened halfway through has missed every chunk so far. It
      // asks; this answers with the whole of it.
      if (m.type === 'ask' && latest.current.busy) ch.postMessage({ type: 'turn', ...latest.current })
      if (m.type === 'stop' && latest.current.busy) stop.current()
    }
    ch.addEventListener('message', onMessage)
    return () => {
      const { busy, scope: writing } = latest.current
      if (busy) ch.postMessage({ type: 'gone', from: latest.current.from, scope: writing })
      ch.removeEventListener('message', onMessage)
      ch.close()
      chan.current = null
    }
  }, [])

  // Separate, so a chunk republishes without tearing the channel down. Only
  // while busy, and once more the moment it stops: a window that is idle has
  // nothing to say, and saying it would look like a turn ending elsewhere.
  const wasBusy = useRef(false)
  useEffect(() => {
    if (!own.busy && !wasBusy.current) return
    wasBusy.current = own.busy
    chan.current?.postMessage({ type: 'turn', from, scope, busy: own.busy, text: own.text, actions: own.actions })
  }, [from, scope, own.busy, own.text, own.actions])
}

/**
 * What another window is writing on `scope` right now, or null.
 *
 * `onSettled` fires when that turn ends — the thread has the answer by then,
 * and this window should read it back.
 */
export function useLiveTurn(from: string, scope: string, onSettled: () => void): LiveTurn | null {
  const [live, setLive] = useState<LiveTurn | null>(null)
  const settled = useRef(onSettled)
  settled.current = onSettled

  useEffect(() => {
    setLive(null)
    const ch = open()
    if (!ch) return
    const onMessage = (e: MessageEvent<Msg>) => {
      const m = e.data
      // Not settled: whoever listens goes on waiting for the thread itself.
      if (m?.type === 'gone' && m.scope === scope && m.from !== from) return setLive(null)
      if (m?.type !== 'turn' || m.scope !== scope) return
      // Its own answer, heard through its own other channel. Not elsewhere.
      if (m.from === from) return
      if (m.busy) {
        setLive({ scope, text: m.text, actions: m.actions })
      } else {
        setLive(null)
        settled.current()
      }
    }
    ch.addEventListener('message', onMessage)
    ch.postMessage({ type: 'ask', from, scope })
    return () => {
      ch.removeEventListener('message', onMessage)
      ch.close()
    }
  }, [from, scope])

  return live
}

/** Ask whichever window holds the stream on `scope` to stop it. */
export function stopTurnElsewhere(scope: string): void {
  const ch = open()
  if (!ch) return
  ch.postMessage({ type: 'stop', scope })
  ch.close()
}

// The coach's hand numbers, resolved in whichever window has the hands.
//
// The popped-out coach holds no history, so it sends the conversation to the main
// window and gets the linked text back. Same wire as lib/viewedHand.ts, for the
// same reason: either window can reload without breaking it.
import { useEffect, useMemo, useState } from 'react'
import { linkHands, mentionIndex, type LinkedText, type MentionIndex, type MentionTurn } from './handMentions'
import type { HeroRef } from './hero'
import type { Hand } from './types'

const CHANNEL = 'snapfold:hand-mentions'

type Msg =
  | { type: 'ask'; key: string; scope: string; turns: MentionTurn[] }
  | { type: 'linked'; key: string; linked: (LinkedText | null)[] }
  /** The main window has just loaded its hands: ask again. */
  | { type: 'ready' }

function open(): BroadcastChannel | null {
  try {
    return 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null
  } catch {
    // Without it the popout shows plain numbers, as it always did.
    return null
  }
}

/** Answer the popped-out coach, from the window that owns the history. */
export function useAnswerHandMentions(hands: Hand[] | undefined, hero: HeroRef | undefined): void {
  useEffect(() => {
    if (!hands?.length || !hero) return
    const ch = open()
    if (!ch) return
    let ix: MentionIndex | null = null
    const onMessage = (e: MessageEvent<Msg>) => {
      if (e.data?.type !== 'ask') return
      ix ??= mentionIndex(hands, hero)
      ch.postMessage({ type: 'linked', key: e.data.key, linked: linkHands(ix, e.data.scope, e.data.turns) } satisfies Msg)
    }
    ch.addEventListener('message', onMessage)
    ch.postMessage({ type: 'ready' } satisfies Msg)
    return () => {
      ch.removeEventListener('message', onMessage)
      ch.close()
    }
  }, [hands, hero])
}

const NONE: (LinkedText | null)[] = []

/** Per turn, its text with the hands linked, or null to show it as written. */
export function useHandMentions(
  scope: string,
  entries: MentionTurn[],
  hands: Hand[] | undefined,
  hero: HeroRef | undefined
): (LinkedText | null)[] {
  const here = !!hands && !!hero
  const ix = useMemo(() => (hands && hero ? mentionIndex(hands, hero) : null), [hands, hero])
  const local = useMemo(() => (ix ? linkHands(ix, scope, entries) : NONE), [ix, scope, entries])

  const [remote, setRemote] = useState<{ entries: MentionTurn[]; linked: (LinkedText | null)[] } | null>(null)
  useEffect(() => {
    if (here || !entries.some(e => e.role === 'assistant' && e.content.includes('#'))) return
    const ch = open()
    if (!ch) return
    const key = `${Date.now()}-${Math.random()}`
    const ask = () =>
      ch.postMessage({
        type: 'ask',
        key,
        scope,
        turns: entries.map(e => ({
          role: e.role,
          content: e.content,
          viewing: e.viewing,
          actions: e.actions?.map(a => ({ name: a.name, input: a.input, card: a.card ? { id: a.card.id } : null })),
        })),
      } satisfies Msg)
    const onMessage = (e: MessageEvent<Msg>) => {
      if (e.data?.type === 'ready') ask()
      else if (e.data?.type === 'linked' && e.data.key === key) setRemote({ entries, linked: e.data.linked })
    }
    ch.addEventListener('message', onMessage)
    ask()
    return () => {
      ch.removeEventListener('message', onMessage)
      ch.close()
    }
  }, [here, scope, entries])

  if (here) return local
  // An answer about an older list would put one reply's links on another.
  return remote?.entries === entries ? remote.linked : NONE
}

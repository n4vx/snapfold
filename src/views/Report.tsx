// How you did — over a career, a night, or one tournament.
//
// These were three tabs. They asked the same question at three grains, each
// with its own layout, and the session picker was a fourth control over the
// same axis. So the picker decides the grain and this decides which report
// answers it; there is nothing left to keep in sync.
//
// A tournament has one more screen: its Close calls, reviewed one at a time.
// That is the report's `item` — `close`, or `close:<hand>@<step>` for one
// decision — in the address, so the replayer's Back returns to it.
import { useEffect, useState } from 'react'
import type { HistoryData } from '../lib/types'
import type { Session } from '../lib/session'
import { coachScopeFor, type Resolved } from '../lib/scope'
import type { Game } from '../lib/gameFormat'
import CareerReport from './CareerReport'
import NightReport from './NightReport'
import TournamentReport from './TournamentReport'
import CloseCalls from './CloseCalls'

interface Props {
  /**
   * Everything in the game on screen. A career line cannot be drawn from a view
   * filtered to one tournament — but it is still one game's career.
   */
  allData: HistoryData
  /** Which game, for the career report to say what it is counting. Null while settling. */
  game: Game | null
  /** Narrowed to whatever the picker says, for the reports that want it. */
  scopedData: HistoryData
  resolved: Resolved
  sessions: Session[]
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
  /** Narrow to one of the night's tournaments, from a row that names it. */
  onPickScope: (scope: string) => void
  hrefForScope: (scope: string) => string
  /** Open the coach on whatever this report is about. */
  onCoach?: (scope: string) => void
  /** Open the coach on one hand — "Ask about this hand" on a close call. */
  onCoachHand?: (id: string) => void
  /** The report's own sub-screen, from the address. See the header. */
  item?: string | null
  onItem?: (item: string | null) => void
  hrefForItem?: (item: string | null) => string
  /** "View trends" on the career page. */
  onOpenTrends?: () => void
}

const CLOSE = 'close'
/** `close:<hand>@<step>` ⇄ `<hand>#<step>`, the row key the review selects by. */
const keyOfItem = (item: string | null | undefined): string | null => {
  if (!item?.startsWith(`${CLOSE}:`)) return null
  const rest = item.slice(CLOSE.length + 1)
  const at = rest.lastIndexOf('@')
  return at > 0 ? `${rest.slice(0, at)}#${rest.slice(at + 1)}` : null
}
const itemOfKey = (key: string): string => {
  const at = key.lastIndexOf('#')
  return `${CLOSE}:${key.slice(0, at)}@${key.slice(at + 1)}`
}

export default function Report({
  allData,
  game,
  scopedData,
  resolved,
  onOpenHand,
  hrefForHand,
  onPickScope,
  hrefForScope,
  onCoach,
  onCoachHand,
  item: itemProp,
  onItem,
  hrefForItem,
  onOpenTrends,
}: Props) {
  // Until the app routes the item, it is held here — same screens, no address.
  const [localItem, setLocalItem] = useState<string | null>(null)
  const routed = onItem != null
  const item = routed ? itemProp ?? null : localItem
  const setItem = (next: string | null) => (routed ? onItem!(next) : setLocalItem(next))
  const hrefItem = (next: string | null) => hrefForItem?.(next)

  // Only a tournament has a sub-screen. On a night or the career view a
  // leftover `close…` in the address would show nothing and survive into the
  // next tournament opened, so it goes.
  const stray = item != null && resolved.kind !== 'tournament'
  useEffect(() => {
    if (stray) setItem(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stray])

  /**
   * Take this report to the coach: starts, or returns to, the conversation
   * about the thing on screen — not whichever one was open last.
   */
  const coachScope = onCoach ? coachScopeFor(resolved) : null
  const askCoach = coachScope ? (
    <button
      className="btn primary rp5-ask"
      onClick={() => onCoach!(coachScope)}
      title={
        resolved.kind === 'night'
          ? 'Talk through this night — its own conversation, kept.'
          : resolved.kind === 'tournament' && resolved.entry.hands[0]?.gameType !== 'tournament'
            ? 'Talk through this cash session — its own conversation, kept.'
            : resolved.kind === 'tournament'
              ? 'Talk through this tournament — its own conversation, kept.'
              : 'Talk through your play — its own conversation, kept.'
      }
    >
      {/* His routine is: open the last tournament, then the coach — so this is
          the page's main button, not a link-sized afterthought. */}
      <span className="rp5-ask-ico" aria-hidden>✦</span> Open in coach
    </button>
  ) : null

  if (resolved.kind === 'night') {
    return (
      <NightReport
        session={resolved.session}
        data={allData}
        onOpenHand={(id, step = 0) => onOpenHand(id, step)}
        hrefForHand={(id, step = 0) => hrefForHand(id, step)}
        onPickScope={onPickScope}
        hrefForScope={hrefForScope}
        actions={askCoach}
      />
    )
  }

  if (resolved.kind === 'tournament') {
    const title =
      resolved.entry.of > 1
        ? resolved.entry.label
        : scopedData.tournaments[0]?.name ?? scopedData.hands[0]?.tournamentName ?? scopedData.hands[0]?.tableName ?? 'This session'
    if (item === CLOSE || item?.startsWith(`${CLOSE}:`)) {
      return (
        <CloseCalls
          data={scopedData}
          title={title}
          isCash={resolved.entry.hands[0]?.gameType !== 'tournament'}
          selectedKey={keyOfItem(item)}
          // The app replaces rather than pushes a move from one close call to
          // the next: ten of them should not take ten Back presses to leave.
          onSelect={key => setItem(itemOfKey(key))}
          onBack={() => setItem(null)}
          hrefBack={hrefItem(null)}
          onOpenHand={onOpenHand}
          hrefForHand={hrefForHand}
          onCoachHand={onCoachHand}
        />
      )
    }
    return (
      <TournamentReport
        data={scopedData}
        allData={allData}
        entry={resolved.entry}
        onOpenHand={onOpenHand}
        hrefForHand={hrefForHand}
        onReviewClose={() => setItem(CLOSE)}
        hrefReviewClose={hrefItem(CLOSE)}
        actions={askCoach}
      />
    )
  }

  // The career view is never narrowed — that is what makes it the career view.
  return (
    <CareerReport
      data={allData}
      game={game}
      onOpenHand={onOpenHand}
      hrefForHand={hrefForHand}
      onPickScope={onPickScope}
      hrefForScope={hrefForScope}
      onOpenTrends={onOpenTrends}
      actions={askCoach}
    />
  )
}

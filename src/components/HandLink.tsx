// A hand the coach opened, as something you can click.
//
// One component and not two spellings of it, because the chips under an answer
// in the Coach tab and the chips under an answer in the hand panel are the same
// object and were drifting apart.
//
// An anchor wherever there is a real address for the hand, so cmd-click still
// opens a tab; a button in the popout, where the target is the other window
// rather than this one and there is no URL that would mean anything.
import { bbText, handCardTitle, type HandCard } from '../lib/handCard'

interface Props {
  id: string
  card: HandCard | null
  /** Prefix the tournament name: for an answer that ranged across several. */
  withTournament?: boolean
  onOpen: (id: string) => void
  href?: (id: string, step?: number) => string
}

export default function HandLink({ id, card, withTournament = false, onOpen, href }: Props) {
  // Without a card there is nothing truthful to call it — see shortHand in
  // lib/coachChat.ts. The link still works, which is what it is for.
  const bb = card ? bbText(card.netBB) : null
  const body = card ? (
    <>
      <span className="cx-hand-n">
        {withTournament && card.tournament ? `${card.tournament} ` : ''}#{card.n ?? '?'}
      </span>
      {card.cards && <span className="cx-hand-cards">{card.cards}</span>}
      {/* Won or lost is the thing he scans this row for, so it carries the one
          bit of colour on the chip. */}
      {bb && (
        <span className={`cx-hand-bb${card.netBB && card.netBB > 0 ? ' up' : card.netBB ? ' down' : ''}`}>{bb}</span>
      )}
    </>
  ) : (
    <span className="cx-hand-n">hand</span>
  )
  const title = card ? handCardTitle(card) : id

  if (!href) {
    return (
      <button className="cx-hand" title={title} onClick={() => onOpen(id)}>
        {body}
      </button>
    )
  }
  return (
    <a
      className="cx-hand"
      href={href(id, 0)}
      title={title}
      onClick={e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        onOpen(id)
      }}
    >
      {body}
    </a>
  )
}

/** The number itself, inside the coach's sentence. Same link as the chip, drawn as text. */
export function HandNumber({
  id,
  label,
  card,
  onOpen,
  href,
}: {
  id: string
  label: string
  card: HandCard | null
  onOpen: (id: string) => void
  href?: (id: string, step?: number) => string
}) {
  const title = card ? `Open ${handCardTitle(card)}` : 'Open this hand'
  if (!href) {
    return (
      <button type="button" className="cx-num" title={title} onClick={() => onOpen(id)}>
        {label}
      </button>
    )
  }
  return (
    <a
      className="cx-num"
      href={href(id, 0)}
      title={title}
      onClick={e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        onOpen(id)
      }}
    >
      {label}
    </a>
  )
}

/**
 * Whether these hands need their tournament named.
 *
 * Inside one tournament's thread every chip carries the same name and it
 * distinguishes nothing; across a general conversation, `#13` on its own is
 * three different hands. Unknowns do not count as a second tournament — a hand
 * that could not be resolved has no label to prefix anyway.
 */
export function spansTournaments(tournaments: (string | null | undefined)[]): boolean {
  return new Set(tournaments.filter((t): t is string => !!t)).size > 1
}

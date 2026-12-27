// The worked example beside a lesson: one of his own hands, drawn at the
// decision the lesson turns on, with the way into the replayer and the coach.
//
// Which decision: the hand's graded mistake if it has one, else its close call,
// else its first graded decision — from the stored report, the same one the
// replayer shows. A hand with no stored report yet falls back to his first
// action in it. The board, pot and cards are the replay's own snapshot at that
// step; nothing here is worked out separately.
import { useMemo } from 'react'
import type { Hand } from '../../lib/types'
import { buildReplay, positionsForHand } from '../../lib/replay'
import { fmtUnits, useUnits } from '../../lib/units'
import { navClick } from '../../lib/nav'
import { useAnalysisCache } from '../../lib/api'
import MiniTable from '../MiniTable'

interface Props {
  hand: Hand
  /** Why this hand: shown under the table so the pick is never a mystery. */
  why: string
  onOpenHand: (id: string, step?: number) => void
  hrefForHand: (id: string, step?: number) => string
  /** The coach on this hand. Absent until the page is given it — then no button. */
  onCoachHand?: (id: string) => void
}

export default function WorkedExample({ hand, why, onOpenHand, hrefForHand, onCoachHand }: Props) {
  const [units] = useUnits()
  const cache = useAnalysisCache()
  const report = cache[hand.id] ?? null
  const snaps = useMemo(() => buildReplay(hand), [hand])

  const step = useMemo(() => {
    const ds = report?.decisions ?? []
    const pick =
      ds.find(d => d.verdict === 'mistake') ?? ds.find(d => d.verdict === 'debatable') ?? ds[0] ?? null
    if (pick) return pick.step
    const first = snaps.findIndex(s => s.isHeroDecision)
    return first > 0 ? first : 0
  }, [report, snaps])

  const snap = snaps[Math.min(step, snaps.length - 1)]
  const pot = snap ? snap.pot + Object.values(snap.bets).reduce((a, b) => a + b, 0) : null
  const pos = hand.heroName ? positionsForHand(hand)[hand.heroName] ?? null : null
  const hole = hand.heroCards && hand.heroCards.length === 2 ? ([hand.heroCards[0], hand.heroCards[1]] as [string, string]) : null

  return (
    <aside className="ls-example" aria-label="Worked example">
      <div className="ls-example-card">
        <div className="ls-example-head">
          <h3>Worked example</h3>
          <span className="ls-chip">#{hand.index + 1}</span>
        </div>
        <MiniTable
          board={snap?.board ?? []}
          hole={hole}
          pot={pot != null ? fmtUnits(pot, hand.bb, hand.currency, units) : null}
          emptyText="Preflop"
        />
        <div className="ls-example-meta">
          <span className="ls-example-event">{hand.tournamentName ?? `Cash · ${hand.tableName}`}</span>
          {pos && <span className="ls-example-pos">{pos}</span>}
        </div>
        <p className="ls-example-why">{why}</p>
        {snap?.label && <p className="ls-example-step">{snap.label}</p>}
        <a
          className="ls-open"
          href={hrefForHand(hand.id, step)}
          onClick={navClick(() => onOpenHand(hand.id, step))}
        >
          Open decision <span aria-hidden="true">→</span>
        </a>
      </div>
      {onCoachHand && (
        <button type="button" className="ls-link" onClick={() => onCoachHand(hand.id)}>
          Discuss with coach <span aria-hidden="true">→</span>
        </button>
      )}
    </aside>
  )
}

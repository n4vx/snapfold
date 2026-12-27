// The library: every spot he has solved, newest first.
//
// Lives in the replayer's hand browser as its own filter tab, because a solved
// spot is a hand to open — and a row opens that hand at that decision with its
// solve card already showing. Rows come from the stored summaries
// (src/lib/solveLibrary.ts), never the results, so listing costs a few hundred
// bytes a row.
//
// A list that could not be loaded says so. "No solved spots yet" is only ever
// printed when the server answered with an empty list.
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Hand } from '../lib/types'
import { handCard, handCardText, handCardTitle } from '../lib/handCard'
import { listSolves, type SolveSummary } from '../lib/solveLibrary'
import { MIXED_FREQ } from '../lib/solveRecord'
import '../styles/solve.css'

interface Props {
  hands: Hand[]
  heroNames: string[]
  onOpen: (handId: string, step: number) => void
}

type Load = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'ok'; items: SolveSummary[] }

export default function SolvedSpots({ hands, heroNames, onOpen }: Props) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const fetchList = useCallback(() => {
    setLoad({ kind: 'loading' })
    listSolves().then(
      items => setLoad({ kind: 'ok', items }),
      e => setLoad({ kind: 'failed', message: e instanceof Error ? e.message : String(e) })
    )
  }, [])
  useEffect(fetchList, [fetchList])

  const byId = useMemo(() => new Map(hands.map(h => [h.id, h])), [hands])

  if (load.kind === 'loading') return <div className="rp-empty">Loading your solved spots…</div>
  if (load.kind === 'failed') {
    return (
      <div className="rp-empty">
        <div className="sv-error">{load.message}</div>
        <button className="sv-btn" onClick={fetchList}>Try again</button>
      </div>
    )
  }
  if (!load.items.length) {
    return (
      <div className="rp-empty">
        No solved spots yet. Open a flop, turn or river decision and press <b>Solve</b> beside its grade.
      </div>
    )
  }
  return (
    <>
      {load.items.map(s => {
        const hand = byId.get(s.handId)
        const card = hand ? handCard(hand, heroNames) : null
        const loss = s.evLossBb
        const mixed = s.heroFreq != null && s.heroFreq >= MIXED_FREQ && s.bestAction !== s.heroAction
        return (
          <div
            key={s.key}
            className="sv-lib-row"
            onClick={() => onOpen(s.handId, s.step)}
            title={card ? handCardTitle(card) : 'This hand is not in the history loaded here'}
          >
            <span className="nm">{card ? handCardText(card, true) : 'A hand not in this history'}</span>
            <span className={`loss ${loss == null ? '' : loss < 0.005 ? 'ok' : 'ko'}`}>
              {loss == null ? '—' : mixed ? 'mixed' : loss < 0.005 ? 'best' : `−${loss.toFixed(2)}bb`}
            </span>
            <span className="st">
              {s.street} · you: {s.heroAction} · solver: {s.bestAction ?? '—'}
              {s.chipEvOnly ? ' · chip EV' : ''}
              {s.startStreet ? ` · from the ${s.startStreet}, ranges estimated` : ''}
            </span>
          </div>
        )
      })}
    </>
  )
}

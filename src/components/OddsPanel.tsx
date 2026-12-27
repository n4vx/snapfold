// What you can still end up with by the river — the "By the river" tab of the
// next-card section under the decisions (components/replayer/NextCards.tsx).
//
// This lived in the report column for a while, where it was permanently open
// and pushed the decisions down the screen to be glanced at once a hand. It
// belongs with "what you can flop": both answer the same question — what is
// this hand likely to become — and the only reason they were ever two panels is
// that they are computed differently. Preflop is exact over three cards to
// come; from the flop it is exact over the runouts. Same question, one place,
// and the heading says which street's version you are reading.
import { useMemo } from 'react'
import { runoutOdds } from '../lib/odds'

interface Props {
  hero: number[] | null
  board: number[]
  /** Folded, or not dealt in — then there is nothing to work out. */
  live: boolean
}

export default function OddsPanel({ hero, board, live }: Props) {
  const rows = useMemo(
    () => (hero && live ? runoutOdds(hero, board) : []),
    [hero, board, live]
  )

  // Preflop is the flop table's job, and by the river there is nothing left to
  // come — the hand you have is the hand you showed down.
  if (!rows.length) return null

  // On the turn "next card" and "by the river" are the same card, so printing
  // both would be the same number twice under two headings.
  const twoToCome = board.length === 3

  return (
    <div className="rp-odds-block">
      <div className="rp-row">
        <span className="k">What you finish with</span>
        <span className="v muted">{twoToCome ? 'turn + river' : 'one card to come'}</span>
      </div>
      <table className="data rp-odds-table">
        <thead>
          <tr>
            <th>You show down</th>
            <th className="num">Outs</th>
            {twoToCome && <th className="num">Turn</th>}
            <th className="num">{twoToCome ? 'By river' : 'River'}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.category} className={r.current ? 'rp-odds-now' : ''}>
              <td>
                {r.category}
                {r.runnerOnly && <span className="rp-odds-tag">backdoor</span>}
                {r.current && <span className="rp-odds-tag now">now</span>}
              </td>
              {/* An em dash is the honest cell here: no single card gets you
                  there, which is a different thing from zero outs. */}
              <td className="num">{r.outs ?? '—'}</td>
              {twoToCome && (
                <td className="num">{r.pctNext != null ? `${r.pctNext.toFixed(1)}%` : '—'}</td>
              )}
              <td className="num hi">{r.pct.toFixed(1)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="small muted rp-odds-note">
        Every runout counted exactly once, so these are how often you <em>finish</em>{' '}
        with each hand — not how often you hit an out. Backdoors included.
      </div>
    </div>
  )
}

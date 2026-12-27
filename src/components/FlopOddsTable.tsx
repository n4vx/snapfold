// Preflop teaching panel: what your two cards are actually likely to become on
// the flop. Exact numbers, not a simulation — see lib/handodds.
import { useMemo } from 'react'
import { flopOdds } from '../lib/handodds'

interface Props {
  /** hole cards as deck ints — primitives, so the memo below actually holds */
  a: number
  b: number
}

/** Shown individually; everything rarer is folded into one "or better" row. */
const MADE_ORDER = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush']

export default function FlopOddsTable({ a, b }: Props) {
  const odds = useMemo(() => flopOdds([a, b]), [a, b])

  const { rows, draws, scale } = useMemo(() => {
    const by = new Map(odds.categories.map(c => [c.name, c.pct]))
    const rows = MADE_ORDER.filter(n => by.has(n)).map(n => ({ name: n, pct: by.get(n)! }))
    const rest = odds.categories
      .filter(c => !MADE_ORDER.includes(c.name))
      .reduce((n, c) => n + c.pct, 0)
    if (rest > 0) rows.push({ name: 'Full house or better', pct: rest })

    const draws = [
      { name: 'Flush draw', pct: odds.flushDraw },
      { name: 'Open-ended', pct: odds.openEnded },
      { name: 'Gutshot', pct: odds.gutshot },
    ].filter(d => d.pct > 0)

    return { rows, draws, scale: Math.max(...rows.map(r => r.pct), 1) }
  }, [odds])

  const row = (name: string, pct: number, hi = false) => (
    <div className={'fo-row' + (hi ? ' hi' : '')} key={name}>
      <span className="fo-bar" style={{ width: `${(pct / scale) * 100}%` }} />
      <span className="fo-name">{name}</span>
      <span className="fo-pct">{pct < 1 ? pct.toFixed(2) : pct.toFixed(1)}%</span>
    </div>
  )

  return (
    <div className="fo">
      {row(odds.hitLabel, odds.hitMine, true)}
      <div className="fo-sep">you make</div>
      {rows.map(r => row(r.name, r.pct))}
      {draws.length > 0 && <div className="fo-sep">you draw to</div>}
      {draws.map(d => row(d.name, d.pct))}
      <div className="small muted fo-note">
        Exact over all {odds.total.toLocaleString()} possible flops for {odds.label}.
        {!odds.isPocketPair && ' “Paired one of yours” counts flops that hit your cards — the rest of the pairs come from the board.'}
      </div>
    </div>
  )
}

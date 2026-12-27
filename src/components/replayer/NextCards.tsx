// What the next card can do for you — pinned under the decisions.
//
// Preflop: what your two cards flop (FlopOddsTable, exact over every flop).
// Flop and turn: the unseen cards that improve your hand, grouped by what they
// make, with the chance the very next card is one of them (improvementOuts —
// pctNext is already 0–100). On the flop a second tab shows how often you FINISH
// with each hand by the river (runoutOdds, in OddsPanel) — a different question,
// so it keeps its own table rather than being blended in.
// An out improves your hand. It does not promise the pot: the heading says so.
import { useMemo, useState } from 'react'
import { improvementOuts } from '../../lib/odds'
import CardGlyph from '../CardGlyph'
import { runoutOdds } from '../../lib/odds'
import { flopOdds } from '../../lib/handodds'

interface Props {
  hero: number[] | null
  board: number[]
  live: boolean
  /** made-hand name on the current board, for the river */
  madeHand: string | null
  heroCards: string[] | null
  boardCards: string[]
}

export default function NextCards({ hero, board, live, madeHand, heroCards, boardCards }: Props) {
  const [tab, setTab] = useState<'next' | 'river'>('next')
  const groups = useMemo(
    () => (hero && live && (board.length === 3 || board.length === 4) ? improvementOuts(hero, board) : []),
    [hero, board, live]
  )

  if (!hero || !heroCards) {
    return (
      <div className="rp-out compact">
        <div className="rp-out-head"><h3>Next card</h3></div>
        <div className="rp-out-empty">Your hole cards are not in this hand history.</div>
      </div>
    )
  }
  if (!live) {
    return (
      <div className="rp-out compact">
        <div className="rp-out-head"><h3>Next card</h3></div>
        <div className="rp-out-empty">You are out of this pot — nothing to come for you.</div>
      </div>
    )
  }

  if (board.length === 0) {
    return (
      <div className="rp-out">
        <div className="rp-out-head">
          <h3>What you can flop</h3>
          <span className="ml">exact, every flop</span>
        </div>
        <div className="rp-out-body">
          <FlopRows a={hero[0]} b={hero[1]} />
        </div>
      </div>
    )
  }

  if (board.length >= 5) {
    return (
      <div className="rp-out compact">
        <div className="rp-out-head">
          <h3>Final board</h3>
        </div>
        <div className="rp-endcards">
          {heroCards.map(c => <CardGlyph key={c} card={c} size="xs" />)}
          <span className="rule" />
          {boardCards.map(c => <CardGlyph key={c} card={c} size="xs" />)}
          {madeHand && <strong>{madeHand}</strong>}
        </div>
      </div>
    )
  }

  const unseen = 52 - 2 - board.length
  const flop = board.length === 3
  return (
    <div className="rp-out">
      <div className="rp-out-head">
        <h3 title="Cards that improve your hand to something better than it is now. Improving does not guarantee you win the pot.">
          {flop ? 'Turn cards' : 'River cards'} <span className="rp-hint">ⓘ</span>
        </h3>
        {flop && (
          <span className="rp-drawtabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'next'} onClick={() => setTab('next')}>
              Next card
            </button>
            <button type="button" role="tab" aria-selected={tab === 'river'} onClick={() => setTab('river')}>
              By the river
            </button>
          </span>
        )}
        <span className="ml">{unseen} unseen cards</span>
      </div>
      <div className="rp-out-body">
        {flop && tab === 'river' ? (
          <RiverRows hero={hero} board={board} />
        ) : groups.length === 0 ? (
          <div className="rp-out-empty">No single card improves your {madeHand ? madeHand.toLowerCase() : 'hand'}.</div>
        ) : (
          groups.map(g => (
            <div className="rp-outcome" key={g.toCategory}>
              <span className="rp-outlabel">
                {g.toCategory}
                <small>
                  {g.outs} card{g.outs > 1 ? 's' : ''}
                </small>
              </span>
              <span className="rp-cardline">
                {g.cards.map(c => <CardGlyph key={c} card={c} size="xs" tint />)}
              </span>
              <b>{g.pctNext.toFixed(1)}%</b>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/** One row of the section: a name (with a small line under it), and a percentage. */
function OddsRow({ name, sub, pct, hi = false }: { name: string; sub?: string | null; pct: number; hi?: boolean }) {
  return (
    <div className={`rp-outcome rp-outcome-plain${hi ? ' hi' : ''}`}>
      <span className="rp-outlabel">
        {name}
        {sub && <small>{sub}</small>}
      </span>
      <b>{pct < 1 && pct > 0 ? pct.toFixed(2) : pct.toFixed(1)}%</b>
    </div>
  )
}

/**
 * Preflop: what the flop gives you, in the same rows as the turn and river.
 * The numbers are flopOdds' — exact over every flop — only the look changed.
 */
function FlopRows({ a, b }: { a: number; b: number }) {
  const odds = useMemo(() => flopOdds([a, b]), [a, b])
  const MADE = ['Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush']
  const by = new Map(odds.categories.map(c => [c.name, c.pct]))
  const rest = odds.categories.filter(c => c.name !== 'High card' && !MADE.includes(c.name)).reduce((n, c) => n + c.pct, 0)
  const draws = [
    { name: 'Flush draw', pct: odds.flushDraw },
    { name: 'Open-ended', pct: odds.openEnded },
    { name: 'Gutshot', pct: odds.gutshot },
  ].filter(d => d.pct > 0)
  return (
    <>
      <OddsRow name={odds.hitLabel} pct={odds.hitMine} hi />
      {MADE.filter(n => by.has(n)).map(n => (
        <OddsRow key={n} name={n} pct={by.get(n)!} />
      ))}
      {rest > 0 && <OddsRow name="Full house or better" pct={rest} />}
      {draws.map(d => (
        <OddsRow key={d.name} name={d.name} pct={d.pct} />
      ))}
      <div className="rp-out-note">Exact over all {odds.total.toLocaleString()} flops for {odds.label}.</div>
    </>
  )
}

/** On the flop, "By the river": the hand you finish with, turn and river together. */
function RiverRows({ hero, board }: { hero: number[]; board: number[] }) {
  const rows = useMemo(() => runoutOdds(hero, board), [hero, board])
  return (
    <>
      {rows.map(r => (
        <OddsRow
          key={r.category}
          name={r.category}
          sub={r.current ? 'now' : r.runnerOnly ? 'backdoor' : null}
          pct={r.pct}
          hi={r.current}
        />
      ))}
      <div className="rp-out-note">How often you finish with each hand — every runout counted once.</div>
    </>
  )
}

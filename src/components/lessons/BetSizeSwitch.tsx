// Try a bet size and watch the price move — the interactive half of the
// bluffing lesson's section 2.
//
// The pot is an example (10 bb), and says so: what the lesson teaches is the
// ratio, which is the same at every pot size. The break-even figure is
// lib/odds.ts potOdds — what he calls over the pot after he calls — the same
// function the replayer prices a call with, so the two cannot disagree.
import { useState } from 'react'
import { potOdds } from '../../lib/odds'

export interface BetSize {
  label: string
  /** As a fraction of the pot. */
  frac: number
}

const POT = 10

const fmt = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(2).replace(/0$/, '')} bb`

export default function BetSizeSwitch({ sizes }: { sizes: BetSize[] }) {
  const [i, setI] = useState(0)
  const s = sizes[i]
  const bet = POT * s.frac
  // He faces your bet: the pot he can win is the old pot plus your bet.
  const { pct } = potOdds(bet, POT + bet)
  const fold = (bet / (POT + bet)) * 100

  return (
    <div className="ls-math">
      <div className="ls-math-tabs" role="tablist" aria-label="Bet size">
        {sizes.map((z, k) => (
          <button key={z.label} type="button" role="tab" aria-selected={k === i} onClick={() => setI(k)}>
            {z.label}
          </button>
        ))}
      </div>
      <div className="ls-math-cells">
        <div>
          <small>He has to call</small>
          <b>{fmt(bet)}</b>
        </div>
        <div>
          <small>Pot after his call</small>
          <b>{fmt(POT + 2 * bet)}</b>
        </div>
        <div className="hi">
          <small>He needs to win</small>
          <b>{pct.toFixed(1)}%</b>
        </div>
        <div className="hi">
          <small>Your bluff needs folds</small>
          <b>{fold.toFixed(1)}%</b>
        </div>
      </div>
      <p className="ls-math-note">Into a {POT} bb pot, as an example — the percentages are the same at any pot size.</p>
    </div>
  )
}

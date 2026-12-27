// Lesson: position, anchored on the seat that is costing the most.
import { useMemo } from 'react'
import type { LessonProps } from '.'
import { heroFacts } from './heroFacts'

const bb = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}bb`

export default function WhereYouSit({ hands, heroNames }: LessonProps) {
  const facts = useMemo(() => heroFacts(hands, heroNames), [hands, heroNames])
  const { sb, bb: bigBlind, byPosition } = facts
  // What playing the seat costs against folding it — the comparison that
  // separates a leak from the blind you were forced to post.
  const sbCost = sb.foldedPerHand - sb.playedPerHand
  const sbSeat = byPosition.find(p => p.pos === 'SB')
  const btnSeat = byPosition.find(p => p.pos === 'BTN')

  return (
    <>
      <p className="ls-lead">
        Position is who acts last. Acting last means you have seen what everyone
        else did before you have to decide, every single street. It is the largest
        edge in poker that costs nothing to use, and the seat you are given decides
        how much of it you have.
      </p>

      <h4>1 · Your seats, by what they return</h4>
      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th>Seat</th>
              <th className="num">Hands</th>
              <th className="num">You play</th>
              <th className="num">Per hand</th>
            </tr>
          </thead>
          <tbody>
            {byPosition.map(p => (
              <tr key={p.pos} className={p.pos === 'SB' ? 'ls-row-bad' : undefined}>
                <td className="mono">{p.pos}</td>
                <td className="num">{p.hands}</td>
                <td className="num">{p.vpip.toFixed(0)}%</td>
                <td className={`num ${p.perHand >= 0 ? 'pos' : 'neg'}`}>{bb(p.perHand)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        The blinds are supposed to lose — you are made to put money in before you
        have seen anything. The question is never whether a blind loses, it is
        whether it loses more than the blind you posted.
      </p>

      <h4>2 · The small blind is where it is going</h4>
      <p>
        From the small blind you have played {sb.played} hands and folded{' '}
        {sb.folded}. Split them:
      </p>
      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th>From the small blind</th>
              <th className="num">Hands</th>
              <th className="num">Per hand</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>You folded before the flop</td>
              <td className="num">{sb.folded}</td>
              <td className="num">{bb(sb.foldedPerHand)}</td>
            </tr>
            <tr>
              <td>You played</td>
              <td className="num">{sb.played}</td>
              <td className={`num ${sb.playedPerHand >= 0 ? 'pos' : 'neg'}`}>{bb(sb.playedPerHand)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {sbCost > 0.5 && (
        <p className="ls-takeaway">
          Playing a small blind rather than folding it has cost you{' '}
          {sbCost.toFixed(2)}bb a hand. Folding costs about half a blind, and that
          is the price of the seat. Everything past that is a choice.
        </p>
      )}
      <p>
        And you make that choice more often here than anywhere else: you play{' '}
        {sbSeat ? `${sbSeat.vpip.toFixed(0)}%` : 'more'} of your small blinds, your
        highest of any seat
        {btnSeat && sbSeat && sbSeat.vpip > btnSeat.vpip
          ? ` — higher even than the button, where you have position on everyone`
          : ''}
        .
      </p>

      <h4>3 · Why the small blind is the worst seat at the table</h4>
      <p>
        It feels cheap. You have already put half a blind in, so calling looks like
        it costs half as much — you are getting a discount, and the pot is offering
        you a price you would not turn down anywhere else.
      </p>
      <p>
        The discount is real and it is a trap, because of what you buy with it:{' '}
        <strong>every street of this hand, out of position, for the rest of the
        hand.</strong> You act first on the flop, the turn and the river. You never
        see what they do before you decide. You cannot check behind to see a free
        card. You cannot value bet knowing they have already given up. The half
        blind is a one-off saving; being out of position is a cost you pay three
        more times.
      </p>
      <p>
        Compare your big blind, {bb(bigBlind.playedPerHand)} a hand when you play
        it. Same forced money, and you get to act last preflop and see one more
        card of information before committing. It is the same cards and the same
        opponents — the seat is the whole difference.
      </p>

      <h4>4 · What to do instead</h4>
      <p>
        From the small blind, raise or fold, and fold most of it. Completing the
        blind is limping with the worst seat at the table thrown in, which is the
        two leaks in your game stacked on top of each other.
      </p>
      <p className="ls-takeaway">
        Playing a hand out of position needs it to be clearly better than the
        hands you would play in position — not equally good. The seat is part of
        the hand.
      </p>
    </>
  )
}

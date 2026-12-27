// Lesson: limping. The biggest single leak in the history as it stands.
//
// The numbers are hero's own, recomputed on every render. The judgements are
// gated on them too — if the limp rate falls, the page has to stop calling it
// his biggest leak, or the lesson becomes a lie he is still being taught.
import { useMemo } from 'react'
import type { LessonProps } from '.'
import { heroFacts, REG } from './heroFacts'

export default function RaiseOrFold({ hands, heroNames }: LessonProps) {
  const facts = useMemo(() => heroFacts(hands, heroNames), [hands, heroNames])
  const mix = facts.entries
  const entries = mix.raised + mix.limped + mix.calledARaise
  const limpShare = entries ? (mix.limped / entries) * 100 : 0
  const gap = facts.agg.vpip - facts.agg.pfr

  return (
    <>
      <p className="ls-lead">
        Of the {mix.hands} hands in your history you put money in{' '}
        {entries} times. {mix.raised} of those were a raise. {mix.limped} were a
        limp — calling the big blind with nobody having raised.
      </p>

      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th>When you enter a pot, you enter by…</th>
              <th className="num">Hands</th>
              <th className="num">Share</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Raising</td>
              <td className="num">{mix.raised}</td>
              <td className="num hi">{((mix.raised / entries) * 100).toFixed(0)}%</td>
            </tr>
            <tr>
              <td>Limping</td>
              <td className="num">{mix.limped}</td>
              <td className="num hi">{limpShare.toFixed(0)}%</td>
            </tr>
            <tr>
              <td>Calling someone's raise</td>
              <td className="num">{mix.calledARaise}</td>
              <td className="num hi">{((mix.calledARaise / entries) * 100).toFixed(0)}%</td>
            </tr>
          </tbody>
        </table>
      </div>

      {limpShare > 25 ? (
        <p className="ls-takeaway">
          Limping is how you enter {limpShare.toFixed(0)}% of your pots. Nothing
          else in your game is this far from where it should be, and nothing else
          is this easy to change — it is a decision you make before any cards come
          out.
        </p>
      ) : (
        <p className="ls-takeaway">
          You limp {limpShare.toFixed(0)}% of the pots you enter now. This was
          over half when the lesson was written, so whatever you changed, keep
          doing it.
        </p>
      )}

      <h4>1 · What limping actually costs</h4>
      <p>
        A raise can win the pot immediately. A limp cannot — there is always a big
        blind behind you who gets to see a flop for free. So the first thing you
        give up is every pot you would have taken down uncontested, which against
        players who fold as much as this pool does is a lot of them.
      </p>
      <p>
        The second thing you give up is knowing where you are. When you raise and
        get called, the caller has told you something. When you limp, everyone
        behind you gets to come along cheaply with anything, so you reach the flop
        against three players holding two random cards each, out of position, with
        no idea what beat you.
      </p>
      <p>
        The third is the one people miss: <strong>a limp tells them your hand is
        weak.</strong> Strong hands raise. If you only ever limp with the mediocre
        ones, a decent opponent can play almost perfectly against you without ever
        seeing your cards.
      </p>

      <h4>2 · What the two numbers on your dashboard mean</h4>
      <p>
        <strong>VPIP</strong> is how often you put money in preflop.{' '}
        <strong>PFR</strong> is how often you do it by raising. The gap between
        them is your limping and cold-calling, and it is the single most revealing
        pair of numbers about a player.
      </p>
      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th />
              <th className="num">You</th>
              <th className="num">A solid regular</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>VPIP — hands played</td>
              <td className="num hi">{facts.agg.vpip.toFixed(1)}%</td>
              <td className="num muted">{REG.vpip}</td>
            </tr>
            <tr>
              <td>PFR — hands raised</td>
              <td className="num hi">{facts.agg.pfr.toFixed(1)}%</td>
              <td className="num muted">{REG.pfr}</td>
            </tr>
            <tr>
              <td>The gap</td>
              <td className={`num ${gap > 12 ? 'neg' : 'hi'}`}>{gap.toFixed(1)} points</td>
              <td className="num muted">{REG.gap}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        A regular's two numbers sit close together because when they decide a hand
        is worth playing, they raise it. Yours are {gap.toFixed(0)} points apart,
        which says you decide a hand is worth playing far more often than you
        decide it is worth raising.
      </p>

      <h4>3 · The rule</h4>
      <p className="ls-takeaway">
        If a hand is good enough to play, raise it. If it is not good enough to
        raise, fold it. Limping is not a third option — it is the two of them
        blurred together, and it gets the worst of each.
      </p>
      <p>
        There is exactly one common exception, and it is not a licence: very short
        stacks in a tournament where a raise commits you anyway. That is a
        shove-or-fold spot, and the app solves those exactly — they show up as{' '}
        <em>solved</em> in the report rather than as a guideline.
      </p>

      <h4>4 · What to expect when you stop</h4>
      <p>
        Your VPIP will fall, because a lot of the hands you currently limp are not
        worth a raise. That is the point. You will play fewer pots, but you will
        play them with the lead, in position more often, against fewer opponents —
        and you will win some of them without a flop, which is a thing that has
        essentially never happened to you.
      </p>
    </>
  )
}

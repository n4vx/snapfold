// Lesson: cold-calling raises with dominated hands. The second leak by volume,
// and the one that quietly produces the too-many-showdowns number.
import { useMemo } from 'react'
import type { LessonProps } from '.'
import { heroFacts, REG } from './heroFacts'

/** Hands that look playable and are usually dominated when someone has raised. */
const TRAP_SHAPES = /^(A[2-9]o|K[2-9]o|Q[2-9]o|J[2-9]o)$/

const BIG = 'TJQKA'

/**
 * What kind of hand this is, in one clause. Every label gets one — a blank cell
 * in a table of your own hands reads as the app having nothing to say about it.
 */
function shapeOf(label: string): string {
  const [a, b] = label
  const suited = label.endsWith('s')
  if (a === b) return 'a pair — this one is a call, and often a raise'
  if (suited) return 'suited — plays better than it looks, and can make a flush'
  if (BIG.includes(a) && BIG.includes(b)) return 'two big cards — strong enough to raise, which is the point'
  if (BIG.includes(a)) return 'one big card, one small, no suit — dominated when it hits'
  return 'no big card and no suit — the weakest shape there is'
}

export default function CallingARaise({ hands, heroNames }: LessonProps) {
  const facts = useMemo(() => heroFacts(hands, heroNames), [hands, heroNames])
  const top = facts.calledWith.slice(0, 10)
  const traps = facts.calledWith.filter(c => TRAP_SHAPES.test(c.label))
  const trapCount = traps.reduce((s, c) => s + c.count, 0)
  const totalCalls = facts.calledWith.reduce((s, c) => s + c.count, 0)

  return (
    <>
      <p className="ls-lead">
        You have called someone else's raise {facts.entries.calledARaise} times.
        It is the second most common way you enter a pot, and it is the one that
        puts you in the hardest spots in poker: out of position, without the
        lead, against a range that is stronger than yours by construction.
      </p>

      <h4>1 · Whoever raised has already told you something</h4>
      <p>
        They chose to put money in with a hand they liked. You did not choose your
        hand — you were dealt it. So before a single card comes out, their range is
        better than a random one and yours is whatever you decided to continue
        with. Calling is the option that keeps that gap and adds nothing to it.
      </p>

      <h4>2 · Domination is the specific problem</h4>
      <p>
        The hands that get people into trouble are not obviously bad ones. They are
        the ones with a big card attached to a small one — an ace with a six, a
        king with a five. They look like something. The problem is what happens
        when they hit: you pair your ace, and so has the person who raised, only
        theirs came with a king or a queen instead of your six.
      </p>
      <p className="ls-takeaway">
        You are not drawing to a pair. You are drawing to a pair that is not
        already beaten, and against a raiser those are very different things.
      </p>

      {top.length > 0 && (
        <>
          <h4>3 · What you have actually been calling with</h4>
          <div className="table-scroll">
            <table className="data ls-table">
              <thead>
                <tr>
                  <th>Hand</th>
                  <th className="num">Times called a raise</th>
                  <th>Shape</th>
                </tr>
              </thead>
              <tbody>
                {top.map(c => (
                  <tr key={c.label}>
                    <td className="mono">{c.label}</td>
                    <td className="num hi">{c.count}</td>
                    <td className="muted small">{shapeOf(c.label)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {trapCount > 0 && (
            <p>
              {trapCount} of those {totalCalls} calls — {((trapCount / totalCalls) * 100).toFixed(0)}%
              — are the one-big-card-one-small shape. That single group is the most
              expensive habit in your preflop game.
            </p>
          )}
        </>
      )}

      <h4>4 · Raise or fold applies here too</h4>
      <p>
        When someone raises and you have a hand you genuinely like, the answer is
        usually to raise again. That wins the pot immediately some of the time,
        takes the lead, and makes your opponent play a big pot with a range that
        no longer beats yours. Your 3-bet is {facts.agg.threeBet.toFixed(1)}%
        against a regular's {REG.threeBet}.
      </p>
      <p>
        Calling is still correct sometimes, but the conditions are narrow: you are
        in position, the hand plays well after the flop rather than needing to pair
        one card — pairs, suited connectors, suited aces — and the price is good.
        Notice that all three conditions are about what happens <em>after</em> the
        flop, which is exactly what a bare ace-six does not have.
      </p>

      <h4>5 · Where this shows up later</h4>
      <p>
        You reach showdown in {facts.agg.wtsd.toFixed(0)}% of the hands you see a
        flop in. A regular is at {REG.wtsd}. That number is not really a postflop
        problem — it is this one arriving three streets later. If you begin the
        hand with a worse version of their hand, every street offers you the chance
        to pay them off, and eventually you take it.
      </p>
      <p className="ls-takeaway">
        Fix the call and the showdown number falls on its own. There is no separate
        thing to learn.
      </p>
    </>
  )
}

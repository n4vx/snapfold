// Lesson: bluffing. Written out of the river raise on T-9-9-K-9 that ended the
// BUSTER tournament — a bluff at a 72% VPIP station, holding 13bb.
//
// The two reference tables are computed from the formulas rather than typed, so
// they cannot drift and cannot be wrong. Everything about his own play comes
// from heroFacts, and the mirror in section 3 flips when his WTSD reaches a
// regular's — a lesson that keeps calling him a station after he stops being one
// is teaching a lie.
import { useMemo } from 'react'
import type { LessonProps } from '.'
import { heroFacts, REG } from './heroFacts'
import BetSizeSwitch from '../components/lessons/BetSizeSwitch'

/** Bet sizes as a fraction of the pot. The arithmetic below is derived, not typed. */
const SIZES = [
  { label: 'a third of the pot', frac: 1 / 3 },
  { label: 'half the pot', frac: 1 / 2 },
  { label: 'the pot', frac: 1 },
  { label: 'twice the pot', frac: 2 },
]

/** What he needs to win to break even calling a bet of `b` pots. */
const callEquity = (b: number) => (b / (1 + 2 * b)) * 100

/** How often he must fold for a bluff of `b` pots to break even. */
const foldNeeded = (b: number) => (b / (b + 1)) * 100

export default function Bluffing({ hands, heroNames }: LessonProps) {
  const facts = useMemo(() => heroFacts(hands, heroNames), [hands, heroNames])
  const { af, wtsd } = facts.agg

  // The mirror in section 3 only lands while he is still the player it
  // describes. Above a regular's range he pays off too much; at or under it he
  // does not, and the section has to say so instead.
  const paysOff = wtsd > 32

  return (
    <>
      <p className="ls-lead">
        A bluff is not a bet that looks scary. It is a bet that makes folding the
        correct decision for the person facing it — which means it depends far
        more on who he is and how many chips you have than on what you are
        holding. Two questions decide it, and neither one is about your cards.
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
              <td>Aggression factor — bets and raises per call</td>
              <td className="num hi">{af.toFixed(1)}</td>
              <td className="num muted">{REG.af}</td>
            </tr>
            <tr>
              <td>WTSD — how often you see a showdown</td>
              <td className={`num ${paysOff ? 'neg' : 'hi'}`}>{wtsd.toFixed(1)}%</td>
              <td className="num muted">{REG.wtsd}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p className="ls-takeaway">
        {af >= 2
          ? `Finding bluffs is not your problem — you fire at ${af.toFixed(1)} bets and raises for every call you make. Choosing who to fire at is.`
          : `You bet and raise ${af.toFixed(1)} times for every call. That is passive: the bluffs below are ones you are not making yet, not ones you are making badly.`}
      </p>

      <h4>1 · The two questions, in order</h4>
      <p>
        <strong>Will this player ever fold?</strong> Some will not. Against
        someone whose whole game is calling, there is no bet size that works,
        because he is not making a decision you can influence. If the answer here
        is no, stop — nothing further matters.
      </p>
      <p>
        <strong>Do I have enough chips to make folding hurt?</strong> A bluff
        needs to be expensive. If what you are asking him to call is small next
        to the pot, you have not applied pressure — you have offered a discount.
        A short stack cannot bluff a big pot, no matter how good the story is.
      </p>
      <p>
        Only if both are yes does it become worth asking whether your hand tells
        a believable story. Most losing bluffs skip the first two questions and
        answer the third one beautifully.
      </p>

      <h4>2 · The price you are offering him</h4>
      <p>
        When he faces a bet, he is comparing what he has to call against what the
        pot becomes if he does. That is the whole calculation:{' '}
        <strong>what he calls, divided by the pot after he calls.</strong>
      </p>
      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th>If you bet…</th>
              <th className="num">he needs to win…</th>
              <th className="num">…and he must fold this often for your bluff to pay</th>
            </tr>
          </thead>
          <tbody>
            {SIZES.map(s => (
              <tr key={s.label}>
                <td>{s.label}</td>
                <td className="num hi">{callEquity(s.frac).toFixed(0)}%</td>
                <td className="num hi">{foldNeeded(s.frac).toFixed(0)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <BetSizeSwitch sizes={SIZES} />
      <p>
        Read the two columns together, because they move against each other.
        Betting bigger does make his call harder — but it also means your bluff
        has to work more often to break even. There is no size that is good for
        you in both columns at once, which is why sizing alone never rescues a
        bad bluff.
      </p>
      <p>
        Notice how little the first column moves. Going from{' '}
        {SIZES[2].label} to {SIZES[3].label} only lifts what he needs from{' '}
        {callEquity(SIZES[2].frac).toFixed(0)}% to{' '}
        {callEquity(SIZES[3].frac).toFixed(0)}%, while what you need jumps from{' '}
        {foldNeeded(SIZES[2].frac).toFixed(0)}% to{' '}
        {foldNeeded(SIZES[3].frac).toFixed(0)}%. Huge bets buy much less fold
        equity than they feel like they should.
      </p>

      <h4>3 · The player you cannot bluff</h4>
      <p>
        He calls too much and he arrives at showdown constantly. Every bluff you
        run at him is a donation, and the way you beat him is the opposite — bet
        your good hands, bet them again, and let him pay you. His calling is your
        edge. You collect it by having a hand, not by representing one.
      </p>
      {paysOff ? (
        <p className="ls-takeaway">
          You reach a showdown {wtsd.toFixed(0)}% of the time, against a
          regular's {REG.wtsd}. That is the player just described, and it is you.
          Learning why he cannot be bluffed is the same lesson as learning why
          you have to fold more — they are one idea seen from either side of the
          table.
        </p>
      ) : (
        <p className="ls-takeaway">
          You reach a showdown {wtsd.toFixed(0)}% of the time, inside a
          regular's {REG.wtsd}. This used to describe you and no longer does —
          which means the folds are there when you need them, and it is worth
          checking whether the players you keep bluffing have made the same
          change. Most of them have not.
        </p>
      )}

      <h4>4 · Leverage is a stack size, not an attitude</h4>
      <p>
        The reason a short stack cannot bluff is arithmetic, not courage. If the
        most you can put in is small compared to what is already out there, then
        calling you is cheap, and cheap calls get made. Shoving your last few big
        blinds into a large pot does not threaten anybody — it prices them in.
      </p>
      <p>
        Which gives you a rule you can check before you act:{' '}
        <strong>look at what he has to call, not at what you are putting in.</strong>{' '}
        If his side of it is a small fraction of the pot, your bluff is already
        dead and the size of your own bet is irrelevant.
      </p>

      <h4>5 · What to do instead</h4>
      <p>
        Almost every bluff you want to make against a calling station should be a
        value bet instead. The hand you were going to bluff with, you check and
        give up. The hand you were going to check because it seemed too weak to
        bet for value — bet that one, because he calls with worse far more often
        than you think.
      </p>
      <p>
        This costs you nothing. Bluffs against players who fold are still
        available and still profitable; you are only removing the ones that were
        never going to work.
      </p>

      <p className="ls-takeaway">
        Before you raise or bet as a bluff, name the hand he folds. If you cannot
        name one, you are not bluffing — you are giving your chips to someone who
        was always going to call.
      </p>
    </>
  )
}

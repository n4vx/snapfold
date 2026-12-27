// Lesson: open-raise sizing. The companion to RaiseOrFold — that one settles
// whether to raise, this one settles how much.
//
// Every size on the page is his own median, recomputed each render, and the
// judgement in section 2 flips when he starts sizing up over limpers. A lesson
// that keeps telling him to fix something he has fixed is teaching a lie.
import { useMemo } from 'react'
import type { LessonProps } from '.'
import { heroFacts, type OpenBucket } from './heroFacts'

const size = (b: OpenBucket) => (b.hands ? `${b.medianBB.toFixed(1)}bb` : '—')

export default function HowMuchToRaise({ hands, heroNames }: LessonProps) {
  const facts = useMemo(() => heroFacts(hands, heroNames), [hands, heroNames])
  const o = facts.opens

  // The test is against what the pot in front of him asks for, not against his
  // own first-in size: raising 2.5bb over two limpers is an adjustment, and it
  // is still not enough. Half a big blind of slack, because nothing here is
  // precise enough to fail him over a tenth.
  const shortfall = o.ruleOverLimpers - o.overLimpers.medianBB
  const adjusts = o.overLimpers.hands > 0 && shortfall <= 0.5
  // Does he move the size at all when someone limps?
  const movesAtAll = o.overLimpers.hands > 0 && o.firstIn.hands > 0 &&
    o.overLimpers.medianBB - o.firstIn.medianBB >= 0.25
  const thin = o.overLimpers.hands < 10

  if (!o.all.hands) {
    return (
      <p className="ls-lead">
        There are no opening raises in your history yet, so there is nothing here
        to measure your sizing against. Play a session and come back — this page
        reads your own raises.
      </p>
    )
  }

  return (
    <>
      <p className="ls-lead">
        You have {o.all.hands} opening raises in your history — hands where you
        were the first to raise. Typically you make it {size(o.all)}. The
        question this lesson answers is not whether that is the right number, but
        whether it should have been the same number every time.
      </p>

      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th>When you opened…</th>
              <th className="num">Opens</th>
              <th className="num">Your size</th>
              <th className="num">Guideline</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>First in, nobody else in the pot</td>
              <td className="num">{o.firstIn.hands}</td>
              <td className="num hi">{size(o.firstIn)}</td>
              <td className="num muted">2bb</td>
            </tr>
            <tr>
              <td>
                Over limpers
                {o.overLimpers.hands > 0 && <> — {o.meanLimpers.toFixed(1)} of them on average</>}
              </td>
              <td className="num">{o.overLimpers.hands}</td>
              <td className={`num ${adjusts ? 'hi' : 'neg'}`}>{size(o.overLimpers)}</td>
              <td className="num muted">
                {o.overLimpers.hands ? `${o.ruleOverLimpers.toFixed(1)}bb` : '—'}
              </td>
            </tr>
            <tr>
              <td>From the small blind</td>
              <td className="num">{o.fromSB.hands}</td>
              <td className="num hi">{size(o.fromSB)}</td>
              <td className="num muted">2.2–2.5bb</td>
            </tr>
            <tr>
              <td>Early levels, before the antes</td>
              <td className="num">{o.noAnte.hands}</td>
              <td className="num hi">{size(o.noAnte)}</td>
              <td className="num muted">2.2–2.5bb</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="muted">
        Shoves are left out — an all-in is a stack decision, not a sizing one.
        The guideline column is a chart guideline, not a solve: nobody loses a
        tournament over a tenth of a big blind. The gaps between your own rows
        are the part worth reading.
      </p>

      {adjusts ? (
        <p className="ls-takeaway">
          Over limpers you make it {size(o.overLimpers)}, which is what a pot
          with {o.meanLimpers.toFixed(1)} limpers in it is asking for. That is
          the adjustment most players never make — keep it, and read section 3
          for the two spots still worth checking.
        </p>
      ) : (
        <p className="ls-takeaway">
          Over limpers you make it {size(o.overLimpers)}, where the pot in front
          of you is asking for {o.ruleOverLimpers.toFixed(1)}bb.{' '}
          {movesAtAll
            ? 'You are adjusting in the right direction, just not far enough — and half an adjustment buys you none of the folds you raised for.'
            : `That is the same raise you make with nobody in the pot, and the pot is not the same.`}
          {thin ? ' It is a thin sample, so treat it as a direction rather than a verdict.' : ''}
        </p>
      )}

      <h4>1 · Why 2bb is the default</h4>
      <p>
        In a tournament with antes there is already money in the middle before
        anyone acts — the blinds plus every ante. So when you open for 2bb you
        are risking 2bb to win a pot of roughly two and a half. That has to work
        somewhere under half the time to show a profit, and against two or three
        players who have not looked at their cards yet, it works far more often
        than that.
      </p>
      <p>
        Raising bigger does not buy you more folds against anyone paying
        attention. It just costs more on the times it fails. That is the whole
        reason the min-raise became standard once antes did.
      </p>

      <h4>2 · Limpers are the exception that costs the most</h4>
      <p>
        A limper has already put a big blind in and shown you he wants to play.
        When you min-raise over him he is being asked for one more chip to see a
        flop in a pot that is now four or five big blinds — he is never folding,
        and neither is the next one.
      </p>
      <p>
        So you end up in a pot with three other players, holding the label of
        aggressor and none of its benefits: no fold equity, no idea what anyone
        has, and a flop where any continuation bet has to get through three
        people. <strong>Add a big blind for every limper.</strong> Two limpers
        means 4bb, not 2bb.
      </p>
      <p>
        {o.overLimpers.hands > 0 ? (
          <>
            You have opened over limpers {o.overLimpers.hands} times, facing{' '}
            {o.meanLimpers.toFixed(1)} of them on average — that is a{' '}
            {o.ruleOverLimpers.toFixed(1)}bb raise by the rule, against the{' '}
            {size(o.overLimpers)} you actually make.
          </>
        ) : (
          <>You have not opened over a limper yet, so there is nothing to check here.</>
        )}{' '}
        The other option is just as good and easier: if the hand is not worth the
        bigger raise, fold it. Over-limping behind them is the one thing that is
        never right.
      </p>

      <h4>3 · The two other times you size up</h4>
      <p>
        <strong>Before the antes start.</strong> The early levels have only the
        two blinds in the middle, so there is much less dead money to win and
        your 2bb raise is attacking a far smaller pot for the same price. Make it
        2.2–2.5x until the antes kick in.
      </p>
      <p>
        <strong>From the small blind.</strong> You will be out of position for
        the entire hand against one opponent who is getting an excellent price to
        call. You want him folding more often than a min-raise makes him, so
        2.2–2.5x — and if he does call, at least the pot is worth the trouble of
        playing it blind-versus-blind.
      </p>
      <p>
        Both of these go the other way when you are short. Under about fifteen
        big blinds a raise commits you anyway, so the choice is not how much —
        it is shove or fold, and the app solves those exactly rather than
        guessing from a chart.
      </p>

      <h4>4 · The one thing that must never move the size</h4>
      <p>
        Your hand. Raising 4bb with aces and 2bb with suited connectors is the
        most common tell in small-stakes poker, and everyone at the table reads
        it eventually without ever thinking about it consciously. Every hand you
        open from a given seat, in a given situation, goes in for the same
        number.
      </p>
      <p>
        This is also the quiet argument for the whole approach: once your size is
        set by the situation, you never have to decide it again. You look at how
        many limpers are in front of you, whether antes are running, and which
        seat you are in. The cards do not enter into it.
      </p>

      <p className="ls-takeaway">
        Your raise size is set by what is already in the pot and how many players
        are left to act — never by how much you like your cards. First in with
        antes: 2bb. Add a big blind per limper. Small blind or pre-ante levels:
        2.2–2.5x.
      </p>
    </>
  )
}

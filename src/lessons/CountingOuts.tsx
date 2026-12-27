// Lesson: counting outs, and turning a count into a percentage.
//
// Every number on this page is computed here, by the same functions the rest of
// the app grades with — flopOdds enumerates all 19,600 flops, runoutOdds all
// 1,081 runouts. Nothing is written down in prose. A lesson with hard-coded
// figures is a cache, and this project has been bitten four times by caches that
// outlived the reason they were valid; a lesson that quietly disagrees with the
// tool it is teaching you to read would be the worst one yet.
import { useMemo } from 'react'
import { flopOdds } from '../lib/handodds'
import { runoutOdds } from '../lib/odds'
import { cardToInt } from '../lib/cards'

const C = (s: string) => s.split(/\s+/).filter(Boolean).map(cardToInt)

/** The chance of finishing with `category`, and the outs that get there. */
function draw(hero: string, board: string, category: string) {
  const row = runoutOdds(C(hero), C(board)).find(r => r.category === category)
  return { outs: row?.outs ?? 0, pct: row?.pct ?? 0 }
}

export default function CountingOuts() {
  const flop = useMemo(
    () => [
      { name: 'Flush draw', ...draw('Ah Kh', '2h 7h 9c', 'Flush'), note: 'two hearts in hand, two on the flop' },
      { name: 'Open-ender', ...draw('7c 8d', '5s 6c Th', 'Straight'), note: 'four to a straight, open at both ends' },
      { name: 'Gutshot', ...draw('Ac 3d', '4s 5c Th', 'Straight'), note: 'one rank missing in the middle' },
      { name: 'Flush draw + open-ender', ...draw('9h 8h', '7h 6c 2h', 'Flush'), note: 'the case the rule gets wrong' },
    ],
    []
  )

  // The combo draw's real number is "straight or better", not the flush row
  // alone — it wins by making either one.
  const combo = useMemo(() => {
    const rows = runoutOdds(C('9h 8h'), C('7h 6c 2h'))
    const pct = rows
      .filter(r => ['Straight', 'Flush', 'Straight flush'].includes(r.category))
      .reduce((s, r) => s + r.pct, 0)
    return { outs: 15, pct }
  }, [])

  const preflop = useMemo(
    () =>
      [
        { label: 'A♠K♦ (unsuited)', cards: 'As Kd' },
        { label: 'A♠K♠ (suited)', cards: 'As Ks' },
        { label: '7♠6♠ (suited connector)', cards: '7s 6s' },
        { label: '8♠8♦ (pocket pair)', cards: '8s 8d' },
      ].map(h => ({ ...h, o: flopOdds(C(h.cards) as [number, number]) })),
    []
  )

  return (
    <>
      <p className="ls-lead">
        Almost every postflop decision comes down to one question: how often does
        the hand I am chasing actually arrive? You can answer it at the table, in
        a second, with no memorised tables — you just count cards and multiply.
      </p>

      <h4>1 · An out is a card that gives you the hand</h4>
      <p>
        Say you hold two hearts and the flop brings two more. A deck has thirteen
        hearts and you can see four of them, so <strong>nine hearts are still out
        there</strong>. Those nine cards are your outs. That is the entire idea —
        count the cards that would finish the job.
      </p>

      <h4>2 · Each unseen card is worth about 2%</h4>
      <p>
        After the flop you have seen five cards: your two and the three on the
        board. That leaves <strong>47 unseen</strong>, and any one particular card
        is 1 in 47 to be the next one dealt — <strong>2.1%</strong>. So each out
        is worth roughly two percentage points, per card still to come.
      </p>
      <p>
        Nine outs, one card to come: 9 × 2 ≈ <strong>18%</strong>.
      </p>

      <h4>3 · Multiply by the cards still coming</h4>
      <p>
        Each out is worth about two points <em>per card</em>, so if two cards are
        still coming it is worth about four. On the flop the turn and the river
        are both to come: <strong>9 × 2 × 2 = 36%</strong>. That is the whole of
        the famous “rule of 4”. On the turn only the river is left, so you
        multiply once — the “rule of 2”.
      </p>
      <p>
        Which means there is only one thing to remember, not three:{' '}
        <strong>multiply your outs by twice the number of cards still to come.</strong>
      </p>
      <div className="ls-rule">
        {[
          { street: 'Preflop', coming: '3 — the whole flop', mult: '× 6' },
          { street: 'On the flop', coming: '2 — turn and river', mult: '× 4' },
          { street: 'On the turn', coming: '1 — the river', mult: '× 2' },
          { street: 'On the river', coming: 'none', mult: null },
        ].map(r => (
          <div key={r.street} className={`ls-rule-row${r.mult ? '' : ' none'}`}>
            <span className="ls-rule-street">{r.street}</span>
            <span className="ls-rule-coming">{r.coming}</span>
            <span className="ls-rule-mult">
              {r.mult ?? <em>nothing left to draw to</em>}
            </span>
          </div>
        ))}
      </div>
      <p>
        The river row is not a trick. Once the last card is out there are no outs
        left to count — the hand you are holding is the hand you will show down,
        and every decision after that is about what your opponent has, not about
        what might still arrive.
      </p>

      <h4>4 · How close is it?</h4>
      <p>
        Close enough to act on. These are exact figures, from every possible
        runout counted one at a time:
      </p>
      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th>On the flop</th>
              <th className="num">Outs</th>
              <th className="num">Outs × 4</th>
              <th className="num">Truth</th>
              <th className="num">Off by</th>
            </tr>
          </thead>
          <tbody>
            {flop.map(d => {
              const rule = d.name.startsWith('Flush draw +') ? combo.outs * 4 : d.outs * 4
              const truth = d.name.startsWith('Flush draw +') ? combo.pct : d.pct
              const outs = d.name.startsWith('Flush draw +') ? combo.outs : d.outs
              const err = rule - truth
              return (
                <tr key={d.name}>
                  <td>
                    {d.name}
                    <span className="ls-note">{d.note}</span>
                  </td>
                  <td className="num">{outs}</td>
                  <td className="num">{rule}%</td>
                  <td className="num hi">{truth.toFixed(1)}%</td>
                  <td className={`num ${Math.abs(err) > 3 ? 'neg' : 'muted'}`}>
                    {err >= 0 ? '+' : '−'}{Math.abs(err).toFixed(1)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p>
        Within a point or two for a normal draw — far inside the precision any
        decision needs.
      </p>

      <h4>5 · Where it lies to you</h4>
      <p>
        Adding the turn and the river together counts twice the runouts that hit
        on <em>both</em> streets, and you only needed one of them. So the shortcut
        always runs a little hot, and the more outs you have the worse it gets. A
        flush draw with an open-ender is fifteen outs: the rule claims{' '}
        <strong>60%</strong>, the truth is <strong>{combo.pct.toFixed(1)}%</strong>.
      </p>
      <p className="ls-takeaway">
        Above about twelve outs, multiply and then take a few points off.
      </p>

      <h4>6 · Preflop, three cards come at once</h4>
      <p>
        Ace-king has six outs to a pair — three aces, three kings — and the flop
        brings three cards, so the rough answer is 6 × 2 × 3 = <strong>36%</strong>.
        The exact figure is <strong>{preflop[0].o.hitMine.toFixed(1)}%</strong>.
        The overshoot is larger here because three cards give three chances to
        overlap.
      </p>
      <div className="table-scroll">
        <table className="data ls-table">
          <thead>
            <tr>
              <th>Starting hand</th>
              <th className="num">Pairs one of yours</th>
              <th className="num">Flush draw</th>
              <th className="num">Open-ender</th>
              <th className="num">Gutshot</th>
            </tr>
          </thead>
          <tbody>
            {preflop.map(h => (
              <tr key={h.label}>
                <td>{h.label}</td>
                <td className="num hi">
                  {h.o.hitMine.toFixed(1)}%
                  {h.o.isPocketPair && <span className="ls-note">a set, in this case</span>}
                </td>
                <td className="num">{h.o.flushDraw.toFixed(1)}%</td>
                <td className="num">{h.o.openEnded.toFixed(1)}%</td>
                <td className="num">{h.o.gutshot.toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Two things in that table are worth more than the numbers.{' '}
        <strong>Suited and unsuited ace-king pair at exactly the same rate</strong>{' '}
        — being suited adds the flush draw and changes nothing else. And{' '}
        <strong>ace-king misses the flop about two times in three</strong>, which
        is the reason continuation betting works at all: your opponent missed too.
      </p>

      <h4>7 · What the number is for</h4>
      <p>
        Compare it against what the call costs. If the pot holds 100 and someone
        bets 50, you pay 50 to win 150 — so you need to be right about a third of
        the time. A flush draw at{' '}
        <strong>{flop[0].pct.toFixed(0)}%</strong> is a call. A gutshot at{' '}
        <strong>{flop[2].pct.toFixed(0)}%</strong> is not.
      </p>
      <p className="ls-takeaway">
        The replayer prints that break-even number beside the pot whenever you are
        facing a bet, and the Odds panel prints the true chance. This lesson is
        how to get there yourself, before the app tells you.
      </p>
    </>
  )
}

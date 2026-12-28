// The months side by side — "was October better than August", read across.
//
// Months are columns, measures are rows, because the question is always one
// measure across time: the eye runs along a row. The rows are in the order of
// how much they say about his play: the grading first, his preflop shape next,
// and money last and set apart, because a month's result is mostly which flips
// came in and must not sit beside the mistake rate looking like the same kind of
// evidence.
//
// Colour carries the reading so the numbers can be big and alone. A play row is
// tinted by whether the month moved the right way from the one before; a money
// row by whether it won. The detail behind each number — how many decisions,
// which reg range — is in its hover, not printed under it: printed, it made
// every cell three lines of small grey text and the figure hard to find.
import { money } from '../lib/format'
import { useLayoutEffect, useRef } from 'react'
import type { MonthMoney, MonthRow } from '../lib/trends'
import type { Band } from '../lib/gameFormat'
import { STAT } from '../lib/statNames'

interface Props {
  rows: MonthRow[]
  bench: Band[]
  /** Luck is still being worked out — say so rather than show a blank. */
  luckPending: boolean
  money: Map<string, MonthMoney>
  /** Buy-ins with no start date, left out of every month. */
  moneyUndated: number
  /** Set when a table size is picked: money still covers the whole game, and says so. */
  moneyScope: string | null
  /** Cash has no buy-ins, so only its net is a row. */
  cashOnly: boolean
}

type Tone = 'good' | 'bad' | null

const monthName = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })

const signed = (n: number, digits = 1) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(digits)}`
const amount = (n: number) => `${n < 0 ? '−' : ''}${money(Math.abs(n))}`
const signedAmount = (n: number) => `${n >= 0 ? '+' : '−'}${money(Math.abs(n))}`

/**
 * Better or worse than the month before, for a row where down is better.
 *
 * Only against a neighbour that itself had a figure — a tone against a "too
 * few" month would compare a number with nothing and still look like a verdict
 * — and not for a wobble smaller than `still`, which would paint noise.
 */
function movedTone(now: number | null, before: number | null, still: number): Tone {
  if (now == null || before == null || Math.abs(now - before) < still) return null
  return now < before ? 'good' : 'bad'
}

/** How far outside the reg band a value sits; 0 inside it. */
const offBand = (v: number, b: Band) => (v < b.lo ? b.lo - v : v > b.hi ? v - b.hi : 0)

const signTone = (n: number | null): Tone => (n == null || n === 0 ? null : n > 0 ? 'good' : 'bad')

/** A cell that has no number, saying why in words a poker player uses. */
const Gap = ({ why }: { why: string }) => <span className="mt-gap">{why}</span>

function Cell({ tone, title, children }: { tone?: Tone; title?: string; children: React.ReactNode }) {
  return (
    <td className={tone ? `mt-${tone}` : undefined} title={title}>
      {children}
    </td>
  )
}

function Head({ label, hint }: { label: string; hint?: string }) {
  return (
    <th title={hint} className={hint ? 'mt-hint' : undefined}>
      {label}
    </th>
  )
}

export default function MonthTable({
  rows,
  bench,
  luckPending,
  money,
  moneyUndated,
  moneyScope,
  cashOnly,
}: Props) {
  const band = (key: string) => bench.find(b => b.key === key)
  const span = rows.length + 1
  const moneyOf = (r: MonthRow) => money.get(r.month) ?? null

  // Opens on the newest month when the table is wider than the page.
  const wrap = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (wrap.current) wrap.current.scrollLeft = wrap.current.scrollWidth
  }, [rows.length])

  return (
    <div className="mt-wrap" ref={wrap}>
      <table className={`mt${rows[rows.length - 1]?.soFar ? ' mt-has-now' : ''}`}>
        <colgroup>
          <col className="mt-labels" />
          {rows.map(r => (
            <col key={r.month} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th />
            {rows.map(r => (
              <th key={r.month}>
                {monthName(r.month)}
                {r.soFar && <span className="mt-sofar">so far</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <Head label="Hands" />
            {rows.map(r => (
              <Cell key={r.month}>{r.hands.toLocaleString()}</Cell>
            ))}
          </tr>

          <tr className="mt-section">
            <th colSpan={span}>How well you played</th>
          </tr>
          <tr>
            <Head label="Mistakes" hint="Share of your graded decisions marked a mistake. Down is better." />
            {rows.map((r, i) =>
              r.mistake == null ? (
                <Cell key={r.month}>
                  <Gap why="not graded yet" />
                </Cell>
              ) : (
                <Cell
                  key={r.month}
                  tone={movedTone(r.mistake, rows[i - 1]?.mistake ?? null, 0.5)}
                  title={`${r.decisions.toLocaleString()} graded decisions`}
                >
                  {r.mistake.toFixed(1)}%
                </Cell>
              )
            )}
          </tr>
          <tr>
            <Head
              label="bb lost /100"
              hint="Big blinds given up to mistakes per 100 hands, counted only in solved spots (push/fold and solver). Down is better."
            />
            {rows.map((r, i) =>
              r.evLostPer100 == null ? (
                <Cell key={r.month}>
                  <Gap why="not graded yet" />
                </Cell>
              ) : (
                <Cell
                  key={r.month}
                  tone={movedTone(r.evLostPer100, rows[i - 1]?.evLostPer100 ?? null, 0.1)}
                  title={`over ${r.evKnown.toLocaleString()} solved spots`}
                >
                  {r.evLostPer100.toFixed(1)}
                </Cell>
              )
            )}
          </tr>

          <tr className="mt-section">
            <th colSpan={span}>
              Your preflop numbers
              {bench.length > 0 ? ' · gold is where winning regs sit' : ''}
            </th>
          </tr>
          {(['vpip', 'pfr', 'threeBet'] as const).map(key => {
            const b = band(key)
            return (
              <tr key={key}>
                <Head
                  label={STAT[key].label}
                  hint={b ? `${STAT[key].meaning}. Regs ${b.lo}–${b.hi}%.` : STAT[key].meaning}
                />
                {rows.map((r, i) => {
                  const v = r[key]
                  if (v == null)
                    return (
                      <Cell key={r.month}>
                        <Gap why={key === 'threeBet' ? 'no 3-bet spots' : 'no hands'} />
                      </Cell>
                    )
                  const before = rows[i - 1]?.[key] ?? null
                  // Better means closer to where the regs are — not up or down,
                  // since too tight is as much a leak as too loose.
                  const tone = b && before != null ? movedTone(offBand(v, b), offBand(before, b), 0.5) : null
                  return (
                    <Cell
                      key={r.month}
                      tone={tone}
                      title={[
                        key === 'threeBet'
                          ? `out of ${r.threeBetOpps} spots`
                          : `out of ${r.hands.toLocaleString()} hands`,
                        b ? `regs ${b.lo}–${b.hi}%` : '',
                      ].filter(Boolean).join(' · ')}
                    >
                      <span className={b && offBand(v, b) === 0 ? 'mt-in' : undefined}>{v.toFixed(1)}%</span>
                    </Cell>
                  )
                })}
              </tr>
            )
          })}

          <tr className="mt-section">
            <th colSpan={span}>
              Money{moneyScope ? ` — all ${moneyScope}, whatever the table size` : ''}
            </th>
          </tr>
          {/* The two numbers he reads money by come first and larger; what they
              are made of sits under them, quieter. Spent and prizes used to lead,
              with profit and ROI buried between them and two other rows. */}
          <tr className="mt-lead">
            <Head
              label="Profit"
              hint={cashOnly ? 'What you won or lost at the tables.' : 'Prizes and bounties minus what you spent on buy-ins.'}
            />
            {rows.map(r => {
              const m = moneyOf(r)
              return (
                <Cell key={r.month} tone={signTone(m ? m.net : null)}>
                  {m ? signedAmount(m.net) : <Gap why="—" />}
                </Cell>
              )
            })}
          </tr>
          {!cashOnly && (
            <>
              <tr className="mt-lead">
                <Head label="ROI" hint="Profit divided by what you spent on buy-ins." />
                {rows.map(r => {
                  const m = moneyOf(r)
                  return (
                    <Cell
                      key={r.month}
                      tone={signTone(m?.roi ?? null)}
                      title={m && m.entries ? `over ${m.entries} buy-ins` : undefined}
                    >
                      {m?.roi != null ? `${signed(m.roi, 0)}%` : <Gap why="—" />}
                    </Cell>
                  )
                })}
              </tr>
              <tr className="mt-detail">
                <Head label="Spent on buy-ins" hint="Every buy-in and re-entry, fee included." />
                {rows.map(r => {
                  const m = moneyOf(r)
                  return (
                    <Cell key={r.month} title={m ? `${m.entries} buy-ins` : undefined}>
                      {m && m.entries ? amount(m.spent) : <Gap why="none" />}
                    </Cell>
                  )
                })}
              </tr>
              <tr className="mt-detail">
                {/* Not "Won": 8€ spent and 4€ "won" reads as +4€. This row is money
                    paid back, not profit — the label has to say so on its own. */}
                <Head
                  label="Prizes + bounties"
                  hint="Everything paid back to you: prize money and knockout bounties together. Not profit — that is Profit above."
                />
                {rows.map(r => {
                  const m = moneyOf(r)
                  return (
                    <Cell
                      key={r.month}
                      title={m && m.bounties ? `${amount(m.bounties)} of it in bounties` : undefined}
                    >
                      {m && m.entries ? amount(m.won) : <Gap why="—" />}
                    </Cell>
                  )
                })}
              </tr>
            </>
          )}

          {/* "Won bb/100" was here and went: chips won per 100 hands is a cash
              measure, means little in a tournament where chips are not money, and
              he could not tell what it was. Profit says how the month went. */}
          <tr className="mt-section">
            <th colSpan={span}>Luck</th>
          </tr>
          <tr>
            <Head
              label="Ran above / below odds"
              hint="In all-ins where the cards were shown: what you actually won, against what your odds said you'd win on average. Plus means the cards were kind to you, minus means they weren't. Only your most recent 200 shown-down hands are counted."
            />
            {rows.map(r =>
              r.luckBB == null ? (
                <Cell key={r.month}>
                  <Gap why={luckPending ? 'working…' : 'not measured'} />
                </Cell>
              ) : r.allIns === 0 ? (
                <Cell key={r.month}>
                  <Gap why="no all-ins" />
                </Cell>
              ) : (
                <Cell key={r.month} tone={signTone(r.luckBB)} title={`${r.allIns} all-ins`}>
                  {signed(r.luckBB)}bb
                </Cell>
              )
            )}
          </tr>
        </tbody>
      </table>
      <p className="muted small mt-foot">
        <span className="mt-key mt-good">Green</span> is a month better than the one before it, or a
        winning one; <span className="mt-key mt-bad">red</span> the opposite. Hover any figure for
        what is behind it — a month with only a handful of hands can swing a long way.
        {!luckPending && rows.some(r => r.luckBB == null) && (
          <> Luck only covers your most recent 200 showdowns, so older months say "not measured".</>
        )}
        {moneyUndated > 0 && (
          <>
            {' '}
            {moneyUndated} buy-in{moneyUndated === 1 ? ' has' : 's have'} no start date and{' '}
            {moneyUndated === 1 ? 'is' : 'are'} left out of the money rows.
          </>
        )}
      </p>
    </div>
  )
}

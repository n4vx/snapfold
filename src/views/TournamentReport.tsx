// Tournament report: one run — what it paid, how the stack moved, and every
// graded hero decision in it.
//
// Laid out as the design suite's Tournament screen (Snapfold-suite, Dec 2026):
// the result and the decision quality are kept apart on purpose — a cash with
// three mistakes in it and a bust with none are both things he should be able
// to read at a glance, and one score blending them says neither. Every figure
// comes from the engine as before; the grading pipeline lives in
// report/useGradedRows.ts, shared with the Close calls review.
import type { Currency } from '../lib/types'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { HistoryData } from '../lib/types'
import { computeLuck, type LuckSummary } from '../lib/luck'
import { handStats } from '../lib/stats'
import { fmtMoney, fmtPct, fmtDate, money } from '../lib/format'
import { navClick } from '../lib/nav'
import { useSolvesError, useVerdictsError } from '../lib/api'
import { useUnits, fmtUnits } from '../lib/units'
import { resolveAmounts } from '../lib/adviceText'
import UnitsToggle from '../components/UnitsToggle'
import StackChart from '../components/StackChart'
import '../styles/review.css'
import '../styles/stackchart.css'
import '../styles/reports.css'
import { STAT } from '../lib/statNames'
import StatDelta, { THIN_HANDS } from '../components/StatDelta'
import { playVsBaseline } from '../lib/sessionStats'
import { summaryEntryFor, type TournamentEntry } from '../lib/tournamentEntry'
import GradingTag from '../components/GradingTag'
import { byPlayOrder, useGradedRows, type GradeKey, type Row } from './report/useGradedRows'
import {
  Arrow,
  Cards,
  Chevron,
  Dots,
  GradePill,
  Panel,
  ReportHead,
  StarButton,
  cap,
  ordinal,
  useStars,
} from './report/parts'

interface Props {
  data: HistoryData
  /** Every hand, for the "coming in" baseline — a delta needs what came before. */
  allData: HistoryData
  /**
   * Which buy-in this is, when the scope names a tournament.
   *
   * The page is scoped to one RUN, and a file he re-entered holds two of them
   * with a summary each. Without this the header read the first run's finish
   * and the whole file's buy-in against the second run's hands.
   */
  entry: TournamentEntry | null
  onOpenHand: (id: string, step?: number) => void
  /** So a row can be a link Chrome will open in a new tab. */
  hrefForHand: (id: string, step?: number) => string
  /** Open the Close calls review over this run's close decisions. */
  onReviewClose?: () => void
  hrefReviewClose?: string
  /** Buttons for the heading — the "Ask coach" link lives in Report.tsx. */
  actions?: ReactNode
}

type Tab = 'hands' | 'decisions' | 'allins'
type Lens = 'all' | GradeKey | 'starred'

const LENSES: { key: Lens; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'mistake', label: 'Mistakes' },
  { key: 'debatable', label: 'Close' },
  { key: 'good', label: 'Good' },
  { key: 'starred', label: '★ Starred' },
]

export default function TournamentReport({
  data,
  allData,
  entry,
  onOpenHand,
  hrefForHand,
  onReviewClose,
  hrefReviewClose,
  actions,
}: Props) {
  const hero = data.heroNames
  const [units] = useUnits()
  const [stars, toggleStar] = useStars()

  /**
   * This page also renders a cash table, which is not a tournament — the
   * numbers are right either way, but every word around them must follow.
   */
  const isCash = data.hands[0]?.gameType !== 'tournament'

  /** How he played this run, against the hands he came in with. */
  const play = useMemo(() => playVsBaseline(data.hands, allData.hands, hero), [data.hands, allData.hands, hero])
  const stats = useMemo(() => handStats(data.hands, hero), [data, hero])
  const statById = useMemo(() => new Map(stats.map(s => [s.id, s])), [stats])

  const { analyses, rows, counts, handVerdict, equities, note, grading, gradeFiles } = useGradedRows(data)
  const verdictsError = useVerdictsError()
  const solvesError = useSolvesError()

  const [luck, setLuck] = useState<LuckSummary | null>(null)
  useEffect(() => {
    let cancelled = false
    setLuck(null)
    computeLuck(data.hands, hero).then(r => {
      if (!cancelled) setLuck(r)
    })
    return () => {
      cancelled = true
    }
  }, [data, hero])

  // ——— the run ———
  const ordered = useMemo(() => [...data.hands].sort((a, b) => a.index - b.index), [data])
  const tourney = data.tournaments[0] ?? null
  /**
   * What this run cost and where it ended — never the file's totals. Null when
   * the summary has no block for it (he re-entered and this run is still going):
   * said out loud below rather than filled in with the first run's numbers.
   */
  const run = summaryEntryFor(tourney, entry?.life ?? 1)
  const title =
    entry && entry.of > 1 ? entry.label : tourney ? tourney.name : data.hands[0]?.tournamentName ?? data.hands[0]?.tableName ?? 'Session review'
  const first = ordered[0]
  const last = ordered[ordered.length - 1]
  const total = counts.good + counts.debatable + counts.mistake
  const coachChanged = rows.filter(r => r.d.coachVerdict).length
  const netChips = stats.reduce((n, s) => n + s.netChips, 0)
  const netBB = stats.reduce((n, s) => n + s.netBB, 0)

  const headStats = isCash
    ? [
        { label: 'Hands', value: data.hands.length },
        {
          label: 'Net result',
          value: first ? fmtUnits(netChips, 0, first.currency, 'chips') : '—',
          className: netChips >= 0 ? 'pos' : 'neg',
          title: `${netBB >= 0 ? '+' : '−'}${Math.abs(netBB).toFixed(1)} bb`,
        },
      ]
    : run
      ? [
          {
            label: 'Finish',
            value: run.finishPlace != null ? (
              <>
                {ordinal(run.finishPlace)}
                {run.registered ? <span className="rp5-of"> / {run.registered}</span> : null}
              </>
            ) : (
              '—'
            ),
          },
          {
            label: 'Payout',
            value: `${money((run.winnings + run.bounty))}`,
            title: run.bounty ? `${money(run.winnings)} prize + ${money(run.bounty)} bounties` : undefined,
          },
          { label: 'Net result', value: fmtMoney(run.net), className: run.net >= 0 ? 'pos' : 'neg' },
        ]
      : []

  // ——— stack chart and the hand it is pointing at ———
  const [picked, setPicked] = useState<number | null>(null)
  // Opens on the biggest swing rather than the first hand — the one he came to see.
  const defaultPick = useMemo(() => {
    let best = 0
    ordered.forEach((h, i) => {
      if (Math.abs(statById.get(h.id)?.netBB ?? 0) > Math.abs(statById.get(ordered[best].id)?.netBB ?? 0)) best = i
    })
    return best
  }, [ordered, statById])
  const sel = Math.min(picked ?? defaultPick, Math.max(0, ordered.length - 1))
  const selHand = ordered[sel] ?? null
  const selStat = selHand ? statById.get(selHand.id) : undefined
  const selPos = selHand ? analyses.find(a => a.hand.id === selHand.id)?.report.heroPosition ?? null : null

  // ——— the table ———
  const [tab, setTab] = useState<Tab>('hands')
  const [lens, setLens] = useState<Lens>('all')
  const showLens = (l: Lens) => {
    setLens(l)
    if (l !== 'all' && l !== 'starred') setTab('decisions')
  }

  const handRows = useMemo(
    () =>
      analyses.filter(a => {
        if (lens === 'all') return true
        if (lens === 'starred') return stars.has(a.hand.id)
        return handVerdict.get(a.hand.id) === lens
      }),
    [analyses, lens, stars, handVerdict]
  )
  const decisionRows = useMemo(
    () =>
      [...rows]
        .filter(r => {
          if (lens === 'all') return true
          if (lens === 'starred') return stars.has(r.hand.id)
          return r.d.verdict === lens
        })
        .sort(byPlayOrder),
    [rows, lens, stars]
  )

  const amount = (chips: number, h: { bb: number; currency: Currency }) => fmtUnits(chips, h.bb, h.currency, units)
  const signedAmount = (chips: number, h: { bb: number; currency: Currency }) =>
    `${chips >= 0 ? '+' : '−'}${amount(Math.abs(chips), h)}`

  const meta = (
    <Dots
      items={[
        first ? fmtDate(first.timestamp) : null,
        !isCash && run ? `${money(run.buyInTotal)} buy-in` : null,
        !isCash && !run ? (first?.site === 'coinpoker' ? 'result not in CoinPoker’s file' : 'no summary for this entry yet') : null,
        first ? `${first.maxSeats}-max` : null,
        first && last ? `Hands #${first.index + 1}–${last.index + 1}` : null,
        entry && entry.of > 1 ? `entry ${entry.life} of ${entry.of} — the other ${entry.of === 2 ? 'run is' : 'runs are'} scored separately` : null,
      ]}
    />
  )

  const closeCount = counts.debatable
  const pct = (n: number) => (total ? `${Math.round((n / total) * 100)}%` : '—')

  return (
    <div className="rp5">
      <ReportHead title={title} meta={meta} stats={headStats} actions={actions} />

      <div className="rp5-cols">
        {/* ——— stack by hand ——— */}
        <Panel
          title="Stack by hand"
          className="rp5-top"
          aside={
            <span className="rp5-keys small muted" aria-hidden>
              ← → inspect · ↵ replay
            </span>
          }
        >
          <StackChart
            hands={ordered}
            statById={statById}
            verdictById={handVerdict}
            finishPlace={run?.finishPlace ?? null}
            onOpenHand={onOpenHand}
            hrefForHand={hrefForHand}
            selected={sel}
            onSelect={setPicked}
            height={200}
          />
          {selHand && (
            <a
              className="rp5-selhand"
              href={hrefForHand(selHand.id)}
              onClick={navClick(() => onOpenHand(selHand.id))}
              title="Open in replayer — cmd-click for a new tab"
            >
              <Cards cards={selHand.heroCards} />
              <strong>Hand #{selHand.index + 1}</strong>
              {selPos && <span className="muted">{selPos}</span>}
              {selStat && (
                <b className={selStat.netChips > 0 ? 'pos' : selStat.netChips < 0 ? 'neg' : 'muted'}>
                  {selStat.netChips === 0 ? 'no change' : signedAmount(selStat.netChips, selHand)}
                </b>
              )}
              {handVerdict.get(selHand.id) && <GradePill verdict={handVerdict.get(selHand.id)!} />}
              <span className="rp5-go">
                Open in replayer <Arrow />
              </span>
            </a>
          )}
        </Panel>

        {/* ——— decision quality ——— */}
        <Panel title="Decision quality" className="rp5-top" aside={<span className="small muted">{data.hands.length} hands</span>}>
          <div className="rp5-quality">
            <QualityRing good={counts.good} close={counts.debatable} bad={counts.mistake} />
            <div className="rp5-grades">
              {(
                [
                  ['good', 'Good', counts.good],
                  ['debatable', 'Close', counts.debatable],
                  ['mistake', 'Mistakes', counts.mistake],
                ] as const
              ).map(([k, label, n]) => (
                <button
                  key={k}
                  type="button"
                  className={`rp5-grade ${k}${lens === k ? ' on' : ''}`}
                  onClick={() => showLens(lens === k ? 'all' : k)}
                  title={`Show only the ${label.toLowerCase()} decisions below`}
                >
                  <i aria-hidden />
                  {label}
                  <b>{n}</b>
                  <small>{pct(n)}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="rp5-qnotes small muted">
            {note && <span title="Precomputing on the server">{note}</span>}
            <GradingTag version={grading} files={gradeFiles} />
            {coachChanged > 0 && (
              <span title="Grades changed by you or your coach. Hover a starred grade for what the app said.">
                * {coachChanged} changed by you or your coach
              </span>
            )}
            {/* Not "nothing was changed": the changes could not be read. */}
            {verdictsError && <span>Couldn't load your grade changes — these are the app's own grades.</span>}
            {solvesError && <span>Couldn't load your solves — solved spots show the app's own grades.</span>}
          </div>
          {onReviewClose && (
            <a
              className={`rp5-reviewbtn${closeCount ? '' : ' off'}`}
              href={closeCount ? hrefReviewClose : undefined}
              onClick={closeCount ? navClick(onReviewClose) : e => e.preventDefault()}
              aria-disabled={!closeCount}
            >
              <span aria-hidden>☰</span>
              {closeCount ? `Review ${closeCount} close call${closeCount === 1 ? '' : 's'}` : 'No close calls to review'}
              <span className="rp5-go">
                <Arrow />
              </span>
            </a>
          )}
        </Panel>

        {/* ——— hands / decisions / all-ins ——— */}
        <Panel className="rp5-list">
          <div className="rp5-ph rp5-listhead">
            <div className="rp5-tabs" role="tablist">
              {(
                [
                  ['hands', 'Hands', data.hands.length],
                  ['decisions', 'Decisions', total],
                  ['allins', 'All-ins', luck ? luck.items.length : '…'],
                ] as const
              ).map(([k, label, n]) => (
                <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                  {label}
                  <span>{n}</span>
                </button>
              ))}
            </div>
            {tab !== 'allins' && (
              <div className="rp5-seg" role="group" aria-label="Filter">
                {LENSES.map(l => (
                  <button key={l.key} aria-pressed={lens === l.key} className={lens === l.key ? 'on' : ''} onClick={() => setLens(l.key)}>
                    {l.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {tab === 'hands' && (
            <>
              <div className="rp5-units small muted">
                Amounts in <UnitsToggle />
              </div>
              {handRows.length ? (
                <div className="rp5-table" role="table">
                  <div className="rp5-tr rp5-th rp5-handrow" role="row">
                    <span />
                    <span>Hand</span>
                    <span>Cards</span>
                    <span>Seat</span>
                    <span>Start stack</span>
                    <span>Net</span>
                    <span>Grade</span>
                    <span />
                  </div>
                  {handRows.map(a => {
                    const st = statById.get(a.hand.id)
                    const seat = a.hand.seats.find(s => s.name === a.hand.heroName)
                    const net = st?.netChips ?? 0
                    const v = a.report.decisions.length ? handVerdict.get(a.hand.id) ?? 'good' : null
                    return (
                      <div key={a.hand.id} className="rp5-tr rp5-handrow" role="row">
                        <StarButton on={stars.has(a.hand.id)} onToggle={() => toggleStar(a.hand.id)} label={`hand #${a.hand.index + 1}`} />
                        <a
                          className="rp5-rowlink"
                          href={hrefForHand(a.hand.id)}
                          onClick={navClick(() => onOpenHand(a.hand.id))}
                          title="Open in replayer — cmd-click for a new tab"
                        >
                          <span className="mono">#{a.hand.index + 1}</span>
                          <Cards cards={a.hand.heroCards} />
                          <span>{a.report.heroPosition ?? '—'}</span>
                          <span className="mono">{amount(seat?.stack ?? 0, a.hand)}</span>
                          <b className={`mono ${net > 0 ? 'pos' : net < 0 ? 'neg' : 'muted'}`}>{net === 0 ? '·' : signedAmount(net, a.hand)}</b>
                          <span>
                            <GradePill verdict={v} />
                          </span>
                          <Chevron />
                        </a>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="rp5-empty">No hands match this filter. Choose All to see every hand.</p>
              )}
            </>
          )}

          {tab === 'decisions' &&
            (decisionRows.length ? (
              <div className="rp5-table" role="table">
                <div className="rp5-tr rp5-th rp5-decrow" role="row">
                  <span />
                  <span>Hand</span>
                  <span>Cards</span>
                  <span>Seat · street</span>
                  <span>You → the model</span>
                  <span className="r">Equity</span>
                  <span>Grade</span>
                  <span />
                </div>
                {decisionRows.map(row => (
                  <DecisionRow
                    key={row.key}
                    row={row}
                    eq={row.d.equity ?? equities.get(row.key) ?? null}
                    starred={stars.has(row.hand.id)}
                    onStar={() => toggleStar(row.hand.id)}
                    units={units}
                    href={hrefForHand(row.hand.id, row.d.step)}
                    onOpen={() => onOpenHand(row.hand.id, row.d.step)}
                  />
                ))}
              </div>
            ) : (
              <p className="rp5-empty">
                {total ? 'No decisions match this filter. Choose All to see every decision.' : 'No graded decisions in these hands.'}
              </p>
            ))}

          {tab === 'allins' &&
            (!luck ? (
              <p className="rp5-empty">Computing equities…</p>
            ) : luck.items.length === 0 ? (
              <p className="rp5-empty">
                No all-in showdowns
                {first && last ? ` in hands #${first.index + 1}–${last.index + 1}` : ''}.
              </p>
            ) : (
              <>
                <p className="rp5-luck">
                  You ran{' '}
                  <span className={luck.diffBB >= 0 ? 'pos' : 'neg'}>
                    {luck.diffBB >= 0 ? '+' : '−'}
                    {Math.abs(luck.diffBB).toFixed(1)} bb {luck.diffBB >= 0 ? 'above' : 'below'} expectation
                  </span>{' '}
                  across {luck.items.length} all-ins.
                </p>
                <div className="table-scroll">
                  <table className="data">
                    <thead>
                      <tr>
                        <th>You</th>
                        <th>Against</th>
                        <th>Street</th>
                        <th className="num">Win %</th>
                        <th className="num">Pot</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {luck.items.map(it => {
                        const h = data.hands.find(x => x.id === it.handId)
                        return (
                          <tr key={it.handId} className="rv-clickable" onClick={() => onOpenHand(it.handId)}>
                            <td>
                              <Cards cards={it.heroCards} />
                            </td>
                            <td>
                              <Cards cards={it.villainCards.flat()} />
                            </td>
                            <td className="small">{cap(it.street)}</td>
                            <td className="num">{Math.round(it.equity * 100)}%</td>
                            <td className="num">{h ? amount(it.potBB * h.bb, h) : '—'}</td>
                            <td className={it.actualBB > 0 ? 'pos' : 'neg'}>
                              {it.actualBB > 0 ? 'won' : 'lost'}{' '}
                              <span className="mono small">
                                ({it.actualBB - it.expectedBB >= 0 ? '+' : '−'}
                                {Math.abs(it.actualBB - it.expectedBB).toFixed(1)} vs EV)
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            ))}
        </Panel>

        <div className="rp5-pile">
          {/* ——— how you played ——— */}
          {play.play.hands > 0 && (
            <Panel title="How you played">
              <div className="table-scroll">
                <table className="data sx-table rp5-stattable">
                  <thead>
                    <tr>
                      <th>Stat</th>
                      <th className="num">{isCash ? 'This session' : 'This run'}</th>
                      <th className="num">Coming in</th>
                      <th className="num">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    <StatDelta stat={STAT.vpip} now={play.play.vpip} was={play.baseline?.vpip ?? null} hands={play.play.hands} deltaFloor={0} />
                    <StatDelta stat={STAT.pfr} now={play.play.pfr} was={play.baseline?.pfr ?? null} hands={play.play.hands} deltaFloor={0} />
                    <StatDelta stat={STAT.threeBet} now={play.play.threeBet} was={play.baseline?.threeBet ?? null} hands={play.play.hands} deltaFloor={0} />
                    <StatDelta stat={STAT.wtsd} now={play.play.wtsd} was={play.baseline?.wtsd ?? null} hands={play.play.hands} deltaFloor={0} />
                    <StatDelta stat={STAT.wsd} now={play.play.wsd} was={play.baseline?.wsd ?? null} hands={play.play.hands} deltaFloor={0} />
                    <StatDelta stat={STAT.af} now={play.play.af} was={play.baseline?.af ?? null} unit="" better="up" hands={play.play.hands} deltaFloor={0} />
                  </tbody>
                </table>
              </div>
              <p className="small muted rp5-note">
                &quot;Coming in&quot; is the {play.baselineHands} hands before this {isCash ? 'session' : 'tournament'}, in the same format.
                {play.play.hands < THIN_HANDS && <> Small samples can shift these figures quickly.</>}
              </p>
            </Panel>
          )}

          {/* ——— biggest swings ——— */}
          <Panel title="Biggest swings">
            {[...ordered]
              .filter(h => (statById.get(h.id)?.netChips ?? 0) !== 0)
              .sort((a, b) => Math.abs(statById.get(b.id)?.netBB ?? 0) - Math.abs(statById.get(a.id)?.netBB ?? 0))
              .slice(0, 4)
              .map(h => {
                const net = statById.get(h.id)?.netChips ?? 0
                return (
                  <a key={h.id} className="rp5-swing" href={hrefForHand(h.id)} onClick={navClick(() => onOpenHand(h.id))}>
                    <Cards cards={h.heroCards} />
                    <b>#{h.index + 1}</b>
                    <span className="muted">{analyses.find(a => a.hand.id === h.id)?.report.heroPosition ?? ''}</span>
                    <strong className={`mono ${net > 0 ? 'pos' : 'neg'}`}>{signedAmount(net, h)}</strong>
                    <Chevron />
                  </a>
                )
              })}
          </Panel>
        </div>
      </div>
    </div>
  )
}

/** The ring: good, close and mistakes as arcs of one circle, the count inside. */
function QualityRing({ good, close, bad }: { good: number; close: number; bad: number }) {
  const total = good + close + bad
  const gap = total > 1 ? 1.2 : 0
  const arcs: { len: number; color: string }[] = [
    { len: total ? (good / total) * 100 : 0, color: 'var(--grade-good)' },
    { len: total ? (close / total) * 100 : 0, color: 'var(--grade-close)' },
    { len: total ? (bad / total) * 100 : 0, color: 'var(--grade-bad)' },
  ]
  let off = 0
  return (
    <div className="rp5-ring">
      <svg viewBox="0 0 152 152" aria-hidden>
        <circle cx="76" cy="76" r="65" fill="none" stroke="var(--panel)" strokeWidth="15" />
        {arcs.map((a, i) => {
          const el =
            a.len > 0 ? (
              <circle
                key={i}
                cx="76"
                cy="76"
                r="65"
                fill="none"
                stroke={a.color}
                strokeWidth="15"
                pathLength="100"
                strokeDasharray={`${Math.max(0, a.len - gap)} 100`}
                strokeDashoffset={-off}
                transform="rotate(-90 76 76)"
              />
            ) : null
          off += a.len
          return el
        })}
      </svg>
      <div>
        <b>{total}</b>
        <span>decision{total === 1 ? '' : 's'}</span>
      </div>
    </div>
  )
}

function DecisionRow({
  row,
  eq,
  starred,
  onStar,
  units,
  href,
  onOpen,
}: {
  row: Row
  eq: number | null
  starred: boolean
  onStar: () => void
  units: ReturnType<typeof useUnits>[0]
  href: string
  onOpen: () => void
}) {
  const h = row.hand
  const fmt = (n: number) => fmtUnits(n, h.bb, h.currency, units)
  return (
    <div className="rp5-tr rp5-decrow" role="row">
      <StarButton on={starred} onToggle={onStar} label={`hand #${h.index + 1}`} />
      <a className="rp5-rowlink" href={href} onClick={navClick(onOpen)} title="Open in replayer at this decision">
        <span className="mono">#{h.index + 1}</span>
        <Cards cards={h.heroCards} />
        <span>
          {row.pos ? `${row.pos} · ` : ''}
          {cap(row.d.street)}
        </span>
        <span className="rp5-what">
          {row.d.facing && <span className="rp5-facing">{row.d.facing}</span>}
          <span>
            You <b>{row.d.actionType}</b>
            {row.d.allIn ? ' all-in' : ''}
            <span className="muted"> → </span>
            <span className="rp5-best">{resolveAmounts(row.d.advice.headline, fmt)}</span>
          </span>
          {row.d.advice.detail[0] && <span className="rp5-why">{resolveAmounts(row.d.advice.detail[0], fmt)}</span>}
        </span>
        <span className="mono r" title="Your equity vs random hands at this point">
          {eq != null ? fmtPct(eq * 100, 0) : '…'}
        </span>
        <span>
          <GradePill verdict={row.d.verdict} changed={row.d.coachVerdict} />
        </span>
        <Chevron />
      </a>
    </div>
  )
}

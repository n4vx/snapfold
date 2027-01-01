// How he has changed — the tab that answers "am I getting better".
//
// Every other report here is a verdict on a pool. This one is the only place the
// app looks along the time axis, which is the axis he actually moves on: his
// tournament play went from VPIP 42 / PFR 13 — calling constantly, raising
// almost never — to 34 / 22, and no career average can show that. It shows the
// average of two players who both existed and neither of whom is him now.
//
// Everything on this page is scoped to the game in the top bar, like everything
// else. Pooling three games on a trend line would be worse here than anywhere:
// a switch from tournaments to expressos would appear as a change in how he
// plays, drawn as a slope, exactly where he is looking for one.
import { useEffect, useMemo, useState } from 'react'
import type { HistoryData } from '../lib/types'
import { handStats } from '../lib/stats'
import { BENCH, FORMATS, GAMES, poolsIn, type Game, type GradedFormat } from '../lib/gameFormat'
import { handsInFormat } from '../lib/gameFormat'
import {
  handGrid,
  luckTrend,
  monthlyMoney,
  monthlyProgress,
  profitLine,
  qualityTrend,
  statTrend,
  MIN_POINTS,
  type GradedDecision,
  type MonthMoney,
} from '../lib/trends'
import { comboOf } from '../lib/handCard'
import { summaryEntries } from '../lib/tournamentEntry'
import { useAnalysisCache, useAnalysisStatus, analysisNote } from '../lib/api'
import { computeLuck, type LuckSummary } from '../lib/luck'
import TrendChart from '../components/TrendChart'
import ProfitChart from '../components/ProfitChart'
import MonthChart, { MonthBars, Sparkline, type MonthPoint } from '../components/trends/MonthChart'
import {
  goodByMonth,
  mistakesByStack,
  mistakesByStreet,
  monthWindow,
  worstSlice,
  MIN_SLICE_DECISIONS,
  type MistakeSlice,
} from '../lib/mistakeBreakdown'
import HandGrid from '../components/HandGrid'
import MonthTable from '../components/MonthTable'
import { TokenLuckPanels } from '../components/SpaceTokens'
import { spaceRuns } from '../lib/spaceTokens'
import { fmtDate, fmtMoney, money as cash, moneySign } from '../lib/format'
import { STAT } from '../lib/statNames'
import '../styles/trends.css'
import '../styles/dashboard.css'

interface Props {
  /** The whole game, never a narrowed scope: a trend needs the whole run. */
  data: HistoryData
  game: Game | null
  onOpenHand: (id: string) => void
  hrefForHand: (id: string) => string
}

/** The four the trend charts draw, in reading order. */
const TRACKED = ['vpip', 'pfr', 'threeBet', 'wtsd'] as const

/** The cards at the top: one is the big chart at a time. */
type Metric = 'good' | 'vpip' | 'pfr' | 'threeBet' | 'profit'
const METRICS: { key: Metric; label: string; help: string }[] = [
  { key: 'good', label: 'Good decisions', help: 'Share of your graded decisions marked good (your own corrections applied).' },
  { key: 'vpip', label: 'VPIP', help: STAT.vpip.meaning },
  { key: 'pfr', label: 'PFR', help: STAT.pfr.meaning },
  { key: 'threeBet', label: '3-bet', help: STAT.threeBet.meaning },
  { key: 'profit', label: 'Profit', help: 'What the month did to your account: what you won minus what you paid.' },
]

const monthShort = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })
const monthLong = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v)}%`)
/** Whole euros once there are a hundred of them: it is read across a row of months. */
const short = (v: number) => {
  if (Math.abs(v) < 100) return fmtMoney(v)
  const n = Math.round(Math.abs(v)).toLocaleString('en')
  return `${v < 0 ? '−' : '+'}${moneySign() === '$' ? `$${n}` : `${n}€`}`
}
const moneyTick = (v: number) => `${v < 0 ? '−' : ''}${moneySign() === '$' ? `$${Math.abs(v)}` : `${Math.abs(v)}€`}`
const show = (k: Metric, v: number | null) => (k !== 'profit' ? pct(v) : v == null ? '—' : short(v))
const pp = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v))} pp`

export default function Trends({ data, game, onOpenHand, hrefForHand }: Props) {
  const info = GAMES[game ?? 'mtt']
  const hero = data.heroNames

  /**
   * One chart pool at a time, exactly as the career report does it.
   *
   * A trend line spanning 6-max and full ring would show his VPIP dropping four
   * points every time he sat at a bigger table and rising when he left — a
   * change in schedule drawn as a change in discipline. The pools have different
   * correct answers, so they get different lines and different bands.
   */
  const pools = useMemo(() => poolsIn(data.hands), [data.hands])
  /**
   * 'all' is the whole game, and the default whenever there is more than one
   * pool — "am I getting better at tournaments" is the question he opens this
   * page with, and a table size is the follow-up. It is the one view that
   * pools formats, so it is also the one that draws no reg band: 6-max and
   * full-ring regs sit in different places, and a band drawn for one would mark
   * the other wrong.
   */
  const [wanted, setWanted] = useState<GradedFormat | 'all' | null>(null)
  const format: GradedFormat | 'all' = useMemo(() => {
    if (wanted === 'all' && pools.length > 1) return 'all'
    if (wanted && wanted !== 'all' && pools.includes(wanted)) return wanted
    if (pools.length > 1) return 'all'
    return pools[0] ?? 'mtt6'
  }, [wanted, pools])

  const poolHands = useMemo(
    () => (format === 'all' ? data.hands : handsInFormat(data.hands, format)),
    [data.hands, format]
  )
  const stats = useMemo(() => handStats(poolHands, hero), [poolHands, hero])
  const trend = useMemo(() => statTrend(stats), [stats])
  const bench = format === 'all' ? [] : BENCH[format]

  /** Hand number → when, so the x axis can carry dates rather than counts. */
  const dateAt = useMemo(() => {
    const sorted = [...stats].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    return (i: number) => sorted[Math.min(sorted.length - 1, Math.max(0, i - 1))]?.timestamp ?? ''
  }, [stats])

  // ——— graded decisions, out of analyses that already exist ———
  const cache = useAnalysisCache()
  const status = useAnalysisStatus()
  const analysing = analysisNote(status)

  const decisions: GradedDecision[] = useMemo(() => {
    const out: GradedDecision[] = []
    for (const h of poolHands) {
      const r = cache[h.id]
      if (!r) continue
      for (const d of r.decisions) {
        out.push({
          t: h.timestamp,
          street: d.street,
          startBB: r.startBB,
          verdict: d.verdict,
          evLoss: d.evLoss,
          source: d.solution?.source,
        })
      }
    }
    return out
  }, [poolHands, cache])

  const analysedHands = useMemo(
    () => poolHands.filter(h => cache[h.id]).length,
    [poolHands, cache]
  )
  const quality = useMemo(() => qualityTrend(decisions), [decisions])

  // ——— the grid ———
  const grid = useMemo(() => {
    // Indexed rather than searched. `find` inside the map is O(n²), which on his
    // 1,911-hand tournament pool is three and a half million comparisons every
    // time this recomputes — invisible on a small pool and a stutter on the one
    // that matters most.
    const cardsById = new Map(poolHands.map(h => [h.id, h.heroCards]))
    return handGrid(
      stats.map(s => ({
        combo: comboOf(cardsById.get(s.id) ?? null),
        vpip: s.vpip,
        netBB: s.netBB,
      }))
    )
  }, [stats, poolHands])

  // ——— luck ———
  const [luck, setLuck] = useState<LuckSummary | null>(null)
  useEffect(() => {
    let cancelled = false
    setLuck(null)
    computeLuck(poolHands, hero).then(r => {
      if (!cancelled) setLuck(r)
    })
    return () => {
      cancelled = true
    }
  }, [poolHands, hero])

  const luckPoints = useMemo(() => {
    if (!luck) return []
    const when = new Map(poolHands.map(h => [h.id, h.timestamp]))
    return luckTrend(luck.items, id => when.get(id) ?? null)
  }, [luck, poolHands])

  const months = useMemo(() => {
    const when = new Map(poolHands.map(h => [h.id, h.timestamp]))
    return monthlyProgress({
      stats,
      decisions,
      analysed: poolHands.filter(h => cache[h.id]).map(h => h.timestamp),
      luck: luck
        ? luck.items.flatMap(x => {
            const t = when.get(x.handId)
            return t ? [{ t, expectedBB: x.expectedBB, actualBB: x.actualBB }] : []
          })
        : null,
      luckFrom: luck?.coveredFrom ?? null,
      now: new Date().toISOString(),
    })
  }, [stats, decisions, poolHands, cache, luck])

  /**
   * Money is the whole game whatever table size is picked. A tournament's
   * buy-in and prize belong to the tournament, not to the 6-max or 8-max hands
   * inside it, so splitting them by pool would invent a figure.
   */
  const money = useMemo(() => {
    const allStats = format === 'all' ? stats : handStats(data.hands, hero)
    return monthlyMoney({
      runs: data.tournaments.flatMap(t =>
        summaryEntries(t).map(e => ({ t: t.started, buyIn: e.buyInTotal, winnings: e.winnings, bounty: e.bounty }))
      ),
      // netChips is euros at a cash table — the career page reads it the same way.
      cash: allStats.filter(s => s.gameType === 'cashgame').map(s => ({ t: s.timestamp, net: s.netChips })),
    })
  }, [data.tournaments, data.hands, hero, format, stats])
  /** The same line the Report draws, so the two pages cannot disagree. */
  const profit = useMemo(
    () => profitLine({ tournaments: data.tournaments, hands: data.hands, stats: format === 'all' ? stats : handStats(data.hands, hero) }).points,
    [data.tournaments, data.hands, hero, format, stats]
  )
  /** Tournaments whose file never said where he finished: their money is not zero, it is not known. */
  const noResult = useMemo(() => {
    const known = new Set(data.tournaments.map(t => t.file.replace(/_summary\.txt$/, '.txt')))
    return new Set(data.hands.filter(h => h.gameType === 'tournament' && !known.has(h.file)).map(h => h.file)).size
  }, [data])

  /** Space KO tokens: like the money, every one of them whatever table size is picked. */
  const spaces = useMemo(() => spaceRuns(data.hands, data.tournaments, hero), [data, hero])

  const tooFew = trend.points.length === 0

  // ——— the month window, the selected metric and month ———
  const [period, setPeriod] = useState<6 | 12>(12)
  const [metric, setMetric] = useState<Metric>('good')
  const [picked, setPicked] = useState<string | null>(null)
  const [scopeAll, setScopeAll] = useState(false)

  const goodMonths = useMemo(() => goodByMonth(decisions), [decisions])
  const rowByMonth = useMemo(() => new Map(months.map(r => [r.month, r])), [months])
  /** Ends at the last month he played, so a quiet spell does not push his play off the chart. */
  const lastMonth = months.length ? months[months.length - 1].month : null
  const win = useMemo(() => (lastMonth ? monthWindow(lastMonth, period) : []), [lastMonth, period])

  const valueOf = (m: string, k: Metric): number | null =>
    k === 'profit' ? money.months.get(m)?.net ?? null : k === 'good' ? goodMonths.get(m)?.rate ?? null : rowByMonth.get(m)?.[k] ?? null
  const sampleOf = (m: string, k: Metric): string => {
    const r = rowByMonth.get(m)
    if (k === 'good') return `${goodMonths.get(m)?.decisions ?? 0} graded decisions`
    if (k === 'profit') {
      const e = money.months.get(m)?.entries ?? 0
      return e ? `${e} ${e === 1 ? 'entry' : 'entries'}` : `${r?.hands ?? 0} hands`
    }
    if (k === 'threeBet') return `${r?.threeBetOpps ?? 0} spots facing one raise`
    return `${r?.hands ?? 0} hands`
  }

  /** The month both breakdowns read: the one picked, else the latest with hands. */
  const selected = picked && win.includes(picked) ? picked : lastMonth
  const breakdownMonth = scopeAll ? null : selected
  const byStreetSel = useMemo(() => mistakesByStreet(decisions, breakdownMonth), [decisions, breakdownMonth])
  const byStackSel = useMemo(() => mistakesByStack(decisions, breakdownMonth), [decisions, breakdownMonth])

  const pickMonth = (m: string) => {
    setPicked(m)
    setScopeAll(false)
  }

  /** First and last month in the window that have a figure — the change on each card. */
  const change = (k: Metric): { delta: number; from: string } | null => {
    const have = win.filter(m => valueOf(m, k) != null)
    if (have.length < 2) return null
    return { delta: valueOf(have[have.length - 1], k)! - valueOf(have[0], k)!, from: have[0] }
  }
  const cur = METRICS.find(m => m.key === metric)!
  const chartPoints: MonthPoint[] = win.map(m => ({ month: m, label: monthShort(m), value: valueOf(m, metric) }))
  const curChange = metric === 'profit' ? null : change(metric)
  const winProfit = profit.filter(p => win.includes(p.t.slice(0, 7)))
  const winNet = win.reduce((n, m) => n + (money.months.get(m)?.net ?? 0), 0)
  /** Money is never split by table size (see above), so a picked size has to be told. */
  const wholeGame = format !== 'all' && pools.length > 1 ? `Money is all your ${info.label.toLowerCase()}, whatever the table size.` : null
  const subtitle = [
    format === 'all' ? `All ${info.label.toLowerCase()}` : FORMATS[format].label,
    win.length ? `Monthly figures, ${monthLong(win[0])} – ${monthLong(win[win.length - 1])}` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="db tr tr5">
      <header className="tr5-head">
        <div>
          <h1>Trends</h1>
          <p className="tr5-sub">{subtitle}</p>
        </div>
        <span className="tr5-seg" role="group" aria-label="Months shown">
          {([6, 12] as const).map(n => (
            <button key={n} type="button" aria-pressed={period === n} onClick={() => setPeriod(n)}>
              {n} months
            </button>
          ))}
        </span>
      </header>

      {pools.length > 1 && (
        <div className="fmt-tabs tr5-pools">
          <button className={`btn${format === 'all' ? ' on' : ''}`} onClick={() => setWanted('all')}>
            All {info.label.toLowerCase()}
            <span className="muted"> · {data.hands.length}</span>
          </button>
          {pools.map(f => (
            <button key={f} className={`btn${format === f ? ' on' : ''}`} onClick={() => setWanted(f)}>
              {FORMATS[f].label}
              <span className="muted"> · {handsInFormat(data.hands, f).length}</span>
            </button>
          ))}
        </div>
      )}

      {months.length === 0 ? (
        <section className="panel">
          <p className="muted">No hands in this game yet, so there are no months to compare.</p>
        </section>
      ) : (
        <>
          <div className="tr5-cards">
            {METRICS.map(m => {
              const v = selected ? valueOf(selected, m.key) : null
              const c = change(m.key)
              return (
                <button
                  key={m.key}
                  type="button"
                  className={`tr5-card${metric === m.key ? ' on' : ''}`}
                  aria-pressed={metric === m.key}
                  onClick={() => setMetric(m.key)}
                  title={`${m.help}\n${selected ? `${monthLong(selected)}: ${sampleOf(selected, m.key)}` : ''}`}
                >
                  <span className="tr5-card-k">{m.label}</span>
                  <span className="tr5-card-v">
                    {show(m.key, v)}
                    <small>{m.key === 'profit' ? '' : c ? pp(c.delta) : win.length > 1 ? 'one month so far' : ''}</small>
                  </span>
                  <Sparkline values={win.map(mm => valueOf(mm, m.key))} />
                </button>
              )
            })}
          </div>

          <div className="tr5-cols">
            <section className="panel tr5-panel tr5-chartpanel">
              <div className="tr5-ph">
                <h2>{cur.label}</h2>
                {metric === 'profit' && winProfit.length > 0 && <span className="tr5-tag">{fmtMoney(winNet)} over these months</span>}
                {curChange && (
                  <span className="tr5-tag">
                    {pp(curChange.delta)} since {monthShort(curChange.from)}
                  </span>
                )}
              </div>
              {metric === 'profit' ? (
                <MonthBars points={chartPoints} selected={selected} onSelect={pickMonth} fmt={short} tick={moneyTick} />
              ) : (
                <MonthChart
                  points={chartPoints}
                  selected={selected}
                  onSelect={pickMonth}
                  fmt={v => `${Number.isInteger(v) ? v : v.toFixed(1)}%`}
                />
              )}
              <p className="tr5-note">
                Select a month to compare its money and its mistakes.
                {analysing && <span className="muted"> {analysing} — graded figures fill in as it goes.</span>}
              </p>
            </section>

            <section className="panel tr5-panel">
              <MistakePanel
                title="Mistakes by street"
                slices={byStreetSel}
                month={selected}
                all={scopeAll}
                onAll={setScopeAll}
              />
            </section>

            <section className="panel tr5-panel">
              <div className="tr5-ph">
                <h2>Running profit</h2>
                {winProfit.length > 0 && <span className="tr5-tag">{fmtMoney(winProfit[winProfit.length - 1].cum)} in total</span>}
              </div>
              {winProfit.length ? (
                <ProfitChart points={winProfit} height={250} months />
              ) : (
                <p className="muted">No results in these months yet.</p>
              )}
              <p className="tr5-note">
                {game === 'cash' ? 'One step per session' : 'One step per tournament'}, counted from your very first one.
                {wholeGame && ` ${wholeGame}`}
                {noResult > 0 && ` ${noResult} ${noResult === 1 ? 'tournament has' : 'tournaments have'} no result in the files you sent, so ${noResult === 1 ? 'it is' : 'they are'} not in here.`}
              </p>
            </section>

            <section className="panel tr5-panel">
              <MoneyPanel months={money.months} month={selected} all={scopeAll} onAll={setScopeAll} cashOnly={game === 'cash'} />
            </section>

            <section className="panel tr5-panel">
              <div className="tr5-ph">
                <h2>Month by month</h2>
              </div>
              <div className="tr5-table" role="table" aria-label="Month by month">
                <div className="tr5-row tr5-th" role="row">
                  <span role="columnheader">Month</span>
                  {METRICS.map(m => (
                    <span key={m.key} role="columnheader">
                      {m.label}
                    </span>
                  ))}
                </div>
                {[...win]
                  .reverse()
                  .filter(m => rowByMonth.has(m))
                  .map(m => (
                    <button
                      key={m}
                      type="button"
                      role="row"
                      className={`tr5-row${m === selected ? ' on' : ''}`}
                      aria-pressed={m === selected}
                      onClick={() => pickMonth(m)}
                    >
                      <b role="cell">
                        {monthLong(m)}
                        {rowByMonth.get(m)?.soFar && <small> so far</small>}
                      </b>
                      {METRICS.map(k => (
                        <span key={k.key} role="cell" title={sampleOf(m, k.key)}>
                          {show(k.key, valueOf(m, k.key))}
                        </span>
                      ))}
                    </button>
                  ))}
              </div>
              <p className="tr5-note">
                Every month is shown however few hands are behind it — hover a figure for its sample.
                Months with no hands are left out.
              </p>
            </section>

            <section className="panel tr5-panel">
              <MistakePanel
                title="Mistakes by stack"
                slices={byStackSel}
                month={selected}
                all={scopeAll}
                onAll={setScopeAll}
              />
            </section>

            {/* Draws nothing for anyone who has never won one. */}
            <TokenLuckPanels runs={spaces} onOpenHand={onOpenHand} hrefForHand={hrefForHand} />
          </div>
        </>
      )}

      {/* ——— everything the old page measured, kept below the overview ——— */}
      {months.length > 0 && (
        <section className="panel">
          <h3>Every measure, month by month</h3>
          <p className="db-lede">
            Each column read over that month alone — grading, preflop shape, money and luck.
          </p>
          <MonthTable
            rows={months}
            bench={bench}
            luckPending={!luck}
            money={money.months}
            moneyUndated={money.undated}
            moneyScope={format === 'all' || pools.length <= 1 ? null : info.label.toLowerCase()}
            cashOnly={game === 'cash'}
          />
        </section>
      )}

      <section className="panel">
        <h3>Hand by hand</h3>
        {tooFew ? (
          <p className="muted">
            {trend.hands} hands here — under {MIN_POINTS} a trend line is a picture of variance
            with a shape you would read as intent, so there is nothing drawn yet. Keep playing
            this one.
          </p>
        ) : (
          <>
            <p className="db-lede">
              Each point looks back over the <b>{trend.window}</b> hands before it, so this is
              what you were doing at the time rather than your average since you started.
              {format === 'all'
                ? ' Pick a table size to see where a winning regular sits — it is different at each.'
                : ' The shaded strip is where a winning regular sits.'}
            </p>
            <div className="tr-grid">
              {TRACKED.map(key => {
                const b = bench.find(x => x.key === key)
                return (
                  <div className="tr-cell" key={key}>
                    <div className="tr-head">
                      <b>{STAT[key].label}</b>
                      <span className="muted small">{STAT[key].meaning}</span>
                    </div>
                    <TrendChart
                      series={[
                        {
                          key,
                          label: STAT[key].label,
                          colour: 'var(--gold)',
                          points: trend.points.map(p => ({ x: p.i, y: p[key] as number | null })),
                        },
                      ]}
                      band={b ? { lo: b.lo, hi: b.hi } : undefined}
                      xLabel={i => fmtDate(dateAt(i))}
                    />
                  </div>
                )
              })}
            </div>
          </>
        )}

        <h3 className="tr5-sub-h">Mistakes, decision by decision</h3>
        {quality.points.length === 0 ? (
          <p className="muted">
            {analysing
              ? `${analysing} — this fills in as the hands are graded.`
              : decisions.length
                ? `Only ${decisions.length} graded decisions here so far, which is too few to draw a trend through.`
                : `None of these hands has been analysed yet, so there is nothing to grade — not that there was nothing wrong with them.`}
          </p>
        ) : (
          <>
            <p className="db-lede">
              The share of your decisions graded an outright mistake, over the{' '}
              <b>{quality.window}</b> decisions before each point.
              {analysedHands < poolHands.length && (
                <span className="muted">
                  {' '}Read over the {analysedHands.toLocaleString()} of{' '}
                  {poolHands.length.toLocaleString()} hands that have been analysed.
                </span>
              )}
            </p>
            <TrendChart
              height={190}
              series={[
                {
                  key: 'mistake',
                  label: 'Mistakes',
                  colour: 'var(--grade-bad)',
                  points: quality.points.map(p => ({ x: p.i, y: p.mistake })),
                },
              ]}
              xLabel={i => fmtDate(quality.points.find(p => p.i >= i)?.t ?? '')}
            />
            <p className="muted small">
              Down is better. Across these {quality.decisions.toLocaleString()} decisions you are
              at <b>{quality.points[quality.points.length - 1].good.toFixed(0)}%</b> played
              correctly right now.
            </p>
          </>
        )}
      </section>

      <section className="panel">
        <h3>Your range, as you actually played it</h3>
        <HandGrid cells={grid} />
      </section>

      <section className="panel">
        <h3>Running good, or playing good?</h3>
        {!luck ? (
          <p className="muted small">Working out the all-ins…</p>
        ) : luckPoints.length < 2 ? (
          <p className="muted small">
            Not enough all-in showdowns here yet to draw the two lines apart.
          </p>
        ) : (
          <>
            <p className="db-lede">
              What your equity said you should have won, against what you actually won, all-in by
              all-in. The gap is{' '}
              <b className={luck.diffBB >= 0 ? 'pos' : 'neg'}>
                {luck.diffBB >= 0 ? '+' : '−'}
                {Math.abs(luck.diffBB).toFixed(1)}bb
              </b>{' '}
              over {luckPoints.length} of them.
              <span className="muted">
                {' '}Only the pots that got all-in and were shown down are in here — it says
                nothing about the hands you folded, so it is not a general account of how you have
                run.
              </span>
            </p>
            <TrendChart
              height={200}
              unit="bb"
              series={[
                {
                  key: 'actual',
                  label: 'What you won',
                  colour: 'var(--gold)',
                  points: luckPoints.map(p => ({ x: p.i, y: p.actual })),
                },
                {
                  key: 'expected',
                  label: 'What your equity was worth',
                  colour: 'var(--ink-3)',
                  dashed: true,
                  points: luckPoints.map(p => ({ x: p.i, y: p.expected })),
                },
              ]}
            />
          </>
        )}
      </section>
    </div>
  )
}

/** What the chosen month cost and paid, or every month together. */
function MoneyPanel({
  months,
  month,
  all,
  onAll,
  cashOnly,
}: {
  months: Map<string, MonthMoney>
  month: string | null
  all: boolean
  onAll: (all: boolean) => void
  cashOnly: boolean
}) {
  const picked = all ? [...months.values()] : month && months.has(month) ? [months.get(month)!] : []
  const sum = (k: 'spent' | 'won' | 'bounties' | 'net' | 'entries') => picked.reduce((n, m) => n + m[k], 0)
  const spent = sum('spent')
  const net = sum('net')
  const rows: [string, string][] = cashOnly
    ? []
    : [
        ['Entries', sum('entries').toLocaleString('en')],
        ['Buy-ins', cash(spent)],
        ['Won', cash(sum('won'))],
        ...(sum('bounties') > 0 ? ([['of which bounties', cash(sum('bounties'))]] as [string, string][]) : []),
        ['Return on investment', spent > 0 ? `${((sum('won') - spent) / spent) * 100 < 0 ? '−' : '+'}${Math.abs(((sum('won') - spent) / spent) * 100).toFixed(1)}%` : '—'],
      ]
  return (
    <>
      <div className="tr5-ph">
        <h2>Money</h2>
        <span className="tr5-seg sm" role="group" aria-label="Which months">
          {month && (
            <button type="button" aria-pressed={!all} onClick={() => onAll(false)}>
              {monthLong(month)}
            </button>
          )}
          <button type="button" aria-pressed={all} onClick={() => onAll(true)}>
            All months
          </button>
        </span>
      </div>
      {picked.length === 0 ? (
        <p className="muted">No results for this month.</p>
      ) : (
        <>
          <p className={`tr5-net ${net < 0 ? 'neg' : 'pos'}`}>{fmtMoney(net)}</p>
          <dl className="tr5-dl">
            {rows.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </>
  )
}

/**
 * One of the two breakdowns: a bar per street or stack bucket, for the selected
 * month or all months. A slice under the floor says "too few" with its count —
 * never a percentage off three decisions, and never dropped as if empty.
 */
function MistakePanel({
  title,
  slices,
  month,
  all,
  onAll,
}: {
  title: string
  slices: MistakeSlice[]
  month: string | null
  all: boolean
  onAll: (all: boolean) => void
}) {
  const max = Math.max(20, ...slices.map(s => s.rate ?? 0))
  const worst = worstSlice(slices)
  return (
    <>
      <div className="tr5-ph">
        <h2>{title}</h2>
        <span className="tr5-seg sm" role="group" aria-label="Which months">
          {month && (
            <button type="button" aria-pressed={!all} onClick={() => onAll(false)}>
              {monthLong(month)}
            </button>
          )}
          <button type="button" aria-pressed={all} onClick={() => onAll(true)}>
            All months
          </button>
        </span>
      </div>
      <div className="tr5-bars">
        {slices.map(s => (
          <div className="tr5-bar" key={s.key} title={`${s.mistakes} mistakes in ${s.decisions} graded decisions`}>
            <span className="k">{s.label}</span>
            <span className="v">
              {s.rate == null ? (
                <span className="few">{s.decisions ? `too few (${s.decisions})` : 'none'}</span>
              ) : (
                `${Math.round(s.rate)}%`
              )}
            </span>
            <span className="track">
              {s.rate != null && <i style={{ width: `${Math.min(100, (s.rate / max) * 100)}%` }} />}
            </span>
          </div>
        ))}
      </div>
      <p className="tr5-insight">
        {worst
          ? <>Highest rate · {worst.label} <b>{Math.round(worst.rate!)}%</b></>
          : `Each slice needs ${MIN_SLICE_DECISIONS} graded decisions before it gets a rate.`}
        <span className="muted"> Mistakes ÷ graded decisions.</span>
      </p>
    </>
  )
}

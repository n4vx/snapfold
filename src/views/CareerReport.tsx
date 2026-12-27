// Everything he has played, at career grain — the report the picker shows for
// "all". Its narrower siblings are NightReport and TournamentReport.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { HistoryData } from '../lib/types'
import { handStats, aggregate, findLeaks } from '../lib/stats'
import {
  BENCH,
  FORMATS,
  GAMES,
  excludedNote,
  handsInFormat,
  poolsIn,
  tallyFormats,
  type Game,
  type GradedFormat,
} from '../lib/gameFormat'
import { pushFoldStats } from '../lib/pushfoldStats'
import PushFoldPanel from '../components/PushFoldPanel'
import { analysisNote, useAnalysisCache, useAnalysisStatus, useCoachNotes } from '../lib/api'
import { handCardById } from '../lib/handCard'
import type { Position } from '../lib/gto'
import { computeLuck, type LuckSummary } from '../lib/luck'
import ProfitChart, { type ChartPoint } from '../components/ProfitChart'
import StatBand from '../components/StatBand'
import { fmtMoney, fmtDate, fmtPct } from '../lib/format'
import { navClick } from '../lib/nav'
import { entryIdOf, summaryEntries } from '../lib/tournamentEntry'
import { scoreFocus } from '../lib/sessionStats'
import { STAT } from '../lib/statNames'
import '../styles/extras.css'
import '../styles/dashboard.css'
import '../styles/reports.css'
import { Arrow, Cards, Chevron, Dots, Panel, ReportHead } from './report/parts'

interface Props {
  /**
   * Every hand and every tournament, always.
   *
   * This report used to take a narrowed copy as well, and spent half its text
   * explaining which half of the page the picker applied to. Narrowing a career
   * is a contradiction: picking a tournament now opens that tournament's report
   * instead, which is what picking a tournament always meant.
   */
  data: HistoryData
  /**
   * Which game this is a career in — the page reads differently for each.
   *
   * Null for the instant before the app has counted his hands and picked one.
   * Treated as tournaments for layout purposes only; the switch fills it in on
   * the next render, so nothing user-visible depends on the guess.
   */
  game: Game | null
  onOpenHand: (id: string, step?: number) => void
  /** So a row can be a link Chrome will open in a new tab. */
  hrefForHand: (id: string, step?: number) => string
  /** Open one tournament's report, from its row in the results. */
  onPickScope?: (scope: string) => void
  hrefForScope?: (scope: string) => string
  /** "View trends" beside the profit chart. */
  onOpenTrends?: () => void
  /** Buttons for the heading. */
  actions?: ReactNode
}

/** One decimal, the way every other figure beside a stat is shown. */
const n1 = (v: number | null) => (v == null || !Number.isFinite(v) ? '—' : (Math.round(v * 10) / 10).toFixed(1))

/** Below this the percentages are noise, so nothing is graded against them. */
const GRADE_FLOOR = 300

export default function CareerReport({ data, game, onOpenHand, hrefForHand, onPickScope, hrefForScope, onOpenTrends, actions }: Props) {
  const info = GAMES[game ?? 'mtt']
  /**
   * Every BUY-IN he has made, newest last — not every tournament file.
   *
   * He busts a re-entry event and plays it again, and both goes are written into
   * one summary file. Counting files made 32 entries read as 26: a career ITM
   * over the wrong denominator, and a results table missing six lines he paid
   * for. See lib/tournamentEntry.ts.
   */
  const runs = useMemo(
    () => data.tournaments.flatMap(t => summaryEntries(t).map(e => ({ t, e }))),
    [data]
  )
  /**
   * The chart pools this game's hands actually fall into, in button order.
   *
   * Read off the hands rather than declared per game, because a game does not
   * own a table size. His tournaments are mostly 6-max, some full ring, and one
   * was a 4-max — that last one gets a button here the moment it exists and no
   * sooner. Declaring the list per game meant guessing, and the guess was wrong.
   *
   * Often one pool, and then there are no buttons at all: a single tab to choose
   * the only thing available is a control with nothing to control.
   */
  const pools = useMemo(() => poolsIn(data.hands), [data.hands])
  // Every alias, not just the current one — see src/lib/hero.ts.
  const hero = data.heroNames
  /**
   * VPIP, PFR, 3-bet, WTSD and every leak flag are read over one format at a time.
   *
   * Each is measured against that format's reg benchmarks, so pooling them would
   * average different games into one player and then grade the result: a full-ring
   * reg opening 20% and a 6-max reg opening 24% are both correct, and their mean is
   * neither. The money chart below is deliberately NOT filtered — winnings are
   * winnings whatever the format.
   */
  const tally = useMemo(() => tallyFormats(data.hands), [data.hands])
  /**
   * Which pool the graded panels are reading, when the game holds more than one.
   *
   * Held as a preference rather than as the answer, and resolved below against
   * the game actually on screen. State that can name a pool the current game
   * does not contain is state that will eventually do so — switching to
   * Expressos with `mtt8` still sitting here would grade three-handed hypers
   * against full-ring bands and say nothing about it.
   */
  const [wanted, setWanted] = useState<GradedFormat | null>(null)
  /**
   * Opens on the pool he plays most, and can only ever name one this game has.
   *
   * Derived rather than stored, so there is no moment where the buttons and the
   * numbers under them disagree.
   */
  const format: GradedFormat = useMemo(() => {
    if (wanted && pools.includes(wanted)) return wanted
    return pools.reduce((best, f) => (tally[f] > tally[best] ? f : best), pools[0])
  }, [wanted, pools, tally])
  const formatHands = useMemo(() => handsInFormat(data.hands, format), [data.hands, format])
  const excluded = useMemo(() => excludedNote(data.hands), [data.hands])
  const stats = useMemo(() => handStats(formatHands, hero), [formatHands, hero])
  const agg = useMemo(() => aggregate(stats), [stats])
  const leaks = useMemo(() => findLeaks(agg, format), [agg, format])

  /**
   * The other two thirds of "what to work on".
   *
   * `findLeaks` reads his stats and flags what is outside the bands. That is
   * useful and it is also the only thing this panel has ever said — the coach
   * could tell him what to work on in a conversation and had nowhere to put it,
   * so the page titled "What to work on" and the coach that decides what he
   * should work on were unconnected.
   *
   * Now: his focus points first (the coach proposes, he confirms, and every
   * night is graded against them), then the coach's unscoreable advice, then the
   * automatic flags. Newest and most deliberate at the top.
   */
  const { notes, error: notesError } = useCoachNotes()
  const workOn = notes?.workOn ?? []
  /**
   * Focus points are set from his 6-max tournament play and every target behind
   * them comes from tournament ranges, so they are scored here only on the game
   * they were set on. On the others the rules are still shown — he is still
   * meant to follow them — with the numbers left off rather than computed
   * against a game they were never written for. The night report refuses the
   * same way, for the same reason, after this page's ancestor graded a cash
   * night against them and printed a verdict.
   */
  const scoresFocus = game === 'mtt'
  const FOCUS_WINDOW = 300
  const focusHands = useMemo(() => data.hands.slice(-FOCUS_WINDOW), [data.hands])
  const focusRows = useMemo(
    () => (notes?.focus && scoresFocus ? scoreFocus(notes.focus, focusHands, hero) : []),
    [notes, scoresFocus, focusHands, hero]
  )
  const focusItems = notes?.focus?.items ?? []
  const nothingToWorkOn = !focusItems.length && !workOn.length && !leaks.length
  const bench = BENCH[format]
  /** The money chart spans everything he played, so it needs its own stats. */
  const allStats = useMemo(() => handStats(data.hands, hero), [data.hands, hero])

  /**
   * The money line, over this game only.
   *
   * It used to be drawn across everything he had ever played and was the last
   * thing on the page still doing it — a bankroll figure spanning three games
   * sitting above a stat table covering one. Winnings are winnings, but "how am
   * I running" is a question about a game, and answering it with a curve that
   * mixes a €2 expresso into a tournament run is answering a different one.
   */
  const { points, tourneyNet, cashNet, itm, cashSessions } = useMemo(() => {
    const events: { t: string; net: number; label: string }[] = []
    for (const t of data.tournaments) {
      if (t.started) events.push({ t: t.started, net: t.net, label: t.name })
    }
    // cash: one event per session file
    const cashByFile = new Map<string, { t: string; net: number; label: string; hands: number; table: string }>()
    const statById = new Map(allStats.map(s => [s.id, s]))
    for (const h of data.hands) {
      if (h.gameType !== 'cashgame') continue
      const s = statById.get(h.id)
      if (!s) continue
      const cur =
        cashByFile.get(h.file) ??
        { t: h.timestamp, net: 0, label: `Cash · ${h.tableName}`, hands: 0, table: h.tableName ?? '—' }
      cur.net += s.netChips // € for cash hands
      cur.hands++
      cashByFile.set(h.file, cur)
    }
    events.push(...cashByFile.values())
    events.sort((a, b) => a.t.localeCompare(b.t))
    let cum = 0
    const points: ChartPoint[] = events.map(e => {
      cum += e.net
      return { t: e.t, cum: Math.round(cum * 100) / 100, label: e.label }
    })
    const tourneyNet = data.tournaments.reduce((s, t) => s + t.net, 0)
    const cashNet = [...cashByFile.values()].reduce((s, c) => s + c.net, 0)
    // Per entry: two goes at one tournament are two shots at the money.
    const cashed = runs.filter(({ e }) => e.winnings + e.bounty > 0).length
    const itm = runs.length ? (cashed / runs.length) * 100 : 0
    const cashSessions = [...cashByFile.values()].sort((a, b) => b.t.localeCompare(a.t))
    return { points, tourneyNet, cashNet, itm, cashSessions }
  }, [data, runs, allStats])

  // Full ladder, earliest first. Rows with no hands are dropped below, so the
  // 6-max pool still shows six rows and the 8-max pool shows eight.
  const positions: Position[] = ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB']
  const posRows = positions
    .map(p => ({ pos: p, agg: aggregate(stats.filter(s => s.position === p)) }))
    .filter(r => r.agg.hands > 0)

  // Every format: this is how he finds a hand again, not a statistic, and
  // hiding his biggest cash pot from "biggest pots" would just be wrong.
  const bigPots = useMemo(
    () =>
      [...allStats]
        .sort((a, b) => Math.abs(b.netBB) - Math.abs(a.netBB))
        .slice(0, 8)
        .map(s => ({ stat: s, hand: data.hands.find(h => h.id === s.id)! })),
    [allStats, data]
  )

  /**
   * The shove/fold record, read off analyses that already exist.
   *
   * Nothing is solved here. `nashSpot.ts` sends qualifying decisions to the
   * exact equilibrium during the precompute, so this is a filter and a few sums
   * over stored verdicts — which is why a page that would otherwise take seconds
   * of arithmetic costs nothing. Cached decisions are read directly rather than
   * through `fromCached`: everything wanted is a plain field on them, and the
   * rehydration exists for the replayer's benefit, not this one's.
   */
  const cache = useAnalysisCache()
  const status = useAnalysisStatus()
  const pushFold = useMemo(
    () =>
      pushFoldStats(
        data.hands.length,
        data.hands
          .filter(h => cache[h.id])
          .map(h => ({ handId: h.id, decisions: cache[h.id].decisions }))
      ),
    [data.hands, cache]
  )
  const cardFor = useMemo(
    () => (id: string) => handCardById(data.hands, hero, id),
    [data.hands, hero]
  )

  const [luck, setLuck] = useState<LuckSummary | null>(null)
  useEffect(() => {
    let cancelled = false
    setLuck(null)
    computeLuck(data.hands, hero).then(r => { if (!cancelled) setLuck(r) })
    return () => { cancelled = true }
  }, [data, hero])

  const total = tourneyNet + cashNet
  const graded = agg.hands >= GRADE_FLOOR
  const values: Record<string, { v: number; d: string }> = {
    vpip: { v: agg.vpip, d: fmtPct(agg.vpip) },
    pfr: { v: agg.pfr, d: fmtPct(agg.pfr) },
    threeBet: { v: agg.threeBet, d: fmtPct(agg.threeBet) },
    wtsd: { v: agg.wtsd, d: fmtPct(agg.wtsd) },
    wsd: { v: agg.wsd, d: fmtPct(agg.wsd) },
    af: { v: agg.af, d: agg.af.toFixed(2) },
  }

  /**
   * The history file each run's hands are in, so a results row can open that
   * run's report. A summary with no hands uploaded beside it has no report to
   * open, and its row stays plain text rather than linking to an empty page.
   */
  const handFiles = useMemo(() => new Set(data.hands.map(h => h.file)), [data.hands])
  const scopeOfRun = (file: string, life: number): string | null => {
    const handFile = file.replace(/_summary\.txt$/, '.txt')
    return handFiles.has(handFile) ? entryIdOf(handFile, life) : null
  }
  const buyIns = runs.reduce((n, { e }) => n + e.buyInTotal, 0)
  const runsNet = runs.reduce((n, { e }) => n + e.net, 0)
  const roi = buyIns > 0 ? (runsNet / buyIns) * 100 : null
  const years = (() => {
    const ys = data.hands.map(h => h.timestamp.slice(0, 4)).filter(Boolean).sort()
    if (!ys.length) return null
    return ys[0] === ys[ys.length - 1] ? ys[0] : `${ys[0]}–${ys[ys.length - 1]}`
  })()
  const kind = game === 'cash' ? 'sessions' : info.one === 'expresso' ? 'expressos' : 'tournaments'
  const lastPlayed = data.hands.length ? data.hands[data.hands.length - 1].timestamp : null

  return (
    <div className="rp5 db">
      <ReportHead
        title={game === 'cash' ? 'Cash history' : `${info.label.replace(/s$/, '')} history`}
        meta={
          <Dots
            items={[
              years,
              game === 'cash'
                ? `${cashSessions.length} ${cashSessions.length === 1 ? 'session' : 'sessions'}`
                : `${runs.length} ${runs.length === 1 ? (info.one === 'expresso' ? 'expresso' : 'tournament') : kind}`,
              `${data.hands.length.toLocaleString('en-US')} hands`,
              game !== 'cash' && runs.length ? `ITM ${fmtPct(itm, 0)}` : null,
            ]}
          />
        }
        stats={
          game === 'cash'
            ? [{ label: 'Net profit', value: fmtMoney(total), className: total >= 0 ? 'pos' : 'neg' }]
            : [
                { label: 'Buy-ins', value: `${buyIns.toFixed(2)}€` },
                {
                  label: 'Return on investment',
                  value: roi == null ? '—' : fmtPct(roi, 1),
                  className: roi == null ? '' : roi >= 0 ? 'pos' : 'neg',
                  title: `Net over buy-ins, across ${runs.length} entries`,
                },
                { label: 'Net profit', value: fmtMoney(total), className: total >= 0 ? 'pos' : 'neg' },
              ]
        }
        actions={actions}
      />

      <div className="rp5-cols">
        {/* ——— the money line ——— */}
        <Panel
          title="Cumulative profit"
          className="rp5-top"
          aside={
            onOpenTrends ? (
              <button type="button" className="rp5-textlink" onClick={onOpenTrends}>
                View trends <Arrow />
              </button>
            ) : undefined
          }
        >
          <ProfitChart points={points} height={230} />
          <p className="small muted rp5-note">{info.note}</p>
        </Panel>

        {/* ——— what to work on ———
            Before the numbers that produced it: the conclusion is the part he
            came for. His focus points first, then his coach's words, then what
            the stats flag on their own. */}
        <Panel title="What to work on" className="rp5-top rp5-scroll">
          {focusItems.map((it, i) => {
            const scored = focusRows.find(f => f.metric === it.metric && f.rule === it.rule)
            return (
              <div key={`f${i}`} className={`rp5-focus ${scored?.moved ?? ''}`}>
                <span className="rp5-focusdot" aria-hidden />
                <div>
                  <b>{it.rule}</b>
                  <small>
                    {scored ? (
                      <>
                        {scored.label}: {n1(scored.baseline)}
                        {scored.unit} when set → <b>{n1(scored.now)}</b>
                        {scored.unit} over your last {focusHands.length} hands
                        {scored.target != null && ` · target ${scored.target}${scored.unit}`}
                        {scored.moved && <span className={`wo-moved ${scored.moved}`}> · {scored.moved}</span>}
                      </>
                    ) : scoresFocus ? (
                      'Your focus point'
                    ) : (
                      `Your focus point — set on 6-max tournament play, so not scored against ${info.label.toLowerCase()}`
                    )}
                    {notes?.focus?.setAt ? ` · set ${fmtDate(notes.focus.setAt)}` : ''}
                  </small>
                </div>
              </div>
            )
          })}
          {workOn.map(w => (
            <div key={w.id} className="rp5-focus coach">
              <span className="rp5-focusdot" aria-hidden />
              <div>
                <b>{w.text}</b>
                <small>
                  {w.why ? `${w.why} — ` : ''}your coach, {fmtDate(w.at)}
                </small>
              </div>
            </div>
          ))}
          {leaks.map((l, i) => (
            <div key={`l${i}`} className={`rp5-focus ${l.severity}`}>
              <span className="rp5-focusdot" aria-hidden />
              <div>
                <b>{l.title}</b>
                <small>{l.detail}</small>
              </div>
            </div>
          ))}
          {nothingToWorkOn && <p className="muted">Nothing is flagged.</p>}
          {/* An unreachable notebook is not an empty one. */}
          {notesError && (
            <p className="small muted">
              Your focus points and your coach's list could not be loaded ({notesError}) — what is above is only what your stats
              flag on their own. Nothing has been lost.
            </p>
          )}
        </Panel>

        {/* ——— results ——— */}
        {game === 'cash' ? (
          <Panel title="Cash sessions" aside={lastPlayed ? <span className="small muted">{fmtDate(lastPlayed)}</span> : undefined}>
            <div className="table-scroll">
              <table className="data rp5-results">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Table</th>
                    <th className="num">Hands</th>
                    <th className="num">Net</th>
                  </tr>
                </thead>
                <tbody>
                  {cashSessions.map(c => (
                    <tr key={c.label + c.t}>
                      <td className="small muted">{fmtDate(c.t)}</td>
                      <td>{c.table}</td>
                      <td className="num">{c.hands}</td>
                      <td className={`num ${c.net >= 0 ? 'pos' : 'neg'}`}>{fmtMoney(c.net)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        ) : (
          <Panel title={`${info.label.replace(/s$/, '')} results`} aside={lastPlayed ? <span className="small muted">{fmtDate(lastPlayed)}</span> : undefined}>
            <div className="table-scroll">
              <table className="data rp5-results">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th className="num">Start</th>
                    <th className="num">Buy-in</th>
                    <th className="num">Place</th>
                    <th className="num">Payout</th>
                    <th className="num">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {[...runs].reverse().map(({ t, e }, i) => {
                    const scope = onPickScope ? scopeOfRun(t.file, e.life) : null
                    const name = (
                      <>
                        {t.name}
                        {summaryEntries(t).length > 1 && (
                          <span className="small muted"> · entry {e.life} of {summaryEntries(t).length}</span>
                        )}
                      </>
                    )
                    return (
                      <tr key={i}>
                        <td>
                          {scope ? (
                            <a className="rp5-evlink" href={hrefForScope?.(scope)} onClick={navClick(() => onPickScope!(scope))} title="Open this tournament's report">
                              {name} <Chevron />
                            </a>
                          ) : (
                            name
                          )}
                        </td>
                        <td className="num small muted">{fmtDate(t.started)}</td>
                        <td className="num">{e.buyInTotal.toFixed(2)}€</td>
                        <td className="num">
                          {e.finishPlace ?? '—'}
                          {e.registered ? <span className="muted"> / {e.registered}</span> : null}
                        </td>
                        <td className="num">{(e.winnings + e.bounty).toFixed(2)}€</td>
                        <td className={`num ${e.net >= 0 ? 'pos' : 'neg'}`}>{fmtMoney(e.net)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        )}

        {/* ——— how you play ——— */}
        <Panel title="How you play">
          {/* Only where there is genuinely a choice: six-max and full ring have
              different correct answers, so they are never averaged together. */}
          {pools.length > 1 && (
            <div className="rp5-seg fmt-seg" role="group" aria-label="Table size">
              {pools.map(f => (
                <button key={f} className={format === f ? 'on' : ''} aria-pressed={format === f} onClick={() => setWanted(f)} disabled={!tally[f]}>
                  {FORMATS[f].label}
                  <span className="muted"> · {tally[f]}</span>
                </button>
              ))}
            </div>
          )}
          <p className="db-lede">
            <b>{agg.hands}</b> {pools.length > 1 ? FORMATS[format].label.toLowerCase() : info.label.toLowerCase()} hands
            {' · '}
            <b className={agg.netBB >= 0 ? 'pos' : 'neg'}>
              {agg.netBB >= 0 ? '+' : '−'}
              {Math.abs(agg.netBB).toFixed(0)}
            </b>{' '}
            bb at <b>{agg.bb100.toFixed(1)}</b> bb/100.
            {pools.length > 1 && <> {FORMATS[format].note}</>}
            {excluded && <> {excluded}</>}
            {!graded && <span className="muted"> Under {GRADE_FLOOR} hands these move too much to grade, so the marks are shown without a verdict.</span>}
          </p>
          <div className="ledger rp5-ledger">
            {bench.map(b => (
              <StatBand
                key={b.key}
                label={STAT[b.key].label}
                meaning={STAT[b.key].meaning}
                value={values[b.key].v}
                display={values[b.key].d}
                lo={b.lo}
                hi={b.hi}
                axis={b.axis as unknown as [number, number]}
                note={b.note}
                over={b.over}
                under={b.under}
                graded={graded}
              />
            ))}
          </div>
        </Panel>
      </div>

      {/* An exact answer for his exact stacks, wherever there are solved spots. */}
      {pushFold.spots > 0 && (
        <PushFoldPanel
          summary={pushFold}
          cardFor={cardFor}
          onOpenHand={onOpenHand}
          hrefForHand={hrefForHand}
          analysing={analysisNote(status)}
        />
      )}

      <div className="rp5-cols">
        <Panel title="By position">
          <div className="table-scroll">
            <table className="data">
              <thead>
                <tr>
                  <th>Pos</th>
                  <th className="num">Hands</th>
                  <th className="num">VPIP</th>
                  <th className="num">PFR</th>
                  <th className="num">Net bb</th>
                </tr>
              </thead>
              <tbody>
                {posRows.map(r => (
                  <tr key={r.pos}>
                    <td className="mono">{r.pos}</td>
                    <td className="num">{r.agg.hands}</td>
                    <td className="num">{fmtPct(r.agg.vpip, 0)}</td>
                    <td className="num">{fmtPct(r.agg.pfr, 0)}</td>
                    <td className={`num ${r.agg.netBB >= 0 ? 'pos' : 'neg'}`}>
                      {r.agg.netBB >= 0 ? '+' : '−'}
                      {Math.abs(r.agg.netBB).toFixed(0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel title="Biggest pots" aside={<span className="small muted">Click one to replay it</span>}>
          {bigPots.map(({ stat, hand }) => (
            <a key={stat.id} className="rp5-swing" href={hrefForHand(stat.id)} onClick={navClick(() => onOpenHand(stat.id))}>
              <Cards cards={hand.heroCards} />
              <span className="small muted rp5-ellipsis">{hand.tournamentName ?? hand.tableName}</span>
              <strong className={`mono ${stat.netBB >= 0 ? 'pos' : 'neg'}`}>
                {stat.netBB >= 0 ? '+' : '−'}
                {Math.abs(stat.netBB).toFixed(0)} bb
              </strong>
              <Chevron />
            </a>
          ))}
        </Panel>
      </div>

      <Panel title="All-in luck">
        {!luck ? (
          <div className="muted small">Analyzing all-ins…</div>
        ) : luck.items.length === 0 ? (
          <div className="muted small">No all-in showdowns yet.</div>
        ) : (
          <>
            <div className="luck-headline">
              <div className={`fig ${luck.diffBB >= 0 ? 'pos' : 'neg'}`}>
                {luck.diffBB >= 0 ? '+' : '−'}
                {Math.abs(luck.diffBB).toFixed(1)} bb {luck.diffBB >= 0 ? 'above expectation' : 'below expectation'}
              </div>
              <div className="sub muted small">across {luck.items.length} all-ins at showdown</div>
            </div>
            <div className="table-scroll">
              <table className="data">
                <thead>
                  <tr>
                    <th>Cards</th>
                    <th>Street</th>
                    <th className="num">Equity</th>
                    <th className="num">Expected</th>
                    <th className="num">Actual</th>
                    <th className="num">Δ bb</th>
                  </tr>
                </thead>
                <tbody>
                  {luck.items.slice(0, 8).map(item => {
                    const delta = item.actualBB - item.expectedBB
                    return (
                      <tr key={item.handId} className="rv-clickable" onClick={() => onOpenHand(item.handId)}>
                        <td>
                          <Cards cards={item.heroCards} />
                        </td>
                        <td className="small">{item.street}</td>
                        <td className="num">{(item.equity * 100).toFixed(0)}%</td>
                        <td className="num">{item.expectedBB.toFixed(1)}</td>
                        <td className="num">{item.actualBB.toFixed(1)}</td>
                        <td className={`num ${delta >= 0 ? 'pos' : 'neg'}`}>
                          {delta >= 0 ? '+' : '−'}
                          {Math.abs(delta).toFixed(1)}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>
    </div>
  )
}

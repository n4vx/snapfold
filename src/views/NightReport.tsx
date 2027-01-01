// Night report: what one night was worth, and whether it was played the way it
// was meant to be.
//
// Laid out as the design suite's Night screen (Snapfold-suite, Dec 2026). Every
// figure is computed — results from the tournament summaries, play from the same
// stats engine as the dashboard, focus points scored against this night's own
// hands, close calls from the stored grades with his corrections applied. The
// coach's review is a conversation underneath, as before: a measured "limp
// share 22% against 50%" cannot be wrong, and "you stopped limping" can.
import { useMemo, useState, type ReactNode } from 'react'
import type { HistoryData, Hand } from '../lib/types'
import type { Session } from '../lib/session'
import { sessionStats, scoreFocus, type SessionStats, type FocusScore, type TournamentResult } from '../lib/sessionStats'
import { useAnalysisCache, useCoachNotes, useSolvesError, useVerdictsError } from '../lib/api'
import { fmtMoney, fmtDate, money } from '../lib/format'
import { navClick } from '../lib/nav'
import { STAT } from '../lib/statNames'
import { gameOf } from '../lib/gameFormat'
import { entriesIn } from '../lib/tournamentEntry'
import { resolveAmounts } from '../lib/adviceText'
import StatDelta, { THIN_HANDS } from '../components/StatDelta'
import { TokenStrip } from '../components/SpaceTokens'
import { spaceRuns } from '../lib/spaceTokens'
import Coach from './Coach'
import '../styles/coachchat.css'
import '../styles/sessions.css'
import '../styles/reports.css'
import type { Verdict } from '../lib/solution'
import { Cards, Chevron, Dots, Panel, Quality, ReportHead, cap, ordinal } from './report/parts'

interface Props {
  /** Every hand: the "coming in" baseline is the hands before this night. */
  data: HistoryData
  /** The night to report on, chosen by the session picker. */
  session: Session
  onOpenHand: (id: string, step: number) => void
  hrefForHand: (id: string, step: number) => string
  /** Open one of the night's tournaments on its own — an entry id. */
  onPickScope: (scope: string) => void
  hrefForScope: (scope: string) => string
  /** Buttons for the heading — "Ask coach", from Report.tsx. */
  actions?: ReactNode
}

const LIST_TITLE: Record<Verdict, string> = { good: 'Good decisions', debatable: 'Close calls', mistake: 'Mistakes' }
const n1 = (v: number) => (Math.round(v * 10) / 10).toFixed(1)
const n2 = (v: number) => (Math.round(v * 100) / 100).toFixed(2)
const signed = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`
const hhmm = (t: number) => {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const duration = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`
}

interface Bar {
  t: TournamentResult
  start: number
  end: number
  hands: Hand[]
}

export default function NightReport({ data, session: current, onOpenHand, hrefForHand, onPickScope, hrefForScope, actions }: Props) {
  const reports = useAnalysisCache()
  const { notes } = useCoachNotes()

  const stats: SessionStats | null = useMemo(
    () => (current ? sessionStats(current, data.hands, data.tournaments, reports, data.heroNames) : null),
    [current, data, reports]
  )
  /**
   * Focus points are scored on tournament nights only: they are set from 6-max
   * MTT play and every target behind them comes from tournament ranges.
   */
  const scoresFocus = current?.kind === 'tournament'
  const focus: FocusScore[] = useMemo(
    () => (current && notes && scoresFocus ? scoreFocus(notes.focus, current.hands, data.heroNames, current.start) : []),
    [current, notes, data.heroNames, scoresFocus]
  )

  /**
   * Each buy-in's span on the night, from its own hands' timestamps — the first
   * hand he was dealt to the last. Not the tournament's start time: he
   * registers late, and the bar is when he was actually at that table.
   */
  const bars: Bar[] = useMemo(() => {
    if (!stats) return []
    const inNight = new Set(current.hands.map(h => h.id))
    const byFile = new Map<string, Hand[]>()
    for (const h of data.hands) {
      if (!current.files.includes(h.file)) continue
      const list = byFile.get(h.file)
      if (list) list.push(h)
      else byFile.set(h.file, [h])
    }
    const handsOf = new Map<string, Hand[]>()
    for (const [, hs] of byFile)
      for (const e of entriesIn(hs, data.heroNames)) handsOf.set(e.id, e.hands.filter(h => inNight.has(h.id)))
    return stats.tournaments
      .map(t => {
        const hs = stats.session.kind === 'tournament' ? handsOf.get(t.scope) ?? [] : current.hands.filter(h => h.file === t.scope)
        const times = hs.map(h => Date.parse(h.timestamp)).filter(Number.isFinite)
        return times.length ? { t, start: Math.min(...times), end: Math.max(...times), hands: hs } : null
      })
      .filter((b): b is Bar => b != null)
      .sort((a, b) => a.start - b.start)
  }, [stats, current, data])

  /**
   * The night's Space KO tokens. Read over each whole tournament, then cut to
   * the night: a knockout is read from the hand after it, which can fall on the
   * other side of the cut.
   */
  const spaces = useMemo(() => {
    if (!current) return []
    const inNight = new Set(current.hands.map(h => h.id))
    const files = new Set(current.files)
    return spaceRuns(data.hands.filter(h => files.has(h.file)), data.tournaments, data.heroNames)
      .map(r => ({ ...r, tokens: r.tokens.filter(t => inNight.has(t.handId)) }))
      .filter(r => r.tokens.length || r.unread)
  }, [current, data])
  const tokensWon = spaces.reduce((n, r) => n + r.tokens.length + r.unread, 0)

  /** Which of the night's decisions the list shows. The close ones, until he picks another in the ring's legend. */
  const [grade, setGrade] = useState<Verdict>('debatable')
  const verdictsError = useVerdictsError()
  const solvesError = useSolvesError()
  /** Those decisions, from the stored grades — corrections applied. */
  const listed = useMemo(() => {
    const out: { hand: Hand; step: number; street: string; headline: string; label: string }[] = []
    for (const h of current.hands) {
      for (const d of reports[h.id]?.decisions ?? []) {
        if (d.verdict !== grade) continue
        out.push({
          hand: h,
          step: d.step,
          street: d.street,
          headline: resolveAmounts(d.advice?.headline ?? '', chips => (h.bb ? `${(chips / h.bb).toFixed(1)} bb` : String(Math.round(chips)))),
          label: h.tournamentName ?? h.tableName ?? '',
        })
      }
    }
    return out.sort((a, b) => a.hand.timestamp.localeCompare(b.hand.timestamp))
  }, [current, reports, grade])

  const [pickedBar, setPickedBar] = useState(0)

  if (!stats) {
    return (
      <div className="rp5">
        <Panel>
          <p className="rp5-empty">Nothing to report on this night.</p>
        </Panel>
      </div>
    )
  }

  const isTournament = stats.session.kind === 'tournament'
  // A row is one buy-in, so three rows can be two tournaments he re-entered.
  const played = new Set(stats.tournaments.map(t => t.file)).size
  const entries = stats.tournaments.length
  const weekday = new Date(`${current.night}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long' })
  const handById = new Map(current.hands.map(h => [h.id, h]))
  const bar = bars[Math.min(pickedBar, bars.length - 1)] ?? null

  // The time axis: whole hours around the night's first and last hand.
  const t0 = bars.length ? Math.floor(Math.min(...bars.map(b => b.start)) / 3600000) * 3600000 : 0
  const t1 = bars.length ? Math.ceil(Math.max(...bars.map(b => b.end)) / 3600000) * 3600000 : 1
  const span = Math.max(3600000, t1 - t0)
  const hours: number[] = []
  for (let t = t0; t <= t0 + span; t += 3600000) hours.push(t)
  const pos = (t: number) => ((t - t0) / span) * 100

  return (
    <div className="rp5">
      <ReportHead
        title={isTournament ? `${weekday} night` : `${weekday} · cash`}
        meta={
          <Dots
            items={[
              stats.session.label,
              isTournament
                ? `${played} ${gameOf(current.hands[0]) === 'expresso' ? 'game' : 'tournament'}${played === 1 ? '' : 's'}${entries > played ? ` · ${entries} entries` : ''}`
                : `${entries} table${entries === 1 ? '' : 's'}`,
              `${stats.play.hands} hands`,
              stats.money.unknown && stats.money.unknown < entries ? `${stats.money.unknown} without a result, not in these totals` : null,
              <span className={stats.netBB >= 0 ? 'pos' : 'neg'} title="Chips won and lost in the hands, in big blinds — the money is the net result on the right">{signed(stats.netBB)} bb at the tables</span>,
            ]}
          />
        }
        stats={
          isTournament && stats.money.unknown === entries
            ? [{ label: 'Net result', value: 'Unknown', title: 'The hands you uploaded do not say where you finished or what you won.' }]
            : isTournament
            ? [
                { label: 'Buy-ins', value: `${money(stats.money.buyIns)}` },
                { label: 'Payouts', value: `${money(stats.money.returned)}` },
                {
                  label: 'Net result',
                  value: fmtMoney(stats.money.net),
                  className: stats.money.net >= 0 ? 'pos' : 'neg',
                  title:
                    stats.money.roi != null
                      ? `ROI ${n1(stats.money.roi)}% over ${entries} ${entries === 1 ? 'entry' : 'entries'} — far too small a sample to read as a winrate.`
                      : undefined,
                },
              ]
            : [{ label: 'Net result', value: `${signed(stats.netBB)} bb`, className: stats.netBB >= 0 ? 'pos' : 'neg' }]
        }
        actions={actions}
      />

      <div className="rp5-cols">
        <div className="rp5-pile">
          {/* ——— tables in play ——— */}
          {bars.length > 0 && (
            <Panel title={isTournament ? 'Tables in play' : 'Tables'} aside={<span className="rp5-tag">{fmtDate(current.start)}</span>}>
              <div className="tl5">
                <div className="tl5-axis" aria-hidden>
                  {hours.map(t => (
                    <span key={t} style={{ left: `${pos(t)}%` }}>
                      {hhmm(t)}
                    </span>
                  ))}
                </div>
                {bars.map((b, i) => (
                  <button
                    key={b.t.scope}
                    type="button"
                    className={`tl5-row${bar === b ? ' on' : ''}`}
                    onClick={() => setPickedBar(i)}
                    aria-pressed={bar === b}
                    title={`${b.t.label} · ${hhmm(b.start)}–${hhmm(b.end)}`}
                  >
                    <b>{b.t.label}</b>
                    <span className="tl5-track">
                      {hours.slice(1, -1).map(t => (
                        <i key={t} className="tl5-tick" style={{ left: `${pos(t)}%` }} />
                      ))}
                      <span className="tl5-bar" style={{ left: `${pos(b.start)}%`, width: `${Math.max(1.2, pos(b.end) - pos(b.start))}%` }} />
                    </span>
                    <strong className={b.t.unknown ? 'muted' : b.t.net >= 0 ? 'pos' : 'neg'}>{b.t.unknown ? '—' : isTournament ? fmtMoney(b.t.net) : `${b.hands.length} hands`}</strong>
                  </button>
                ))}
                {bar && (
                  <div className="tl5-detail">
                    <div>
                      <b>{bar.t.label}</b>
                      <span className="small muted">
                        <Dots
                          items={[
                            `${hhmm(bar.start)}–${hhmm(bar.end)} (${duration(bar.end - bar.start)})`,
                            isTournament && !bar.t.unknown ? `${money(bar.t.buyIn)} buy-in` : null,
                            isTournament && bar.t.finishPlace
                              ? `Finished ${ordinal(bar.t.finishPlace)}${bar.t.registered ? ` of ${bar.t.registered}` : ''}`
                              : isTournament
                                ? bar.t.unknown ? 'result unknown' : 'no finish recorded'
                                : null,
                            `${bar.t.hands} hands`,
                          ]}
                        />
                      </span>
                    </div>
                    {/* The scope is an ENTRY id, so a second go opens as itself. */}
                    <a
                      className="btn"
                      href={hrefForScope(bar.t.scope)}
                      onClick={navClick(() => onPickScope(bar.t.scope))}
                      title={bar.t.of > 1 ? 'Open this entry on its own' : 'Open this tournament on its own'}
                    >
                      Review <Chevron />
                    </a>
                  </div>
                )}
              </div>
            </Panel>
          )}

          {/* ——— Space KO tokens ——— */}
          {tokensWon > 0 && (
            <Panel title="Tokens" aside={<span className="rp5-tag">{tokensWon} won</span>}>
              <TokenStrip runs={spaces} onOpenHand={id => onOpenHand(id, 0)} hrefForHand={id => hrefForHand(id, 0)} />
            </Panel>
          )}

          {/* ——— focus for next session ——— */}
          <Panel title="Focus for next session">
            {!scoresFocus ? (
              <p className="small muted">
                Focus points are not scored on a cash session — they are set from 6-max tournament play, so grading a cash night
                against them would measure the wrong game.
              </p>
            ) : focus.length === 0 && !(notes?.workOn.length) ? (
              <p className="small muted">No focus points set. Ask the coach to set some — they get scored here automatically.</p>
            ) : (
              <>
                {focus.map(f => (
                  <div key={f.metric} className={`rp5-focus ${f.predatesRule ? 'pre' : f.moved ?? ''}`}>
                    <span className="rp5-focusdot" aria-hidden />
                    <div>
                      <b>{f.rule}</b>
                      <small>
                        {f.label}: {f.baseline == null ? '?' : `${n1(f.baseline)}${f.unit}`} when set → <b>{n1(f.now)}{f.unit}</b> tonight
                        {f.target != null ? ` · target ${f.target}${f.unit}` : ''}
                        {f.predatesRule
                          ? ' · rule set after this night — not scored'
                          : f.moved
                            ? ` · ${f.moved === 'better' ? '✓ improving' : f.moved === 'worse' ? '✗ worse' : 'flat'}`
                            : ''}
                      </small>
                    </div>
                  </div>
                ))}
                {notes?.workOn.map(w => (
                  <div key={w.id} className="rp5-focus coach">
                    <span className="rp5-focusdot" aria-hidden />
                    <div>
                      <b>{w.text}</b>
                      <small>{w.why ? `${w.why} — ` : ''}your coach, {fmtDate(w.at)}</small>
                    </div>
                  </div>
                ))}
                {stats.play.hands < 100 && focus.length > 0 && <p className="small muted rp5-note">{stats.play.hands} hands is a direction, not a verdict.</p>}
              </>
            )}
            {/* The hands to take into the next session: what tonight cost. */}
            {stats.costly.length > 0 && (
              <>
                <h3 className="rp5-subhead">Hands to look at again</h3>
                {stats.costly.map((c, i) => {
                  const h = handById.get(c.handId)
                  return (
                    <a key={i} className="rp5-row" href={hrefForHand(c.handId, c.step)} onClick={navClick(() => onOpenHand(c.handId, c.step))}>
                      <Cards cards={h?.heroCards} />
                      <div>
                        <b>
                          {h ? `#${h.index + 1} · ` : ''}
                          {cap(c.street)}
                        </b>
                        <small>{c.headline}</small>
                      </div>
                      <span className={`mono small ${c.evLoss != null ? 'neg' : 'muted'}`} title={c.evLoss != null ? 'EV given up, from a solve' : 'A chart disagreement — no EV behind it'}>
                        {c.evLoss != null ? `−${n2(c.evLoss)} bb` : 'chart'}
                      </span>
                      <Chevron />
                    </a>
                  )
                })}
              </>
            )}
          </Panel>

          {/* ——— how you played ——— */}
          <Panel title="How you played">
            <div className="table-scroll">
              <table className="data sx-table rp5-stattable">
                <thead>
                  <tr>
                    <th>Stat</th>
                    <th className="num">Tonight</th>
                    <th className="num">Coming in</th>
                    <th className="num">Change</th>
                  </tr>
                </thead>
                <tbody>
                  <StatDelta stat={STAT.vpip} now={stats.play.vpip} was={stats.baseline?.vpip ?? null} hands={stats.play.hands} />
                  <StatDelta stat={STAT.pfr} now={stats.play.pfr} was={stats.baseline?.pfr ?? null} hands={stats.play.hands} />
                  <StatDelta stat={STAT.threeBet} now={stats.play.threeBet} was={stats.baseline?.threeBet ?? null} hands={stats.play.hands} />
                  <StatDelta stat={STAT.wtsd} now={stats.play.wtsd} was={stats.baseline?.wtsd ?? null} hands={stats.play.hands} />
                  <StatDelta stat={STAT.af} now={stats.play.af} was={stats.baseline?.af ?? null} unit="" better="up" hands={stats.play.hands} />
                </tbody>
              </table>
            </div>
            <p className="small muted rp5-note">
              &quot;Coming in&quot; is the {stats.baselineHands} hands before tonight — the change is the number that means something, not the level.
              {stats.play.hands < THIN_HANDS && <> Tonight is {stats.play.hands} hands, too few to read as a change, so the changes are withheld.</>}
            </p>
          </Panel>
        </div>

        <div className="rp5-pile">
          {/* ——— decision quality, the whole night together ——— */}
          <Panel title="Decision quality" aside={<span className="small muted">{stats.play.hands} hands</span>}>
            <Quality counts={stats.verdicts} picked={grade} onPick={setGrade} />
            <div className="rp5-qnotes small muted">
              {stats.verdicts.uncovered > 0 && <span>{stats.verdicts.uncovered} hands not analysed yet, so not counted.</span>}
              {/* Not "nothing was changed": the changes could not be read. */}
              {verdictsError && <span>Couldn't load your grade changes — these are the app's own grades.</span>}
              {solvesError && <span>Couldn't load your solves — solved spots show the app's own grades.</span>}
            </div>
          </Panel>

          {/* ——— the decisions of the grade picked above ——— */}
          <Panel className="rp5-scroll rp5-tall" title={LIST_TITLE[grade]} aside={<span className="rp5-tag">{listed.length}</span>}>
            {listed.length === 0 ? (
              <p className="small muted">No {LIST_TITLE[grade].toLowerCase()} tonight{stats.verdicts.uncovered ? ` in the graded hands — ${stats.verdicts.uncovered} not analysed yet` : ''}.</p>
            ) : (
              listed.map(c => (
                <a key={`${c.hand.id}#${c.step}`} className="rp5-row" href={hrefForHand(c.hand.id, c.step)} onClick={navClick(() => onOpenHand(c.hand.id, c.step))}>
                  <Cards cards={c.hand.heroCards} />
                  <div>
                    <b>
                      #{c.hand.index + 1} · {cap(c.street)}
                    </b>
                    <small>{c.headline}</small>
                  </div>
                  <Chevron />
                </a>
              ))
            )}
            <p className="small muted rp5-note">
              EV given up where the spot was solved:{' '}
              <b>{n2(stats.verdicts.evLost)} bb</b> over {stats.verdicts.evGraded} decisions; every other grade is a chart opinion, not money.
              Each tournament's close calls can be reviewed one at a time from its report.
            </p>
          </Panel>

          {/* ——— session notes ———
              Only where there is real text: a one-shot review written before
              reviews became conversations. Never a placeholder. */}
          {notes?.sessions?.[current.id] && (
            <Panel title="Session notes">
              <div className="rp5-notes">
                {notes.sessions[current.id]
                  .split(/\n{2,}/)
                  .filter(p => p.trim())
                  .map((p, i) => (
                    <p key={i}>{p.replace(/^#+\s*/, '')}</p>
                  ))}
              </div>
            </Panel>
          )}

          {/* ——— the coach on this night ———
              A conversation rather than a one-shot review: same coach as
              everywhere else, on the thread for this night. */}
          <Panel title="The coach on this night">
            <Coach
              key={current.id}
              scope={`session_${current.id.replace(/[^\w.-]/g, '_')}`}
              embedded
              suggestions={['Review this session.', 'Did I actually stick to my focus points?', 'What one thing would have made the most difference tonight?']}
              onOpenHand={id => onOpenHand(id, 0)}
              hrefForHand={(id, step = 0) => hrefForHand(id, step)}
              hands={data.hands}
              heroNames={data.heroNames}
            />
          </Panel>
        </div>
      </div>
    </div>
  )
}

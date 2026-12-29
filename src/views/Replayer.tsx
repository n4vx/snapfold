// Hand analyzer: browse hands, scrub the whole hand from an action strip, and
// read every graded hero decision at once. The report never depends on where
// the playhead is.
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { HistoryData, Hand } from '../lib/types'
import type { HandStat } from '../lib/stats'
import { buildReplay } from '../lib/replay'
import { buildReport, fillReportEquities, computeAllInEquities, type HandReport } from '../lib/report'
import { handStats } from '../lib/stats'
import { villainStats } from '../lib/villains'
import { readsByTournament } from '../lib/opponentStats'
import { CURRENT, useKeepInView } from '../components/keepInView'
import { potOdds, priceDecides } from '../lib/odds'
import { dealtIn } from '../lib/replay'
import { cardToInt } from '../lib/cards'
import { evaluate7, categoryOf, CAT_NAMES } from '../lib/evaluator'
import { fmtAmount, fmtDate, fmtMoney } from '../lib/format'
import { fmtBB, fmtUnits, useUnits, type Units } from '../lib/units'
import { analysisNote, useAnalysisCache, useAnalysisReport, useAnalysisStatus, useHandSolves, useVerdictOverrides } from '../lib/api'
import { applyVerdictOverrides } from '../lib/verdictOverride'
import { applySolveVerdicts } from '../lib/solveVerdict'
import { OPEN_SOLVE, SOLVE_SAVED, takeOpenSolve, type SolveRef } from '../lib/solveEvents'
import PokerTable from '../components/PokerTable'
import UnitsToggle from '../components/UnitsToggle'
import CardGlyph from '../components/CardGlyph'
import EquitySparkline from '../components/EquitySparkline'
import ActionStrip from '../components/ActionStrip'
import DecisionsPanel from '../components/DecisionsPanel'
import SolvedSpots from '../components/SolvedSpots'
import { listSolves } from '../lib/solveLibrary'
import NextCards from '../components/replayer/NextCards'
import { buildActionNodes } from '../components/replayer/actionNodes'
import '../styles/replayer.css'
import { changesSince, gradingOf, GRADING_VERSION, isOlderGrading } from '../lib/gradingVersion'

interface Props {
  /**
   * The game menu and the All history / Night / Tournament switch, handed down
   * by App. Every other page carries them in the shared title line; the
   * replayer has its own header, and without these there was no way to change
   * game or tournament from it at all.
   */
  headerTools?: ReactNode
  /** The poker room on screen, beside the way to the coach. */
  headerRoom?: ReactNode
  data: HistoryData
  initialHandId: string | null
  initialStep?: number
  focusNonce?: number
  onNavState?: (id: string | null, step: number) => void
  /**
   * Opening a hand that may not be in this view's data.
   *
   * The browser on the left only holds the current scope, so selecting inside
   * it cannot reach a hand from another tournament — and the coach panel cites
   * those freely.
   */
  onOpenHand?: (id: string, step?: number) => void
  /**
   * Every hand of every game, for the solved-spots list: a solve can be of a
   * hand outside the game and scope on screen, and its row still has to say
   * which hand it was.
   */
  allHands?: Hand[]
  hrefForHand?: (id: string, step?: number) => string
  /**
   * Take this hand to the coach. App decides which conversation: the hand's own,
   * or the tournament thread already open on it — see coachScopeForHandIn.
   */
  onCoachHand?: (id: string) => void
}

type Filter = 'all' | 'mistakes' | 'big' | 'showdown' | 'starred' | 'solved'

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'mistakes', label: 'Mistakes' },
  { key: 'big', label: 'Big pots' },
  { key: 'showdown', label: 'Showdowns' },
  { key: 'starred', label: 'Starred' },
  { key: 'solved', label: 'Solved spots' },
]

/**
 * How a hand went, as one word.
 *
 * `none` is a hand with no real decision in it — folded round to you, or you
 * were all-in blind. `unknown` is a hand the server has not analysed yet, and
 * it is deliberately distinct from `good`: an unmarked row means "not judged",
 * never "judged clean".
 */
type Grade = 'mistake' | 'debatable' | 'good' | 'none' | 'unknown'

const GRADE_TITLE: Record<Grade, string> = {
  mistake: 'A decision in this hand is graded wrong',
  debatable: 'A close call in this hand',
  good: 'Every decision here matched the charts',
  none: 'No real decision in this hand',
  unknown: 'Not analysed yet',
}

const STAR_KEY = 'felt-stars'

function loadStars(): Set<string> {
  try {
    const raw = localStorage.getItem(STAR_KEY)
    const arr: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

export default function Replayer({
  headerTools,
  headerRoom,
  data,
  initialHandId,
  initialStep = 0,
  focusNonce = 0,
  onNavState,
  onOpenHand,
  allHands,
  hrefForHand,
  onCoachHand,
}: Props) {
  const hero = data.heroNames
  const stats = useMemo(() => handStats(data.hands, hero), [data, hero])
  const statById = useMemo(() => new Map(stats.map(s => [s.id, s])), [stats])
  const vstats = useMemo(() => villainStats(data.hands), [data])
  // Per tournament, and off every hand in it — never the filtered list the browser
  // shows, or a read would change depending on which filter tab happens to be open.
  const reads = useMemo(() => readsByTournament(data.hands), [data])

  // ——— stars ———
  const [stars, setStars] = useState<Set<string>>(loadStars)
  const toggleStar = useCallback((id: string) => {
    setStars(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try {
        localStorage.setItem(STAR_KEY, JSON.stringify([...next]))
      } catch {
        /* private mode — stars are best-effort */
      }
      return next
    })
  }, [])

  // ——— hand browser ———
  const [filter, setFilter] = useState<Filter>('all')

  /**
   * The worst verdict in each hand, so the list can say which are worth opening.
   *
   * Twenty-three rows reading "−0.13bb" tell you nothing about where the night
   * went wrong, which is the only reason to browse hands at all. The verdicts
   * come off the precomputed reports — the same ones the review page colours
   * its grid with, so a red row means the same thing in both places.
   */
  const cache = useAnalysisCache()
  const gradeById = useMemo(() => {
    const m = new Map<string, Grade>()
    for (const h of data.hands) {
      const r = cache[h.id]
      if (!r) m.set(h.id, 'unknown')
      else if (!r.decisions.length) m.set(h.id, 'none')
      else m.set(h.id, r.mistakes > 0 ? 'mistake' : r.debatable > 0 ? 'debatable' : 'good')
    }
    return m
  }, [data.hands, cache])

  const mistakeCount = useMemo(
    () => data.hands.reduce((n, h) => n + (gradeById.get(h.id) === 'mistake' ? 1 : 0), 0),
    [data.hands, gradeById]
  )

  const keep = useCallback(
    (h: Hand) => {
      // The solved-spots list is its own list; arrows still walk every hand.
      if (filter === 'all' || filter === 'solved') return true
      if (filter === 'starred') return stars.has(h.id)
      if (filter === 'mistakes') return gradeById.get(h.id) === 'mistake'
      const st = statById.get(h.id)
      if (filter === 'showdown') return h.showdown.length > 0 && !!st?.wentToSD
      if (!st) return false
      return h.currency !== 'chips' ? Math.abs(st.netChips) >= 2 : Math.abs(st.netBB) >= 20
    },
    [filter, stars, statById, gradeById]
  )

  const sessions = useMemo(() => {
    const byFile = new Map<string, Hand[]>()
    for (const h of data.hands) {
      if (!keep(h)) continue
      if (!byFile.has(h.file)) byFile.set(h.file, [])
      byFile.get(h.file)!.push(h)
    }
    return [...byFile.entries()]
      .map(([file, hands]) => {
        const sorted = [...hands].sort((a, b) => a.index - b.index)
        return {
          file,
          hands: sorted,
          label: sorted[0].tournamentName ?? `Cash · ${sorted[0].tableName}`,
          date: sorted[0].timestamp,
        }
      })
      .sort((a, b) => b.date.localeCompare(a.date))
  }, [data, keep])

  const flat = useMemo(() => sessions.flatMap(s => s.hands), [sessions])

  const [selectedId, setSelectedId] = useState<string | null>(
    initialHandId ?? data.hands[data.hands.length - 1]?.id ?? null
  )

  /**
   * The selection always names a hand in `data`.
   *
   * Switching game swaps `data` under a selection that belonged to the other
   * game: the old tournament hand stayed selected, was reported upward, the
   * address was rewritten back to it, and the screen said "No hands found" over
   * a game full of hands. Corrected in the render that sees it — React redraws
   * before painting, so the empty state never flashes — to the hand the address
   * names if it is here, else the latest one.
   */
  const handIds = useMemo(() => new Set(data.hands.map(h => h.id)), [data])
  if (selectedId == null ? data.hands.length > 0 : !handIds.has(selectedId)) {
    const fallback =
      initialHandId && handIds.has(initialHandId) ? initialHandId : data.hands[data.hands.length - 1]?.id ?? null
    if (fallback !== selectedId) setSelectedId(fallback)
  }

  /**
   * The list follows the hand.
   *
   * Stepping with the arrow keys moved the selection and left the list where it
   * was, so after a few hands the highlighted row was off the top of its own
   * box. The extra room above clears the sticky date header, which otherwise
   * sits over a row scrolled exactly to the top.
   */
  const listRef = useRef<HTMLDivElement>(null)
  useKeepInView(listRef, selectedId, { padTop: 34 })

  const pendingStep = useRef<number | null>(null)
  useEffect(() => {
    if (!initialHandId) return
    pendingStep.current = initialStep
    setSelectedId(prev => {
      if (prev === initialHandId) {
        // same hand re-focused at a different step — apply directly
        setStep(initialStep)
        pendingStep.current = null
        return prev
      }
      return initialHandId
    })
  }, [initialHandId, initialStep, focusNonce]) // eslint-disable-line react-hooks/exhaustive-deps

  const hand = useMemo(() => data.hands.find(h => h.id === selectedId) ?? null, [data, selectedId])
  const snaps = useMemo(() => (hand ? buildReplay(hand) : []), [hand])

  const flatIndex = flat.findIndex(h => h.id === selectedId)
  const goRelative = useCallback(
    (delta: number) => {
      if (!flat.length) return
      const next = flatIndex < 0 ? flat[0] : flat[Math.min(flat.length - 1, Math.max(0, flatIndex + delta))]
      if (next) setSelectedId(next.id)
    },
    [flat, flatIndex]
  )

  // ——— report: precomputed if the server has it, else built here ———
  const analysisStatus = useAnalysisStatus()
  const cachedReport = useAnalysisReport(hand?.id ?? null)

  const baseReport = useMemo(
    () => (hand ? buildReport(hand, snaps, reads.get(hand.file)) : null),
    [hand, snaps, reads]
  )
  const [filledReport, setFilledReport] = useState<HandReport | null>(null)
  useEffect(() => {
    setFilledReport(null)
    // A cached report is already final: equities filled, solves applied, advice
    // rebuilt. Re-running any of it would burn the CPU this exists to save and,
    // because the sims are sampled, land on numbers the report no longer shows.
    if (cachedReport) return
    if (!hand || !baseReport) return
    return fillReportEquities(hand, snaps, baseReport, setFilledReport)
  }, [hand, snaps, baseReport, cachedReport])
  // A cached report arrives with the coach's changes already on it; one built
  // here does not, and a hand he re-graded must not flip back while it computes.
  const overrides = useVerdictOverrides(hand?.id ?? null)
  // And the solves he ran, which grade the decisions they solved (solveVerdict.ts).
  const handSolves = useHandSolves(hand?.id ?? null)
  const liveReport = filledReport ?? baseReport
  const report = useMemo(
    () => cachedReport ?? (liveReport ? applySolveVerdicts(applyVerdictOverrides(liveReport, overrides), handSolves) : null),
    [cachedReport, liveReport, overrides, handSolves]
  )
  const note = cachedReport ? null : analysisNote(analysisStatus)

  // [ and ]: the playhead jumps to the previous / next graded decision.
  const decisionSteps = useMemo(() => (report ? report.decisions.map(d => d.step) : []), [report])
  const stepRef = useRef(0)
  const goDecision = useCallback(
    (delta: number) => {
      const cur = stepRef.current
      const target =
        delta > 0 ? decisionSteps.find(s => s > cur) : [...decisionSteps].reverse().find(s => s < cur)
      if (target != null) setStep(target)
    },
    [decisionSteps]
  )

  // Bumped by "Current" / F: the decisions list returns to your spot.
  const [locate, setLocate] = useState(0)
  const [units] = useUnits()

  // ——— playhead: keyboard + the action strip are the only transport ———
  // Starts where the URL says, so a pasted or cmd-clicked link lands on the
  // street it names rather than at the top of the hand.
  const [step, setStep] = useState(initialStep)
  // The step resets in the same render the hand changes, not in an effect
  // after it. An effect let the new hand paint once at the OLD hand's step and
  // then rewind — and the rewind played as animation: bets drifting, cards
  // mucking, a winner's pill flying across a hand that had not started.
  // On mount `step` already holds the step from the URL, so nothing resets.
  const [stepHand, setStepHand] = useState(selectedId)
  if (stepHand !== selectedId) {
    setStepHand(selectedId)
    setStep(pendingStep.current ?? 0)
    pendingStep.current = null
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target
      if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return
      const last = snaps.length - 1
      if (e.key === 'ArrowRight') setStep(s => Math.min(s + 1, last))
      else if (e.key === 'ArrowLeft') setStep(s => Math.max(s - 1, 0))
      else if (e.key === 'Home') { e.preventDefault(); setStep(0) }
      else if (e.key === 'End') { e.preventDefault(); setStep(last) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); goRelative(-1) }
      else if (e.key === 'ArrowDown') { e.preventDefault(); goRelative(1) }
      else if (e.key === 's' || e.key === 'S') {
        if (selectedId) toggleStar(selectedId)
      } else if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey) setLocate(n => n + 1)
      else if (e.key === ']') goDecision(1)
      else if (e.key === '[') goDecision(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [snaps, selectedId, toggleStar, goRelative, goDecision])

  stepRef.current = step
  const snap = snaps[Math.min(step, snaps.length - 1)] ?? null

  // report position upward so the URL can deep-link back here on refresh
  useEffect(() => {
    onNavState?.(selectedId, step)
  }, [selectedId, step, onNavState])

  // ——— all-in equity overlay for the current snapshot ———
  const [allinEq, setAllinEq] = useState<Record<string, number> | null>(null)
  const allinReq = useRef(0)
  useEffect(() => {
    setAllinEq(null)
    if (!hand || !snap) return
    const req = ++allinReq.current
    computeAllInEquities(hand, snap).then(r => {
      if (allinReq.current === req) setAllinEq(r)
    })
  }, [hand?.id, step]) // eslint-disable-line react-hooks/exhaustive-deps

  const seek = useCallback((s: number) => setStep(s), [])

  /**
   * Which decisions of this hand have a saved solve: one summaries-only call
   * per hand opened. A failed read is kept as a failure, never as "none
   * solved" — the buttons say they could not check.
   */
  const [solved, setSolved] = useState<{ id: string; steps: Set<number> } | { id: string; error: string } | null>(null)
  const [solvedNonce, setSolvedNonce] = useState(0)
  useEffect(() => {
    const id = hand?.id
    if (!id) return
    let alive = true
    listSolves(id).then(
      items => alive && setSolved({ id, steps: new Set(items.map(s => s.step)) }),
      e => alive && setSolved({ id, error: e instanceof Error ? e.message : String(e) })
    )
    return () => {
      alive = false
    }
  }, [hand?.id, solvedNonce])

  /**
   * A row in the solved-spots list: the hand, at that decision, with its solve
   * card open. A hand outside this game or scope goes the way a coach link
   * does — the game follows the hand.
   */
  const [solveFocus, setSolveFocus] = useState<{ id: string; step: number } | null>(null)
  const openSolved = useCallback(
    (id: string, at: number) => {
      setSolveFocus({ id, step: at })
      if (data.hands.some(h => h.id === id)) {
        if (id === selectedId) setStep(at)
        else {
          pendingStep.current = at
          setSelectedId(id)
        }
      } else onOpenHand?.(id, at)
    },
    [data.hands, selectedId, onOpenHand]
  )

  // A solve saved anywhere — this hand's card, or the coach in the side column
  // or its popout — marks its decision solved here; on the hand on screen it
  // opens under its decision, so a solve the coach just ran is in front of him.
  // "Open in replayer" from the coach lands here too (OPEN_SOLVE), and a request
  // made before this replayer mounted is taken on mount.
  const shownId = hand?.id ?? null
  useEffect(() => {
    const saved = (e: Event) => {
      const ref = (e as CustomEvent<SolveRef>).detail
      setSolvedNonce(n => n + 1)
      if (ref && ref.handId === shownId) setSolveFocus({ id: ref.handId, step: ref.step })
    }
    const open = (e: Event) => {
      const ref = (e as CustomEvent<SolveRef>).detail
      if (!ref) return
      // This replayer acts on it (openSolved navigates for a hand outside the
      // scope on screen), so nothing is left waiting to hijack a later mount.
      takeOpenSolve()
      openSolved(ref.handId, ref.step)
    }
    window.addEventListener(SOLVE_SAVED, saved)
    window.addEventListener(OPEN_SOLVE, open)
    return () => {
      window.removeEventListener(SOLVE_SAVED, saved)
      window.removeEventListener(OPEN_SOLVE, open)
    }
  }, [shownId, openSolved])
  useEffect(() => {
    const waiting = takeOpenSolve()
    if (waiting) openSolved(waiting.handId, waiting.step)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ——— current-step context ———
  const heroInts = useMemo(() => (hand?.heroCards ? hand.heroCards.map(cardToInt) : null), [hand])
  const boardInts = useMemo(() => (snap ? snap.board.map(cardToInt) : []), [snap])
  // Inside a hand, hero is whatever the "Dealt to" line called him that day.
  const heroHere = hand?.heroName ?? null
  const heroLive = !!snap && !!heroHere && !snap.folded.includes(heroHere)

  const nodes = useMemo(() => (hand && report ? buildActionNodes(hand, snaps, report) : []), [hand, snaps, report])
  const actText = useMemo(() => new Map(nodes.filter(n => n.kind === 'action').map(n => [n.step, n.act])), [nodes])
  const streetCards = useCallback(
    (s: number) => {
      const b = snaps[s]?.board ?? []
      return b.length <= 3 ? b : b.slice(-1)
    },
    [snaps]
  )

  const madeHand = useMemo(() => {
    if (!heroInts || boardInts.length < 3) return null
    return CAT_NAMES[categoryOf(evaluate7([...heroInts, ...boardInts]))]
  }, [heroInts, boardInts])

  // Absence only when there is really nothing: an empty history. Anything else
  // is a hand still being opened, and must not read as "you have no hands".
  if (!data.hands.length) {
    return <div className="panel framed">No hands found in your history folder yet.</div>
  }
  if (!hand || !snap || !report) {
    return <div className="panel framed rp-opening">Opening the hand…</div>
  }

  const st = statById.get(hand.id)
  const net = st?.netChips ?? 0
  const resultText = resultIn(net, hand, units)

  const totalPot = snap.pot + Object.values(snap.bets).reduce((a, b) => a + b, 0)
  const odds = snap.toCall > 0 && heroLive ? potOdds(snap.toCall, totalPot) : null
  const dealt = dealtIn(hand)
  const playersLeft = [...dealt].filter(n => !snap.folded.includes(n)).length
  const streetName = STREET_LABEL[boardInts.length] ?? 'Preflop'
  const heroDesc = heroLive ? (madeHand ?? (hand.heroCards ? startingHand(hand.heroCards) : null)) : null
  const starred = stars.has(hand.id)
  const amt = (n: number) => fmtUnits(n, hand.bb, hand.currency, units)

  return (
    // The replayer answers to its own width, not the window's: with the coach
    // panel open beside it, it gets far less room than the window has.
    <div className="rp-host">
    <div className="rp-layout sf-replayer">
      {/* ——— hand browser ——— */}
      <aside className="rp-browser" aria-label="Hands">
        <div className="rp-hands-head">
          <h2>Hands</h2>
          <span className="rp-count">{flat.length}</span>
          <span className="rp-head-spacer" />
          <button
            type="button"
            className="rp-iconbtn"
            onClick={() => goRelative(-1)}
            disabled={flatIndex <= 0}
            aria-label="Previous hand (↑)"
            title="Previous hand (↑)"
          >
            ↑
          </button>
          <button
            type="button"
            className="rp-iconbtn"
            onClick={() => goRelative(1)}
            disabled={flatIndex >= flat.length - 1 && flatIndex >= 0}
            aria-label="Next hand (↓)"
            title="Next hand (↓)"
          >
            ↓
          </button>
        </div>

        <div className="rp-filters" role="tablist">
          {FILTERS.map(f => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              className={filter === f.key ? 'on' : ''}
              onClick={() => setFilter(f.key)}
            >
              {f.label}
              {/* The count is the point of the tab: it says whether tonight has
                  six things to look at or none, before you click it. */}
              {f.key === 'mistakes' && mistakeCount > 0 && <span className="rp-filter-n">{mistakeCount}</span>}
            </button>
          ))}
        </div>

        <div className="rp-listhead" aria-hidden="true">
          <span>#</span>
          <span>Hand</span>
          <span className="pos">Pos</span>
          <span className="r">{unitHead(units, data.hands[0]?.currency)}</span>
        </div>

        <div className="rp-list" ref={listRef}>
          {filter === 'solved' ? (
            <SolvedSpots hands={allHands ?? data.hands} heroNames={data.heroNames} onOpen={openSolved} />
          ) : (
            <HandList
              sessions={sessions}
              statById={statById}
              gradeById={gradeById}
              stars={stars}
              selectedId={selectedId}
              units={units}
              onSelect={setSelectedId}
              onStar={toggleStar}
            />
          )}
        </div>
      </aside>

      {/* ——— header: where you are, how it ended, the way to the coach ——— */}
      <header className="rp-top">
        <div className="rp-crumb">
          <span className="rp-crumb-event" title={hand.tournamentName ?? hand.tableName}>
            {hand.tournamentName ?? `Cash · ${hand.tableName}`}
          </span>
          <span className="dot" aria-hidden="true">·</span>
          <span className="rp-crumb-date">{fmtDate(hand.timestamp)}</span>
        </div>
        {headerTools && <div className="rp-head-tools">{headerTools}</div>}
        <span className="rp-head-spacer" />
        {/* Only ever shown for a hand the server has not reached yet: what is
            on screen right now was computed here, and that is slower. */}
        {note && (
          <span className="rp-chip" title="The server is precomputing this session's analysis">
            {note}
          </span>
        )}
        {/* No fade: the old hand's badge used to linger beside the new one. */}
        {report.mistakes > 0 && (
          <span className="rp-chip bad">
            {report.mistakes} mistake{report.mistakes > 1 ? 's' : ''}
          </span>
        )}
        {report.debatable > 0 && <span className="rp-chip warn">{report.debatable} debatable</span>}
        {report.decisions.length > 0 && report.mistakes === 0 && report.debatable === 0 && (
          <span className="rp-chip good">clean hand</span>
        )}
        {/* Which rules graded it: a quiet mark when current, a visible one when
            older — see lib/gradingVersion.ts. Only for stored grades; one
            computed here is today's rules by definition. */}
        {cachedReport &&
          report.decisions.length > 0 &&
          (() => {
            const v = gradingOf(cachedReport)
            return isOlderGrading(v) ? (
              <span
                className="rp-chip warn"
                title={[
                  `Graded with ${v}; current rules are ${GRADING_VERSION}. Regrade it from its tournament page.`,
                  ...changesSince(v),
                ].join('\n')}
              >
                ◇ grading {v}
              </span>
            ) : (
              <span className="rp-grademark" title={`Graded with the current rules (${v})`}>
                ◆
              </span>
            )
          })()}
        <span className="rp-final">
          <span className="k">Final result</span>
          <b className={net > 0 ? 'pos' : net < 0 ? 'neg' : 'muted'}>{resultText}</b>
        </span>
        {headerRoom}
        {onCoachHand && (
          <button
            type="button"
            className="rp-ask"
            onClick={() => onCoachHand(hand.id)}
            title="Talk about this hand — in the tournament's conversation if the coach has it open, otherwise its own"
          >
            <span aria-hidden="true">✦</span> Open in coach
          </button>
        )}
      </header>

      {/* ——— centre: equity, the table, the action map ——— */}
      <section className="rp-center">
        <EquitySparkline points={report.streetEquity} step={step} onSeek={seek} heroOut={!heroLive} />

        <section className="rp-stage" aria-label="Table">
          <div className="rp-stage-title" key={hand.id}>
            <h1>
              Hand #{hand.index + 1}
              <button
                type="button"
                className={`rp-star${starred ? ' on' : ''}`}
                onClick={() => toggleStar(hand.id)}
                aria-pressed={starred}
                aria-label={starred ? 'Unstar this hand (S)' : 'Star this hand (S)'}
                title="Star this hand (S)"
              >
                {starred ? '★' : '☆'}
              </button>
              {/* On a phone the hand list is at the bottom of the page; these
                  change hand without scrolling to it. Same as ↑ / ↓. */}
              <span className="rp-title-nav">
                <button
                  type="button"
                  className="rp-iconbtn"
                  onClick={() => goRelative(-1)}
                  disabled={flatIndex <= 0}
                  aria-label="Previous hand"
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="rp-iconbtn"
                  onClick={() => goRelative(1)}
                  disabled={flatIndex >= flat.length - 1 && flatIndex >= 0}
                  aria-label="Next hand"
                >
                  ↓
                </button>
              </span>
            </h1>
            <div className="rp-stakes">
              {hand.level != null && <span>Level {hand.level}</span>}
              <span className="mono">
                {fmtAmount(hand.sb, hand.currency)} / {fmtAmount(hand.bb, hand.currency)}
              </span>
              {hand.ante ? <span className="mono">{fmtAmount(hand.ante, hand.currency)} ante</span> : null}
              <span>{report.potType}</span>
              <span className="mono">{report.startBB.toFixed(1)}bb deep</span>
              {report.heroPosition && <span>you {report.heroPosition}</span>}
            </div>
          </div>
          <div className="rp-stage-units">
            <UnitsToggle />
          </div>

          <div className="rp-stage-table">
            {/* Keyed by hand: a new hand is a new table, drawn as it stands.
                Reusing one table played the last hand's exits — mucked cards,
                drifting bets, the winner's pill — over the top of the next. */}
            <PokerTable key={hand.id} hand={hand} snap={snap} villainStats={vstats} allInEquities={allinEq} />
          </div>

          <div className="rp-stage-bottom">
            <span className="st">{snap.winner ? 'Result' : streetName}</span>
            <span>
              {playersLeft} player{playersLeft === 1 ? '' : 's'} left
            </span>
            <span className="rp-head-spacer" />
            {odds && (
              <span
                className="rp-price"
                title={`${fmtUnits(snap.toCall, hand.bb, hand.currency, units)} to call into ${amt(totalPot)}`}
              >
                To call <b>{amt(snap.toCall)}</b> ·{' '}
                {/* Same predicate as the decision cards: this view has no
                    DecisionPoint to read it off, so it asks the shared function. */}
                {priceDecides(snap.street, false) ? 'need' : 'price floor'} <b>{odds.pct.toFixed(0)}%</b>
              </span>
            )}
            {heroDesc && <span className="rp-herohand">{heroDesc}</span>}
          </div>
        </section>

        <ActionStrip nodes={nodes} snaps={snaps} step={step} onSeek={seek} label={snap.label} />
      </section>

      {/* ——— right: the decisions, then what the next card can do ———
          The coach used to live here as a second tab holding a whole chat. He
          keeps the coach on another screen, so the column is the decisions and
          the coach is the button in the header. */}
      <aside className="rp-side" aria-label="Your decisions">
        <div className="rp-revtop">
          <h2>Your decisions</h2>
          {report.decisions.length > 0 && <span className="rp-count">{report.decisions.length}</span>}
          <span className="rp-head-spacer" />
          <button
            type="button"
            className="rp-locate"
            onClick={() => setLocate(n => n + 1)}
            disabled={report.decisions.length === 0}
            title="Scroll back to your spot (F)"
          >
            <span aria-hidden="true">⌖</span> Current
          </button>
          <button
            type="button"
            className="rp-iconbtn"
            onClick={() => goDecision(-1)}
            disabled={!decisionSteps.some(s => s < step)}
            aria-label="Previous decision ([)"
            title="Previous decision ([)"
          >
            ↑
          </button>
          <button
            type="button"
            className="rp-iconbtn"
            onClick={() => goDecision(1)}
            disabled={!decisionSteps.some(s => s > step)}
            aria-label="Next decision (])"
            title="Next decision (])"
          >
            ↓
          </button>
        </div>

        <div className="rp-stream">
          <DecisionsPanel
            handId={hand.id}
            report={report}
            currentStep={step}
            currentBoardLen={snaps[step]?.board.length ?? 0}
            onSeek={seek}
            currency={hand.currency}
            bbSize={hand.bb}
            streetCards={streetCards}
            actText={actText}
            locate={locate}
            heroCards={hand.heroCards ?? null}
            hand={hand}
            snaps={snaps}
            openSolve={solveFocus?.id === hand.id ? solveFocus : null}
            solvedSteps={solved?.id === hand.id && 'steps' in solved ? solved.steps : null}
            solvedError={solved?.id === hand.id && 'error' in solved ? solved.error : null}
          />
        </div>

        <div className="rp-outpane">
          <NextCards
            hero={heroInts}
            board={boardInts}
            live={heroLive}
            madeHand={madeHand}
            heroCards={hand.heroCards ?? null}
            boardCards={snap.board}
          />
        </div>
      </aside>
    </div>
    </div>
  )
}

const STREET_LABEL: Record<number, string> = { 0: 'Preflop', 3: 'Flop', 4: 'Turn', 5: 'River' }

const RANKS = '23456789TJQKA'
/** "AKs", "T9o", "88" — what a preflop hand is called. */
function startingHand(cards: string[]): string | null {
  if (cards.length !== 2) return null
  const [a, b] = [...cards].sort((x, y) => RANKS.indexOf(y[0]) - RANKS.indexOf(x[0]))
  if (a[0] === b[0]) return `${a[0]}${b[0]} · pocket pair`
  return `${a[0]}${b[0]}${a[1] === b[1] ? 's' : 'o'}`
}

/** The column heading over the results, in whatever the units toggle says. */
function unitHead(units: Units, currency: Hand['currency'] | undefined): string {
  if (currency && currency !== 'chips') return units === 'bb' ? 'bb' : currency
  return units === 'chips' ? 'chips' : 'bb'
}

/** A hand's result in the chosen units. Cash always leads with money. */
function resultIn(net: number, hand: Hand, units: Units): string {
  const sign = net > 0 ? '+' : net < 0 ? '−' : ''
  const chips = sign + fmtAmount(Math.abs(net), hand.currency)
  if (hand.currency !== 'chips') return fmtMoney(net, hand.currency)
  if (!(hand.bb > 0) || units === 'chips') return chips
  const bb = sign + (Math.abs(net) / hand.bb).toFixed(1) + ' bb'
  return units === 'both' ? `${bb} · ${chips}` : bb
}

interface Session {
  file: string
  hands: Hand[]
  label: string
  date: string
}

/**
 * The browser's rows, kept out of the replayer's redraws.
 *
 * "All history" is thousands of hands. Drawn inline, every arrow-key step
 * redrew all of them, and every hand change too — which is most of what made
 * stepping feel sticky. Memoised, a step redraws none of them and a new hand
 * redraws two rows: the one losing the highlight and the one gaining it.
 */
/**
 * A hand hero simply folded before the flop, and folded fine: he put no money
 * in by choice and saw no flop. Dimmed in the list so a review can scroll past
 * the antes and blinds lost to good folds and land on the hands that were
 * played. A fold graded wrong or close is NOT quiet: those are the folds worth
 * opening.
 */
function isQuietFold(st: HandStat | undefined, grade: Grade | undefined): boolean {
  if (!st || st.vpip || st.sawFlop) return false
  return grade !== 'mistake' && grade !== 'debatable'
}

const HandList = memo(function HandList({
  sessions,
  statById,
  gradeById,
  stars,
  selectedId,
  units,
  onSelect,
  onStar,
}: {
  sessions: Session[]
  statById: Map<string, HandStat>
  gradeById: Map<string, Grade>
  stars: Set<string>
  selectedId: string | null
  units: Units
  onSelect: (id: string) => void
  onStar: (id: string) => void
}) {
  if (sessions.length === 0) return <div className="rp-empty">No hands match this filter.</div>
  return (
    <>
      {sessions.map(sess => (
        <div key={sess.file}>
          <div className="session-head">
            <span className="nm">{sess.label}</span>
            <span className="muted small">{fmtDate(sess.date)}</span>
          </div>
          {sess.hands.map(h => (
            <HandRow
              key={h.id}
              h={h}
              net={statById.get(h.id)?.netChips ?? 0}
              pos={statById.get(h.id)?.position ?? null}
              units={units}
              grade={gradeById.get(h.id) ?? 'unknown'}
              quiet={isQuietFold(statById.get(h.id), gradeById.get(h.id))}
              starred={stars.has(h.id)}
              selected={h.id === selectedId}
              onSelect={onSelect}
              onStar={onStar}
            />
          ))}
        </div>
      ))}
    </>
  )
})

const HandRow = memo(function HandRow({
  h,
  net: n,
  pos,
  units,
  grade,
  quiet,
  starred,
  selected,
  onSelect,
  onStar,
}: {
  h: Hand
  net: number
  pos: string | null
  units: Units
  grade: Grade
  quiet: boolean
  starred: boolean
  selected: boolean
  onSelect: (id: string) => void
  onStar: (id: string) => void
}) {
  return (
    <div
      className={`hand-row g-${grade}${quiet ? ' quiet' : ''}${selected ? ' sel' : ''}`}
      {...(selected ? { [CURRENT]: '' } : null)}
      onClick={() => onSelect(h.id)}
      title={GRADE_TITLE[grade]}
    >
      <span className="no mono">{h.index + 1}</span>
      <span className="cards">
        {h.heroCards?.map(c => <CardGlyph key={c} card={c} size="xs" tint />) ?? (
          <>
            <CardGlyph size="xs" />
            <CardGlyph size="xs" />
          </>
        )}
      </span>
      <span className="pos">{pos ?? ''}</span>
      {/* bb leads by default: it is the figure that compares across levels and
          tournaments — 1,700 chips is a good hand at level 1 and a rounding
          error at level 17. The units toggle can put chips first or show both;
          cash shows money. Without a blind size there is no bb, so chips lead. */}
      <span className={`res ${n > 0 ? 'pos' : n < 0 ? 'neg' : 'muted'}`}>
        {(() => {
          if (n === 0) return <span className="res-bb">·</span>
          const sign = n > 0 ? '+' : '−'
          const chips = sign + fmtAmount(Math.abs(n), h.currency)
          if (!(h.bb > 0) || units === 'chips') return <span className="res-bb">{chips}</span>
          const bb = <span className="res-bb">{sign + fmtBB(Math.abs(n), h.bb)}</span>
          if (units === 'bb' && h.currency === 'chips') return bb
          return (
            <>
              {bb}
              <span className="res-chips">{chips}</span>
            </>
          )
        })()}
      </span>
      <button
        type="button"
        className={`star${starred ? ' on' : ''}`}
        title="Star this hand (s)"
        aria-label={starred ? `Unstar hand ${h.index + 1}` : `Star hand ${h.index + 1}`}
        aria-pressed={starred}
        onClick={e => {
          e.stopPropagation()
          onStar(h.id)
        }}
      >
        {starred ? '★' : '☆'}
      </button>
    </div>
  )
})

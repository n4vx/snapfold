// Every hero decision in the hand, graded — always on screen, never tied to
// where the playhead happens to be.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Hand } from '../lib/types'
import { buildReplay, type Snapshot } from '../lib/replay'
import { buildSolveSpot, solveStartStreet } from '../lib/solveSpot'
import { gameOf } from '../lib/gameFormat'
import SolveSpotCard from './SolveSpotCard'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import type { DecisionPoint, HandReport, Verdict } from '../lib/report'
import { rangeWidthPct } from '../lib/opponentStats'
import type { RangeV2 } from '../lib/rangeLine'
import {
  actionKindOf,
  bestAction,
  debatableBandFor,
  hasEV,
  type ActionKind,
  type SolutionSource,
} from '../lib/solution'
import { potOdds } from '../lib/odds'
import { fmtUnits, useUnits } from '../lib/units'
import { resolveAmounts } from '../lib/adviceText'
import { CURRENT, useKeepInView } from './keepInView'
import { correctVerdict } from '../lib/api'
import CardGlyph from './CardGlyph'
import { gridLabels, parseRange } from '../lib/ranges'
import { cardToInt, comboLabel } from '../lib/cards'

/** Sources a person may overrule — OVERRIDABLE_SOURCES in src/lib/verdictOverride.ts. */
const CORRECTABLE = new Set(['heuristic', 'ev-estimate', 'unsolved'])
/** The `why` the server writes for his own corrections (editVerdict in server/coach/memory.mjs). */
const byYou = (d: DecisionPoint) => d.coachVerdict?.why === 'Corrected by you.'

/**
 * The grade, and the way to correct it.
 *
 * Hover the pill and it lights up with "correct ▾"; click it (tap, on the
 * phone) and a small menu picks the grade it should have been. His choice is
 * saved with the coach's changed verdicts and applied wherever a verdict is
 * counted — nothing is regraded. Only on chart grades: a solved or nash
 * verdict is maths, and its pill is just a pill.
 *
 * Nothing on screen until he reaches for it. A row of buttons under every
 * decision was the first version, and he rightly called it clutter.
 */
function GradePill({ handId, d }: { handId?: string; d: DecisionPoint }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: Event) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const label = `${PILL[d.verdict]}${d.solverVerdict ? (d.solverVerdict.estimatedFrom ? ' · solver*' : ' · solver') : d.coachVerdict ? (byYou(d) ? ' · you' : ' · coach') : ''}`
  const was = d.solverVerdict
    ? `Graded by your solve${d.solverVerdict.estimatedFrom ? ` (from the ${d.solverVerdict.estimatedFrom}, ranges estimated)` : ''} — the app said ${d.solverVerdict.appVerdict}`
    : d.coachVerdict
      ? `${byYou(d) ? 'Corrected by you' : 'Changed by your coach'} — the app said ${d.coachVerdict.appVerdict}`
      : undefined
  // A solved decision is graded by maths: nothing to correct by hand.
  if (!handId || !CORRECTABLE.has(d.solution.source) || d.solverVerdict) {
    return <span className={`rp-pill ${d.verdict}`} title={was}>{label}</span>
  }

  const appVerdict: Verdict = d.coachVerdict?.appVerdict ?? d.verdict
  const pick = (verdict: Verdict | null) => {
    // Closes at once; the grade changes on screen before the save finishes
    // (correctVerdict). A failed save puts the old grade back and says so.
    setOpen(false)
    setError(null)
    correctVerdict({ hand: handId, step: d.step, action: d.actionLabel, was: appVerdict, source: d.solution.source, verdict }).catch(
      (e: any) => setError(`Not saved: ${String(e?.message ?? e)}`)
    )
  }


  return (
    // The card behind it seeks the replay on click; the grade is not that.
    <span className="rp-grade" ref={box} onClick={e => e.stopPropagation()}>
      <button
        type="button"
        className={`rp-pill ${d.verdict} rp-grade-btn${open ? ' open' : ''}`}
        title={was ?? 'Correct this grade'}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        {label}
        <span className="rp-grade-hint"> · correct ▾</span>
      </button>
      {open && (
        <span className="rp-grade-menu" role="menu">
          <span className="rp-grade-menu-h">It should be</span>
          {(['good', 'debatable', 'mistake'] as Verdict[]).map(v => (
            <button
              key={v}
              type="button"
              role="menuitem"
              className={`rp-grade-opt ${v}${v === d.verdict ? ' cur' : ''}`}
              disabled={v === d.verdict}
              onClick={() => pick(v)}
            >
              {PILL[v]}
              {v === appVerdict && d.coachVerdict ? <span className="muted"> (app)</span> : null}
            </button>
          ))}
        </span>
      )}
      {error && <span className="rp-grade-err rp-grade-err-out">{error}</span>}
    </span>
  )
}

interface Props {
  /** The hand, for correcting a grade. Without it the correction row is not offered. */
  handId?: string
  report: HandReport
  currentStep: number
  /**
   * Cards on the board at the playhead (0 preflop, 3 flop, 4 turn, 5 river).
   * A decision on that street is lit lightly as soon as the street is dealt,
   * and fully once the playhead reaches it — stepping with the arrows used to
   * leave the list dark until the exact action.
   */
  currentBoardLen?: number
  onSeek: (step: number) => void
  currency: Hand['currency']
  bbSize: number
  /** The cards dealt on a decision's street, for its heading. */
  streetCards?: (step: number) => string[]
  /** The action as the action map words it ("bet 6.5bb"), by step. */
  actText?: Map<number, string>
  /**
   * Bumped by "Current" (or F): bring your spot back into view even though the
   * list was scrolled away by hand. Nothing else moves a manually scrolled list.
   */
  locate?: number
  /** Hero's hole cards, to outline his hand on a range chart. */
  heroCards?: string[] | null
  /** The hand itself — the solver builds its spot from it. Without it no Solve is offered. */
  hand?: Hand
  snaps?: Snapshot[]
  /** Open the solve card under this decision (a click in the solved-spots list; a new object each click). */
  openSolve?: { step: number } | null
  /** Steps of this hand with a saved solve, for the "Solved ✓" marker. Null while unknown. */
  solvedSteps?: Set<number> | null
  /** Set when the saved solves could not be read — shown as that, not as "unsolved". */
  solvedError?: string | null
  onSolvesChanged?: () => void
}

const PILL: Record<Verdict, string> = { good: '✓ good', debatable: '~ debatable', mistake: '✗ mistake' }

const STREET_ORDER: Record<number, string> = { 0: 'Preflop', 3: 'Flop', 4: 'Turn', 5: 'River' }

/** The decision that stands for where the playhead is: on it, else the last one behind it, else the first. */
export function decisionAt(report: HandReport, step: number): DecisionPoint | null {
  let best: DecisionPoint | null = null
  for (const d of report.decisions) if (d.step <= step) best = d
  return best ?? report.decisions[0] ?? null
}

const VERB: Record<ActionKind, string> = {
  shove: 'Shoving',
  fold: 'Folding',
  call: 'Calling',
  check: 'Checking',
  bet: 'Betting',
  raise: 'Raising',
}

const SOURCE_LABEL: Record<SolutionSource, string> = {
  solved: 'Solved',
  nash: 'Nash',
  'ev-estimate': 'EV estimate',
  heuristic: 'Guideline',
  unsolved: 'Unsolved',
}

const SOURCE_HELP: Record<SolutionSource, string> = {
  solved: 'From a real postflop solve — the strategy and its EV are computed, not assumed.',
  nash: 'Exact push/fold equilibrium for this stack and these positions.',
  'ev-estimate':
    'Real EV arithmetic, but over assumed fold frequencies rather than a solve — it models how ' +
    'often each opponent folds to a bet of this size. Stronger than a chart, weaker than the ' +
    'equilibrium spots: treat a disagreement here as worth thinking about, not as proof.',
  heuristic:
    'Charts and rules of thumb, not a solve. Useful guidance, but no EV behind it — treat a disagreement here as a prompt to think, not proof you were wrong.',
  unsolved: 'No engine can answer this one properly yet (multiway after the flop, or a straddled pot before it). Shown for context only.',
}

/**
 * A word with more behind it: point at it (tap it on a phone) and the detail
 * that moved off the card opens beside it.
 *
 * The popover is portalled to <body> with a fixed position: drawn inside the
 * card it was clipped by the scrolling list. Clicking never reaches the card,
 * so opening one never seeks the replay.
 */
function Tip({ label, children, className = '', align = 'left', wide = false }: {
  label: ReactNode
  children: ReactNode
  className?: string
  align?: 'left' | 'right'
  wide?: boolean
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const popRef = useRef<HTMLSpanElement>(null)
  const [hover, setHover] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const open = hover || pinned

  useLayoutEffect(() => {
    if (!open || !ref.current) return setPos(null)
    const place = () => {
      const r = ref.current!.getBoundingClientRect()
      const w = popRef.current?.offsetWidth ?? (wide ? 300 : 330)
      const h = popRef.current?.offsetHeight ?? 0
      let left = align === 'right' ? r.right - w : r.left
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8))
      let top = r.bottom + 8
      if (h && top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8)
      setPos({ left, top })
    }
    place()
    const raf = requestAnimationFrame(place)
    return () => cancelAnimationFrame(raf)
  }, [open, align, wide])

  useEffect(() => {
    if (!open) return
    const close = () => { setPinned(false); setHover(false) }
    const away = (e: Event) => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !popRef.current?.contains(t)) setPinned(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close()
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
      window.removeEventListener('scroll', close, true)
    }
  }, [open])

  return (
    <span
      ref={ref}
      className={`rp-tip ${className}`}
      tabIndex={0}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setHover(true)}
      onBlur={() => setHover(false)}
      onClick={e => { e.stopPropagation(); setPinned(p => !p) }}
    >
      {label}
      {open &&
        createPortal(
          <span
            ref={popRef}
            className={`rp-pop${wide ? ' wide' : ''}`}
            role="tooltip"
            style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}
            onClick={e => e.stopPropagation()}
          >
            {children}
          </span>,
          document.body
        )}
    </span>
  )
}

/** The range the chart assumed, on the 13×13 grid, with your hand outlined. */
function RangeChart({ range, hero }: { range: string; hero: string | null }) {
  const on = parseRange(range)
  return (
    <span className="rp-rgrid" aria-hidden="true">
      {gridLabels().flat().map(l => (
        <i key={l} className={(on.has(l) ? 'on' : '') + (l === hero ? ' me' : '')}>{l}</i>
      ))}
    </span>
  )
}

/** "vs Isotope · aggressive · 12 hands", with the evidence behind it on hover. */
function ReadLine({ d }: { d: DecisionPoint }) {
  const read = d.read
  if (!read) return null
  // Which model the read actually touched. Same condition buildReport used to
  // decide it, so this can't claim an adjustment that didn't happen: a raising
  // range carries the chart it started from, a betting range is the postflop case.
  const base = d.villainRange?.baseRange
  const facingBet = d.boardLen >= 3 && d.toCall > 0
  const touched = !!base || facingBet

  // A decision graded by the line model (src/lib/rangeLine.ts) carries its
  // breakdown; the read there types him and sizes his preflop range rather
  // than tilting a board-only betting range, and the sentence must say so.
  const line = (d as DecisionPoint & { rangeV2?: RangeV2 | null }).rangeV2 ?? null
  const wider = read.rangeDial > 1
  const moved = Math.round(Math.abs(read.rangeDial - 1) * 100)
  const kept = Math.round(read.weight * 100)

  return (
    <div className="rp-dopp">
      <Tip
        label={
          <>
            vs <b>{read.name}</b> · {read.style.toLowerCase()} · {read.hands} hands
          </>
        }
      >
        <span className="rp-pop-line">
          vpip {read.vpip.toFixed(0)}% · pfr {read.pfr.toFixed(0)}% · field {read.fieldVpip.toFixed(0)}/
          {read.fieldPfr.toFixed(0)}
        </span>
        {touched && (
          <span className="rp-pop-line">
            {base ? (
              <>
                Modelled <b>{moved}% {wider ? 'wider' : 'tighter'}</b> than the chart:{' '}
                {rangeWidthPct(base).toFixed(0)}% of hands → {rangeWidthPct(d.villainRange!.range).toFixed(0)}%.
              </>
            ) : line ? (
              <>
                Read from his line as a{' '}
                <b>{line.playerType === 'unknown' ? 'player with no clear style' : `${line.playerType} player`}</b>: what
                he did preflop sets his starting range, and each bet since has narrowed it.
              </>
            ) : (
              <>
                His {d.lineup?.[0]?.role === 'raise' ? 'raising' : 'betting'} range is weighted toward{' '}
                <b>{wider ? 'draws and air' : 'made hands'}</b> — he raises {read.pfr.toFixed(0)}% of hands preflop where
                this field raises {read.fieldPfr.toFixed(0)}%.
              </>
            )}
          </span>
        )}
        <span className="rp-pop-line muted">
          {read.hands >= 30
            ? `${read.hands} hands is a usable sample, so ${kept}% of what was observed survives — the rest is pulled back to the field.`
            : `Only ${read.hands} hands, so just ${kept}% of what was observed survives — the rest is pulled back to the field.`}
        </span>
      </Tip>
    </div>
  )
}

/**
 * Whether a decision can be offered to the postflop solver: on the flop or
 * later, in a pot that was heads-up when the flop, turn or river was dealt
 * (solveStartStreet — the same test buildSolveSpot refuses on; `startable`
 * holds the steps that pass it), and not already graded by real maths. The
 * ones it still refuses say why when opened.
 */
const solvable = (d: DecisionPoint, startable: Set<number>) =>
  startable.has(d.step) && d.boardLen >= 3 && d.opponents === 1 && d.solution.source !== 'nash' && d.solution.source !== 'solved'

/** Built only when opened: the ranges behind a spot are not free to compute. */
function DecisionSolve({
  hand,
  snaps,
  step,
  onChange,
  autoRun,
}: {
  hand: Hand
  snaps?: Snapshot[]
  step: number
  onChange?: () => void
  autoRun?: boolean
}) {
  const spot = useMemo(() => buildSolveSpot(hand, step, snaps), [hand, snaps, step])
  return (
    // A click inside the solve must not also seek the replayer to the card.
    <div className="rp-dsolve" onClick={e => e.stopPropagation()}>
      <SolveSpotCard spot={spot} handId={hand.id} step={step} game={gameOf(hand)} onLibraryChange={onChange} autoRun={autoRun} />
    </div>
  )
}

/** Chips named in a snapshot label: "calls 200", "raises to 19,083", "bets 0.76€". */
function amountIn(label: string): number | null {
  const m = label.match(/(?:calls|bets|raises to|raises)\s+([\d.,]+)/)
  if (!m) return null
  const n = Number(m[1].replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

/** "Call 1bb", "Shove 19bb", "Check" — the action with its size, in the chosen units. */
function actionWithAmount(d: DecisionPoint, amt: (n: number) => string): string {
  const kind = actionKindOf(d.actionType, d.allIn)
  const word = kind === 'shove' ? 'Shove' : kind[0].toUpperCase() + kind.slice(1)
  if (kind === 'fold' || kind === 'check') return word
  const n = amountIn(d.actionLabel)
  if (n == null) return word
  return `${word} ${amt(n)}`
}

/** Detail lines that are the price restated; the numbers row already says it. */
const PRICE_LINE = /^(Pot odds|Simulated equity)/

export default function DecisionsPanel({
  handId,
  report,
  currentStep,
  currentBoardLen,
  onSeek,
  currency,
  bbSize,
  streetCards,
  actText,
  locate = 0,
  heroCards,
  hand,
  snaps,
  openSolve = null,
  solvedSteps = null,
  solvedError = null,
  onSolvesChanged,
}: Props) {
  /** Decisions whose tree has a street to start from (heads-up when it was dealt). */
  const startable = useMemo(() => {
    const out = new Set<number>()
    if (!hand) return out
    const s = snaps ?? buildReplay(hand)
    for (const d of report.decisions) if (d.boardLen >= 3 && solveStartStreet(hand, d.step, s)) out.add(d.step)
    return out
  }, [hand, snaps, report.decisions])
  /** Decisions whose solve card is open. Per hand: a new hand starts closed. */
  const [solveOpen, setSolveOpen] = useState<Set<number>>(() => new Set(openSolve ? [openSolve.step] : []))
  /**
   * Opened from the Solve button on a decision not known to be solved: the
   * card starts the solve itself (he asked for one click, not two, on 21 Dec
   * 2026). Opens from the library, a saved-solve event or the coach do not.
   */
  const [autoRun, setAutoRun] = useState<Set<number>>(() => new Set())
  const [solveHand, setSolveHand] = useState(hand?.id)
  if (solveHand !== hand?.id) {
    setSolveHand(hand?.id)
    setSolveOpen(new Set(openSolve ? [openSolve.step] : []))
    setAutoRun(new Set())
  }
  useEffect(() => {
    if (openSolve) setSolveOpen(s => (s.has(openSolve.step) ? s : new Set(s).add(openSolve.step)))
  }, [openSolve])
  const toggleSolve = (step: number, run: boolean) => {
    const opening = !solveOpen.has(step)
    setAutoRun(s => {
      const next = new Set(s)
      if (opening && run) next.add(step)
      else next.delete(step)
      return next
    })
    setSolveOpen(s => {
      const next = new Set(s)
      if (next.has(step)) next.delete(step)
      else next.add(step)
      return next
    })
  }
  const heroLabel = heroCards && heroCards.length === 2 ? comboLabel(cardToInt(heroCards[0]), cardToInt(heroCards[1])) : null
  const [flash, setFlash] = useState<number | null>(null)

  /**
   * The card follows the playhead.
   *
   * Scrubbing the action strip walks the current decision down a list that does
   * not move, so on a hand with eight graded spots the one being highlighted was
   * below the fold of its own panel — and the card is the reason the panel is
   * there.
   */
  // The street the playhead is on, and which of its decisions the list should
  // show: the one at the playhead, else the street's next one, else its last.
  const onStreet = (d: DecisionPoint) => currentBoardLen != null && d.boardLen === currentBoardLen
  const exactCur = report.decisions.some(d => d.step === currentStep)
  const streetDecisions = report.decisions.filter(onStreet)
  const streetLead = streetDecisions.find(d => d.step >= currentStep) ?? streetDecisions[streetDecisions.length - 1] ?? null
  const listRef = useRef<HTMLDivElement>(null)
  useKeepInView(listRef, currentStep, { padTop: 4, alignTop: true })
  const [units] = useUnits()
  const amt = (n: number) => fmtUnits(n, bbSize, currency, units)

  // "Current": an explicit return, so it may move the list even when the
  // playhead sits between decisions. Same box-only scrolling as keepInView.
  useEffect(() => {
    if (!locate) return
    const box = listRef.current
    const target = decisionAt(report, currentStep)
    const row = target && box?.querySelector<HTMLElement>(`[data-dstep="${target.step}"]`)
    if (!box || !row) return
    const b = box.getBoundingClientRect()
    const r = row.getBoundingClientRect()
    const by = r.top < b.top + 8 || r.height > b.height ? r.top - b.top - 8 : r.bottom > b.bottom - 8 ? r.bottom - b.bottom + 8 : 0
    box.scrollTop += by
    row.classList.remove('rp-located')
    void row.offsetWidth
    row.classList.add('rp-located')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locate])

  useEffect(() => {
    if (flash == null) return
    const t = setTimeout(() => setFlash(null), 520)
    return () => clearTimeout(t)
  }, [flash])

  // No heading of its own: the column above it already says "Your decisions",
  // and a panel that repeats its own title spends the row the list wanted.
  return (
    <div className="rp-decisions">
      {report.decisions.length === 0 ? (
        <div className="rp-empty">
          No graded decisions here — you were dealt in and out without a spot worth reviewing.
        </div>
      ) : (
        <div className="rp-dlist" ref={listRef}>
          {report.decisions.map(d => {
            const streetTag = STREET_ORDER[d.boardLen] ?? d.street
            return (
              <div
                key={d.step}
                data-dstep={d.step}
                className={`rp-dcard ${d.verdict}${d.step === currentStep ? ' cur' : onStreet(d) ? ' street' : ''}`}
                {...(d.step === currentStep || (!exactCur && d === streetLead) ? { [CURRENT]: '' } : null)}
                onClick={() => { onSeek(d.step); setFlash(d.step) }}
              >
                {/* A click lights the card for a moment. Framer cannot tween a
                    css variable, so the light is a layer whose opacity moves. */}
                <motion.span
                  className="rp-dflash"
                  aria-hidden="true"
                  initial={false}
                  animate={flash === d.step ? { opacity: [0.85, 0] } : { opacity: 0 }}
                  transition={{ duration: 0.5 }}
                />
                <div className="rp-dtop">
                  <strong className="rp-street">{streetTag}</strong>
                  {d.boardLen > 0 && streetCards && (
                    <span className="rp-dcards">
                      {streetCards(d.step).map(c => <CardGlyph key={c} card={c} size="xs" tint />)}
                    </span>
                  )}
                  <span className="rp-dact">{actionWithAmount(d, amt) || actText?.get(d.step)}</span>
                  <span className="spacer" />
                  <GradePill handId={handId} d={d} />
                </div>

                {(() => {
                  const odds = d.toCall > 0 ? potOdds(d.toCall, d.pot) : null
                  const eq = d.equityVsRange ?? d.equity
                  const eqPct = eq != null ? eq * 100 : null
                  const decisive = d.priceDecides
                  const clears = odds && eqPct != null ? eqPct >= odds.pct : null
                  const clash = !!odds && !decisive && !!clears && d.verdict !== 'good' && d.advice.tone === 'fold'
                  const finalPot = d.pot + d.toCall
                  const vsRange = d.equityVsRange != null && d.villainRange ? d.villainRange : null
                  const src = d.solution.source
                  const detail = d.advice.detail.map(l => resolveAmounts(l, amt))
                  // The working behind an EV estimate goes under its label; the
                  // last line is its conclusion, and stays on the card.
                  const keyLine =
                    src === 'ev-estimate'
                      ? detail[detail.length - 1] ?? null
                      : detail.find(l => !PRICE_LINE.test(l)) ?? null
                  const working = src === 'ev-estimate' ? detail.slice(0, -1) : []
                  const priceLine = detail.find(l => /^Pot odds/.test(l)) ?? null
                  const why = odds
                    ? clash
                      ? 'Beating the price is not the decision. It prices this street only — with betting still to come you realise well under that, and the hand is behind the part of his range that keeps going. The fold below is for that, not for the price.'
                      : decisive
                        ? priceLine
                        : 'Showdown equity, this street only — with betting to come you still have to realise it.'
                    : null
                  const stack = d.foldEquitySpot?.heroStack ?? null
                  const spot = [d.facing, d.opponents === 1 ? "heads-up" : `${d.opponents + 1}-way`].filter(Boolean).join(' · ')
                  const chart =
                    src === 'heuristic' && d.villainRange?.baseRange ? d.villainRange : null

                  const equityPop = (
                    <>
                      {vsRange && (
                        <span className="rp-pop-line">
                          <b>{(d.equityVsRange! * 100).toFixed(0)}%</b> vs {vsRange.name}
                          {d.committedOpponents > 1 ? ` +${d.committedOpponents - 1}` : ''}
                          {d.committedOpponents < d.opponents
                            ? ` · ${d.committedOpponents === 1 ? 'heads-up' : `${d.committedOpponents}-way`}`
                            : ''}
                        </span>
                      )}
                      {d.equity != null && (
                        <span className="rp-pop-line">
                          <b>{(d.equity * 100).toFixed(0)}%</b> vs {d.opponents} random
                        </span>
                      )}
                      {odds && (
                        <span className="rp-pop-line">
                          Call {amt(d.toCall)} more (your blind/bets already count) to win a {amt(finalPot)} pot → must win{' '}
                          <b>1 in {(finalPot / d.toCall).toFixed(1)}</b>.
                        </span>
                      )}
                    </>
                  )

                  return (
                    <>
                      <div className="rp-dspot">
                        <span className="rp-dspot-t">{spot}</span>
                        {d.solverVerdict ? (
                          <span className="rp-dsrc plain solved" title="Graded by the solve you ran on this decision">
                            Solver
                          </span>
                        ) : src === 'ev-estimate' && working.length > 0 ? (
                          <Tip label={<>{SOURCE_LABEL[src]} ⓘ</>} className="rp-dsrc" align="right">
                            {working.map((l, i) => (
                              <span key={i} className="rp-pop-line">{l}</span>
                            ))}
                          </Tip>
                        ) : chart ? (
                          // The chart is the point, not the word "Guideline": he
                          // found the label told him nothing on its own.
                          <Tip label={<><span className="rp-range-ico" aria-hidden>▦</span> Range</>} className="rp-dsrc rp-dsrc-range" align="right" wide>
                            <span className="rp-pop-k">{chart.name}</span>
                            <RangeChart range={chart.range} hero={heroLabel} />
                          </Tip>
                        ) : src === 'heuristic' ? null : (
                          // A guideline with nothing to show says nothing at all.
                          // EV estimate / solved / nash keep their label: those
                          // mean there is arithmetic behind the grade.
                          <span className={`rp-dsrc plain ${src}`} title={SOURCE_HELP[src]}>
                            {SOURCE_LABEL[src]}
                          </span>
                        )}
                        {/* The solver's view goes BESIDE the app's grade, never in
                            place of it: the pill above stays what the app said.
                            Quiet until the card is hovered or current, unless
                            it is already solved or open. */}
                        {hand && solvable(d, startable) && (() => {
                          const open = solveOpen.has(d.step)
                          const done = !solvedError && !!solvedSteps?.has(d.step)
                          return (
                            <button
                              type="button"
                              className={`rp-solvebtn${open ? ' on' : ''}${done ? ' done' : ''}${solvedError ? ' unchecked' : ''}`}
                              title={
                                solvedError
                                  ? `Couldn't check your saved solves (${solvedError}). Open it to look again.`
                                  : done
                                    ? 'Open the saved solve for this decision'
                                    : 'Run a postflop solver on this decision'
                              }
                              onClick={e => {
                                e.stopPropagation()
                                toggleSolve(d.step, !done)
                              }}
                            >
                              {open ? 'Hide solve' : solvedError ? 'Solve · unchecked' : done ? 'Solved ✓' : 'Solve'}
                            </button>
                          )
                        })()}
                      </div>

                      <div className="rp-dnums2">
                        <span>Pot<b>{amt(d.pot)}</b></span>
                        {odds ? (
                          <>
                            <span>To call<b>{amt(d.toCall)}</b></span>
                            <span>Need<b>{odds.pct.toFixed(0)}%</b></span>
                            {eqPct != null && (
                              <Tip label={<>You have<b>{eqPct.toFixed(0)}%</b></>} align="right">
                                {equityPop}
                              </Tip>
                            )}
                          </>
                        ) : (
                          <>
                            {stack != null && <span>Stack<b>{amt(stack)}</b></span>}
                            {eqPct != null && (
                              <Tip label={<>Equity<b>{eqPct.toFixed(0)}%</b></>} align="right">
                                {equityPop}
                              </Tip>
                            )}
                          </>
                        )}
                      </div>

                      {odds && eqPct != null && (
                        <div
                          className={`rp-pbar${decisive ? (clears ? ' ok' : ' ko') : ''}`}
                          title={`${decisive ? 'need' : 'price floor'} ${odds.pct.toFixed(0)}% · you have ${eqPct.toFixed(0)}%${
                            !decisive && eqPct > odds.pct
                              ? ' — past the price the equity is real but unrealised: betting still to come'
                              : ''
                          }`}
                        >
                          <span className="fill" style={{ width: `${Math.min(100, eqPct)}%` }} />
                          <span className="needle" style={{ left: `${Math.min(100, odds.pct)}%` }}>
                            <i>{decisive ? 'need' : 'price floor'} {odds.pct.toFixed(0)}%</i>
                          </span>
                        </div>
                      )}

                      <ReadLine d={d} />

                      {why && <div className={`rp-dwhy${clash ? ' clash' : ''}`}>{why}</div>}

                      {/* When a spot is genuinely solved, say what the decision
                          was worth — including when it was right. */}
                      {/* Graded by a solve he ran: what the solve said, and
                          the app's grade beside it — never silently replaced. */}
                      {d.solverVerdict && (() => {
                        const sv = d.solverVerdict
                        const took = VERB[actionKindOf(d.actionType, d.allIn)]
                        const freq = sv.heroFreq != null ? `${Math.round(sv.heroFreq * 100)}%` : null
                        const ok = d.verdict === 'good'
                        return (
                          <div className={`rp-evline ${ok ? 'ok' : 'ko'}`}>
                            {ok ? (
                              <>
                                <b>Solver: {took} was right.</b>
                                {freq ? <> It plays it <span className="mono">{freq}</span> with your hand.</> : null}
                              </>
                            ) : (
                              <>
                                <b>
                                  Solver: {sv.bestAction ?? 'another action'} was best
                                  {sv.evLossBb != null ? <> — yours gave up <span className="mono">{sv.evLossBb.toFixed(2)}bb</span></> : null}.
                                </b>
                                {freq ? <> It plays yours <span className="mono">{freq}</span>.</> : null}
                              </>
                            )}{' '}
                            The app graded this <b className={`rp-was ${sv.appVerdict}`}>{PILL[sv.appVerdict]}</b>.
                            {sv.estimatedFrom ? (
                              <> * Solved from the {sv.estimatedFrom}: both ranges there are the app's estimate, not solved.</>
                            ) : null}
                          </div>
                        )
                      })()}

                      {!d.solverVerdict && hasEV(d.solution) && (() => {
                        const took = actionKindOf(d.actionType, d.allIn)
                        const mine = d.solution.actions.find(a => a.action === took)
                        const best = bestAction(d.solution)
                        const alt = d.solution.actions.find(a => a.action !== took && a.ev != null)
                        if (!mine || mine.ev == null || !best) return null
                        const loss = Math.max(0, best.ev! - mine.ev)
                        // The same boundary the verdict was graded against, per
                        // source — a hard-coded 0.1 here would paint "cost you"
                        // across a decision the badge above it calls good.
                        const band = debatableBandFor(d.solution.source)
                        const bb = (n: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(2)}bb`
                        return (
                          <div className={`rp-evline ${loss < band ? 'ok' : 'ko'}`}>
                            {loss < band ? (
                              <>
                                <b>{VERB[took]} was right.</b>{' '}
                                {alt && (
                                  <>
                                    {VERB[alt.action]} was worth <span className="mono">{bb(alt.ev!)}</span>, yours{' '}
                                    <span className="mono">{bb(mine.ev)}</span>.
                                  </>
                                )}
                              </>
                            ) : (
                              <>
                                <b>Cost you <span className="mono">{loss.toFixed(2)}bb</span>.</b>{' '}
                                {VERB[best.action]} was worth <span className="mono">{bb(best.ev!)}</span>, yours{' '}
                                <span className="mono">{bb(mine.ev)}</span>.
                              </>
                            )}
                          </div>
                        )
                      })()}

                      {/* Never silent: the app's own grade stays on screen beside
                          the one he agreed to, with the coach's reason. */}
                      {d.coachVerdict && (
                        <div className="rp-evline rp-coachverdict">
                          <b>{byYou(d) ? 'Corrected by you' : 'Changed by your coach'}</b> on {d.coachVerdict.at} — the app graded this{' '}
                          <b className={`rp-was ${d.coachVerdict.appVerdict}`}>{PILL[d.coachVerdict.appVerdict]}</b>.{' '}
                          {byYou(d) ? '' : d.coachVerdict.why}
                        </div>
                      )}

                      {/* A `mixed` tone is the model declining to name a line;
                          its headline is a lean, and reads as one. */}
                      <div className={`rp-dverdict ${d.solverVerdict ? `${d.solverVerdict.appVerdict} app` : d.verdict}`}>
                        {/* The app's own reasoning stays, named as the app's
                            once a solve has graded the decision differently. */}
                        {d.solverVerdict && <span className="rp-dverdict-k">The app's estimate: </span>}
                        <b>{resolveAmounts(d.advice.headline, amt)}</b>
                        {keyLine && keyLine !== why ? <> {keyLine}</> : null}
                      </div>

                      {hand && solvable(d, startable) && solveOpen.has(d.step) && (
                        <DecisionSolve hand={hand} snaps={snaps} step={d.step} onChange={onSolvesChanged} autoRun={autoRun.has(d.step)} />
                      )}
                    </>
                  )
                })()}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

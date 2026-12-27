// One decision, solved on demand — on the solver server (or, if that cannot be
// reached, in his browser), on his tap.
//
// The same card in two places: under a decision in the replayer, and in a
// coach conversation when the coach offered a solve and he said yes. Both hand
// it a spot (src/lib/solveSpot.ts builds it; the coach's comes built by the
// same function on the server) and this does the rest:
//
//   a refusal        the reason, as a sentence — never an empty panel
//   a saved solve    shown at once, from his library (/api/solves)
//   nothing yet      a button — or, with `autoRun` (the replayer's Solve
//                    button on an unsolved decision), the solve starts at once.
//
// The solve is the app's maths, shown BESIDE the app's grade, never replacing
// it. What the solve assumed is on screen with it — the two ranges are models,
// the sizes a short list, and a tournament solve ignores payouts — because a
// solver number without its assumptions reads as more certain than it is.
//
// Every figure is read through src/lib/solveReading.ts, which the coach's
// read_solve also uses, so the card and the coach cannot quote different numbers.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { SolveRefusal, SolveSpot, SolverNodeAction, SolverResult } from '../lib/solverTypes'
import { isRefusal } from '../lib/solveSpot'
import { deleteSolve, fetchSolve, listSolves, saveSolve, type SolveSummary } from '../lib/solveLibrary'
import { announceSolveSaved } from '../lib/solveEvents'
import SolverCredit from './SolverCredit'
import { precisionPct, readSolveFor, sizesText, solveGrid, type SolveGridCell } from '../lib/solveReading'
import type { Game } from '../lib/gameFormat'
import type { SolverProgress } from '../lib/postflopSolver'
import '../styles/solve.css'

interface Props {
  spot: SolveSpot | SolveRefusal
  handId: string
  /** DecisionPoint.step — the snapshot index of his action */
  step: number
  game?: Game | null
  /** A solve was saved or deleted — for a marker elsewhere to catch up. */
  onLibraryChange?: () => void
  /**
   * Start folded to one line, from the hand's summaries, and read the full
   * result only on a tap. For a coach thread, where every past offer would
   * otherwise download its whole solve each time the thread is opened.
   */
  lazy?: boolean
  /**
   * A solve the coach started that had not landed when its turn ended: when
   * nothing is saved yet, the card picks the call up and polls it to the end
   * (the server saves it) instead of offering a fresh run.
   */
  resumeCall?: string
  /**
   * Start the solve as soon as the check finds nothing saved. Set only by the
   * replayer's Solve button on a decision not yet solved: he asked on 21 Dec
   * 2026 for one click, not "Solve" then "Solve this spot". A failed check
   * does not run, and neither does any later check (after a Stop, the button
   * is back).
   */
  autoRun?: boolean
}

type Progress = SolverProgress

type State =
  /** lazy: one line from the summaries; `summary` null = none saved, undefined = still looking */
  | { kind: 'folded'; summary?: SolveSummary | null; error?: string }
  | { kind: 'checking' }
  | { kind: 'check-failed'; message: string }
  | { kind: 'idle'; note?: string }
  | { kind: 'running'; progress: Progress | null; started: number }
  /** unreachable: the solver service could not be used, so the device is offered instead */
  | { kind: 'failed'; message: string; unreachable?: boolean }
  | { kind: 'done'; spot: SolveSpot; result: SolverResult; saved: 'saving' | 'saved' | 'stored' | { error: string }; note?: string }

/** Default stopping point, as in SolverInput: 0.5% of the starting pot. */
const TARGET_PCT = 0.5

const pct = (x: number) => `${Math.round(x * 100)}%`
const bb = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(2)}bb`

/** A colour per action: passive greens/blues, bets warming with size, all-in darkest. */
export function actionColors(actions: SolverNodeAction[]): string[] {
  const BETS = ['#e3b04b', '#e08a3c', '#d4643a', '#c2453f', '#a8324f']
  let b = 0
  return actions.map(a => {
    if (a.kind === 'fold') return '#5b7fbf'
    if (a.kind === 'check' || a.kind === 'call') return '#52a873'
    if (a.kind === 'allin') return '#8e2a55'
    return BETS[Math.min(b++, BETS.length - 1)]
  })
}

/** Combos a 169-grid square can hold: pairs 6, suited 4, offsuit 12. */
const fullWeight = (label: string) => (label.length === 2 ? 6 : label.endsWith('s') ? 4 : 12)

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export default function SolveSpotCard({ spot, handId, step, game = null, onLibraryChange, lazy = false, resumeCall, autoRun = false }: Props) {
  const refusal = isRefusal(spot) ? spot : null
  const key = refusal ? null : (spot as SolveSpot).key
  const [state, setState] = useState<State>(
    refusal ? { kind: 'idle' } : lazy ? { kind: 'folded' } : { kind: 'checking' }
  )
  const abort = useRef<AbortController | null>(null)
  const leaving = useRef(false)
  /** autoRun is spent by the first check that answers, whatever it found. */
  const autoRunPending = useRef(autoRun && !lazy)
  /** His library moved (saved or deleted): this card's owner, and the rest of the page — grades follow a solve. */
  const libraryChanged = () => {
    onLibraryChange?.()
    announceSolveSaved({ handId, step })
  }

  // The card going away stops watching. On the device that stops the solve too
  // (a hidden solve would hold the CPU for minutes with nothing on screen to
  // say why); on the solver server the solve he asked for carries on, and the
  // server saves it when it lands — only his Stop cancels it there.
  useEffect(
    () => () => {
      leaving.current = true
      abort.current?.abort()
    },
    []
  )

  /** Read one solve in full: this spot's, or (from the folded line) the saved one it found. */
  const check = (which: string | null = key) => {
    if (!which) return
    setState({ kind: 'checking' })
    fetchSolve(which).then(
      found => {
        const auto = autoRunPending.current && which === key
        autoRunPending.current = false
        if (found) setState({ kind: 'done', spot: found.spot, result: found.result, saved: 'stored' })
        // Not saved yet but the coach's solve is still running: pick it up.
        else if (resumeCall && which === key) void run(false, resumeCall)
        else if (auto) void run(false)
        else setState({ kind: 'idle' })
      },
      e => {
        autoRunPending.current = false
        setState({ kind: 'check-failed', message: errText(e) })
      }
    )
  }
  useEffect(() => {
    if (!key) return
    if (!lazy) return check()
    // Summaries only: a few hundred bytes, not the result.
    let alive = true
    setState({ kind: 'folded' })
    listSolves(handId).then(
      items => {
        if (!alive) return
        const mine = items.find(s => s.key === key) ?? items.find(s => s.step === step) ?? null
        if (!mine && resumeCall) {
          void run(false, resumeCall)
          return
        }
        setState(s => (s.kind === 'folded' ? { kind: 'folded', summary: mine } : s))
      },
      e => alive && setState(s => (s.kind === 'folded' ? { kind: 'folded', error: errText(e) } : s))
    )
    return () => {
      alive = false
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Stopped part-way. On the device nothing was saved. On the solver server it
   * may have finished — and been saved there — before the stop reached it, so
   * look rather than assume.
   */
  const afterStop = async (onDevice: boolean) => {
    if (onDevice || !key) {
      setState({ kind: 'idle', note: 'Stopped. Nothing was saved.' })
      return
    }
    setState({ kind: 'checking' })
    try {
      const found = await fetchSolve(key)
      if (found) {
        setState({ kind: 'done', spot: found.spot, result: found.result, saved: 'stored', note: 'Stopped — but the solver had already finished, and it is saved.' })
        libraryChanged()
      } else setState({ kind: 'idle', note: 'Stopped. Nothing was saved.' })
    } catch (e) {
      setState({ kind: 'idle', note: `Stopped. Could not check whether the solver had already saved it: ${errText(e)}` })
    }
  }

  if (refusal) {
    return (
      <div className="sv-card sv-refused" onClick={e => e.stopPropagation()}>
        <b>Can't solve this spot.</b> {refusal.message}
      </div>
    )
  }
  const sp = spot as SolveSpot

  /**
   * Solve it. By default on the solver service, which also SAVES it (server
   * side) — so that path never posts the result back. `onDevice` runs the
   * in-browser solver instead and saves from here, as before.
   */
  const run = async (onDevice = false, callId?: string) => {
    abort.current?.abort()
    const ac = new AbortController()
    abort.current = ac
    setState({ kind: 'running', progress: null, started: Date.now() })
    const onProgress = (p: Progress) => {
      if (!ac.signal.aborted) setState(s => (s.kind === 'running' ? { ...s, progress: p } : s))
    }
    let result: SolverResult
    // Filled by the server's answer on the remote path (a box: TS cannot see a callback assign).
    const kept: { saved: Extract<State, { kind: 'done' }>['saved'] } = { saved: 'saving' }
    try {
      if (onDevice) {
        const { solve } = await import('../lib/postflopSolver')
        result = await solve(sp.input, { signal: ac.signal, onProgress })
      } else {
        const { solveRemote } = await import('../lib/remoteSolver')
        result = await solveRemote(sp.input, {
          signal: ac.signal,
          onProgress,
          record: { handId, step, game, spot: sp },
          callId,
          cancelOnAbort: () => !leaving.current,
          onSaved: o => {
            kept.saved = 'summary' in o ? 'saved' : { error: o.error }
          },
        })
      }
    } catch (e) {
      if (leaving.current) return
      if (ac.signal.aborted) {
        await afterStop(onDevice)
        return
      }
      // Picking up the coach's solve, and the server no longer has it.
      const gone = callId && /no solve with that id/.test(errText(e))
      setState({ kind: 'failed', message: gone ? 'This solve is no longer on the solver server, and it was not saved. Run it again to see it.' : errText(e), unreachable: !!(e as { unreachable?: boolean })?.unreachable })
      return
    } finally {
      if (abort.current === ac) abort.current = null
    }
    if (!onDevice) {
      setState({ kind: 'done', spot: sp, result, saved: kept.saved })
      if (kept.saved === 'saved') libraryChanged()
      return
    }
    setState({ kind: 'done', spot: sp, result, saved: 'saving' })
    try {
      await saveSolve({ handId, step, game, spot: sp, result })
      setState(s => (s.kind === 'done' && s.result === result ? { ...s, saved: 'saved' } : s))
      libraryChanged()
    } catch (e) {
      setState(s => (s.kind === 'done' && s.result === result ? { ...s, saved: { error: errText(e) } } : s))
    }
  }

  const stop = () => abort.current?.abort()

  return (
    <div className="sv-card" onClick={e => e.stopPropagation()}>
      <div className="sv-head">
        {/* The credits and the source of the build: hover the word (AGPL — see SolverCredit). */}
        <span className="sv-title">
          <SolverCredit>Solver</SolverCredit>
        </span>
        {sp.chipEvOnly && (
          <span className="sv-chipev" title="Tournament hand: the solve counts chips and ignores payouts. Near the bubble or a pay jump it can be wrong.">
            Chip EV only — ignores payouts
          </span>
        )}
        {sp.startStreet && (
          <span className="sv-chipev" title={sp.startNote}>
            Started at the {sp.startStreet} · ranges estimated
          </span>
        )}
      </div>

      {state.kind === 'folded' && (
        <div className="sv-folded">
          <span className={state.error ? 'sv-error' : 'sv-muted'}>
            {state.error
              ? `Could not check for a saved solve: ${state.error}`
              : state.summary === undefined
                ? 'Looking for a saved solve…'
                : state.summary === null
                  ? 'Not solved yet.'
                  : `Solved: you ${state.summary.heroAction}, solver ${state.summary.bestAction ?? '—'}` +
                    (state.summary.evLossBb == null
                      ? ''
                      : state.summary.evLossBb < 0.005
                        ? ' · nothing given up'
                        : ` · −${state.summary.evLossBb.toFixed(2)}bb`)}
          </span>
          <button className="sv-btn sv-go" onClick={() => (state.summary === null ? run() : check(state.summary?.key ?? key))}>
            {state.summary === null ? 'Solve this spot' : 'Show the solve'}
          </button>
        </div>
      )}

      {state.kind === 'checking' && <div className="sv-muted">Looking for a saved solve…</div>}

      {state.kind === 'check-failed' && (
        <div className="sv-error">
          {state.message}{' '}
          <button className="sv-btn" onClick={() => check()}>Try again</button>{' '}
          <button className="sv-btn" onClick={() => run()}>Solve anyway</button>
        </div>
      )}

      {(state.kind === 'idle' || state.kind === 'failed') && (
        <div className="sv-start">
          {state.kind === 'failed' && (
            <div className="sv-error">
              {state.unreachable ? "The solver server can't be used right now: " : 'The solve failed: '}
              {state.message}
            </div>
          )}
          {state.kind === 'idle' && state.note && <div className="sv-muted">{state.note}</div>}
          <button className="sv-btn sv-go" onClick={() => run()}>
            {state.kind === 'failed' ? 'Try again' : 'Solve this spot'}
          </button>
          {state.kind === 'failed' && state.unreachable && (
            <button className="sv-btn" onClick={() => run(true)}>Solve on this device instead</button>
          )}
          <div className="sv-muted small">
            {state.kind === 'failed' && state.unreachable
              ? 'On this device it takes seconds for a short stack and several minutes for a deep flop, and keeps the device busy.'
              : 'Runs on the solver server: seconds for a short stack, about a minute for a deep flop. Saved to your solved spots.'}
          </div>
        </div>
      )}

      {state.kind === 'running' && <Running state={state} startingPot={sp.input.startingPot} onStop={stop} />}

      {state.kind === 'done' && (
        <>
          {state.note && <div className="sv-muted">{state.note}</div>}
          <SolveResultView
            spot={state.spot}
            result={state.result}
            saved={state.saved}
            onResolve={() => run()}
            onDeleted={() => {
              setState({ kind: 'idle', note: 'Deleted from your solved spots.' })
              libraryChanged()
            }}
          />
        </>
      )}
    </div>
  )
}

function Running({
  state,
  startingPot,
  onStop,
}: {
  state: Extract<State, { kind: 'running' }>
  startingPot: number
  onStop: () => void
}) {
  const p = state.progress
  const prec = p ? precisionPct(p.exploitability, startingPot) : NaN
  const target = p && p.target > 0 ? precisionPct(p.target, startingPot) : TARGET_PCT
  // Precision falls towards the target; the bar fills as it gets there.
  const fill = Number.isFinite(prec) ? Math.max(3, Math.min(100, (target / Math.max(prec, target)) * 100)) : 3
  const phase =
    !p || p.phase === 'loading'
      ? 'Loading the solver…'
      : p.phase === 'building'
        ? 'Building the game tree…'
        : p.phase === 'reading'
          ? 'Reading the result…'
          : null
  return (
    <div className="sv-running">
      <div className="sv-bar">
        <div className="sv-bar-fill" style={{ width: `${fill}%` }} />
      </div>
      <div className="sv-run-line">
        <span>
          {p && !phase ? (
            <>
              Precision <b className="mono">{Number.isFinite(prec) ? `${prec.toFixed(2)}%` : '—'}</b> of the pot
              <span className="sv-muted">
                {' '}→ aiming for {+target.toFixed(2)}% · {p.iteration} rounds
              </span>
            </>
          ) : (
            phase
          )}
        </span>
        <button className="sv-btn" onClick={onStop}>Stop</button>
      </div>
    </div>
  )
}

function SolveResultView({
  spot,
  result,
  saved,
  onResolve,
  onDeleted,
}: {
  spot: SolveSpot
  result: SolverResult
  saved: Extract<State, { kind: 'done' }>['saved']
  onResolve: () => void
  onDeleted: () => void
}) {
  const r = useMemo(() => readSolveFor(spot, result), [spot, result])
  const colors = useMemo(() => actionColors(result.node.actions), [result])
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const remove = async () => {
    try {
      await deleteSolve(spot.key)
      onDeleted()
    } catch (e) {
      setDeleteError(errText(e))
    }
  }

  const heroFreq = r.hero && r.heroIndex >= 0 ? r.hero.freq[r.heroIndex] : null
  const verdict = !r.hero ? (
    <>
      <b>Your exact hand never reaches this spot in the solve.</b> It starts in your range (the app puts it there on
      purpose), but on an earlier street of this hand the solver plays it differently from how you did — so by now it
      carries no weight, and the solve can't grade this decision for your hand. Where you left the solver's line is
      earlier: solve your first decision in this hand to see it. The whole range below still shows how this spot is
      played.
    </>
  ) : r.heroIndex < 0 ? (
    <>What you did is not one of the options in the tree, so what it gave up can't be measured.</>
  ) : r.mixed && r.bestIndex !== r.heroIndex ? (
    <>
      <b>Mixed, both fine.</b> The solver plays {r.actions[r.heroIndex]} {pct(heroFreq!)} of the time with this hand.
    </>
  ) : r.givenUpBb != null && r.givenUpBb < 0.005 ? (
    <>
      <b>The solver's choice too.</b>
    </>
  ) : (
    <>
      <b>
        Gave up <span className="mono">{r.givenUpBb!.toFixed(2)}bb</span>
      </b>{' '}
      against {r.bestAction}.
    </>
  )

  return (
    <div className="sv-result">
      <section className="sv-sec">
        <h5>Your hand · {spot.heroCombo}</h5>
        <div className={`sv-verdict ${r.hero && r.heroIndex >= 0 && (r.givenUpBb ?? 0) >= 0.005 && !r.mixed ? 'ko' : 'ok'}`}>
          {verdict}
        </div>
        {r.hero && (
          <table className="sv-acts">
            <tbody>
              {r.actions.map((a, i) => (
                <tr key={i} className={i === r.heroIndex ? 'you' : undefined}>
                  <td>
                    <i className="sv-dot" style={{ background: colors[i] }} />
                    {a}
                    {i === r.heroIndex && <span className="sv-tag">you</span>}
                    {i === r.bestIndex && <span className="sv-tag best">best</span>}
                  </td>
                  <td className="mono">{pct(r.hero!.freq[i])}</td>
                  <td className="mono">{bb(r.hero!.ev[i])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="sv-sec">
        <h5>The whole range</h5>
        <div className="sv-stack" role="img" aria-label={r.actions.map((a, i) => `${a} ${pct(r.overall[i] ?? 0)}`).join(', ')}>
          {r.actions.map((a, i) =>
            (r.overall[i] ?? 0) > 0 ? (
              <div key={i} style={{ width: `${(r.overall[i] ?? 0) * 100}%`, background: colors[i] }} title={`${a} ${pct(r.overall[i])}`} />
            ) : null
          )}
        </div>
        <div className="sv-legend">
          {r.actions.map((a, i) => (
            <span key={i}>
              <i className="sv-dot" style={{ background: colors[i] }} />
              {a} <b className="mono">{pct(r.overall[i] ?? 0)}</b>
            </span>
          ))}
        </div>
      </section>

      <StrategyGrid result={result} colors={colors} heroCombo={spot.heroCombo} actions={r.actions} />

      <section className="sv-sec sv-assume">
        <h5>What the solve assumed</h5>
        <ul>
          <li>
            <span className="k">Out of position:</span> {spot.provenance.oop}
          </li>
          <li>
            <span className="k">In position:</span> {spot.provenance.ip}
          </li>
          {spot.startNote && <li className="sv-approx">{spot.startNote}.</li>}
          <li>
            <span className="k">Pot at the {spot.startStreet ?? 'flop'}</span> <span className="mono">{spot.input.startingPot}bb</span> ·{' '}
            <span className="k">stack behind</span> <span className="mono">{spot.input.effectiveStack}bb</span>
          </li>
          <li>
            <span className="k">Bet sizes in the tree:</span>
            <ul className="sv-sizes">
              {sizesText(spot.input.sizes).map(l => (
                <li key={l} className="mono">{l}</li>
              ))}
            </ul>
          </li>
          {r.approximations.map(a => (
            <li key={a} className="sv-approx">{a}</li>
          ))}
          <li>
            <span className="k">Precision reached:</span>{' '}
            {Number.isFinite(r.precisionPct) ? `within ${r.precisionPct.toFixed(2)}% of the pot` : 'unknown'} ·{' '}
            {result.iterations} rounds{result.ms ? ` · ${(result.ms / 1000).toFixed(1)}s` : ''}
          </li>
          {spot.chipEvOnly && (
            <li className="sv-approx">Chip EV only — payouts are ignored, so near the bubble or a pay jump it can be wrong.</li>
          )}
        </ul>
      </section>

      <div className="sv-foot">
        {saved === 'saving' && <span className="sv-muted">Saving to your solved spots…</span>}
        {saved === 'saved' && <span className="sv-muted">Saved to your solved spots.</span>}
        {typeof saved === 'object' && <span className="sv-error">Not saved: {saved.error}</span>}
        <span className="sv-spacer" />
        <button className="sv-btn" onClick={onResolve} title="Run this solve again from scratch">
          Re-solve
        </button>
        {saved !== 'saving' && typeof saved !== 'object' && (
          confirmDelete ? (
            <>
              <button className="sv-btn danger" onClick={remove}>Yes, delete</button>
              <button className="sv-btn" onClick={() => setConfirmDelete(false)}>Keep</button>
            </>
          ) : (
            <button className="sv-btn" onClick={() => setConfirmDelete(true)}>Delete</button>
          )
        )}
      </div>
      {deleteError && <div className="sv-error">{deleteError}</div>}
    </div>
  )
}

function StrategyGrid({
  result,
  colors,
  heroCombo,
  actions,
}: {
  result: SolverResult
  colors: string[]
  heroCombo: string
  actions: string[]
}) {
  const grid = useMemo(() => solveGrid(result), [result])
  // Collapsed on a phone: 169 squares is a screen of its own there.
  const [open, setOpen] = useState(() => typeof window === 'undefined' || !window.matchMedia?.('(max-width: 860px)').matches)
  const [picked, setPicked] = useState<SolveGridCell | null>(null)
  /**
   * The square under the mouse, and where its card goes: centred over the
   * square, kept inside the grid, below it for the top rows. Instant, unlike
   * the browser's own tooltip this replaced (a second's delay, plain text).
   * Mouse only — on a phone the tap-to-open table does this job.
   */
  const [hover, setHover] = useState<{ cell: SolveGridCell; left: number; top: number; below: boolean } | null>(null)
  const gridBox = useRef<HTMLDivElement>(null)
  const showHover = (c: SolveGridCell, el: HTMLElement) => {
    const box = gridBox.current
    if (!box) return
    const W = 250
    const left = Math.max(0, Math.min(box.clientWidth - W, el.offsetLeft + el.offsetWidth / 2 - W / 2))
    const below = el.offsetTop < 130
    setHover({ cell: c, left, top: below ? el.offsetTop + el.offsetHeight + 6 : el.offsetTop - 6, below })
  }
  const who = result.node.player === 'oop' ? 'out of position' : 'in position'
  const heroLabel = useMemo(() => {
    for (const row of grid) for (const c of row) if (c.combos.some(x => x.combo === heroCombo)) return c.label
    return null
  }, [grid, heroCombo])

  const bg = (c: SolveGridCell) => {
    if (!c.weight || !c.mix.length) return undefined
    let at = 0
    const stops = c.mix.map((f, i) => {
      const from = at
      at += f * 100
      return `${colors[i]} ${from}% ${at}%`
    })
    return `linear-gradient(90deg, ${stops.join(', ')})`
  }

  return (
    <section className="sv-sec">
      <button className="sv-toggle" onClick={() => setOpen(o => !o)}>
        {open ? '▾' : '▸'} Strategy for the whole range ({who})
      </button>
      {open && (
        <>
          <div className="sv-grid" ref={gridBox} onMouseLeave={() => setHover(null)}>
            {grid.flat().map(c => (
              <button
                key={c.label}
                onMouseEnter={e => showHover(c, e.currentTarget)}
                className={`sv-cell${c.label === heroLabel ? ' hero' : ''}${picked?.label === c.label ? ' on' : ''}${c.weight ? '' : ' empty'}`}
                style={{ background: bg(c), opacity: c.weight ? 0.35 + 0.65 * Math.min(1, c.weight / fullWeight(c.label)) : 1 }}
                onClick={() => setPicked(p => (p?.label === c.label ? null : c))}
                aria-label={c.weight ? `${c.label}: ${actions.map((a, i) => `${a} ${pct(c.mix[i] ?? 0)}`).join(', ')}` : `${c.label}: not in the range`}
              >
                {c.label}
              </button>
            ))}
            {hover && (
              <div
                className={`sv-hover${hover.below ? ' below' : ''}`}
                style={{ left: hover.left, top: hover.top }}
                aria-hidden="true"
              >
                <div className="sv-hover-h">
                  <b>{hover.cell.label}</b>
                  <span className="sv-muted">
                    {hover.cell.weight
                      ? ` · ${hover.cell.inRange} combo${hover.cell.inRange === 1 ? '' : 's'} in range`
                      : ' · not in the range here'}
                    {hover.cell.label === heroLabel ? ' · your hand' : ''}
                  </span>
                </div>
                {hover.cell.weight > 0 &&
                  actions.map((a, i) => {
                    const f = hover.cell.mix[i] ?? 0
                    const ev = hover.cell.evMix?.[i]
                    return (
                      <div key={i} className={`sv-hover-row${f < 0.005 ? ' off' : ''}`}>
                        <i className="sv-dot" style={{ background: colors[i] }} />
                        <span className="nm">{a}</span>
                        <span className="bar">
                          <span style={{ width: `${f * 100}%`, background: colors[i] }} />
                        </span>
                        <span className="mono pc">{pct(f)}</span>
                        <span className="mono ev">{ev != null ? bb(ev) : ''}</span>
                      </div>
                    )
                  })}
              </div>
            )}
          </div>
          <div className="sv-muted small">Fainter squares are hands the range holds less of. Tap one for its combos.</div>
          {picked && (
            <div className="sv-combos">
              <h6>{picked.label}</h6>
              {picked.combos.filter(x => x.weight > 0 || x.combo === heroCombo).length === 0 ? (
                <div className="sv-muted">Not in the range at this point.</div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Combo</th>
                      {actions.map((a, i) => (
                        <th key={i}>
                          <i className="sv-dot" style={{ background: colors[i] }} />
                          {a}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {picked.combos
                      .filter(x => x.weight > 0 || x.combo === heroCombo)
                      .map(x => (
                        <tr key={x.combo} className={x.combo === heroCombo ? 'you' : undefined}>
                          <td className="mono">
                            {x.combo}
                            {x.combo === heroCombo && <span className="sv-tag">you</span>}
                          </td>
                          {actions.map((_, i) => (
                            <td key={i} className="mono">
                              {pct(x.freq[i] ?? 0)}
                              {x.ev && <span className="sv-ev"> {bb(x.ev[i])}</span>}
                            </td>
                          ))}
                        </tr>
                      ))}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}

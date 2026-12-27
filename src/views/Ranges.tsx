// Preflop, at two different levels of confidence — and the page says which.
//
// JAM / FOLD is the real one. Table size, seat, stack and ante go into the app's
// own equilibrium solver and what comes back is a strategy with an EV attached
// to every hand: how often it jams, and what jamming is worth in big blinds. It
// is computed for the spot on screen, not looked up, so it covers 3-handed and
// 10-handed alike — nothing had to be written down in advance for a seat to have
// an answer.
//
// OPENING CHARTS is the old page, kept and labelled. Those are hand-entered
// opening ranges with no EV behind them, they exist for 6-max and 8-max only,
// and rather than invent the missing ones the page says they are missing. That
// distinction is the app's oldest rule: a verdict carries its source, and a
// chart opinion and a solve are not the same thing wearing different colours.
//
// Layout (design "Ranges"): table setup on the left, the 169 squares in the
// middle, the picked hand and the range's size on the right. The squares never
// leave the page while a setting changes — while a spot is being solved they
// are drawn empty, because showing the previous spot's answer under this
// spot's controls is the one outcome worse than waiting.
import { useEffect, useMemo, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import RangeGrid from '../components/RangeGrid'
import RangeMatrix, { type MatrixMode } from '../components/RangeMatrix'
import CardGlyph from '../components/CardGlyph'
import { OPEN_RANGES, BB_DEFEND_VS_BTN, BB_3BET_VS_BTN, cachedRange, type OpenPos } from '../lib/gto'
import {
  MAX_JAM_BB,
  TABLE_SIZES,
  describeSpot,
  jammableSeats,
  rangeScope,
  seatLadder,
  type AnteStyle,
  type RangeParams,
  type RangeSolution,
  type TableSize,
} from '../lib/rangeSpot'
import { solved } from '../lib/rangeSolver'
import '../styles/ranges.css'

interface Props {
  /** Start a conversation about the spot on screen. Absent when there is no dock. */
  onCoach?: (scope: string) => void
}

type Tab = 'solved' | 'charts'

/** Which seats a hand-entered opening chart actually exists for. */
const CHARTED: TableSize[] = [6, 8]

const CHART_LADDER: Record<6 | 8, { pos: OpenPos; label: string }[]> = {
  6: [
    { pos: 'LJ', label: 'UTG' },
    { pos: 'HJ', label: 'HJ' },
    { pos: 'CO', label: 'CO' },
    { pos: 'BTN', label: 'BTN' },
    { pos: 'SB', label: 'SB' },
  ],
  8: [
    { pos: 'UTG', label: 'UTG' },
    { pos: 'UTG+1', label: 'UTG+1' },
    { pos: 'LJ', label: 'LJ' },
    { pos: 'HJ', label: 'HJ' },
    { pos: 'CO', label: 'CO' },
    { pos: 'BTN', label: 'BTN' },
    { pos: 'SB', label: 'SB' },
  ],
}

/**
 * The ante presets, in the words a player uses.
 *
 * Antes are not decoration here: they are dead money the jammer wins uncontested,
 * so they move a jamming range by a lot. A big-blind ante is deliberately its own
 * option rather than "the same thing divided" — it sits in front of one player,
 * and that player's calling range is the one being widened.
 */
const ANTES: { key: string; style: AnteStyle; ante: number; label: string; note: string }[] = [
  { key: 'none', style: 'none', ante: 0, label: 'No ante', note: 'early levels, and cash' },
  { key: 'each-125', style: 'each', ante: 0.125, label: '12.5% each', note: 'the classic ante structure' },
  { key: 'each-25', style: 'each', ante: 0.25, label: '25% each', note: 'late, and turbos' },
  { key: 'bb-1', style: 'bb', ante: 1, label: '1bb from BB', note: 'the modern big-blind ante' },
]

const DEPTHS = [5, 8, 10, 12, 15, 20, 25]
/** The stack slider: any depth the solver takes, up to where jamming stops being the game. */
const MIN_BB = 1
const STEP_BB = 0.5

// ——— hands as combinations ———

const SUITS = ['s', 'h', 'c', 'd'] as const

/** Every two-card combination a 169-label stands for: 6 for a pair, 4 suited, 12 offsuit. */
function combosOf(label: string): [string, string][] {
  const a = label[0]
  const b = label[1]
  const out: [string, string][] = []
  if (label.length === 2) {
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) out.push([a + SUITS[i], b + SUITS[j]])
  } else if (label[2] === 's') {
    for (const s of SUITS) out.push([a + s, b + s])
  } else {
    for (const s of SUITS) for (const t of SUITS) if (s !== t) out.push([a + s, b + t])
  }
  return out
}

const comboCount = (label: string) => (label.length === 2 ? 6 : label[2] === 's' ? 4 : 12)
const kindOf = (label: string) => (label.length === 2 ? 'Pair' : label[2] === 's' ? 'Suited' : 'Offsuit')

const ALL_LABELS = (() => {
  const ranks = 'AKQJT98765432'
  const out: string[] = []
  for (let i = 0; i < 13; i++)
    for (let j = 0; j < 13; j++)
      out.push(i === j ? ranks[i] + ranks[j] : i < j ? ranks[i] + ranks[j] + 's' : ranks[j] + ranks[i] + 'o')
  return out
})()

/** Share of the 1,326 starting combinations a set of frequencies covers. */
function weightedPct(freqOf: (label: string) => number): number {
  let n = 0
  for (const l of ALL_LABELS) n += freqOf(l) * comboCount(l)
  return (n / 1326) * 100
}

export default function Ranges({ onCoach }: Props) {
  // Opening charts first: reviewing what to open from each seat is what he
  // comes here for most; jam/fold is one click away.
  const [tab, setTab] = useState<Tab>('charts')
  /** The hand inspected on the right; one pick serves both views. */
  const [picked, setPicked] = useState('KQs')

  return (
    <div className="rv">
      <header className="rv-head">
        <div>
          <h1>Ranges</h1>
          <p>Select a starting hand to inspect its combinations and strategy.</p>
        </div>
        <div className="rv-switch" role="tablist" aria-label="Which ranges">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'solved'}
            className={tab === 'solved' ? 'on' : ''}
            onClick={() => setTab('solved')}
            title="Solved for the spot: real EV, any table size"
          >
            Jam / fold
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'charts'}
            className={tab === 'charts' ? 'on' : ''}
            onClick={() => setTab('charts')}
            title="Hand-entered opening charts, 6 and 8 players, no EV"
          >
            Opening charts
          </button>
        </div>
      </header>

      {tab === 'solved' ? (
        <Solved onCoach={onCoach} picked={picked} onPick={setPicked} onStudy={() => setTab('charts')} />
      ) : (
        <Charts picked={picked} onPick={setPicked} />
      )}
    </div>
  )
}

// ——— the solved spot ———

function Solved({
  onCoach,
  picked,
  onPick,
  onStudy,
}: {
  onCoach?: (scope: string) => void
  picked: string
  onPick: (label: string) => void
  onStudy: () => void
}) {
  const [seats, setSeats] = useState<TableSize>(6)
  const [seat, setSeat] = useState('BTN')
  const [bb, setBb] = useState(12)
  const [antePreset, setAntePreset] = useState('each-125')
  const [mode, setMode] = useState<MatrixMode>('freq')
  /** null = hero's own jamming range; otherwise the seat whose call we are showing. */
  const [showing, setShowing] = useState<string | null>(null)

  const ante = ANTES.find(a => a.key === antePreset) ?? ANTES[1]
  const ladder = jammableSeats(seats)
  // Changing table size can strand the seat: there is no UTG+2 at six-handed.
  const here = ladder.includes(seat) ? seat : ladder[ladder.length - 1]

  const params: RangeParams = useMemo(
    () => ({ seats, seat: here, bb, anteStyle: ante.style, ante: ante.ante }),
    [seats, here, bb, ante.style, ante.ante]
  )

  const [solution, setSolution] = useState<RangeSolution | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    setBusy(true)
    setError(null)
    solved(params)
      .then(s => {
        if (!alive) return
        setSolution(s)
        setBusy(false)
      })
      .catch(e => {
        if (!alive) return
        // Said out loud. A grid that silently keeps showing the last spot's
        // answer under this spot's heading is the worst outcome available.
        setError(e instanceof Error ? e.message : String(e))
        setSolution(null)
        setBusy(false)
      })
    return () => {
      alive = false
    }
  }, [params])

  // Only a solution for THIS spot is ever drawn.
  const current = solution && !busy && !error ? solution : null
  // A caller that does not exist at this table size — SB is not behind the SB.
  const callers = current?.calls ?? []
  const viewing = showing && callers.some(c => c.seat === showing) ? showing : null
  const cells = viewing ? callers.find(c => c.seat === viewing)!.cells : current?.cells ?? []
  const verb = viewing ? 'calls' : 'jams'
  const cell = cells.find(c => c.label === picked) ?? null
  // The solver's own figure (share of all 1,326 combinations), not recounted here.
  const rangePct = current ? (viewing ? callers.find(c => c.seat === viewing)!.pct : current.shovePct) : null
  const scope = rangeScope(params)
  // The caller tabs stay on screen while the next spot solves, so the bar does
  // not reflow; they are disabled until the answer is for this spot.
  const callerSeats = (current ?? solution)?.calls.map(c => c.seat) ?? []

  return (
    <>
      <div className="rv-wrap">
        <section className="rv-card rv-setup" aria-label="Table setup">
          <h2>Table setup</h2>
          <SeatTable
            ladder={seatLadder(seats)}
            hero={here}
            pickable={ladder}
            onPick={s => {
              setSeat(s)
              setShowing(null)
            }}
            big={`${bb} bb`}
            small="Effective stack"
          />

          <Control label="Players">
            {TABLE_SIZES.map(n => (
              <Seg key={n} on={seats === n} onClick={() => setSeats(n)}>
                {n}
              </Seg>
            ))}
          </Control>

          <Control label="Your seat">
            {ladder.map(s => (
              <Seg
                key={s}
                on={here === s}
                onClick={() => {
                  setSeat(s)
                  setShowing(null)
                }}
              >
                {s}
              </Seg>
            ))}
          </Control>

          <Control label="Effective stack (bb)" className="stacks">
            {DEPTHS.map(d => (
              <Seg key={d} on={bb === d} onClick={() => setBb(d)}>
                {d}
              </Seg>
            ))}
          </Control>
          <StackSlider value={bb} onCommit={setBb} />

          <Control label="Antes">
            {ANTES.map(a => (
              <Seg key={a.key} on={antePreset === a.key} onClick={() => setAntePreset(a.key)} title={a.note}>
                {a.label}
              </Seg>
            ))}
          </Control>

          <div className="rv-source">
            {error ? (
              <>
                <b className="bad">Could not solve this spot</b>
                <p>{error} — the squares stay empty rather than show the previous spot.</p>
              </>
            ) : busy || !solution ? (
              <Solving seats={seats} />
            ) : solution.converged ? (
              <>
                <b>Solver result</b>
                <p>
                  Computed with Snapfold’s push/fold solver for this spot ({describeSpot(params)}), in{' '}
                  {solution.iterations} rounds.
                </p>
              </>
            ) : (
              <>
                <b className="warn">Solver estimate</b>
                <p>
                  {describeSpot(params)}: this run stopped at {solution.iterations} rounds without fully settling.
                  Treat hands near the edge of the range as approximate.
                </p>
              </>
            )}
          </div>
        </section>

        <section className="rv-matrixcol" aria-label="Range">
          <div className="rv-matrixbar">
            <div className="rv-seg" role="tablist" aria-label="Whose range">
              <Seg on={!viewing} onClick={() => setShowing(null)} role="tab">
                {here} jams
              </Seg>
              {callerSeats.map(s => (
                <Seg key={s} on={viewing === s} onClick={() => setShowing(s)} disabled={!current} role="tab">
                  {s} calls
                </Seg>
              ))}
            </div>
            <div className="rv-seg" role="tablist" aria-label="What the squares show">
              <Seg on={mode === 'freq'} onClick={() => setMode('freq')} role="tab" title="How often the hand plays">
                Frequency
              </Seg>
              <Seg
                on={mode === 'ev'}
                onClick={() => setMode('ev')}
                role="tab"
                title="What playing it is worth, in big blinds, against folding"
              >
                EV
              </Seg>
            </div>
          </div>

          <div className={`rv-matrix${current ? '' : ' waiting'}`}>
            <RangeMatrix
              cells={cells}
              mode={mode}
              blank={!current}
              highlight={picked}
              onPick={c => onPick(c.label)}
              verb={verb}
            />
          </div>

          <div className="rv-legend-bar" aria-hidden="true">
            {mode === 'freq' ? (
              <>
                <span>Fold</span>
                <i className="freq" />
                <span>{viewing ? 'Call' : 'Jam'}</span>
              </>
            ) : (
              <>
                <span>−2 bb</span>
                <i className="ev" />
                <span>+2 bb</span>
              </>
            )}
          </div>

          {current && (
            <p className="rv-summary">
              {viewing ? (
                <>
                  <b>{viewing}</b> calls your jam with <b>{callers.find(c => c.seat === viewing)!.pct.toFixed(1)}%</b> of
                  hands. The EV shown is what <b>calling</b> is worth to {viewing}, not to you.
                </>
              ) : (
                <>
                  {mode === 'ev'
                    ? 'Green is chips won by jamming instead of folding; red is chips lost.'
                    : 'A half-lit square is a hand the equilibrium genuinely splits; the number in it is how often it jams.'}
                </>
              )}
            </p>
          )}
        </section>

        <aside className="rv-side" aria-label="Selected hand">
          <section className="rv-card rv-inspect">
            <div className="rv-inspect-head">
              <b className="rv-handname">{picked}</b>
              {cell && (
                <span className={`rv-tag${cell.freq <= 0.005 ? ' neutral' : ''}`}>
                  {actionTag(cell.freq, viewing ? 'Call' : 'Jam')}
                </span>
              )}
            </div>
            <p className="rv-kind">
              {kindOf(picked)} · {comboCount(picked)} combinations
            </p>
            <Combos label={picked} />
            {cell ? (
              <>
                <div className="rv-row">
                  <span>{viewing ? 'Call' : 'Jam'} frequency</span>
                  <b>{Math.round(cell.freq * 100)}%</b>
                </div>
                <div className="rv-bar">
                  <i style={{ width: `${cell.freq * 100}%` }} />
                </div>
                <div className="rv-row ev">
                  <span>
                    EV vs. folding{viewing ? `, to ${viewing}` : ''}
                  </span>
                  <b className={cell.ev >= 0 ? 'pos' : 'neg'}>
                    {cell.ev >= 0 ? '+' : '−'}
                    {Math.abs(cell.ev).toFixed(2)} bb
                  </b>
                </div>
              </>
            ) : (
              <p className="rv-note">{error ? 'No answer for this spot.' : 'Solving this spot…'}</p>
            )}
          </section>

          <section className="rv-card rv-rangecard">
            <div className="rv-kicker">{viewing ? `${viewing} calling range` : 'Jam range'}</div>
            <div className="rv-rstat">{rangePct != null ? `${rangePct.toFixed(rangePct < 10 ? 1 : 0)}%` : '—'}</div>
            <div className="rv-bar">
              <i style={{ width: `${rangePct ?? 0}%` }} />
            </div>
            <p className="rv-note">Weighted by the number of combinations in each of the 169 starting hands.</p>
          </section>

          {onCoach && (
            <button type="button" className="rv-link" onClick={() => onCoach(scope)}>
              Discuss this spot with the coach <span aria-hidden="true">→</span>
            </button>
          )}
          <button type="button" className="rv-link quiet" onClick={onStudy}>
            Study opening ranges <span aria-hidden="true">→</span>
          </button>
        </aside>
      </div>

      <div className="rv-caveats">
        <h4>What this is</h4>
        <p>
          A chip-EV equilibrium computed for this exact spot — not a chart, and not rounded to whole hands. Every square
          is solved for the seat, stack and ante above.
        </p>
        <h4>What it does not know</h4>
        <ul>
          <li>
            <b>No ICM.</b> Chip EV only. Near a bubble or a pay jump, jam tighter than this.
          </li>
          <li>
            <b>One caller.</b> Multiway all-ins are not modelled, so ranges here are a shade loose at a full table.
          </li>
          <li>
            <b>Nobody re-raises.</b> Above {MAX_JAM_BB}bb this stops being the game — you would open, not jam, and the
            page does not offer stacks that deep.
          </li>
          {current && !current.converged && (
            <li>
              <b>Still settling.</b> This spot stopped at {current.iterations} rounds without fully converging;
              individual hands near the edge of the range may move.
            </li>
          )}
        </ul>
      </div>
    </>
  )
}

function actionTag(freq: number, verb: string): string {
  if (freq >= 0.995) return verb
  if (freq <= 0.005) return 'Fold'
  return `Mixed · ${Math.round(freq * 100)}%`
}

/**
 * Any stack the solver takes, between the presets.
 *
 * The solve runs when the slider is let go (or per key press), not on every
 * pixel of a drag — each value is a fresh equilibrium, and a drag across the
 * track would queue twenty of them.
 */
function StackSlider({ value, onCommit }: { value: number; onCommit: (bb: number) => void }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const commit = () => {
    if (draft !== value) onCommit(draft)
  }
  return (
    <label className="rv-slider">
      <span className="rv-slider-k">Any depth</span>
      <input
        type="range"
        min={MIN_BB}
        max={MAX_JAM_BB}
        step={STEP_BB}
        value={draft}
        aria-label="Effective stack in big blinds"
        onChange={e => setDraft(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <output>{draft} bb</output>
    </label>
  )
}

/**
 * Waiting, honestly.
 *
 * A full table is several seconds of arithmetic and there is no way to make that
 * instant, so the page says what it is doing and roughly how long — a spinner
 * with no expectation attached is what makes five seconds feel broken.
 */
function Solving({ seats }: { seats: TableSize }) {
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    setSecs(0)
    const t = setInterval(() => setSecs(s => s + 1), 1000)
    return () => clearInterval(t)
  }, [seats])
  return (
    <div className="rv-solving">
      <div className="rv-spinner" />
      <div>
        <b>Solving this spot…</b>
        <p>
          {seats <= 3 ? 'About two seconds' : seats <= 6 ? 'About five seconds' : 'Ten seconds or so'} the first time —
          instant when you come back to it. {secs > 0 && `${secs}s`}
        </p>
      </div>
    </div>
  )
}

// ——— the hand-entered charts ———

/** The hand-entered charts, and an honest gap where they do not exist. */
function Charts({ picked, onPick }: { picked: string; onPick: (label: string) => void }) {
  const [table, setTable] = useState<6 | 8>(6)
  const [pos, setPos] = useState<OpenPos>('BTN')
  const [mode, setMode] = useState<'open' | 'bb'>('open')

  const ladder = CHART_LADDER[table]
  const seat = ladder.find(s => s.pos === pos) ?? ladder[0]
  const openSet = cachedRange(OPEN_RANGES[seat.pos])
  const bbDefendSet = cachedRange(BB_DEFEND_VS_BTN)
  const bb3betSet = cachedRange(BB_3BET_VS_BTN)

  const classify = (label: string): 'in' | 'alt' | null =>
    mode === 'open'
      ? openSet.has(label)
        ? 'in'
        : null
      : bb3betSet.has(label)
        ? 'alt'
        : bbDefendSet.has(label)
          ? 'in'
          : null
  const what = classify(picked)
  const action =
    mode === 'open' ? (what ? 'Open' : 'Fold') : what === 'alt' ? '3-bet' : what === 'in' ? 'Call' : 'Fold'
  const pct = weightedPct(l => (classify(l) ? 1 : 0))
  const threePct = mode === 'bb' ? weightedPct(l => (bb3betSet.has(l) ? 1 : 0)) : null

  // The chart's ladder plus the big blind, which never opens and so cannot be picked.
  const tableSeats = [...ladder.map(s => s.label), 'BB']
  const heroLabel = mode === 'open' ? seat.label : 'BB'

  return (
    <>
      <div className="rv-wrap">
        <section className="rv-card rv-setup" aria-label="Table setup">
          <h2>Table setup</h2>
          <SeatTable
            ladder={tableSeats}
            hero={heroLabel}
            pickable={mode === 'open' ? ladder.map(s => s.label) : []}
            onPick={l => {
              const s = ladder.find(x => x.label === l)
              if (s) setPos(s.pos)
            }}
            big={`${table}-max`}
            small="Opening ranges"
          />

          <Control label="Chart">
            <Seg on={mode === 'open'} onClick={() => setMode('open')}>
              Open raise
            </Seg>
            <Seg on={mode === 'bb'} onClick={() => setMode('bb')}>
              BB defence vs BTN
            </Seg>
          </Control>

          {mode === 'open' && (
            <>
              <Control label="Players">
                {TABLE_SIZES.map(n => (
                  <Seg
                    key={n}
                    on={CHARTED.includes(n) && table === n}
                    onClick={() => CHARTED.includes(n) && setTable(n as 6 | 8)}
                    disabled={!CHARTED.includes(n)}
                    title={CHARTED.includes(n) ? undefined : `No hand-entered chart for ${n}-handed`}
                  >
                    {n}
                  </Seg>
                ))}
              </Control>
              <Control label="Your seat">
                {ladder.map(s => (
                  <Seg key={s.pos} on={seat.pos === s.pos} onClick={() => setPos(s.pos)}>
                    {s.label}
                  </Seg>
                ))}
              </Control>
            </>
          )}

          <div className="rv-source">
            <b>Opening chart</b>
            <p>
              Hand-entered ranges for six and eight seats
              {mode === 'open' ? ', a 2.2–2.5x open' : ', the big blind facing a button open'}. No EV behind them — use
              Jam / fold for a solved answer.
            </p>
          </div>
        </section>

        <section className="rv-matrixcol" aria-label="Range">
          <div className="rv-matrixbar">
            <strong className="rv-chartname">
              {mode === 'open' ? `${seat.label} opens · ${table}-max` : 'BB defends vs a BTN open'}
            </strong>
          </div>
          <div className="rv-matrix rv-chartgrid">
            <RangeGrid classify={classify} highlight={picked} onPick={onPick} />
          </div>
          <div className="rv-legend">
            {mode === 'open' ? (
              <span>
                <i className="in" /> open raise
              </span>
            ) : (
              <>
                <span>
                  <i className="in" /> defend (call)
                </span>
                <span>
                  <i className="alt" /> 3-bet
                </span>
              </>
            )}
          </div>
        </section>

        <aside className="rv-side" aria-label="Selected hand">
          <section className="rv-card rv-inspect">
            <div className="rv-inspect-head">
              <b className="rv-handname">{picked}</b>
              <span className={`rv-tag${action === 'Fold' ? ' neutral' : ''}`}>{action}</span>
            </div>
            <p className="rv-kind">
              {kindOf(picked)} · {comboCount(picked)} combinations
            </p>
            <Combos label={picked} />
            <p className="rv-note">Chart guidance only. This range has no EV estimate.</p>
          </section>

          <section className="rv-card rv-rangecard">
            <div className="rv-kicker">{mode === 'open' ? 'Opening range' : 'Defending range'}</div>
            <div className="rv-rstat">{pct.toFixed(0)}%</div>
            <div className="rv-bar">
              <i style={{ width: `${pct}%` }} />
            </div>
            <p className="rv-note">
              {threePct != null && `${threePct.toFixed(1)}% of all hands are a 3-bet. `}Weighted by the number of
              combinations in each of the 169 starting hands.
            </p>
          </section>
        </aside>
      </div>

      <div className="rv-caveats">
        <h4>Where these came from</h4>
        <p>
          Hand-entered GTO approximations, simplified to whole hands: a square is in the range or it is not, and there is{' '}
          <b>no EV behind any of them</b>. They exist for 6-max and 8-max tournaments because those are the games this
          app grades, and 3-handed and 10-handed charts are not shown rather than invented.
        </p>
        <p>
          For a seat with no chart — and for a real number on any hand — use <b>Jam / fold</b>, which computes the answer
          for whatever table you point it at.
        </p>
      </div>
    </>
  )
}

// ——— shared pieces ———

function Control({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className="rv-control">
      <span className="rv-control-label">{label}</span>
      <div className={`rv-seg wrap ${className}`}>{children}</div>
    </div>
  )
}

/** One button of a segmented control: a tab when given role="tab", a toggle otherwise. */
function Seg({ on, children, ...rest }: { on: boolean; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const a11y = rest.role === 'tab' ? { 'aria-selected': on } : { 'aria-pressed': on }
  return (
    <button type="button" className={on ? 'on' : ''} {...a11y} {...rest}>
      {children}
    </button>
  )
}

/**
 * The little table: a seat button for every player, the button at the bottom.
 *
 * Seats go round in the order they act, so the picture is the table you sit at
 * — the big blind is on it, but cannot be picked: nobody is first in from it.
 */
function SeatTable({
  ladder,
  hero,
  pickable,
  onPick,
  big,
  small,
}: {
  ladder: string[]
  hero: string
  pickable: string[]
  onPick: (seat: string) => void
  big: string
  small: string
}) {
  const n = ladder.length
  // Anchored on the button, not on the chosen seat: the table used to turn
  // under every click, which made comparing two seats harder. BTN sits at the
  // bottom; picking a seat only lights it.
  const btn = ladder.indexOf('BTN')
  const at = btn >= 0 ? btn : Math.max(0, ladder.indexOf(hero))
  return (
    <div className={`rv-felt${n > 8 ? ' crowded' : ''}`}>
      <div className="rv-felt-mid">
        <b>{big}</b>
        <small>{small}</small>
      </div>
      {ladder.map((s, j) => {
        const a = Math.PI / 2 + ((j - at) / n) * 2 * Math.PI
        const can = pickable.includes(s)
        return (
          <button
            key={s}
            type="button"
            className={s === hero ? 'you' : ''}
            disabled={!can}
            aria-pressed={s === hero}
            aria-label={can ? `Sit in ${s}` : `${s} (cannot be first in)`}
            onClick={() => onPick(s)}
            style={{ top: `${50 + 50 * Math.sin(a)}%`, left: `${50 + 50 * Math.cos(a)}%` }}
          >
            {s}
          </button>
        )
      })}
    </div>
  )
}

/** Every suit combination the label stands for, as small cards. */
function Combos({ label }: { label: string }) {
  return (
    <div className="rv-combos">
      {combosOf(label).map(([a, b]) => (
        <span key={a + b} className="rv-combo">
          <CardGlyph card={a} size="xs" tint />
          <CardGlyph card={b} size="xs" tint />
        </span>
      ))}
    </div>
  )
}

// The 169 squares, carrying a solve rather than a yes/no.
//
// `RangeGrid` next door paints a chart: a hand is in the range or it is not,
// because that is all a chart knows. This one is fed an equilibrium, and an
// equilibrium says two things a chart cannot — how OFTEN a hand jams, and what
// jamming is WORTH. Both are real numbers off the solver, so both get a view:
//
//   frequency — what to do. Gold, deepening with how often the hand jams. The
//               half-lit squares are the interesting ones; a hand that jams 40%
//               of the time is the thing charts round away and then argue about.
//   EV        — what it is worth, in big blinds against folding. Money colours,
//               because this is money: the app's own rule is that the grading
//               palette never gets used for it.
import { useState } from 'react'
import { gridLabels } from '../lib/ranges'
import type { RangeCell } from '../lib/rangeSpot'

export type MatrixMode = 'freq' | 'ev'

interface Props {
  cells: RangeCell[]
  mode: MatrixMode
  /** Outlined, e.g. a hand from the conversation or the replayer. */
  highlight?: string | null
  onPick?: (cell: RangeCell) => void
  /**
   * Squares drawn with no fill — the spot on screen is still being solved, or
   * failed. The grid keeps its place so nothing jumps; it never shows the
   * previous spot's answer under this spot's controls.
   */
  blank?: boolean
  /** The verb in the readout: "jams" for hero, "calls" for a caller. */
  verb?: string
}

const LABELS = gridLabels()

/**
 * How much EV saturates the colour.
 *
 * Not the range's own maximum: AA is worth several big blinds in every spot, so
 * scaling to it would wash out the entire middle of the grid — which is the part
 * anybody is actually studying. 2bb is about where a jam stops being a decision.
 */
const EV_FULL = 2

/**
 * How dark the square gets, and therefore which ink can be read on it.
 *
 * The two travel together on purpose. They were separate — the fill computed
 * here, the ink from a `full` class meaning "jams 100% of the time" — and that
 * class stayed on the cell when the view switched to EV, where a hand that
 * always jams can still be worth almost nothing. AA kept its dark ink over a
 * strong green and was fine; K8s kept it over an 18%-alpha green on a near-black
 * page, which is black on black. Measured, not spotted: at a glance the whole
 * band just looked washed out.
 */
function paint(cell: RangeCell, mode: MatrixMode): { background?: string; dark: boolean } {
  const weight =
    mode === 'freq' ? cell.freq : Math.min(1, Math.abs(cell.ev) / EV_FULL)
  if (weight < 0.02) return { dark: false }
  const hue =
    mode === 'freq' ? 'var(--gold)' : cell.ev >= 0 ? 'var(--money-up)' : 'var(--money-down)'
  return {
    // Mixed into the empty square's own colour rather than into transparency,
    // so a half-jammed hand reads as half-filled on any background.
    background: `color-mix(in srgb, ${hue} ${Math.round(weight * 100)}%, var(--surface-2))`,
    // Past about two thirds the fill carries the square and dark ink wins; below
    // it the page still shows through and light ink is the readable one.
    dark: weight >= 0.66,
  }
}

/** The number printed in the square, small enough to be a texture until you look. */
function readout(cell: RangeCell, mode: MatrixMode): string {
  if (mode === 'ev') return cell.ev >= 0 ? `+${cell.ev.toFixed(1)}` : cell.ev.toFixed(1)
  if (cell.freq >= 0.995) return ''
  if (cell.freq <= 0.005) return ''
  return `${Math.round(cell.freq * 100)}`
}

export default function RangeMatrix({ cells, mode, highlight, onPick, blank = false, verb = 'jams' }: Props) {
  const [hover, setHover] = useState<string | null>(null)
  const by = new Map(blank ? [] : cells.map(c => [c.label, c]))
  const shown = hover ? by.get(hover) : null

  return (
    <div className="rm">
      <div className="rm-grid" onMouseLeave={() => setHover(null)}>
        {LABELS.flat().map(label => {
          const cell = by.get(label)
          if (!cell)
            return (
              <div key={label} className={`rm-cell${label.length === 2 ? ' pair' : ''}${highlight === label ? ' lit' : ''}`}>
                <span className="rm-label">{label}</span>
              </div>
            )
          const isPair = label.length === 2
          const fill = paint(cell, mode)
          return (
            <button
              key={label}
              type="button"
              className={`rm-cell${isPair ? ' pair' : ''}${highlight === label ? ' lit' : ''}${
                fill.background ? ' filled' : ''
              }${fill.dark ? ' dark' : ''}`}
              style={{ background: fill.background }}
              onMouseEnter={() => setHover(label)}
              onFocus={() => setHover(label)}
              onClick={() => onPick?.(cell)}
              aria-pressed={highlight === label}
              title={`${label} · ${verb} ${Math.round(cell.freq * 100)}% · ${cell.ev >= 0 ? '+' : ''}${cell.ev.toFixed(
                2
              )}bb`}
            >
              <span className="rm-label">{label}</span>
              <span className="rm-n">{readout(cell, mode)}</span>
            </button>
          )
        })}
      </div>

      {/* One line, always present, so the grid never jumps when you move across
          it — an empty row that appears on hover moves all 169 squares. */}
      <div className={`rm-read${shown ? '' : ' idle'}`}>
        {shown ? (
          <>
            <b>{shown.label}</b>
            <span>
              {verb} <b>{Math.round(shown.freq * 100)}%</b> of the time
            </span>
            <span className={shown.ev >= 0 ? 'pos' : 'neg'}>
              {shown.ev >= 0 ? '+' : ''}
              {shown.ev.toFixed(2)}bb vs folding
            </span>
            <span className="muted">{shown.combos} combos</span>
          </>
        ) : (
          <span className="muted">
            {blank ? 'The squares fill in when this spot is solved.' : 'Point at a hand for its frequency and EV; click to inspect it.'}
          </span>
        )}
      </div>
    </div>
  )
}

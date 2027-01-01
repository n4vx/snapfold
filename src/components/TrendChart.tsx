// A line over hands played, with the reg band drawn behind it.
//
// The band is the reason this exists rather than any chart library. A stat on
// its own is a number that moved; a stat against the range a winning player sits
// in is a judgement, and it is the judgement he came for. Drawing it as a shaded
// region rather than two dashed lines matters: "inside the band" reads instantly
// as a place you can be, where two lines read as two more series to interpret.
//
// Follows ProfitChart's approach for the same reasons stated there — the viewBox
// is measured rather than fixed, so a height in pixels is a height in pixels and
// the labels do not get scaled by the browser fitting a 900-wide box to the
// column.
import { useEffect, useMemo, useRef, useState } from 'react'

export interface Series {
  key: string
  label: string
  /** A CSS colour, usually a var(). */
  colour: string
  /** Null y means "not enough to say" — the line breaks rather than guessing. */
  points: { x: number; y: number | null }[]
  dashed?: boolean
}

interface Props {
  series: Series[]
  /** The reg band, drawn behind everything. */
  band?: { lo: number; hi: number }
  /** Fixed y range. Computed from the data when absent. */
  domain?: [number, number]
  height?: number
  /** "%" or "bb" — appended to the axis labels. */
  unit?: string
  /** Turns an x (hand number) into an axis label. */
  xLabel?: (x: number) => string
}

const PAD = { l: 40, r: 12, t: 10, b: 22 }

/**
 * Round an axis outward to numbers a person would have chosen.
 *
 * Padding the data range by a fixed fraction gives bounds like 4859 and −705,
 * and an axis labelled "4859bb" reads as a measurement rather than as a scale —
 * it invites you to look for the significance of 4859, of which there is none.
 * Steps come off the 1 / 2 / 2.5 / 5 ladder so the middle tick lands somewhere
 * sensible too.
 */
function niceDomain(lo: number, hi: number): { lo: number; hi: number; step: number } {
  const span = hi - lo
  if (!(span > 0)) return { lo: lo - 1, hi: hi + 1, step: 1 }
  const mag = 10 ** Math.floor(Math.log10(span / 2))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= 4) ?? mag * 10
  return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step }
}

export default function TrendChart({
  series,
  band,
  domain,
  height = 150,
  unit = '%',
  xLabel,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [W, setW] = useState(560)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => setW(Math.max(260, Math.round(el.getBoundingClientRect().width)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const geom = useMemo(() => {
    const all = series.flatMap(s => s.points)
    if (!all.length) return null
    const ys = all.map(p => p.y).filter((y): y is number => y != null)
    if (!ys.length) return null

    // The band is part of the picture, so it has to fit inside the axis even
    // when he is nowhere near it — a band drawn off the top of the chart is
    // worse than no band, because the line then looks like it is at the edge of
    // something rather than far from it.
    const lo = Math.min(...ys, band?.lo ?? Infinity)
    const hi = Math.max(...ys, band?.hi ?? -Infinity)
    const pad = Math.max(1, (hi - lo) * 0.18)
    /**
     * Percentages do not go below zero or above a hundred.
     *
     * The padding is there to keep the line off the frame, and on a mistake rate
     * hovering near 10% it produced an axis labelled −7% — a tick mark for a
     * quantity that cannot exist, which makes a reader distrust the two labels
     * either side of it as well.
     */
    const clampPct = (v: number) =>
      unit === '%' ? Math.max(0, Math.min(100, v)) : lo >= 0 && unit === '€' ? Math.max(0, v) : v
    const nice = niceDomain(clampPct(lo - pad), clampPct(hi + pad))
    const [y0, y1] = domain ?? [nice.lo, nice.hi]

    const xs = all.map(p => p.x)
    const x0 = Math.min(...xs)
    const x1 = Math.max(...xs)
    const px = (x: number) => PAD.l + ((x - x0) / Math.max(1, x1 - x0)) * (W - PAD.l - PAD.r)
    const py = (y: number) =>
      PAD.t + (1 - (y - y0) / Math.max(1e-9, y1 - y0)) * (height - PAD.t - PAD.b)

    /** Breaks the path wherever y is null, rather than bridging the gap. */
    const pathOf = (pts: { x: number; y: number | null }[]) => {
      let d = ''
      let pen = false
      for (const p of pts) {
        if (p.y == null) {
          pen = false
          continue
        }
        d += `${pen ? 'L' : 'M'}${px(p.x).toFixed(1)} ${py(p.y).toFixed(1)}`
        pen = true
      }
      return d
    }

    /**
     * Ticks on the step grid, not at the ends and the midpoint.
     *
     * Ends-and-midpoint gives a middle label of 375 on a −250…1000 axis, which
     * is the same complaint as the ugly bounds one level up: a number nobody
     * would choose, inviting you to wonder what is special about it. Walking the
     * step keeps every label round. Capped at four so a short chart does not
     * turn into a ruler.
     */
    const ticks: number[] = []
    if (domain) ticks.push(y0, (y0 + y1) / 2, y1)
    else {
      const stride = nice.step * Math.max(1, Math.ceil((y1 - y0) / nice.step / 4))
      for (let v = y0; v <= y1 + 1e-9; v += stride) ticks.push(Math.round(v * 1e6) / 1e6)
    }
    return { px, py, pathOf, y0, y1, x0, x1, ticks }
  }, [series, band, domain, W, height, unit])

  if (!geom) return null

  return (
    <div className="tc" ref={wrapRef}>
      <svg width="100%" height={height} viewBox={`0 0 ${W} ${height}`} role="img">
        {geom.ticks.map((t, i) => (
          <g key={i}>
            <line
              x1={PAD.l}
              x2={W - PAD.r}
              y1={geom.py(t)}
              y2={geom.py(t)}
              className="tc-grid"
            />
            <text x={PAD.l - 6} y={geom.py(t) + 3} className="tc-axis" textAnchor="end">
              {Math.round(t)}
              {unit}
            </text>
          </g>
        ))}

        {band && (
          <>
            <rect
              x={PAD.l}
              y={geom.py(band.hi)}
              width={W - PAD.l - PAD.r}
              height={Math.max(1, geom.py(band.lo) - geom.py(band.hi))}
              className="tc-band"
            />
            <text x={W - PAD.r} y={geom.py(band.hi) - 3} className="tc-bandlabel" textAnchor="end">
              regs {band.lo}–{band.hi}
              {unit}
            </text>
          </>
        )}

        {series.map(s => (
          <path
            key={s.key}
            d={geom.pathOf(s.points)}
            fill="none"
            stroke={s.colour}
            strokeWidth={1.8}
            strokeDasharray={s.dashed ? '4 3' : undefined}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}

        {xLabel && (
          <>
            <text x={PAD.l} y={height - 6} className="tc-axis">
              {xLabel(geom.x0)}
            </text>
            <text x={W - PAD.r} y={height - 6} className="tc-axis" textAnchor="end">
              {xLabel(geom.x1)}
            </text>
          </>
        )}
      </svg>
      {series.length > 1 && (
        <div className="tc-key">
          {series.map(s => (
            <span key={s.key}>
              <i style={{ background: s.colour }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

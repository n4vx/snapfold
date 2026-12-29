// The money line: cumulative net over time, in whatever unit is selected.
import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtMoney, fmtDate, moneySign } from '../lib/format'

export interface ChartPoint {
  t: string // ISO timestamp
  cum: number // cumulative profit after this event
  label: string
}

interface Props {
  points: ChartPoint[]
  height?: number
  /** Name the months along the bottom. The line is one step per result, so a busy month is a wide one. */
  months?: boolean
}

const PAD = { l: 46, r: 14, t: 14, b: 26 }

export default function ProfitChart({ points, height = 240, months = false }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const H = height

  /**
   * The viewBox is measured, not fixed.
   *
   * It used to be a flat 900 wide, and since the svg is `width: 100%` the
   * browser scaled the whole box to fit — so `height={230}` drew 320px on a
   * wide window, and the 11px axis labels came out at whatever size the
   * scaling felt like. Matching the viewBox to the real width means a height
   * in pixels is a height in pixels.
   */
  const [W, setW] = useState(900)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => setW(Math.max(320, Math.round(el.getBoundingClientRect().width)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { path, area, xs, ys, min, max, zeroY } = useMemo(() => {
    const vals = points.map(p => p.cum)
    const min = Math.min(0, ...vals)
    const max = Math.max(0, ...vals)
    const span = max - min || 1
    const iw = W - PAD.l - PAD.r
    const ih = H - PAD.t - PAD.b
    const xs = points.map((_, i) => PAD.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw))
    const ys = points.map(p => PAD.t + ih - ((p.cum - min) / span) * ih)
    const zeroY = PAD.t + ih - ((0 - min) / span) * ih
    const path = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ')
    const area = path
      ? `${path} L${xs[xs.length - 1].toFixed(1)},${zeroY.toFixed(1)} L${xs[0].toFixed(1)},${zeroY.toFixed(1)} Z`
      : ''
    return { path, area, xs, ys, min, max, zeroY }
  }, [points, H, W])

  if (!points.length) return <div className="muted small">No sessions yet.</div>

  const onMove = (e: React.MouseEvent) => {
    const rect = wrapRef.current!.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * W
    let best = 0, bestD = Infinity
    xs.forEach((px, i) => { const d = Math.abs(px - x); if (d < bestD) { bestD = d; best = i } })
    setHover(best)
  }

  const gridVals = niceTicks(min, max, 4)
  const monthMarks: { x: number; label: string }[] = []
  if (months)
    points.forEach((p, i) => {
      if (i && p.t.slice(0, 7) === points[i - 1].t.slice(0, 7)) return
      const prev = monthMarks[monthMarks.length - 1]
      // A month too short to name is left unnamed rather than printed over its neighbour.
      if ((prev && xs[i] - prev.x < 38) || xs[i] > W - PAD.r - 24) return
      monthMarks.push({ x: xs[i], label: new Date(p.t).toLocaleDateString('en-US', { month: 'short' }) })
    })

  return (
    <div ref={wrapRef} style={{ position: 'relative' }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: H, display: 'block' }}>
        <defs>
          <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
            {/* Light. A losing line fills upward to zero, so a heavy gradient
                paints a brown slab across the whole panel and the line — the
                part worth looking at — disappears into it. */}
            <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.14" />
            <stop offset="100%" stopColor="var(--gold)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {gridVals.map(v => {
          const span = (max - min) || 1
          const y = PAD.t + (H - PAD.t - PAD.b) * (1 - (v - min) / span)
          return (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} stroke="var(--border)" strokeWidth="1" />
              <text x={PAD.l - 8} y={y + 4} textAnchor="end" fontSize="11" fill="var(--ink-3)" fontFamily="var(--font-mono)">
                {v >= 0 ? '' : '−'}{moneySign() === '$' ? `$${Math.abs(v)}` : `${Math.abs(v)}€`}
              </text>
            </g>
          )
        })}
        <line x1={PAD.l} x2={W - PAD.r} y1={zeroY} y2={zeroY} stroke="var(--ink-3)" strokeWidth="1" strokeDasharray="4 4" />
        {monthMarks.map(m => (
          <text key={m.x} x={m.x} y={H - 7} fontSize="11" fill="var(--ink-3)" fontFamily="var(--font-body)">
            {m.label}
          </text>
        ))}
        <path d={area} fill="url(#areaGrad)" />
        <path d={path} fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinejoin="round" />
        {hover != null && (
          <g>
            <line x1={xs[hover]} x2={xs[hover]} y1={PAD.t} y2={H - PAD.b} stroke="var(--ink-3)" strokeWidth="1" />
            <circle cx={xs[hover]} cy={ys[hover]} r="4.5" fill="var(--gold-bright)" stroke="var(--bg)" strokeWidth="2" />
          </g>
        )}
      </svg>
      {hover != null && wrapRef.current && (
        <div
          className="chart-tip"
          style={{
            left: `${(xs[hover] / W) * 100}%`,
            top: `${(ys[hover] / H) * 100}%`,
          }}
        >
          <div className="t">{fmtDate(points[hover].t)} · {points[hover].label}</div>
          <div className={`v ${points[hover].cum >= 0 ? 'pos' : 'neg'}`}>{fmtMoney(points[hover].cum)}</div>
        </div>
      )}
    </div>
  )
}

export function niceTicks(min: number, max: number, count: number): number[] {
  const span = max - min || 1
  const step = Math.pow(10, Math.floor(Math.log10(span / count)))
  const err = span / count / step
  const mult = err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1
  const s = step * mult
  const out: number[] = []
  for (let v = Math.ceil(min / s) * s; v <= max; v += s) out.push(Math.round(v * 100) / 100)
  return out
}

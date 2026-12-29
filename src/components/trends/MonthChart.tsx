// The monthly line on the Trends page, and the small sparkline on each card.
//
// One point per calendar month; a month with no figure is a gap in the line,
// never a point joined across it — two months either side of an empty one were
// not next to each other in his play. The selected month gets a dashed guide
// and its value in a tag; clicking any month (point or column) selects it.
import type { KeyboardEvent } from 'react'
import { niceTicks } from '../ProfitChart'

export interface MonthPoint {
  month: string
  label: string
  value: number | null
}

/** Consecutive runs of non-null points, as polyline point strings. */
function runs(pts: { x: number; y: number | null }[]): string[] {
  const out: string[] = []
  let cur: string[] = []
  for (const p of pts) {
    if (p.y == null) {
      if (cur.length) out.push(cur.join(' '))
      cur = []
    } else cur.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`)
  }
  if (cur.length) out.push(cur.join(' '))
  return out
}

/** Axis bounds on a round step (2.5, 5, 10, 20 or 25 points), four steps tall. */
function bounds(values: number[]): [number, number] {
  if (!values.length) return [0, 100]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const step = [2.5, 5, 10, 20, 25].find(s => (Math.ceil((max + 2) / s) - Math.floor((min - 2) / s)) <= 4) ?? 25
  let lo = Math.floor((min - 2) / step) * step
  lo = Math.max(0, Math.min(lo, 100 - 4 * step))
  return [lo, lo + 4 * step]
}

export function Sparkline({ values }: { values: (number | null)[] }) {
  const have = values.filter((v): v is number => v != null)
  if (have.length < 2) return <svg className="tr5-spark" viewBox="0 0 90 44" aria-hidden="true" />
  const lo = Math.min(...have)
  const hi = Math.max(...have)
  const span = hi - lo || 1
  const pts = values.map((v, j) => ({
    x: values.length === 1 ? 45 : (j * 88) / (values.length - 1) + 1,
    y: v == null ? null : 40 - (36 * (v - lo)) / span,
  }))
  return (
    <svg className="tr5-spark" viewBox="0 0 90 44" aria-hidden="true">
      {runs(pts).map((r, i) => (
        <polyline key={i} points={r} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
      ))}
    </svg>
  )
}

interface ChartProps {
  points: MonthPoint[]
  selected: string | null
  onSelect: (month: string) => void
  fmt: (v: number) => string
}

const W = 1000
const H = 300
const PAD = { l: 64, r: 24, t: 34, b: 40 }

export default function MonthChart({ points, selected, onSelect, fmt }: ChartProps) {
  const vals = points.map(p => p.value).filter((v): v is number => v != null)
  const [lo, hi] = bounds(vals)
  const iw = W - PAD.l - PAD.r
  const ih = H - PAD.t - PAD.b
  const xOf = (i: number) => PAD.l + (points.length <= 1 ? iw / 2 : (i * iw) / (points.length - 1))
  const yOf = (v: number) => PAD.t + ih - ((v - lo) / (hi - lo)) * ih
  const ticks = Array.from({ length: 5 }, (_, k) => lo + (k * (hi - lo)) / 4)
  const pts = points.map((p, i) => ({ x: xOf(i), y: p.value == null ? null : yOf(p.value) }))
  const lines = runs(pts)
  const selIdx = points.findIndex(p => p.month === selected)
  const sel = selIdx >= 0 ? points[selIdx] : null
  const colW = points.length > 1 ? iw / (points.length - 1) : iw

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (selIdx < 0) return
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = points[Math.min(points.length - 1, Math.max(0, selIdx + step))]
    if (next) onSelect(next.month)
  }

  return (
    <svg
      className="tr5-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="group"
      aria-label="Monthly chart — use the arrow keys to change month"
      tabIndex={0}
      onKeyDown={onKey}
    >
      {ticks.map(t => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={yOf(t)} y2={yOf(t)} className="grid" />
          <text x={PAD.l - 12} y={yOf(t) + 4} textAnchor="end" className="tick">
            {fmt(t)}
          </text>
        </g>
      ))}
      {lines.map((r, i) => {
        const first = r.split(' ')[0].split(',')[0]
        const last = r.split(' ').slice(-1)[0].split(',')[0]
        return (
          <g key={i}>
            <polygon points={`${first},${PAD.t + ih} ${r} ${last},${PAD.t + ih}`} className="area" />
            <polyline points={r} className="line" />
          </g>
        )
      })}
      {sel && (
        <line x1={xOf(selIdx)} x2={xOf(selIdx)} y1={PAD.t - 8} y2={PAD.t + ih} className="guide" />
      )}
      {points.map((p, i) => (
        <g key={p.month} className="col" onClick={() => onSelect(p.month)}>
          {/* the whole column is the target, not just the dot */}
          <rect x={xOf(i) - colW / 2} y={0} width={colW} height={H} className="hit" />
          {p.value != null && (
            <circle
              cx={xOf(i)}
              cy={yOf(p.value)}
              r={p.month === selected ? 8 : 5}
              className={p.month === selected ? 'dot sel' : 'dot'}
            />
          )}
          <text x={xOf(i)} y={H - 10} textAnchor="middle" className={p.month === selected ? 'xl sel' : 'xl'}>
            {p.label}
          </text>
        </g>
      ))}
      {sel && sel.value != null && (
        <g transform={`translate(${xOf(selIdx)}, ${Math.max(16, yOf(sel.value) - 34)})`} className="tagg">
          <rect x={-46} y={-17} width={92} height={34} rx={8} className="tag" />
          <text y={6} textAnchor="middle" className="tagt">
            {fmt(sel.value)}
          </text>
        </g>
      )}
    </svg>
  )
}

/**
 * A month's result as a bar up or down from zero. Bars, not the line above: each
 * month's money starts from nothing, so a slope between two of them says nothing.
 */
export function MonthBars({ points, selected, onSelect, fmt, tick }: ChartProps & { tick: (v: number) => string }) {
  const vals = points.map(p => p.value).filter((v): v is number => v != null)
  const top = Math.max(0, ...vals)
  const bottom = Math.min(0, ...vals)
  const room = (top - bottom || 1) * 0.14 // for the figure over the chosen bar
  const hi = top + (top > 0 || bottom === 0 ? room : 0)
  const lo = bottom - (bottom < 0 ? room : 0)
  const left = PAD.l + 16
  const iw = W - left - PAD.r
  const ih = H - PAD.t - PAD.b
  const colW = iw / Math.max(1, points.length)
  const barW = Math.min(64, colW * 0.6)
  const xOf = (i: number) => left + colW * (i + 0.5)
  const yOf = (v: number) => PAD.t + ih - ((v - lo) / (hi - lo || 1)) * ih
  const selIdx = points.findIndex(p => p.month === selected)

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (selIdx < 0 || !step) return
    e.preventDefault()
    const next = points[Math.min(points.length - 1, Math.max(0, selIdx + step))]
    if (next) onSelect(next.month)
  }

  return (
    <svg
      className="tr5-chart tr5-money"
      viewBox={`0 0 ${W} ${H}`}
      role="group"
      aria-label="Result of each month — use the arrow keys to change month"
      tabIndex={0}
      onKeyDown={onKey}
    >
      {niceTicks(lo, hi, 4).map(t => (
        <g key={t}>
          <line x1={left} x2={W - PAD.r} y1={yOf(t)} y2={yOf(t)} className={t === 0 ? 'zero' : 'grid'} />
          <text x={left - 12} y={yOf(t) + 5} textAnchor="end" className="tick">
            {tick(t)}
          </text>
        </g>
      ))}
      {points.map((p, i) => {
        const on = p.month === selected
        const v = p.value
        const y = v == null ? 0 : yOf(v)
        return (
          <g key={p.month} className="col" onClick={() => onSelect(p.month)}>
            <title>{`${p.label}: ${v == null ? 'no result' : fmt(v)}`}</title>
            <rect x={xOf(i) - colW / 2} y={0} width={colW} height={H} className="hit" />
            {v != null && (
              <rect
                x={xOf(i) - barW / 2}
                y={Math.min(y, yOf(0))}
                width={barW}
                height={Math.max(2, Math.abs(y - yOf(0)))}
                rx={4}
                className={`bar ${v < 0 ? 'down' : 'up'}${on ? ' sel' : ''}`}
              />
            )}
            {on && v != null && (
              <text x={xOf(i)} y={v < 0 ? y + 22 : y - 10} textAnchor="middle" className="val">
                {fmt(v)}
              </text>
            )}
            <text x={xOf(i)} y={H - 10} textAnchor="middle" className={on ? 'xl sel' : 'xl'}>
              {p.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

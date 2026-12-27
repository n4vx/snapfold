// One tournament, from the first hand to the last: how the stack moved and what
// moved it.
//
// The default unit is big blinds, not chips, and that is the whole point of the
// chart. A tournament raises the blinds under you, so a flat chip line is a
// stack that is quietly dying — the same 20,000 chips is 100bb at level 1 and
// 10bb at level 9. The level bands behind the line are there so that decay is
// visible rather than inferred.
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Hand } from '../lib/types'
import type { HandStat } from '../lib/stats'
import { fmtAmount } from '../lib/format'
import { navClick } from '../lib/nav'

/**
 * The chart's own unit, separate from the table's bb/chips/both setting.
 *
 * An axis can only be one unit, and which one you want depends on what you are
 * reading for: chips is the stack you actually had, big blinds is what it was
 * worth against the blinds at the time. The two tell different stories about
 * the same tournament, which is the argument for a switch rather than a choice.
 * Kept on the `felt-` prefix with every other stored preference.
 */
type ChartUnit = 'chips' | 'bb'
const UNIT_KEY = 'felt-chart-unit'

function loadUnit(): ChartUnit {
  try {
    return localStorage.getItem(UNIT_KEY) === 'bb' ? 'bb' : 'chips'
  } catch {
    return 'chips'
  }
}

export interface StackChartProps {
  /** one tournament's hands, in the order they were played */
  hands: Hand[]
  statById: Map<string, HandStat>
  /** worst verdict per hand, when the report has been graded */
  verdictById?: Map<string, 'mistake' | 'debatable' | 'good'>
  /** from the tournament summary. Anything but 1st means the stack ended at zero. */
  finishPlace?: number | null
  onOpenHand: (id: string) => void
  hrefForHand: (id: string) => string
  height?: number
  /**
   * The hand being inspected, as an index into `hands` in play order — the
   * report's "selected hand" strip under the chart reads the same index.
   * Hover, ← and → move it; Enter opens it. Uncontrolled when absent.
   */
  selected?: number | null
  onSelect?: (index: number) => void
}

interface Point {
  hand: Hand
  i: number
  chips: number
  bb: number
  /** chips won or lost in this hand */
  net: number
  netBB: number
  allIn: boolean
  level: number | null
  verdict?: 'mistake' | 'debatable' | 'good'
  /**
   * The stack *after* the last hand rather than before it. Every other point is
   * a stack you sat down to a hand with; this one is where the tournament left
   * you, and it is the only point that can be zero.
   */
  final?: boolean
}

const PAD = { l: 52, r: 16, t: 16, b: 30 }
/** how many of the biggest swings get a marker — enough to read, not a rash */
const MARKED = 8

export default function StackChart({
  hands,
  statById,
  verdictById,
  finishPlace = null,
  onOpenHand,
  hrefForHand,
  height = 210,
  selected = null,
  onSelect,
}: StackChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [unit, setUnit] = useState<ChartUnit>(loadUnit)
  const H = height
  const inBB = unit === 'bb'

  /**
   * Measured, not a fixed 900.
   *
   * The svg is `width: 100%`, so a fixed viewBox made the browser scale the
   * whole box to fit and `height = 210` drew well over 400px on a wide window —
   * along with axis labels at whatever size the scaling landed on.
   */
  const [W, setW] = useState(900)
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const measure = () => setW(Math.max(360, Math.round(el.getBoundingClientRect().width)))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const pickUnit = (u: ChartUnit) => {
    setUnit(u)
    try {
      localStorage.setItem(UNIT_KEY, u)
    } catch {
      /* private mode — it just won't stick */
    }
  }

  const points: Point[] = useMemo(() => {
    const sorted = [...hands].sort((a, b) => a.index - b.index)
    const out: Point[] = sorted.map((hand, i) => {
      const seat = hand.seats.find(s => s.name === hand.heroName)
      const chips = seat?.stack ?? 0
      const st = statById.get(hand.id)
      return {
        hand,
        i,
        chips,
        bb: hand.bb ? chips / hand.bb : 0,
        net: st?.netChips ?? 0,
        netBB: st?.netBB ?? 0,
        allIn: hand.actions.some(a => a.allIn && a.player === hand.heroName),
        level: hand.level,
        verdict: verdictById?.get(hand.id),
      }
    })
    // Close the line on where the tournament actually left you.
    //
    // Every point above is the stack you *started* a hand with, so the series
    // stopped at whatever you were holding before the hand that busted you — a
    // chart of a tournament you went out of, ending comfortably above zero. The
    // last hand's result is what takes it to the floor, and a stack that ends
    // above zero now means what it should: you were still in when the history
    // ran out, or you won the thing.
    const last = out[out.length - 1]
    if (last) {
      // Busting out is a fact from the tournament summary, not something the
      // hand log always shows. One tournament here ends with hero holding 550
      // chips against a 1,000 ante: he was all-in for less than the ante, so he
      // never acted, the log records no chips leaving, and the arithmetic below
      // lands on 550 for a player who finished 100th. Where the summary says a
      // place other than first, the tournament ended at zero and the chart says
      // so — only winning it ends anywhere else.
      const busted = finishPlace != null && finishPlace > 1
      const after = busted ? 0 : Math.max(0, last.chips + last.net)
      out.push({
        ...last,
        i: out.length,
        chips: after,
        bb: last.hand.bb ? after / last.hand.bb : 0,
        net: 0,
        netBB: 0,
        allIn: false,
        final: true,
      })
    }
    return out
  }, [hands, statById, verdictById, finishPlace])

  const geom = useMemo(() => {
    const val = (p: Point) => (inBB ? p.bb : p.chips)
    const vals = points.map(val)
    const max = Math.max(1, ...vals)
    const iw = W - PAD.l - PAD.r
    const ih = H - PAD.t - PAD.b
    const n = points.length
    const xs = points.map((_, i) => PAD.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw))
    // Floor at zero: busting is the bottom of the chart, and a stack axis that
    // does not start at zero flatters every downswing on it.
    const ys = points.map(p => PAD.t + ih - (val(p) / max) * ih)
    const line = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ')
    const area =
      n > 1
        ? `${line} L${xs[n - 1].toFixed(1)},${(PAD.t + ih).toFixed(1)} L${xs[0].toFixed(1)},${(PAD.t + ih).toFixed(1)} Z`
        : ''
    return { xs, ys, line, area, max, baseY: PAD.t + ih }
  }, [points, inBB, H])

  // Where the blinds went up — the reason a flat chip line still loses ground.
  // Every change gets a line; only those with room get a label, because late
  // levels are short and "L18 L1920 L21" is worse than no label at all.
  const levelStarts = useMemo(() => {
    const out: { i: number; level: number; label: boolean }[] = []
    let last: number | null = null
    let lastLabelX = -Infinity
    const iw = W - PAD.l - PAD.r
    const n = points.length
    points.forEach((p, i) => {
      if (p.level == null || p.level === last) return
      if (last != null) {
        const x = PAD.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw)
        const label = x - lastLabelX > 30
        if (label) lastLabelX = x
        out.push({ i, level: p.level, label })
      }
      last = p.level
    })
    return out
  }, [points])

  const marks = useMemo(
    () =>
      [...points]
        .filter(p => Math.abs(p.netBB) >= 1 || p.allIn)
        .sort((a, b) => Math.abs(b.netBB) - Math.abs(a.netBB))
        .slice(0, MARKED),
    [points]
  )

  if (points.length < 2) return <div className="muted small">Not enough hands to chart.</div>

  // The closing point is where the tournament left him, not a hand to open.
  const lastHand = points.filter(p => !p.final).length - 1
  const select = (i: number) => {
    const at = Math.max(0, Math.min(lastHand, i))
    onSelect?.(at)
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (!onSelect) return
    const cur = selected ?? 0
    if (e.key === 'ArrowRight') select(cur + 1)
    else if (e.key === 'ArrowLeft') select(cur - 1)
    else if (e.key === 'Home') select(0)
    else if (e.key === 'End') select(lastHand)
    else if (e.key === 'Enter' && points[cur] && !points[cur].final) onOpenHand(points[cur].hand.id)
    else return
    e.preventDefault()
  }

  const onMove = (e: React.MouseEvent) => {
    const rect = wrapRef.current!.getBoundingClientRect()
    const x = ((e.clientX - rect.left) / rect.width) * W
    let best = 0
    let bestD = Infinity
    geom.xs.forEach((px, i) => {
      const d = Math.abs(px - x)
      if (d < bestD) { bestD = d; best = i }
    })
    setHover(best)
    if (onSelect && !points[best]?.final) onSelect(best)
  }

  const ticks = niceTicks(geom.max, 4)
  const fmtY = (v: number) => (inBB ? `${v.toFixed(0)}bb` : fmtAmount(v, points[0].hand.currency))
  const hovered = hover != null ? points[hover] : null
  const peak = points.reduce((a, b) => ((inBB ? b.bb : b.chips) > (inBB ? a.bb : a.chips) ? b : a))

  return (
    <div className="sc-wrap">
      <div className="sc-toolbar">
        <span className="small muted">
          {inBB
            ? 'against the blinds at the time — the same chips are worth less each level'
            : 'chips you actually held'}
        </span>
        <div className="sc-units">
          {(['bb', 'chips'] as ChartUnit[]).map(u => (
            <button
              key={u}
              type="button"
              className={unit === u ? 'on' : ''}
              aria-pressed={unit === u}
              onClick={() => pickUnit(u)}
              title={u === 'bb' ? 'Stack in big blinds' : 'Stack in chips'}
            >
              {u === 'bb' ? 'BB' : 'Chips'}
            </button>
          ))}
        </div>
      </div>
      <div
        ref={wrapRef}
        className="sc-plot"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        tabIndex={onSelect ? 0 : undefined}
        onKeyDown={onSelect ? onKey : undefined}
        role={onSelect ? 'slider' : undefined}
        aria-label={onSelect ? 'Stack by hand — left and right to inspect a hand, Enter to replay it' : undefined}
        aria-valuemin={onSelect ? 1 : undefined}
        aria-valuemax={onSelect ? lastHand + 1 : undefined}
        aria-valuenow={onSelect ? (selected ?? 0) + 1 : undefined}
      >
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: H, display: 'block' }}>
          <defs>
            <linearGradient id="scGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--gold)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--gold)" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {ticks.map(v => {
            const y = geom.baseY - (v / geom.max) * (H - PAD.t - PAD.b)
            return (
              <g key={v}>
                <line x1={PAD.l} x2={W - PAD.r} y1={y} y2={y} stroke="var(--border)" strokeWidth="1" />
                <text x={PAD.l - 8} y={y + 4} textAnchor="end" fontSize="10.5" fill="var(--ink-3)" fontFamily="var(--font-mono)">
                  {fmtY(v)}
                </text>
              </g>
            )
          })}

          {levelStarts.map(l => (
            <g key={`${l.i}-${l.level}`}>
              <line
                x1={geom.xs[l.i]} x2={geom.xs[l.i]} y1={PAD.t} y2={geom.baseY}
                stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="3 5"
              />
              {l.label && (
                <text x={geom.xs[l.i] + 3} y={PAD.t + 9} fontSize="9" fill="var(--ink-3)" fontFamily="var(--font-mono)">
                  L{l.level}
                </text>
              )}
            </g>
          ))}

          <path d={geom.area} fill="url(#scGrad)" />
          <path d={geom.line} fill="none" stroke="var(--gold)" strokeWidth="2" strokeLinejoin="round" />

          {marks.map(p => (
            <a key={p.hand.id} href={hrefForHand(p.hand.id)} onClick={navClick(() => onOpenHand(p.hand.id))}>
              <circle
                cx={geom.xs[p.i]}
                cy={geom.ys[p.i]}
                r={p.allIn ? 5.5 : 4}
                className={`sc-mark ${p.net >= 0 ? 'won' : 'lost'}${p.verdict === 'mistake' ? ' flagged' : ''}`}
              />
              {p.allIn && (
                <circle cx={geom.xs[p.i]} cy={geom.ys[p.i]} r="8.5" className="sc-allin" />
              )}
            </a>
          ))}

          {selected != null && hover == null && geom.xs[selected] != null && (
            <g className="sc-selected">
              <line x1={geom.xs[selected]} x2={geom.xs[selected]} y1={PAD.t} y2={geom.baseY} stroke="var(--gold)" strokeOpacity="0.55" strokeWidth="1" strokeDasharray="3 4" />
              <circle cx={geom.xs[selected]} cy={geom.ys[selected]} r="9" fill="var(--gold)" fillOpacity="0.2" />
              <circle cx={geom.xs[selected]} cy={geom.ys[selected]} r="5" fill="var(--gold)" stroke="var(--bg)" strokeWidth="2" />
            </g>
          )}

          {hover != null && (
            <g>
              <line x1={geom.xs[hover]} x2={geom.xs[hover]} y1={PAD.t} y2={geom.baseY} stroke="var(--ink-3)" strokeWidth="1" />
              <circle cx={geom.xs[hover]} cy={geom.ys[hover]} r="4" fill="var(--gold-bright)" stroke="var(--bg)" strokeWidth="2" />
            </g>
          )}

          <text x={PAD.l} y={H - 8} fontSize="10" fill="var(--ink-3)" fontFamily="var(--font-mono)">
            hand 1
          </text>
          {/* the synthetic closing point is not a hand, so it does not count */}
          <text x={W - PAD.r} y={H - 8} fontSize="10" fill="var(--ink-3)" textAnchor="end" fontFamily="var(--font-mono)">
            hand {points.filter(p => !p.final).length}
          </text>
        </svg>

        {hovered && (
          <div
            className="chart-tip sc-tip"
            style={{ left: `${(geom.xs[hovered.i] / W) * 100}%`, top: `${(geom.ys[hovered.i] / H) * 100}%` }}
          >
            <div className="t">
              {hovered.final ? (
                hovered.chips === 0 ? 'busted' : 'after the last hand'
              ) : (
                <>
                  hand #{hovered.hand.index + 1}
                  {hovered.level != null ? ` · level ${hovered.level}` : ''}
                </>
              )}
            </div>
            <div className="v">
              {hovered.bb.toFixed(1)}bb
              <span className="muted"> · {fmtAmount(hovered.chips, hovered.hand.currency)}</span>
            </div>
            {hovered.net !== 0 && (
              <div className={`t ${hovered.net > 0 ? 'pos' : 'neg'}`}>
                {hovered.net > 0 ? '+' : '−'}{Math.abs(hovered.netBB).toFixed(1)}bb this hand
              </div>
            )}
          </div>
        )}
      </div>

      <div className="sc-legend small muted">
        <span><i className="sc-key won" /> won a big pot</span>
        <span><i className="sc-key lost" /> lost one</span>
        <span><i className="sc-key ring" /> all-in</span>
        <span><i className="sc-key flagged" /> flagged decision inside</span>
        <span className="sc-peak">
          peak {inBB ? `${peak.bb.toFixed(0)}bb` : fmtAmount(peak.chips, peak.hand.currency)} at
          hand #{peak.hand.index + 1}
        </span>
      </div>
    </div>
  )
}

/** Round tick values from 0 to max. */
function niceTicks(max: number, count: number): number[] {
  const step = Math.pow(10, Math.floor(Math.log10(max / count || 1)))
  const err = max / count / step
  const mult = err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1
  const s = step * mult || 1
  const out: number[] = []
  for (let v = 0; v <= max; v += s) out.push(Math.round(v * 100) / 100)
  return out
}

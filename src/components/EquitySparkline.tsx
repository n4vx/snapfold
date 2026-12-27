// Equity by street, over the table: a ring for the street you are on, and a
// line through every street the hand reached.
//
// The figure is the street baseline — hero's chance at showdown against the
// opponents still in, holding random hands — from report.streetEquity. It is not
// a decision's equity against a range, which the decision cards show under their
// own labels; the heading says "vs. N random" so the two cannot be confused.
//
// Reached streets are solid, streets still to come in this hand are dashed, a
// street the hand never got to has no point. Clicking a street seeks to its
// first snapshot.
import type { StreetEquity } from '../lib/report'

const STREETS = ['preflop', 'flop', 'turn', 'river'] as const
const LABEL: Record<(typeof STREETS)[number], string> = { preflop: 'Preflop', flop: 'Flop', turn: 'Turn', river: 'River' }

interface Props {
  points: StreetEquity[]
  step: number
  onSeek: (step: number) => void
  /** Hero folded or was never dealt in: the ring has nothing to say. */
  heroOut: boolean
}

// Plot box in percent of the graph area. Top room for the labels, bottom for
// the street names.
const TOP = 30
const BOTTOM = 72

const xOf = (i: number) => 12.5 + i * 25
const yOf = (eq: number) => BOTTOM - eq * (BOTTOM - TOP)

export default function EquitySparkline({ points, step, onSeek, heroOut }: Props) {
  const bySt = new Map(points.map(p => [p.street, p]))
  // The street being looked at: the last one whose first snapshot is behind the playhead.
  const current = [...points].reverse().find(p => p.step <= step) ?? null
  const eq = current?.equity ?? null
  const R = 32
  const C = 2 * Math.PI * R

  const dots = STREETS.map((s, i) => {
    const p = bySt.get(s)
    return p && p.equity != null ? { i, p, x: xOf(i), y: yOf(p.equity), reached: p.step <= step } : null
  })
  const present = dots.filter((d): d is NonNullable<typeof d> => d != null)

  return (
    <div className="rp-eq">
      <div className="rp-eq-summary">
        <div className="rp-dial" aria-hidden={eq == null}>
          <svg viewBox="0 0 80 80" width="100%" height="100%">
            <circle cx="40" cy="40" r={R} fill="none" strokeWidth="5" className="track" />
            {eq != null && (
              <circle
                cx="40"
                cy="40"
                r={R}
                fill="none"
                strokeWidth="5"
                strokeLinecap="round"
                className="val"
                strokeDasharray={`${(eq * C).toFixed(1)} ${C.toFixed(1)}`}
                transform="rotate(-90 40 40)"
              />
            )}
          </svg>
          <strong>{eq != null ? `${(eq * 100).toFixed(1)}%` : '—'}</strong>
        </div>
        <div className="rp-eq-text">
          <h3 title="Your chance of winning at showdown against the players still in, holding random hands, recomputed as each street is dealt. Rising means the board helped you. Not the same figure as a decision's equity against a range.">
            Equity by street <span className="rp-hint">ⓘ</span>
          </h3>
          <span>
            {heroOut || !current
              ? 'You are out of this pot'
              : `${LABEL[current.street]} · vs. ${current.opponents} random hand${current.opponents > 1 ? 's' : ''}`}
          </span>
        </div>
      </div>

      <div className="rp-eq-graph">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line x1="0" x2="100" y1={yOf(0.5)} y2={yOf(0.5)} className="guide" vectorEffect="non-scaling-stroke" />
          {present.slice(1).map((d, k) => {
            const a = present[k]
            return (
              <line
                key={d.i}
                x1={a.x}
                y1={a.y}
                x2={d.x}
                y2={d.y}
                className={d.reached ? 'seg' : 'seg ahead'}
                vectorEffect="non-scaling-stroke"
              />
            )
          })}
        </svg>
        {present.map(d => (
          <span
            key={d.i}
            className={'rp-eq-pt' + (d.reached ? '' : ' ahead') + (current && d.p.street === current.street ? ' cur' : '')}
            style={{ left: `${d.x}%`, top: `${d.y}%` }}
          >
            <b>{(d.p.equity! * 100).toFixed(1)}%</b>
          </span>
        ))}
        {STREETS.map((s, i) => {
          const p = bySt.get(s)
          return (
            <button
              key={s}
              type="button"
              className={'rp-chartpin' + (current?.street === s ? ' live' : '') + (p ? '' : ' none')}
              style={{ left: `${xOf(i)}%` }}
              disabled={!p}
              onClick={() => p && onSeek(p.step)}
              title={p ? `Go to the ${s}` : `You were not in the pot on the ${s}`}
            >
              <span>{LABEL[s]}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

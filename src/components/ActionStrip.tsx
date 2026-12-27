// The action map: the whole hand in four columns, Preflop / Flop / Turn / River,
// every action clickable. This *is* the transport — there is no play button; you
// step with the arrow keys, the two buttons here, or by clicking a row.
//
// Rows are built once per hand (components/replayer/actionNodes.ts) and keep the
// original snapshot index they came from. A run of folds is drawn as one row but
// still stands for each of its steps, so → walks through it one fold at a time.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Snapshot } from '../lib/replay'
import type { Verdict } from '../lib/report'
import CardGlyph from './CardGlyph'
import { columnOf, mapColumns, STREET_NAMES, type ActionNode } from './replayer/actionNodes'

interface Props {
  nodes: ActionNode[]
  snaps: Snapshot[]
  step: number
  onSeek: (step: number) => void
  /** human label for the current snapshot, shown beside the heading */
  label?: string
}

const MARK: Record<Verdict, string> = { good: '✓', debatable: '~', mistake: '✗' }

export default function ActionStrip({ nodes, snaps, step, onSeek, label }: Props) {
  const cols = useMemo(() => mapColumns(nodes), [nodes])
  const boxRef = useRef<HTMLDivElement>(null)
  const last = snaps.length - 1
  const curCol = columnOf(snaps[Math.min(step, last)]?.board.length ?? 0)

  // Keep the lit row inside its own column — scrollTop on that one column only,
  // never scrollIntoView, which would drag the page along with it.
  useEffect(() => {
    const row = boxRef.current?.querySelector<HTMLElement>('[data-cur]')
    const list = row?.parentElement
    if (!row || !list) return
    const b = list.getBoundingClientRect()
    const r = row.getBoundingClientRect()
    if (r.top < b.top) list.scrollTop -= b.top - r.top + 4
    else if (r.bottom > b.bottom) list.scrollTop += r.bottom - b.bottom + 4
  }, [step, nodes])

  return (
    <section className="rp-amap" aria-label="Action map">
      <div className="rp-amap-head">
        <h2>Action map</h2>
        <span className="rp-amap-label">{label}</span>
        <span className="rp-amap-count mono" title="← → step · ↑ ↓ hand · S star">
          {step + 1} <span className="sl">/</span> {snaps.length}
        </span>
        <button
          type="button"
          className="rp-stepbtn"
          onClick={() => onSeek(Math.max(0, step - 1))}
          disabled={step <= 0}
          aria-label="Previous action (←)"
          title="Previous action (←)"
        >
          ←
        </button>
        <button
          type="button"
          className="rp-stepbtn next"
          onClick={() => onSeek(Math.min(last, step + 1))}
          disabled={step >= last}
          aria-label="Next action (→)"
          title="Next action (→)"
        >
          →
        </button>
      </div>

      <div className="rp-amap-cols" ref={boxRef}>
        {cols.map((c, ci) => {
          const reached = ci === 0 || (c.street != null && c.street.step <= step)
          const exists = ci === 0 || c.street != null
          return (
            <div
              key={ci}
              className={
                'rp-amap-col' + (ci === curCol ? ' now' : '') + (exists && !reached ? ' ahead' : '') + (!exists ? ' none' : '')
              }
            >
              <button
                type="button"
                className={'rp-amap-st' + (c.street && c.street.step === step ? ' cur' : '')}
                disabled={!exists}
                onClick={() => onSeek(c.street ? c.street.step : 0)}
                title={c.street ? snaps[c.street.step]?.label : ci === 0 ? 'Back to the deal' : 'Not dealt in this hand'}
              >
                <span>{STREET_NAMES[ci]}</span>
                {c.street?.cards && (
                  <span className="cards">
                    {c.street.cards.map(card => (
                      <CardGlyph key={card} card={card} size="xs" tint />
                    ))}
                  </span>
                )}
              </button>
              <OverflowRows watch={`${step}|${c.rows.length}`}>
                {c.rows.map(r => {
                  const cur = step >= r.from && step <= r.to
                  const cls = [
                    'rp-amove',
                    r.kind,
                    r.hero ? 'hero' : '',
                    r.verdict ?? '',
                    cur ? 'cur' : '',
                    r.from > step ? 'ahead' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')
                  return (
                    <button
                      key={r.key}
                      type="button"
                      className={cls}
                      {...(cur ? { 'data-cur': '' } : null)}
                      onClick={() => onSeek(r.from)}
                      title={r.from === r.to ? snaps[r.from]?.label : `${snaps[r.from]?.label} … ${snaps[r.to]?.label}`}
                    >
                      <span className="who">{r.who}</span>
                      <span className="act">
                        {r.act}
                        {r.verdict && <span className="mark">{MARK[r.verdict]}</span>}
                      </span>
                    </button>
                  )
                })}
              </OverflowRows>
            </div>
          )
        })}
      </div>
    </section>
  )
}

/**
 * A street's rows, with a small arrow when some are out of sight.
 *
 * The column scrolls on its own with no visible scrollbar (four of them side
 * by side were noise), so a long preflop — a run of limps, raises and calls —
 * hid its last actions with nothing to say they were there. A ▾ at the foot
 * says "more below" and scrolls there when clicked; a ▴ at the top appears
 * once the column has been scrolled.
 */
function OverflowRows({ children, watch }: { children: ReactNode; watch: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState({ above: false, below: false })
  const measure = useCallback(() => {
    const el = ref.current
    if (!el) return
    const above = el.scrollTop > 2
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 2
    setMore(m => (m.above === above && m.below === below ? m : { above, below }))
  }, [])
  useEffect(() => {
    measure()
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, watch])
  const nudge = (dir: 1 | -1) => ref.current?.scrollBy({ top: dir * ref.current.clientHeight * 0.8, behavior: 'smooth' })
  return (
    <div className="rp-amap-rowwrap">
      <div className="rp-amap-rows" ref={ref} onScroll={measure}>
        {children}
      </div>
      {more.above && (
        <button type="button" className="rp-amap-more up" onClick={() => nudge(-1)} aria-label="Earlier actions on this street" title="Earlier actions on this street">
          ▴
        </button>
      )}
      {more.below && (
        <button type="button" className="rp-amap-more down" onClick={() => nudge(1)} aria-label="More actions on this street" title="More actions on this street">
          ▾
        </button>
      )}
    </div>
  )
}

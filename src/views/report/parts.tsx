// The pieces the three reports and the Close calls review are built from, in
// the design suite's look (Snapfold-suite/pages/reports.js): a page heading with
// its stat group, panels with a title row, hand cards, grade pills, and the
// stars that are shared with the replayer.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import CardGlyph from '../../components/CardGlyph'
import type { Verdict } from '../../lib/solution'

export function ReportHead({
  title,
  meta,
  stats,
  mark,
  actions,
}: {
  title: ReactNode
  meta?: ReactNode
  /** [label, value, className] — the figures on the right of the heading. */
  stats?: { label: string; value: ReactNode; className?: string; title?: string }[]
  mark?: ReactNode
  actions?: ReactNode
}) {
  return (
    <header className="rp5-head">
      {mark && <div className="rp5-mark">{mark}</div>}
      <div className="rp5-titles">
        <h1 className="rp5-title">{title}</h1>
        {meta && <div className="rp5-meta">{meta}</div>}
      </div>
      {/* In the empty middle of the title row rather than a line of its own
          under the title: that line was dead space above everything else. */}
      {actions && <div className="rp5-actions">{actions}</div>}
      {stats && stats.length > 0 && (
        <dl className="rp5-stats">
          {stats.map(s => (
            <div key={s.label} title={s.title}>
              <dt>{s.label}</dt>
              <dd className={s.className}>{s.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </header>
  )
}

/** A dotted list of facts under a title: `a · b · c`, skipping the empty ones. */
export function Dots({ items }: { items: ReactNode[] }) {
  const kept = items.filter(x => x != null && x !== false && x !== '')
  return (
    <>
      {kept.map((x, i) => (
        <span key={i}>
          {i > 0 && <span className="rp5-dot" aria-hidden> · </span>}
          {x}
        </span>
      ))}
    </>
  )
}

export function Panel({
  title,
  aside,
  className = '',
  children,
}: {
  title?: ReactNode
  aside?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={`rp5-panel ${className}`}>
      {(title || aside) && (
        <div className="rp5-ph">
          {title && <h2>{title}</h2>}
          {aside && <div className="rp5-aside">{aside}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

/** Two hole cards in the design's tinted small form, or a dash when unknown. */
export function Cards({ cards }: { cards: string[] | null | undefined }) {
  if (!cards?.length) return <span className="rp5-cards muted">—</span>
  return (
    <span className="rp5-cards">
      {cards.map(c => (
        <CardGlyph key={c} card={c} size="sm" tint />
      ))}
    </span>
  )
}

export const GRADE_NAME: Record<Verdict, string> = { good: 'Good', debatable: 'Close', mistake: 'Mistake' }

/**
 * A grade as a pill. `changed` marks one he or his coach changed, with the
 * app's own grade in the tooltip — never silent about it.
 */
export function GradePill({ verdict, changed }: { verdict: Verdict | null; changed?: { appVerdict: Verdict; why: string } | null }) {
  if (!verdict) return <span className="rp5-pill none">No decision</span>
  return (
    <span
      className={`rp5-pill ${verdict}`}
      title={changed ? `Changed — the app said ${GRADE_NAME[changed.appVerdict]}. ${changed.why}` : undefined}
    >
      <span aria-hidden className="rp5-pill-mark">{verdict === 'good' ? '✓' : verdict === 'debatable' ? '?' : '!'}</span>
      {GRADE_NAME[verdict]}
      {changed ? '*' : ''}
    </span>
  )
}

/** The ring: good, close and mistakes as arcs of one circle, the count inside. */
function QualityRing({ good, close, bad }: { good: number; close: number; bad: number }) {
  const total = good + close + bad
  const gap = total > 1 ? 1.2 : 0
  const arcs: { len: number; color: string }[] = [
    { len: total ? (good / total) * 100 : 0, color: 'var(--grade-good)' },
    { len: total ? (close / total) * 100 : 0, color: 'var(--grade-close)' },
    { len: total ? (bad / total) * 100 : 0, color: 'var(--grade-bad)' },
  ]
  let off = 0
  return (
    <div className="rp5-ring">
      <svg viewBox="0 0 152 152" aria-hidden>
        <circle cx="76" cy="76" r="65" fill="none" stroke="var(--panel)" strokeWidth="15" />
        {arcs.map((a, i) => {
          const el =
            a.len > 0 ? (
              <circle
                key={i}
                cx="76"
                cy="76"
                r="65"
                fill="none"
                stroke={a.color}
                strokeWidth="15"
                pathLength="100"
                strokeDasharray={`${Math.max(0, a.len - gap)} 100`}
                strokeDashoffset={-off}
                transform="rotate(-90 76 76)"
              />
            ) : null
          off += a.len
          return el
        })}
      </svg>
      <div>
        <b>{total}</b>
        <span>decision{total === 1 ? '' : 's'}</span>
      </div>
    </div>
  )
}

/** How many decisions were good, close and mistakes. Picking one filters the list under it. */
export function Quality({
  counts,
  picked,
  onPick,
}: {
  counts: Record<Verdict, number>
  picked: string
  onPick: (v: Verdict) => void
}) {
  const total = counts.good + counts.debatable + counts.mistake
  return (
    <div className="rp5-quality">
      <QualityRing good={counts.good} close={counts.debatable} bad={counts.mistake} />
      <div className="rp5-grades">
        {(
          [
            ['good', 'Good'],
            ['debatable', 'Close'],
            ['mistake', 'Mistakes'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`rp5-grade ${k}${picked === k ? ' on' : ''}`}
            aria-pressed={picked === k}
            onClick={() => onPick(k)}
            title={`Show only the ${label.toLowerCase()} decisions below`}
          >
            <i aria-hidden />
            {label}
            <b>{counts[k]}</b>
            <small>{total ? `${Math.round((counts[k] / total) * 100)}%` : '—'}</small>
          </button>
        ))}
      </div>
    </div>
  )
}

export function Chevron() {
  return (
    <svg className="rp5-chev" width="14" height="14" viewBox="0 0 16 16" aria-hidden>
      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function Arrow() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
      <path d="M2.5 8h11M9.5 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

// ——— stars ———
//
// The replayer's stars, read and written under its own key (`felt-stars`, see
// STAR_KEY in views/Replayer.tsx), so a hand starred here is starred there and
// the other way round. The replayer reads the key when it mounts; this listens
// for the storage event so another window's change shows up too.
const STAR_KEY = 'felt-stars'
const STAR_EVENT = 'snapfold:stars'

function loadStars(): Set<string> {
  try {
    const raw = localStorage.getItem(STAR_KEY)
    const arr: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

export function useStars(): [Set<string>, (id: string) => void] {
  const [stars, setStars] = useState<Set<string>>(loadStars)
  useEffect(() => {
    const reload = () => setStars(loadStars())
    window.addEventListener('storage', reload)
    window.addEventListener(STAR_EVENT, reload)
    return () => {
      window.removeEventListener('storage', reload)
      window.removeEventListener(STAR_EVENT, reload)
    }
  }, [])
  const toggle = useCallback((id: string) => {
    const next = loadStars()
    if (next.has(id)) next.delete(id)
    else next.add(id)
    try {
      localStorage.setItem(STAR_KEY, JSON.stringify([...next]))
    } catch {
      /* private mode — stars are best-effort, as in the replayer */
    }
    setStars(next)
    window.dispatchEvent(new Event(STAR_EVENT))
  }, [])
  return [stars, toggle]
}

export function StarButton({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      className={`rp5-star${on ? ' on' : ''}`}
      aria-pressed={on}
      aria-label={on ? `Unstar ${label}` : `Star ${label}`}
      title={on ? 'Starred — shows under Starred in the replayer too' : 'Star this hand'}
      onClick={e => {
        e.preventDefault()
        e.stopPropagation()
        onToggle()
      }}
    >
      {on ? '★' : '☆'}
    </button>
  )
}

/** 1 -> "1st", 22 -> "22nd". Finish places read wrong as bare numbers. */
export function ordinal(n: number): string {
  const rem100 = n % 100
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

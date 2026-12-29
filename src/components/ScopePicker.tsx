// Which part of the history the app is looking at.
//
// This was a native <select>, which the OS renders as a list as long as the
// list is — nineteen tournaments filled most of the screen, and it will only
// grow. Worse, the options were indistinguishable: three of them read
// "SPACE KO · 08 Aug 2026", because he plays the same weekly more than once a
// night and the label carried no time.
//
// So: a scrolling popover with a filter, and a row that actually identifies the
// tournament — what time he sat down, how many hands, and what it paid. Picking
// "the one where I lost forty euros" should not require opening five of them.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { fmtMoney } from '../lib/format'
import '../styles/scopepicker.css'

/** Where the chosen grain is remembered. */
const GRAIN_KEY = 'snapfold.scope.grain'

export interface ScopeOption {
  /** The scope string this row selects — a night key, or a history file. */
  value: string
  kind: 'night' | 'tournament' | 'cash'
  label: string
  /** First hand in it — when he actually sat down. */
  date: string
  /**
   * Last hand in it — when he finished. Tournaments are listed by this, not by
   * `date`: two tables opened at 22:00 finish hours apart, and the one he just
   * busted is the one he means by "the last tournament".
   */
  ended?: string
  hands: number
  /** Net €, when there is a summary. Null while a tournament is still running. */
  net: number | null
  /** Nights only: how many tournaments the night covers. */
  parts?: number
}

interface Props {
  scope: string
  /** Whole nights, newest first. Picking one is how you review a session. */
  nights: ScopeOption[]
  /** Single tournaments and cash tables, newest first. */
  events: ScopeOption[]
  latestFile: string | null
  onChange: (scope: string) => void
  /**
   * One grain only — the header's Night and Tournament segments each carry
   * their own list, so the switch between the two is the segment, not a tab
   * inside the popover. Unset: both, with the tabs, as before.
   */
  grain?: 'nights' | 'tournaments'
  /** What the button says, in place of the current choice (which becomes its tooltip). */
  label?: ReactNode
  className?: string
  /**
   * The button is a segment that is not the chosen one yet: clicking it
   * chooses this grain's default instead of opening the list. Once chosen, a
   * click opens the list to pick which one.
   */
  inactive?: boolean
  onActivate?: () => void
  /** What a single one is called: "tournament", or "game" for expressos. */
  one?: string
  /** Labels the list for screen readers, e.g. "Which tournament". */
  listLabel?: string
}

const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/** One row, whichever group it is in — nights and tournaments read the same. */
function Row({ o, on, one, onPick }: { o: ScopeOption; on: boolean; one: string; onPick: (v: string) => void }) {
  return (
    <button className={`sp-row${on ? ' on' : ''}`} onClick={() => onPick(o.value)}>
      <span className="sp-name">
        {o.label}
        {o.kind === 'cash' && <em className="sp-tag">cash</em>}
      </span>
      <span className="sp-meta">
        <span className="sp-when">
          {dayOf(o.date)}
          {o.kind === 'night' ? '' : ` · ${timeOf(o.date)}`}
          {o.ended && o.kind !== 'night' ? ` → ${timeOf(o.ended)}` : ''}
        </span>
        <span className="sp-hands">{o.hands} hands</span>
        {/* A night of three tournaments is a different thing from one, and the
            count is how he tells them apart in the list. */}
        {o.parts != null && o.parts > 1 && <span className="sp-hands">{o.parts} {one}s</span>}
        {/* Null while a tournament is still running, which is exactly when he
            is most likely to be looking for it. */}
        {o.net != null && <span className={o.net >= 0 ? 'pos' : 'neg'}>{fmtMoney(o.net)}</span>}
      </span>
    </button>
  )
}

export default function ScopePicker({ scope, nights, events, latestFile, onChange, grain: fixedGrain, label, className = '', inactive = false, onActivate, listLabel, one = 'tournament' }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrap = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    // Straight into the filter: with this many tournaments, typing three
    // letters of the name is faster than any amount of scrolling.
    search.current?.focus({ preventScroll: true })
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const current = useMemo(() => {
    if (scope === 'all') return 'All history'
    if (scope === 'latest') {
      const l = events.find(o => o.value === latestFile)
      return l ? `Last ${one} — ${l.label}` : `Last ${one}`
    }
    const night = nights.find(o => o.value === scope)
    if (night) return `${night.label} — the whole night`
    const o = events.find(x => x.value === scope)
    return o ? `${o.label} · ${dayOf(o.date)} ${timeOf(o.date)}` : 'Pick a session'
  }, [scope, nights, events, latestFile, one])

  const match = (o: ScopeOption, q: string) =>
    `${o.label} ${dayOf(o.date)} ${timeOf(o.date)}`.toLowerCase().includes(q)

  const [shownNights, shownEvents] = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return [nights, events]
    return [nights.filter(o => match(o, q)), events.filter(o => match(o, q))]
  }, [nights, events, query])

  /**
   * Which grain the list is showing.
   *
   * Both were always here, stacked — nights and then tournaments underneath. At
   * nineteen nights that put every single tournament below the fold, so the half
   * of the list he was not looking at cost him the half he was. One at a time,
   * and the choice is remembered, because whichever grain he reviews at is a
   * habit rather than a per-open decision.
   */
  const [savedGrain, setGrain] = useState<'nights' | 'tournaments'>(() => {
    try {
      return localStorage.getItem(GRAIN_KEY) === 'tournaments' ? 'tournaments' : 'nights'
    } catch {
      return 'nights'
    }
  })
  const chooseGrain = (g: 'nights' | 'tournaments') => {
    setGrain(g)
    try {
      localStorage.setItem(GRAIN_KEY, g)
    } catch {
      /* private browsing, or storage full — the picker still works */
    }
  }

  const grain = fixedGrain ?? savedGrain
  const rows = grain === 'nights' ? shownNights : shownEvents
  // What a filter found in the tab he is not looking at. Without this, typing a
  // tournament's name while the nights tab is up looks like no such tournament.
  const elsewhere = fixedGrain ? 0 : grain === 'nights' ? shownEvents.length : shownNights.length

  const pick = (next: string) => {
    onChange(next)
    setOpen(false)
  }

  return (
    <div className={`sp ${className}`} ref={wrap}>
      <button
        className={`sp-button${open ? ' open' : ''}${inactive ? ' inactive' : ''}`}
        onClick={() => (inactive && onActivate ? onActivate() : setOpen(o => !o))}
        title={label ? (inactive ? undefined : `${current} — click to choose another`) : 'Which part of your history the whole app looks at'}
        aria-haspopup={inactive ? undefined : 'listbox'}
        aria-expanded={inactive ? undefined : open}
      >
        {label ?? <span className="sp-current">{current}</span>}
        {!inactive && (
          <span className="sp-caret" aria-hidden="true">
            ▾
          </span>
        )}
      </button>

      {open && (
        <div className="sp-pop" aria-label={listLabel}>
          <input
            ref={search}
            className="sp-search"
            value={query}
            placeholder="Filter by name or date…"
            onChange={e => setQuery(e.target.value)}
          />
          {/* Between the filter and the list: it changes what the list is, so it
              reads before the list rather than beside the button that opened it. */}
          {!fixedGrain && (
          <div className="sp-grain" role="tablist">
            <button
              role="tab"
              aria-selected={grain === 'nights'}
              className={`sp-tab${grain === 'nights' ? ' on' : ''}`}
              onClick={() => chooseGrain('nights')}
            >
              Nights<span className="sp-tab-n">{shownNights.length}</span>
            </button>
            <button
              role="tab"
              aria-selected={grain === 'tournaments'}
              className={`sp-tab${grain === 'tournaments' ? ' on' : ''}`}
              onClick={() => chooseGrain('tournaments')}
            >
              Tournaments<span className="sp-tab-n">{shownEvents.length}</span>
            </button>
          </div>
          )}

          <div className="sp-list">
            {/* The Tournament segment's list keeps "follow the latest" at its
                head: it is the default the segment picks on its own. */}
            {!query && fixedGrain === 'tournaments' && latestFile && (
              <>
                <button className={`sp-row wide${scope === 'latest' ? ' on' : ''}`} onClick={() => pick('latest')}>
                  <span className="sp-name">Last {one}</span>
                  <span className="sp-meta">follows whatever you played most recently</span>
                </button>
                <div className="sp-sep" />
              </>
            )}
            {!query && !fixedGrain && (
              <>
                {latestFile && (
                  <button className={`sp-row wide${scope === 'latest' ? ' on' : ''}`} onClick={() => pick('latest')}>
                    <span className="sp-name">Last {one}</span>
                    <span className="sp-meta">follows whatever you played most recently</span>
                  </button>
                )}
                <button className={`sp-row wide${scope === 'all' ? ' on' : ''}`} onClick={() => pick('all')}>
                  <span className="sp-name">All history</span>
                  <span className="sp-meta">every hand, every format</span>
                </button>
                <div className="sp-sep" />
              </>
            )}

            {rows.map(o => (
              <Row key={o.value} o={o} one={one} on={scope === o.value} onPick={pick} />
            ))}

            {!rows.length && (
              <p className="sp-empty small">
                {query ? <>Nothing matches “{query}”{elsewhere > 0 && ' here'}.</> : 'Nothing here yet.'}
              </p>
            )}

            {/* Offered rather than switched to. Moving him to the other tab
                because his own tab came up empty would be answering a question
                he did not ask. */}
            {query && elsewhere > 0 && (
              <button
                className="sp-elsewhere"
                onClick={() => chooseGrain(grain === 'nights' ? 'tournaments' : 'nights')}
              >
                {elsewhere} match{elsewhere === 1 ? '' : 'es'} under{' '}
                {grain === 'nights' ? 'Tournaments' : 'Nights'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

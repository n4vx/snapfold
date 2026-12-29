// The left rail — the places in the app, and the few things that belong to
// him rather than to a page.
//
// Replayer E (Dec 2026) moved the navigation out of a bar across the top and
// into a 66px column of icons. The full-app design then settled what lives
// where: the rail holds the six tabs, then (at the bottom) keyboard shortcuts,
// Settings, the account and the build number. The game and the slice of
// history moved into each page's title line (components/PageHeader.tsx), the
// coach to that line's "Open in coach", and Refresh to the
// Upload hands page, which sits at the bottom with them.
//
// How it opens. Collapsed it is icons; it widens to 208px OVER the page (the
// page never moves) when the pointer is on it or keyboard focus is inside it,
// and Escape folds it back. On a phone, where there is no room for a column at
// all, the rail becomes a slim bar along the top with a menu button that opens
// the same items as a panel.
//
// Styles: src/styles/rail.css, prefixed nr-.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { hrefFor, navClick, PANEL_HREF, type Panel, type Tab } from '../lib/nav'
import type { Game } from '../lib/gameFormat'
import '../styles/rail.css'

/** The design's glyphs, 24-unit grid, stroked. */
const GLYPHS = {
  report: 'M3 20h18M6 16v-6m6 6V3m6 13V7',
  trends: 'm3 17 6-7 4 4 8-9m-6 0h6v6',
  replayer: 'm6 5-2 1q-2 .5-1.5 2l3 12q.5 2 2 1.5l4-1M9 4q0-2 2-2h8q2 0 2 2v12q0 2-2 2h-8q-2 0-2-2ZM15 7l2 3-2 3-2-3Z',
  ranges: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  lessons: 'M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1ZM12 6v14',
  quiz: 'M9 8a3.1 3.1 0 0 1 6 1c0 2.5-3 2-3 5m0 3v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z',
  settings:
    'M9 4l1-2h4l1 2 2 .8 2.4-.2 2 3.4-1.6 2v4l1.6 2-2 3.4-2.4-.2-2 .8-1 2h-4l-1-2-2-.8-2.4.2-2-3.4 1.6-2v-4l-1.6-2 2-3.4 2.4.2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z',
  coach: 'M4 3h16q1 0 1 1v16q0 1-1 1H4q-1 0-1-1V4q0-1 1-1ZM15 3v18',
  refresh: 'M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6',
  folder: 'M3 6q0-2 2-2h4l2 2h8q2 0 2 2v10q0 2-2 2H5q-2 0-2-2Z',
  scope: 'M12 6v6l4 2M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0Z',
  mtt: 'M7 3h10v6a5 5 0 0 1-10 0ZM7 5H3v2a5 5 0 0 0 5 5M17 5h4v2a5 5 0 0 1-5 5m-4 2v6m-5 1h10',
  expresso: 'M13 2 4 14h7l-1 8 9-12h-7Z',
  cash: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3ZM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
  menu: 'M4 7h16M4 12h16M4 17h16',
  keyboard: 'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2Zm2 4h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 15v3q0 2 2 2h12q2 0 2-2v-3',
  bug: 'M8 9a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0ZM8 11h8M9.5 5.8 8 3.5m6.5 2.3L16 3.5M8 9.5 4.5 7.5M8 13H4m4 2.5-3.5 2.5M16 9.5l3.5-2M16 13h4m-4 2.5 3.5 2.5',
  caret: 'm6 9 6 6 6-6',
  spark: 'M10 3c1.2 6.4 2.5 7.7 9 9-6.5 1.3-7.8 2.6-9 9-1.3-6.4-2.6-7.7-9-9 6.4-1.3 7.7-2.6 9-9ZM19 2v6m-3-3h6m-2 11v4m-2-2h4',
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  chevron: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  logout: 'M15 4h3q2 0 2 2v12q0 2-2 2h-3M10 8l-4 4 4 4M6 12h10',
} as const

export function RailIcon({ name, size = 21 }: { name: keyof typeof GLYPHS; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={GLYPHS[name]} />
    </svg>
  )
}

export const TAB_LABEL: Record<Tab, string> = {
  report: 'Report',
  trends: 'Trends',
  replayer: 'Replayer',
  ranges: 'Ranges',
  lessons: 'Lessons',
  quiz: 'Quiz',
}

export const PANEL_LABEL: Record<Panel, string> = { settings: 'Settings', upload: 'Upload hands' }

export interface NavRailProps {
  tabs: Tab[]
  tab: Tab
  /** Where "Snapfold" goes — the home page chosen in Settings. */
  home: Tab
  /** Settings or Upload hands, open over the current tab — it lights up instead of the tab. */
  panel: Panel | null
  /** Everything hrefFor needs for each tab's own address, item included. */
  game: Game | null
  scope: string
  itemFor: (t: Tab) => string | null
  step: number
  onTab: (t: Tab) => void
  onPanel: (p: Panel) => void

  /** Opens "Report a bug". Null when there is nobody to send one to (the local version). */
  onReportBug: (() => void) | null
  /** Opens the keyboard shortcuts panel. */
  onShortcuts: () => void

  email: string | null
  /** The account could not be loaded: say so and offer a retry, never blank. */
  accountError: string | null
  onRetryAccount: () => void
  heroLine: ReactNode
  onLogOut: (() => void) | null
  logoutFailed: boolean

  version: string
  versionDetail: string
}

export default function NavRail(p: NavRailProps) {
  /** The phone menu, open. (On a desktop the rail opens on hover or focus only.) */
  const [open, setOpen] = useState(false)
  /** Escape folds it even while hovered or focused, until he comes back in. */
  const [escaped, setEscaped] = useState(false)
  const [acctOpen, setAcctOpen] = useState(false)
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !ref.current) return
      // Only when the rail is what Escape is about: focus inside it, or it is
      // open. Escape anywhere else (a modal, the replayer) is not ours.
      if (!open && !acctOpen && !ref.current.contains(document.activeElement)) return
      // An open history picker gets the first Escape; it closes itself.
      if (ref.current.querySelector('.sp-pop')) return
      setAcctOpen(false)
      setOpen(false)
      setEscaped(true)
    }
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
        setAcctOpen(false)
      }
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [open, acctOpen])

  /** Going somewhere closes a pinned rail or the phone menu. */
  const went = () => {
    setOpen(false)
    setAcctOpen(false)
  }

  const cls = ['nr', open && 'open', escaped && 'escaped'].filter(Boolean).join(' ')
  const here = p.panel ? PANEL_LABEL[p.panel] : TAB_LABEL[p.tab]

  return (
    <div className="nr-slot">
      <nav
        ref={ref}
        className={cls}
        aria-label="Snapfold navigation"
        onPointerEnter={() => setEscaped(false)}
        onFocus={() => setEscaped(false)}
        onPointerLeave={() => {
          // A mouse click leaves focus on the item, and :focus-within would
          // then hold the rail open after the pointer has gone. Keyboard focus
          // keeps it open; a click's leftover focus does not.
          const a = document.activeElement as HTMLElement | null
          if (!open && a && ref.current?.contains(a) && !a.matches(':focus-visible') && !a.closest('.sp, .nr-acct-pop')) a.blur()
        }}
      >
        <div className="nr-top">
          {/* The phone bar's own "Snapfold". On a desktop the wordmark is the
              fixed one below, outside the rail, so the rail opening never moves it. */}
          <a
            className="nr-wordmark"
            href={hrefFor({ tab: p.home, game: p.game, scope: p.scope, item: p.itemFor(p.home), step: p.step })}
            title={`Snapfold — go to your home page (${TAB_LABEL[p.home]})`}
            onClick={navClick(() => {
              went()
              p.onTab(p.home)
            })}
          >
            Snapfold
          </a>
          {/* Phone only: the bar says where he is, since the page title is under it. */}
          <span className="nr-here">{here}</span>
          <button
            className="nr-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            onClick={() => setOpen(o => !o)}
          >
            <RailIcon name={open ? 'close' : 'menu'} size={22} />
          </button>
        </div>

        <div className="nr-body">
          <div className="nr-group">
            {p.tabs.map(t => {
              const on = !p.panel && p.tab === t
              return (
                // Anchors, so cmd-click still opens a tab in a new browser tab.
                <a
                  key={t}
                  className={`nr-item${on ? ' active' : ''}`}
                  href={hrefFor({ tab: t, game: p.game, scope: p.scope, item: p.itemFor(t), step: p.step })}
                  aria-current={on ? 'page' : undefined}
                  aria-label={TAB_LABEL[t]}
                  title={TAB_LABEL[t]}
                  onClick={navClick(() => {
                    went()
                    p.onTab(t)
                  })}
                >
                  <span className="nr-ico">
                    <RailIcon name={t} />
                  </span>
                  <span className="nr-label">{TAB_LABEL[t]}</span>
                </a>
              )
            })}
          </div>

          <div className="nr-space" />

          <a
            className={`nr-item${p.panel === 'upload' ? ' active' : ''}`}
            href={PANEL_HREF.upload}
            aria-current={p.panel === 'upload' ? 'page' : undefined}
            aria-label={PANEL_LABEL.upload}
            title={PANEL_LABEL.upload}
            onClick={navClick(() => {
              went()
              p.onPanel('upload')
            })}
          >
            <span className="nr-ico">
              <RailIcon name="upload" />
            </span>
            <span className="nr-label">{PANEL_LABEL.upload}</span>
          </a>
          {/* On a phone it is in Settings only (rail.css hides this one). */}
          {p.onReportBug && (
            <button
              className="nr-item nr-bug"
              onClick={() => {
                went()
                p.onReportBug?.()
              }}
              aria-label="Report a bug"
              title="Report a bug"
            >
              <span className="nr-ico">
                <RailIcon name="bug" />
              </span>
              <span className="nr-label">Report a bug</span>
            </button>
          )}
          <button
            className="nr-item"
            onClick={() => {
              went()
              p.onShortcuts()
            }}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts"
          >
            <span className="nr-ico">
              <RailIcon name="keyboard" />
            </span>
            <span className="nr-label">Shortcuts</span>
          </button>
          <button
            className={`nr-item${p.panel === 'settings' ? ' active' : ''}`}
            onClick={() => {
              went()
              p.onPanel('settings')
            }}
            aria-pressed={p.panel === 'settings'}
            aria-label="Settings"
            title="Your poker room, colours and your coach's AI key"
          >
            <span className="nr-ico">
              <RailIcon name="settings" />
            </span>
            <span className="nr-label">Settings</span>
          </button>

          {p.accountError ? (
            <button className="nr-item nr-warn" onClick={p.onRetryAccount} title={p.accountError} aria-label="Account not loaded — retry">
              <span className="nr-ico nr-avatar">!</span>
              <span className="nr-label">Account not loaded — retry</span>
            </button>
          ) : (
            <button
              className={`nr-item nr-account${acctOpen ? ' on' : ''}`}
              onClick={() => setAcctOpen(v => !v)}
              aria-expanded={acctOpen}
              aria-label={p.email ? `Account: ${p.email}` : 'Account'}
              title={p.email ?? 'Account'}
            >
              <span className="nr-ico nr-avatar">{(p.email ?? '?')[0].toUpperCase()}</span>
              <span className="nr-label nr-email">{p.email ?? 'Account'}</span>
            </button>
          )}

          {/* He reads this to know he is on the latest deploy — always visible. */}
          <span className="nr-version" title={p.versionDetail}>
            v{p.version}
          </span>
        </div>

        {acctOpen && (
          <div className="nr-acct-pop" role="dialog" aria-label="Account">
            {p.email && <div className="nr-acct-email">{p.email}</div>}
            <div className="nr-acct-hero">{p.heroLine}</div>
            {p.onLogOut && (
              <button className="nr-acct-out" onClick={p.onLogOut}>
                <RailIcon name="logout" size={17} />
                {p.logoutFailed ? 'Could not log out — try again.' : 'Log out'}
              </button>
            )}
            <div className="nr-acct-build">
              v{p.version}
              {p.versionDetail && ` · ${p.versionDetail}`}
            </div>
          </div>
        )}
      </nav>
      {/* The one wordmark, desktop: top-left of the app, over the rail column and
          into the title row, the same size and place whether the rail is folded
          or open — it sits above the rail rather than in it. No logo mark: the
          app has no designed one yet. It goes home (Settings → Home page). */}
      <a
        className="nr-brand"
        href={hrefFor({ tab: p.home, game: p.game, scope: p.scope, item: p.itemFor(p.home), step: p.step })}
        title={`Snapfold — go to your home page (${TAB_LABEL[p.home]})`}
        onClick={navClick(() => {
          went()
          p.onTab(p.home)
        })}
      >
        Snapfold
        {/* Under the wordmark while the rail is open (or the wordmark is
            pointed at): which build this is, without moving the name. */}
        <span className="nr-brand-ver" title={p.versionDetail}>
          v{p.version}
        </span>
      </a>
    </div>
  )
}

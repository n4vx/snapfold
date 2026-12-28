// The coach as a column down the right of the page.
//
// The live site's coach (v1.29), restyled for Replayer E and nothing more: the
// same column that squeezes the page instead of covering it, the same bar with
// its close button, the conversation's own header (thread list, following, pop
// out), the messages and the text box. The page stays fully usable while it is
// open — he steps through hands in the replayer and types questions about the
// one on screen — so nothing here takes keys away from the page.
//
// The one addition is the slide: the › in its header tucks it away and a tab
// on the window's edge brings it back, without closing it, so a half-typed
// question or an answer still arriving survives. Closing is the live behaviour.
// Both sit in the conversation's own header (no second bar above it), and the
// tucked tab gets a strip of its own, so neither covers anything on the page.
//
// A sibling of the browser-window popout rather than a replacement. Two screens:
// pop it out. One screen: open it here. Never both at once — the popout closes
// this, because the same conversation twice on one screen is noise.
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import Coach from '../views/Coach'
import type { HandCard } from '../lib/handCard'
import type { HeroRef } from '../lib/hero'
import type { Hand } from '../lib/types'
import '../styles/coachdock.css'

const WIDTH_KEY = 'snapfold-coach-side'

const DEFAULT_W = 440
const MIN_W = 340
/** The page keeps at least this much: the coach squeezes it, it never hides it. */
const PAGE_MIN = 560

function load(): number {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY))
    if (Number.isFinite(raw) && raw > 0) return raw
  } catch {
    /* private mode — the default is fine */
  }
  return DEFAULT_W
}

/**
 * Keep the column a column. Saved on a wide monitor and opened on the laptop, a
 * width can leave the page no room at all, so it is clamped on every open and
 * every resize of the browser.
 */
function clamp(w: number): number {
  return Math.round(Math.min(Math.max(w, MIN_W), Math.max(MIN_W, window.innerWidth - PAGE_MIN)))
}

function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={dir === 'right' ? 'm9 6 6 6-6 6' : 'm15 6-6 6 6 6'} />
    </svg>
  )
}

interface Props {
  scope: string | null
  collapsed: boolean
  onScopeChange: (scope: string) => void
  /** Slide it away (keeps the conversation) or back. */
  onCollapse: () => void
  onExpand: () => void
  /** The bar's button, and popping out: the column goes. */
  onClose: () => void
  /** Hand the replayer is showing, for follow mode. */
  viewing?: string | null
  viewingCard?: HandCard | null
  onOpenHand?: (id: string, step?: number) => void
  hrefForHand?: (id: string, step?: number) => string
  /** His hands, so a coach's solve card is rebuilt from the hand (see Coach). */
  hands?: Hand[]
  heroNames?: HeroRef
}

export default function CoachDock({
  scope,
  collapsed,
  onScopeChange,
  onCollapse,
  onExpand,
  onClose,
  viewing,
  viewingCard,
  onOpenHand,
  hrefForHand,
  hands,
  heroNames,
}: Props) {
  const [width, setWidth] = useState(() => clamp(load()))
  const resize = useRef<{ x: number; w: number } | null>(null)
  const latest = useRef(width)

  const save = useCallback((w: number) => {
    latest.current = w
    setWidth(w)
  }, [])

  useEffect(() => {
    const onResize = () => save(clamp(latest.current))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [save])

  // The squeeze: the page gives up the column's width instead of sitting under
  // it. Tucked away, it keeps just the strip the tab sits in.
  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--coach-side-w', collapsed ? 'var(--coach-tab-w)' : `${width}px`)
    document.body.classList.add('coach-side-open')
    return () => {
      document.body.classList.remove('coach-side-open')
      root.style.removeProperty('--coach-side-w')
    }
  }, [width, collapsed])

  const persist = () => {
    try {
      localStorage.setItem(WIDTH_KEY, String(latest.current))
    } catch {
      /* private mode — it just will not remember the width */
    }
  }
  const onEdgeDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    resize.current = { x: e.clientX, w: latest.current }
    document.body.classList.add('coach-side-resizing')
  }
  const onEdgeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = resize.current
    if (!r) return
    // The edge is on the left, so dragging left widens it.
    save(clamp(r.w - (e.clientX - r.x)))
  }
  const onEdgeUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!resize.current) return
    resize.current = null
    e.currentTarget.releasePointerCapture(e.pointerId)
    document.body.classList.remove('coach-side-resizing')
    persist()
  }

  // Portalled to the body: the view wrapper animates a transform, and a fixed
  // element inside a transformed ancestor positions against that ancestor.
  return createPortal(
    <>
      <section
        className={`cd${collapsed ? ' collapsed' : ''}`}
        style={{ width }}
        aria-label="Coach"
        // Slid away it is also visibility:hidden (coachdock.css), so nothing
        // inside can be tabbed into.
        aria-hidden={collapsed || undefined}
      >
        <div
          className="cd-edge"
          onPointerDown={onEdgeDown}
          onPointerMove={onEdgeMove}
          onPointerUp={onEdgeUp}
          onPointerCancel={onEdgeUp}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the coach"
          title="Drag to resize"
        />
        <div className="cd-body">
          <Coach
            scope={scope}
            embedded
            docked
            hidden={collapsed}
            viewing={viewing}
            viewingCard={viewingCard}
            onScopeChange={onScopeChange}
            onOpenHand={onOpenHand}
            hrefForHand={hrefForHand}
            hands={hands}
            heroNames={heroNames}
            // Popping out closes this column. Never both at once — the same
            // conversation twice on one screen is noise, and this is the copy
            // that stops following what you type in the other one.
            onPopOut={onClose}
            // Hide and close live in the conversation's own header, at its
            // right end: one header row, and nothing of the column's sits over
            // the page beside it.
            headTools={
              <>
                <button className="cd-tool" onClick={onCollapse} title="Hide the coach — the conversation is kept" aria-label="Hide the coach">
                  <Chevron dir="right" />
                </button>
                <button className="cd-tool" onClick={onClose} title="Close the coach" aria-label="Close the coach">
                  <PanelIcon />
                </button>
              </>
            }
          />
        </div>
      </section>
      {/* Tucked away: a tab on the window's edge brings it back. The page keeps
          a strip for it (coachdock.css), so it never sits over a control. */}
      {collapsed && (
        <button className="cd-handle" onClick={onExpand} aria-label="Show the coach" title="Show the coach">
          <Chevron dir="left" />
          <span className="cd-handle-label">Coach</span>
        </button>
      )}
    </>,
    document.body
  )
}

/**
 * A panel with its divider on the right: the coach's column. Mirrors the ☰ the
 * conversation list uses (divider on the left), so the two never read as the
 * same button.
 */
export function PanelIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="15" rx="3.5" />
      <line x1="14.5" y1="4.5" x2="14.5" y2="19.5" />
    </svg>
  )
}

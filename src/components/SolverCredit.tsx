// Who made the solver, and where the source of the build we run lives.
//
// The compiled solver (public/solver/**) is sent to visitors' browsers, and the
// hosted one answers their solves. It is AGPL, so everyone it runs for must be
// able to reach its source. He asked (27 Dec 2026) that this not crowd the text:
// the words about the solver carry it on hover (on a phone, a tap), on the
// front page and on the "Solver" title of every solve card.
//
// At the main open-source launch, SOLVER_SOURCE_URL moves to solver/ in the
// public Snapfold repo. Change it here only.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import '../styles/solvercredit.css'

export const SOLVER_SOURCE_URL = 'https://github.com/n4vx/snapfold-solver'
const ENGINE_URL = 'https://github.com/b-inary/postflop-solver'
const FORK_URL = 'https://github.com/mattallty/postflop-solver'

export default function SolverCredit({ children, className = '' }: { children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const words = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLSpanElement>(null)
  const closeTimer = useRef<number | null>(null)
  /** Opened by a tap, click or Enter: stays open until a tap outside or Escape (leaving with the mouse does not close it). */
  const pinned = useRef(false)
  /**
   * Where the popup sits, in viewport pixels. It floats over the whole page (a
   * portal on <body>): attached to the words, inside a scrolling column — the
   * replayer's decision list on a phone — it was cut off by the column's edge.
   */
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)

  const show = () => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current)
    setOpen(true)
  }
  // A short grace period, so the pointer can travel from the words to the links.
  // Only for a hover: what a tap or click opened stays open.
  const hide = () => {
    if (pinned.current) return
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => setOpen(false), 200)
  }
  const close = () => {
    pinned.current = false
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const away = (e: Event) => {
      const t = e.target as Node
      if (box.current?.contains(t) || pop.current?.contains(t)) return
      close()
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close()
    // Placed once; scrolling or resizing moves the words away from it, so it closes.
    const gone = (e: Event) => {
      if (e.type === 'scroll' && pop.current?.contains(e.target as Node)) return
      close()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    window.addEventListener('scroll', gone, true)
    window.addEventListener('resize', gone)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', esc)
      window.removeEventListener('scroll', gone, true)
      window.removeEventListener('resize', gone)
    }
  }, [open])

  // Placed from the words once shown: below them (above when there is no room
  // below), and kept inside the viewport sideways.
  useLayoutEffect(() => {
    if (!open) {
      setAt(null)
      return
    }
    const w = words.current?.getBoundingClientRect()
    const el = pop.current
    if (!w || !el) return
    const margin = 8
    const vw = document.documentElement.clientWidth
    const vh = window.innerHeight
    const left = Math.max(margin, Math.min(w.left, vw - margin - el.offsetWidth))
    const below = w.bottom + 6
    const above = w.top - 6 - el.offsetHeight
    const top = below + el.offsetHeight > vh - margin && above > margin ? above : below
    setAt({ left, top })
  }, [open])

  useEffect(
    () => () => {
      if (closeTimer.current != null) window.clearTimeout(closeTimer.current)
    },
    []
  )

  return (
    <span className={`scr ${className}`} ref={box} onMouseEnter={show} onMouseLeave={hide}>
      <button
        type="button"
        ref={words}
        className="scr-words"
        aria-expanded={open}
        // A tap (which also fires mouseenter and focus) or click OPENS and pins it;
        // it never toggles it shut — that made a phone's first tap open and close
        // it at once. A tap outside, or Escape, closes it.
        onClick={e => {
          e.stopPropagation()
          pinned.current = true
          show()
        }}
        onFocus={show}
      >
        {children}
      </button>
      {open &&
        createPortal(
          <span
            className="scr-pop"
            ref={pop}
            role="dialog"
            aria-label="About the solver"
            // Hidden for the one frame before it is placed, so it never flashes at 0,0.
            style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: 'hidden' }}
            onMouseEnter={show}
            onMouseLeave={hide}
            onClick={e => e.stopPropagation()}
          >
            <span>
              <a href={ENGINE_URL} target="_blank" rel="noreferrer">postflop-solver</a> by b-inary, in{' '}
              <a href={FORK_URL} target="_blank" rel="noreferrer">mattallty's maintained version</a>.
            </span>
            <span>
              Open source (AGPL-3.0).{' '}
              <a href={SOLVER_SOURCE_URL} target="_blank" rel="noreferrer">Source of the build Snapfold runs</a>.
            </span>
          </span>,
          document.body
        )}
    </span>
  )
}

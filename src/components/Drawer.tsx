// A panel over the right of the page, on a dimmed backdrop — the keyboard
// shortcuts list. (The coach used to be one too; it is a side panel beside the
// page again, see CoachDock.tsx.) Styles: coachdock.css, prefixed dr-.
import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import '../styles/coachdock.css'

function CloseIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M6 18 18 6" />
    </svg>
  )
}

/**
 * A panel over the right of the page: the coach, or the shortcuts list.
 *
 * Portalled to the body: the view wrapper animates a transform, and a fixed
 * element inside a transformed ancestor positions against that ancestor.
 * Keys pressed inside it stay inside it — otherwise an arrow key on a button in
 * here would step the replayer underneath.
 */
export function Drawer({
  title,
  label,
  onClose,
  width,
  edge,
  children,
}: {
  title: string
  label: string
  onClose: () => void
  width?: number
  /** The resize handle, when the drawer has one. */
  edge?: ReactNode
  children: ReactNode
}) {
  const panel = useRef<HTMLElement>(null)
  // Whatever had focus when it opened gets it back when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    panel.current?.querySelector<HTMLElement>('.dr-x')?.focus({ preventScroll: true })
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // An open picker inside takes the first Escape.
      if (panel.current?.querySelector('.sp-pop')) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const keep = (e: ReactKeyboardEvent) => {
    if (e.key !== 'Escape') e.stopPropagation()
  }

  return createPortal(
    <div className="dr">
      <div className="dr-scrim" aria-hidden="true" onClick={onClose} />
      <aside
        ref={panel}
        className="dr-panel"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        style={width ? { width } : undefined}
        onKeyDown={keep}
      >
        {edge}
        <div className="dr-head">
          <h2>{title}</h2>
          <button className="dr-x" onClick={onClose} title={`Close ${label} (Esc)`} aria-label={`Close ${label}`}>
            <CloseIcon />
          </button>
        </div>
        {children}
      </aside>
    </div>,
    document.body
  )
}

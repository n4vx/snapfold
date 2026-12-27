// Size and palette for the coach, and nothing else in the app.
import { useEffect, useRef, useState } from 'react'
import { DEFAULT_PREFS, THEMES, ZOOMS, type CoachPrefs } from '../lib/coachPrefs'
import '../styles/coachprefs.css'

interface Props {
  prefs: CoachPrefs
  onChange: (patch: Partial<CoachPrefs>) => void
}

export default function CoachSettings({ prefs, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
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

  const i = ZOOMS.indexOf(prefs.zoom as (typeof ZOOMS)[number])
  const step = (by: number) => {
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, i + by))]
    if (next !== prefs.zoom) onChange({ zoom: next })
  }

  return (
    <div className="cxs" ref={wrap}>
      <button
        className={`cxs-btn${open ? ' on' : ''}`}
        onClick={() => setOpen(o => !o)}
        title="Size and colours for the coach"
        aria-label="Coach display settings"
        aria-expanded={open}
      >
        ⚙
      </button>

      {open && (
        <div className="cxs-pop" role="dialog" aria-label="Coach display settings">
          <div className="cxs-group">
            <div className="cxs-label">Text size</div>
            <div className="cxs-size">
              <button onClick={() => step(-1)} disabled={i <= 0} aria-label="Smaller">
                A
              </button>
              <span className="cxs-readout">{Math.round(prefs.zoom * 100)}%</span>
              <button
                className="cxs-big"
                onClick={() => step(1)}
                disabled={i >= ZOOMS.length - 1}
                aria-label="Bigger"
              >
                A
              </button>
            </div>
            {/* Everything scales together — type, padding and the bubbles — so
                a bigger setting is a bigger panel, not cramped large text. */}
            <p className="cxs-note">Scales the whole panel, not just the words.</p>
          </div>

          <div className="cxs-group">
            <div className="cxs-label">Palette</div>
            <div className="cxs-themes">
              {THEMES.map(t => (
                <button
                  key={t.key}
                  className={`cxs-theme t-${t.key}${prefs.theme === t.key ? ' on' : ''}`}
                  onClick={() => onChange({ theme: t.key })}
                  aria-pressed={prefs.theme === t.key}
                >
                  <span className="cxs-swatch" aria-hidden="true" />
                  <span className="cxs-theme-name">{t.label}</span>
                  <span className="cxs-theme-note">{t.note}</span>
                </button>
              ))}
            </div>
          </div>

          <button className="cxs-reset" onClick={() => onChange(DEFAULT_PREFS)}>
            Reset
          </button>
        </div>
      )}
    </div>
  )
}

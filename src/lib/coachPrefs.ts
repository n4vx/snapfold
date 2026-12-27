// How the coach looks, remembered.
//
// The coach is the one surface you sit and read for minutes at a time, and on a
// second screen it is further from your face than the rest of the app — so it
// gets its own size and its own palette rather than inheriting the card-room
// dark that suits a replayer full of felt and cards.
//
// Deliberately not app-wide settings. Nothing here escapes the coach.
import { useCallback, useEffect, useState } from 'react'

export type CoachTheme = 'noir' | 'contrast' | 'paper'

export interface CoachPrefs {
  /** Scale factor for the whole panel — type, padding and bubbles together. */
  zoom: number
  theme: CoachTheme
}

/** Stepped rather than a free slider: every stop is a size someone would pick. */
export const ZOOMS = [0.9, 1, 1.15, 1.3, 1.5, 1.75, 2] as const

export const THEMES: { key: CoachTheme; label: string; note: string }[] = [
  { key: 'noir', label: 'Noir', note: 'the rest of the app' },
  { key: 'contrast', label: 'Contrast', note: 'brighter text on black' },
  { key: 'paper', label: 'Paper', note: 'light, for a lit room' },
]

const KEY = 'snapfold-coach-prefs'

/**
 * Where it starts, and where Reset goes back to.
 *
 * Exported so there is one of it: the settings panel used to hard-code its own
 * copy, so Reset went somewhere the coach had never opened at.
 *
 * 115% because this surface is read, not scanned — usually on a second screen,
 * further from your face than the replayer — and 100% of a 14.5px body is a
 * size chosen for a dense table of stats, not for prose.
 */
export const DEFAULT_PREFS: CoachPrefs = { zoom: 1.15, theme: 'noir' }
const DEFAULT = DEFAULT_PREFS

/**
 * Read what was stored, and distrust it.
 *
 * A stored zoom outside the list would be unreachable by the buttons that set
 * it — you could never get back to a size you could read.
 */
function read(): CoachPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (!raw || typeof raw !== 'object') return DEFAULT
    const zoom = ZOOMS.includes(raw.zoom) ? raw.zoom : DEFAULT.zoom
    const theme = THEMES.some(t => t.key === raw.theme) ? raw.theme : DEFAULT.theme
    return { zoom, theme }
  } catch {
    // private mode, or a shape from an older version
    return DEFAULT
  }
}

export function useCoachPrefs(): [CoachPrefs, (patch: Partial<CoachPrefs>) => void] {
  const [prefs, setPrefs] = useState<CoachPrefs>(read)

  /**
   * Follow changes made in the other window.
   *
   * `storage` fires in every same-origin document except the one that wrote, so
   * turning the text up in the popout moves the docked coach with it and there
   * is only ever one answer to "how big is the coach".
   */
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) setPrefs(read())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const update = useCallback((patch: Partial<CoachPrefs>) => {
    setPrefs(prev => {
      const next = { ...prev, ...patch }
      try {
        localStorage.setItem(KEY, JSON.stringify(next))
      } catch {
        /* private mode — it just will not stick */
      }
      return next
    })
  }, [])

  return [prefs, update]
}

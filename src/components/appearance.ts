// The colour he chose, applied to the whole app.
//
// One number: the hue, in degrees. theme.css derives every colour from
// --tone and the felt's saturation from --cloth, so setting these two on the
// root recolours every page at once without re-rendering anything — the hand,
// the step and every scroll position stay exactly where they were.
//
// Kept per device, like the coach's preferences: it is how this screen looks,
// not something about his poker. Applied before React renders (main.tsx), so a
// reload never flashes purple before turning mint.
//
// The formula and the presets are the design's (Snapfold-UI-handoff, Replayer
// E): the felt is pulled more saturated as the hue moves away from purple, or
// a blue or mint table reads grey.

export const DEFAULT_HUE = 256

export const HUE_PRESETS: { name: string; hue: number }[] = [
  { name: 'Purple', hue: 256 },
  { name: 'Blue', hue: 216 },
  { name: 'Mint', hue: 159 },
  { name: 'Amber', hue: 38 },
  { name: 'Coral', hue: 10 },
  { name: 'Pink', hue: 332 },
]

const KEY = 'snapfold-hue'

export function clampHue(v: unknown): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n >= 0 && n <= 359 ? n : DEFAULT_HUE
}

export function savedHue(): number {
  try {
    const raw = localStorage.getItem(KEY)
    return raw == null ? DEFAULT_HUE : clampHue(raw)
  } catch {
    return DEFAULT_HUE
  }
}

/** Paint the app in this hue, and remember it unless told not to. */
export function applyHue(hue: number, save = true): void {
  const h = clampHue(hue)
  const root = document.documentElement
  root.style.setProperty('--tone', String(h))
  root.style.setProperty('--cloth', `${35 + 23 * Math.min(1, Math.abs(h - DEFAULT_HUE) / 78)}%`)
  if (!save) return
  try {
    localStorage.setItem(KEY, String(h))
  } catch {
    /* private mode — the colour lasts until reload */
  }
}

// ——— Reduce motion ———
//
// Per device, beside the hue, for the same reason: it is how this screen
// behaves, not something about his poker. Off means "follow the device" — the
// OS setting still applies (framer-motion's `reducedMotion="user"` and the CSS
// media query) — and on means "always still", whatever the device says. There
// is deliberately no way to force motion back ON over an OS that asked for
// less: that preference is usually there for a reason.

const MOTION_KEY = 'snapfold-reduce-motion'
const MOTION_EVENT = 'snapfold:reduce-motion'

export function savedReduceMotion(): boolean {
  try {
    return localStorage.getItem(MOTION_KEY) === '1'
  } catch {
    return false
  }
}

/** Mark the page so CSS animations stop too, not only framer-motion's. */
export function applyReduceMotion(on: boolean, save = true): void {
  document.documentElement.classList.toggle('reduce-motion', on)
  if (save) {
    try {
      localStorage.setItem(MOTION_KEY, on ? '1' : '0')
    } catch {
      /* private mode — lasts until reload */
    }
  }
  window.dispatchEvent(new CustomEvent(MOTION_EVENT, { detail: on }))
}

/** Subscribe to the switch, for the one MotionConfig at the top of the app. */
export function onReduceMotion(fn: (on: boolean) => void): () => void {
  const h = (e: Event) => fn(!!(e as CustomEvent).detail)
  window.addEventListener(MOTION_EVENT, h)
  return () => window.removeEventListener(MOTION_EVENT, h)
}

// ——— Home page ———
//
// Where the app opens when the address names nowhere (the bare site),
// and where "Snapfold" in the rail goes. Report or Trends; per device, like the
// hue. An address that names a page or a hand always wins over it.

export type HomeTab = 'report' | 'trends'
const HOME_KEY = 'snapfold-home'

export function savedHome(): HomeTab {
  try {
    return localStorage.getItem(HOME_KEY) === 'trends' ? 'trends' : 'report'
  } catch {
    return 'report'
  }
}

export function saveHome(tab: HomeTab): void {
  try {
    localStorage.setItem(HOME_KEY, tab)
  } catch {
    /* private mode — lasts until reload */
  }
}

// ——— Dictation language ———
//
// The coach's mic listens in one language at a time. 'auto' is the browser's own
// (navigator.language); he is French-speaking but asks mostly in English, so the
// default is English and Auto/Français are a choice away. Per device.

export type DictationChoice = 'auto' | 'en-US' | 'fr-FR'
const DICT_KEY = 'snapfold-dictation-lang'

export function savedDictation(): DictationChoice {
  try {
    const v = localStorage.getItem(DICT_KEY)
    // English unless he chose otherwise: "auto" followed his French browser
    // and heard every English question as French (2.01, first real try).
    return v === 'auto' || v === 'fr-FR' ? v : 'en-US'
  } catch {
    return 'en-US'
  }
}

export function saveDictation(v: DictationChoice): void {
  try {
    localStorage.setItem(DICT_KEY, v)
  } catch {
    /* private mode — lasts until reload */
  }
}

/** The language to listen in now. */
export function dictationLang(): string {
  const v = savedDictation()
  return v === 'auto' ? navigator.language || 'en-US' : v
}

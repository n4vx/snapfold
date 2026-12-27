// Dictation for the coach's text box: speech in, text out. Nothing is read aloud.
//
// The browser's own speech recognition (Web Speech API), so there is no server
// code and no AI cost. Chrome and Safari have it; Firefox does not, and there
// the mic button simply is not shown.
//
// How the words land: everything he had typed stays, and what he says streams in
// after it, the guesses (interim results) included, so he watches the sentence
// form. Results that arrive after he has stopped — the engine often sends a
// last one late — are ignored, so a sent question never reappears in the box.
import { useCallback, useEffect, useRef, useState } from 'react'
import { dictationLang } from './appearance'

/* The Web Speech API is not in TypeScript's DOM types; this is the part used. */
interface SpeechAlt { transcript: string }
interface SpeechResult { isFinal: boolean; 0: SpeechAlt; length: number }
interface SpeechEvent { resultIndex: number; results: ArrayLike<SpeechResult> }
interface Recognizer {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: SpeechEvent) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  abort(): void
}
type RecognizerCtor = new () => Recognizer

function ctor(): RecognizerCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognizerCtor; webkitSpeechRecognition?: RecognizerCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export const dictationSupported = (): boolean => typeof window !== 'undefined' && !!ctor()

/** What went wrong, in one line he can act on. Null when it was nothing (he stopped). */
function noteFor(error: string): string | null {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'The microphone is blocked for this site. Allow it from the icon at the left of the address bar, then tap the mic again.'
    case 'audio-capture':
      return 'No microphone was found.'
    case 'no-speech':
      return 'Didn\u2019t catch anything \u2014 tap the mic and try again.'
    case 'network':
      return 'Dictation needs the browser\u2019s speech service, which could not be reached. Your text is kept.'
    case 'aborted':
      return null
    default:
      return `Dictation stopped (${error}). Your text is kept.`
  }
}

/**
 * @param text   the box's current text, read when listening starts
 * @param setText writes the box (his text + what has been said so far)
 */
export function useDictation(text: string, setText: (t: string) => void) {
  const [listening, setListening] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const rec = useRef<Recognizer | null>(null)
  const textRef = useRef(text)
  textRef.current = text
  const setRef = useRef(setText)
  setRef.current = setText

  const stop = useCallback(() => {
    const r = rec.current
    rec.current = null
    if (r) {
      // Detach first: whatever it sends after this is not wanted.
      r.onresult = null
      r.onerror = null
      r.onend = null
      try {
        r.abort()
      } catch {
        /* already stopped */
      }
    }
    setListening(false)
  }, [])

  const start = useCallback(() => {
    const C = ctor()
    if (!C || rec.current) return
    setNote(null)
    const r = new C()
    r.lang = dictationLang()
    r.continuous = true
    r.interimResults = true
    const before = textRef.current
    const base = before && !/\s$/.test(before) ? `${before} ` : before
    let finals = ''
    r.onresult = e => {
      let interim = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]
        if (res.isFinal) finals += res[0].transcript
        else interim += res[0].transcript
      }
      setRef.current(base + (finals + interim).trimStart())
    }
    r.onerror = e => {
      const n = noteFor(e.error)
      if (n) setNote(n)
    }
    // The engine ends on its own after a silence or an error: reflect it.
    r.onend = () => {
      if (rec.current === r) rec.current = null
      setListening(false)
    }
    rec.current = r
    try {
      r.start()
      setListening(true)
    } catch {
      rec.current = null
      setNote('Dictation could not start. Your text is kept.')
    }
  }, [])

  const toggle = useCallback(() => (rec.current ? stop() : start()), [start, stop])

  // Never left listening behind a closed panel.
  useEffect(() => stop, [stop])

  return { supported: dictationSupported(), listening, note, clearNote: () => setNote(null), start, stop, toggle }
}

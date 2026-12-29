// How Snapfold works, in seven slides, for somebody who has just been let in.
//
// It opens by itself once, on the screen a new account lands on before there are
// any hands (App.tsx), and again from Settings whenever it is asked for. The list
// on the left carries the rail's own names and icons, so reading it teaches where
// things are. Study is three tabs on one slide: ranges, lessons, quiz.
//
// The pictures (public/guide/) are the real app on the invented hands of
// scripts/demo.mjs, never anybody's own. Retake them when a screen they show changes.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { RailIcon } from './NavRail'
import '../styles/guide.css'

const SEEN = 'snapfold-guide-seen'

/** Per device. Storage that is blocked reads as seen: a guide that cannot be dismissed is worse than none. */
export function guideSeen(): boolean {
  try {
    return localStorage.getItem(SEEN) === '1'
  } catch {
    return true
  }
}
function markSeen() {
  try {
    localStorage.setItem(SEEN, '1')
  } catch {
    // nothing to keep it in
  }
}

const pic = (name: string) => `/guide/${name}.webp`

interface Ring {
  left: number
  top: number
  width: number
  height: number
}
const pct = (r: Ring): CSSProperties => ({ left: `${r.left}%`, top: `${r.top}%`, width: `${r.width}%`, height: `${r.height}%` })

/** One screen of the app, what to look at in it, and what it is for. */
function Screen({ src, alt, ring, phoneLeft, title, children }: {
  src: string
  alt: string
  ring?: Ring
  /** On a phone the picture is cropped: keep its left side rather than its right. */
  phoneLeft?: boolean
  title: string
  children: ReactNode
}) {
  return (
    <>
      <div className={`gd-shot${phoneLeft ? ' left' : ''}`}>
        <img src={pic(src)} alt={alt} />
        {ring && <i className="gd-ring" style={pct(ring)} aria-hidden="true" />}
      </div>
      <div className="gd-text">
        <h2>{title}</h2>
        {children}
      </div>
    </>
  )
}

const Card = ({ src, title, children }: { src: string; title: string; children: ReactNode }) => (
  <li>
    <img src={pic(src)} alt="" />
    <h3>{title}</h3>
    <p>{children}</p>
  </li>
)

const SLIDES: { name: string; icon: Parameters<typeof RailIcon>[0]['name']; pics: string[]; body: ReactNode }[] = [
  {
    name: 'How it works',
    icon: 'scope',
    pics: ['step-play', 'step-send', 'step-mistakes', 'step-coach'],
    body: (
      <div className="gd-wide">
        <h2>Find out what to fix in your game</h2>
        <p>Snapfold goes through the hands you played and grades your decisions. Here’s the routine after a session:</p>
        <ol className="gd-steps">
          <Card src="step-play" title="1. Play">Play as usual. Snapfold is for afterwards.</Card>
          <Card src="step-send" title="2. Send your hands">
            One click with the Mac app, or drop them on the site. Next time, you’ll find this under Upload hands.
          </Card>
          <Card src="step-mistakes" title="3. See your mistakes">Open the tournament and go through the red ones.</Card>
          <Card src="step-coach" title="4. Ask the coach">Find out why, and what to do next time.</Card>
        </ol>
      </div>
    ),
  },
  {
    name: 'Your hands',
    icon: 'folder',
    pics: ['upload'],
    body: (
      <Screen src="upload" alt="The upload page, with the Mac app to download" phoneLeft title="Send your hands">
        <p>
          On a Mac with Winamax or CoinPoker, get the app. After you play, click <b>Sync now</b> and your new hands are sent. On
          Windows or with GGPoker, drop your files on the site. Next time, that’s <b>Upload hands</b>, in the menu.
        </p>
        <p>The first time, grading takes about 20 minutes. You can look around while it runs.</p>
      </Screen>
    ),
  },
  {
    name: 'Report',
    icon: 'report',
    pics: ['report'],
    body: (
      <Screen src="report" alt="A tournament report: 18 good decisions, 2 close and 3 mistakes" ring={{ left: 65.2, top: 19.5, width: 33.6, height: 61.5 }} title="Start with the Report">
        <p>
          Pick one tournament, one night, or everything you’ve played. Your decisions are sorted into{' '}
          <b className="gd-good">good</b>, <b className="gd-close">close</b> and <b className="gd-bad">mistakes</b>.
        </p>
        <p>You can lose a hand you played well, so look at the mistakes and not only the result.</p>
      </Screen>
    ),
  },
  {
    name: 'Replayer',
    icon: 'replayer',
    pics: ['replayer'],
    body: (
      <Screen src="replayer" alt="The replayer on a hand where folding ace-king was a mistake" ring={{ left: 70, top: 9.6, width: 29, height: 48.5 }} title="Watch the hand again in the Replayer">
        <p>
          Choose <b>Mistakes</b> in the list of hands to see only those. Each decision shows its grade and what was
          better.
        </p>
        <p>Don’t agree with a grade? Point at it and change it.</p>
      </Screen>
    ),
  },
  {
    name: 'Coach',
    icon: 'spark',
    pics: ['coach'],
    body: (
      <Screen src="coach" alt="The coach explaining, beside the hand, why ace-king should be raised" ring={{ left: 63.8, top: 1, width: 35.9, height: 78 }} title="Ask the coach why">
        <p>
          Click <b>Open in coach</b> on any hand or tournament and ask in your own words. It has your hands in front of
          it.
        </p>
        <p>The coach and the quiz need your own Claude or DeepSeek key. Add it once in Settings.</p>
      </Screen>
    ),
  },
  {
    name: 'Trends',
    icon: 'trends',
    pics: ['trends'],
    body: (
      <Screen src="trends" alt="Trends: the share of good decisions, month by month" phoneLeft title="Check your Trends once a month">
        <p>
          One night is mostly luck. Trends shows whether you’re making more good decisions than last month, and on which
          street you still slip.
        </p>
      </Screen>
    ),
  },
  {
    name: 'Study',
    icon: 'lessons',
    pics: ['ranges', 'lessons', 'quiz'],
    body: (
      <div className="gd-wide">
        <h2>Study when you’re not playing</h2>
        <ul className="gd-study">
          <Card src="ranges" title="Ranges">Which hands to play from each seat.</Card>
          <Card src="lessons" title="Lessons">Short lessons that use your own hands as examples.</Card>
          <Card src="quiz" title="Quiz">The coach tests you on spots you’ve really played.</Card>
        </ul>
      </div>
    ),
  },
]

export default function Guide({ last, onClose }: { /** What the last button says. */ last: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const slides = useRef<HTMLDivElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState(0)
  const end = SLIDES.length - 1
  const go = (i: number) => setAt(Math.max(0, Math.min(end, i)))

  useEffect(() => {
    const d = dialog.current
    if (d && !d.open) d.showModal()
    next.current?.focus({ focusVisible: false } as FocusOptions)
    return () => d?.close()
  }, [])

  // The next slide's pictures, so it does not arrive empty.
  useEffect(() => {
    slides.current?.scrollTo(0, 0)
    for (const p of SLIDES[at + 1]?.pics ?? []) new Image().src = pic(p)
  }, [at])

  const close = () => {
    markSeen()
    onClose()
  }
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation() // the page behind has arrow keys of its own
    if (e.key === 'ArrowRight') go(at + 1)
    if (e.key === 'ArrowLeft') go(at - 1)
  }

  return (
    <dialog
      ref={dialog}
      className="gd"
      aria-label="How Snapfold works"
      onKeyDown={onKey}
      onCancel={e => {
        e.preventDefault()
        close()
      }}
    >
      <nav className="gd-nav" aria-label="Guide">
        <div className="gd-mark">Snapfold</div>
        {SLIDES.map((s, i) => (
          <button key={s.name} type="button" aria-label={s.name} aria-current={i === at ? 'step' : undefined} onClick={() => go(i)}>
            <RailIcon name={s.icon} size={20} />
            <span>{s.name}</span>
          </button>
        ))}
      </nav>
      <div className="gd-main">
        <div className="gd-slides" ref={slides}>
          <section key={at} className="gd-slide" aria-live="polite">
            {SLIDES[at].body}
          </section>
        </div>
        <div className="gd-foot">
          {at < end && (
            <button type="button" className="gd-skip" onClick={close}>
              Skip
            </button>
          )}
          <span className="spacer" />
          {at > 0 && (
            <button type="button" className="btn" onClick={() => go(at - 1)}>
              Back
            </button>
          )}
          <button type="button" className="btn primary" ref={next} onClick={() => (at === end ? close() : go(at + 1))}>
            {at === end ? last : 'Next'}
          </button>
        </div>
      </div>
    </dialog>
  )
}

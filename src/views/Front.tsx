// The website: what someone who is not logged in sees at snapf0ld.app.
//
// Not a screen of the app. It says what Snapfold is, takes access requests and
// lets existing accounts log in. Anyone already logged in never reaches it (App
// renders it only when /api/data answers 401).
//
// The page follows ONE hand from top to bottom: it is played, then judged, then
// shown graded in the app, then talked over with the coach. The hand and its
// players are invented (front/hand.json), never his. The verdict
// written below is what the engine gave that hand; if the hand changes, grade
// it again and rewrite it. The pictures in public/front show the same sample
// data.
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { errorSaid } from '../lib/errorSaid'
import { MotionConfig } from 'framer-motion'
import type { Hand } from '../lib/types'
import { buildReplay, type Snapshot } from '../lib/replay'
import PokerTable from '../components/PokerTable'
import LoginForm from '../components/LoginForm'
import SolverCredit from '../components/SolverCredit'
import { SOURCE_URL } from '../lib/sourceUrl'
import sample from './front/hand.json'
import '../styles/front.css'

const HAND = sample as unknown as Hand

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * The line under the table while the hand plays: one per street, not one per
 * action, so there is time to read it. It says what happened and never who is
 * ahead, because that is the question at the end.
 */
function caption(s: Snapshot): string {
  if (s.street === 'flop') return 'You bet the flop. Atlas calls.'
  if (s.street === 'turn') return 'You bet the turn. Atlas calls again.'
  if (s.street === 'preflop') return s.contrib[HAND.heroName!] > HAND.bb ? 'You raise. Atlas calls.' : ''
  return s.stacks[HAND.heroName!] > 0 ? 'Atlas puts you all-in.' : 'You call.'
}

/** The hand, playing itself once. Ends on the question the page is named after. */
function PlayedHand() {
  const snaps = useMemo(() => {
    const all = buildReplay(HAND)
    const start = all.findIndex(s => s.street === 'preflop')
    // Stops at the showdown: the last step pays the pot, and its label covers the
    // cards that beat you.
    return all.slice(Math.max(0, start)).filter(s => !s.winner)
  }, [])
  const last = snaps.length - 1
  const [i, setI] = useState(() => (calm() ? last : 0))
  const [answer, setAnswer] = useState<'luck' | 'play' | null>(null)

  useEffect(() => {
    if (i >= last) return
    const s = snaps[i]
    const next = snaps[i + 1]
    // Folds go by quickly; a new card, and the all-in, get a moment.
    const ms = i === 0 ? 900 : s.action?.type === 'fold' ? 160 : next.street !== s.street || s.street === 'river' ? 750 : 520
    const t = setTimeout(() => setI(i + 1), ms)
    return () => clearTimeout(t)
  }, [i, last, snaps])

  const over = i >= last
  return (
    <div className="fr-hand">
      <div className="fr-felt">
        <PokerTable hand={HAND} snap={snaps[i]} />
      </div>
      <div className="fr-ask" data-over={over} aria-live="polite">
        {!over ? (
          <p className="fr-ask-q">{caption(snaps[i])}</p>
        ) : answer === null ? (
          <>
            <p className="fr-ask-q">A straight on the river. You’re out. Which was it?</p>
            <div className="fr-ask-btns">
              <button type="button" onClick={() => setAnswer('luck')}>Bad luck</button>
              <button type="button" onClick={() => setAnswer('play')}>Bad play</button>
            </div>
          </>
        ) : (
          <>
            <p className="fr-ask-q">
              {answer === 'luck' ? 'Right. Bad luck.' : 'No, that was bad luck.'}{' '}
              <span>You made four decisions and all four were good.</span>
            </p>
            <div className="fr-ask-btns">
              <a href="#why" onClick={e => jump(e, 'why')}>See why</a>
              <button type="button" className="quiet" onClick={() => { setAnswer(null); setI(0) }}>Play it again</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** The app keeps its screens in the address after the #, so the page scrolls by hand. */
function jump(e: { preventDefault: () => void }, id: string) {
  e.preventDefault()
  const el = document.getElementById(id)
  el?.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' })
  if (id === 'access') el?.querySelector('input')?.focus({ preventScroll: true })
}

function RequestAccess() {
  const [email, setEmail] = useState('')
  const [site, setSite] = useState('')
  const [state, setState] = useState<'ready' | 'sending' | 'sent'>('ready')
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (state === 'sending') return
    setState('sending')
    setError(null)
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'request-access', email: email.trim(), note: site.trim() ? `Plays on: ${site.trim()}` : '' }),
      })
      if (res.ok) return setState('sent')
      const body = await res.json().catch(() => ({}))
      setError(errorSaid(body, res.status) || 'Your request was not sent. Please try again.')
    } catch {
      setError('Could not reach Snapfold, so your request was not sent. Check your connection and try again.')
    }
    setState('ready')
  }

  if (state === 'sent') {
    return (
      <p className="fr-sent" role="status">
        Got it. <span>You’ll get an email at {email.trim()} when you’re in.</span>
      </p>
    )
  }
  return (
    <form className="fr-form" onSubmit={submit}>
      <label>
        <span>Email</span>
        <input type="email" name="email" autoComplete="email" required placeholder="you@example.com" value={email} onChange={e => setEmail(e.target.value)} />
      </label>
      <label>
        <span>Where do you play? <i>Optional</i></span>
        <input type="text" name="site" autoComplete="off" maxLength={120} placeholder="PokerStars, Winamax, GGPoker…" value={site} onChange={e => setSite(e.target.value)} />
      </label>
      <button className="fr-btn" type="submit" disabled={state === 'sending'}>
        {state === 'sending' ? 'Sending…' : 'Request access'}
      </button>
      {error && <p className="fr-error" role="alert">{error}</p>}
    </form>
  )
}

export default function Front({ onIn }: { onIn: () => void }) {
  const login = useRef<HTMLDialogElement>(null)
  // The form focuses its field when it mounts, so it is mounted only once asked for.
  const [asked, setAsked] = useState(false)
  const openLogin = () => {
    setAsked(true)
    login.current?.showModal()
  }

  // /join sends people back here to sign up, as /?access.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('access')) {
      document.getElementById('access')?.scrollIntoView({ block: 'start' })
    }
  }, [])

  return (
    <MotionConfig reducedMotion="user">
      <div className="fr">
        <header className="fr-top">
          <span className="fr-mark">Snapfold</span>
          <button type="button" className="fr-link" onClick={openLogin}>Log in</button>
          <a className="fr-btn small" href="#access" onClick={e => jump(e, 'access')}>Request access</a>
        </header>

        <main>
          <section className="fr-hero">
            <h1>Bad luck, <br />or bad play?</h1>
            <div className="fr-pitch">
              <p>Snapfold goes through the hands you played, grades your decisions and tells you why.</p>
              <p className="fr-free">It’s free. No strings attached.</p>
              <a className="fr-btn" href="#access" onClick={e => jump(e, 'access')}>Request access</a>
            </div>
            <PlayedHand />
          </section>

          <section className="fr-why" id="why">
            <h2>You can lose a hand and still play it right.</h2>
            <p>
              Replay your hands action by action. Snapfold marks your decisions good, debatable or a mistake,
              even in the pots you won.
            </p>
          </section>
          <figure className="fr-shot">
            <img className="wide" src="/front/replayer.webp" width={2880} height={1800} loading="lazy" alt="The Snapfold replayer: the poker table in the middle, the list of hands on the left and the four graded decisions on the right." />
            {/* On a phone, the app as it looks on a phone. */}
            <img className="narrow" src="/front/phone-table.webp" width={780} height={1396} loading="lazy" alt="The Snapfold replayer on a phone: the poker table with the action of each street below it." />
            <img className="narrow" src="/front/phone-decision.webp" width={720} height={480} loading="lazy" alt="One graded decision: a turn bet, marked good, with the reason." />
          </figure>

          <section className="fr-coach">
            <figure>
              <picture>
                <source media="(max-width: 620px)" srcSet="/front/phone-coach.webp" width={780} height={1300} />
                <img src="/front/coach.webp" width={880} height={1280} loading="lazy" alt="A chat with the coach. The player asks if they should have folded the river with jacks. The coach says no: they needed to win 32% of the time and win about 64%." />
              </picture>
            </figure>
            <div>
              <h2>Don’t get it? Ask.</h2>
              <p>Talk any hand through with your coach, in plain words.</p>
              <p>
                It knows every hand and game you’ve uploaded, and remembers what you’ve worked on. The better you
                get, the further it takes you.
              </p>
            </div>
          </section>

          <section className="fr-coach fr-solver">
            <div>
              <h2>Or solve it on the spot.</h2>
              <p>
                Down to two players after the flop? Click Solve. You’ll see how a solver plays your exact hand, and
                how close you were.
              </p>
              <p>
                It runs on <SolverCredit>an open-source poker solver</SolverCredit>. Free, like the rest.
              </p>
            </div>
            <figure>
              <img src="/front/solver.webp" width={1146} height={2070} loading="lazy" alt="A solved spot: with jacks on the turn, the solver mixes the bet you made with a slightly bigger one. Both are fine. Below, its strategy for every other hand." />
            </figure>
          </section>

          <section className="fr-habit">
            <div>
              <h2>One bad night, or a habit?</h2>
              <p>
                See what keeps costing you chips, and whether you’re fixing it. Lessons and a quiz are there when
                you want to work on something.
              </p>
            </div>
            <figure>
              <picture>
                <source media="(max-width: 620px)" srcSet="/front/phone-trends.webp" width={780} height={1196} />
                <img src="/front/trends.webp" width={2652} height={760} loading="lazy" alt="A chart of good decisions by month, next to mistakes by street." />
              </picture>
            </figure>
          </section>

          <section className="fr-bs">
            <h2>Get better at poker. Without the bullshit.</h2>
            {/* When the code is public and has a licence, "open source" belongs in this block. */}
            <div className="fr-bs-text">
              <p><b>No subscription. No trial.</b> Snapfold is free and always will be.</p>
              <p>
                The coach runs on your own AI key. You pay the AI company for what you use, and us nothing.
                Everything else works without one.
              </p>
            </div>
          </section>

          <section className="fr-access" id="access">
            <div>
              <h2>Which hand would you check first?</h2>
              <p>Works with any poker site that saves your hands on your computer.</p>
            </div>
            <div>
              <RequestAccess />
              <div className="fr-noroom">
                <h3>Don’t play online yet?</h3>
                <p>Snapfold needs hands you’ve played online. Start with the poker room we recommend.</p>
                <a className="fr-btn line" href="/join">See where to play</a>
              </div>
            </div>
          </section>
        </main>

        <footer className="fr-foot">
          <span className="fr-mark">Snapfold</span>
          <span>The players and hands on this page are made up.</span>
          {SOURCE_URL && <a className="fr-source" href={SOURCE_URL} target="_blank" rel="noreferrer">Source code</a>}
          <button type="button" className="fr-link" onClick={openLogin}>Log in</button>
        </footer>

        <dialog ref={login} className="fr-login" aria-labelledby="fr-login-t" onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close() }}>
          <div>
            <div className="fr-login-h">
              <h2 id="fr-login-t">Log in</h2>
              <button type="button" className="fr-link" onClick={() => login.current?.close()}>Close</button>
            </div>
            {asked && <LoginForm onIn={onIn} />}
          </div>
        </dialog>
      </div>
    </MotionConfig>
  )
}

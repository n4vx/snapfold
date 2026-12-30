// snapf0ld.app/join: for someone who does not play online yet, so has no hands
// to bring. Linked from the sign-up section of the website (views/Front.tsx).
//
// Every link here is a referral link and the page says so. A room goes in ROOMS;
// `note` is for anything a player must know before they join, such as Snapfold
// not reading that room's hands yet. Take the note off when it does.
import { useEffect } from 'react'
import '../styles/front.css'
import '../styles/join.css'

const ROOMS: { name: string; url: string; what: string; how: string; note?: string }[] = [
  {
    name: 'River',
    url: 'https://app.river.poker/play?ref=snapfold',
    what: 'Online poker in crypto.',
    how: 'Texas hold’em, played in USDC. Play in your browser, on public tables or private ones with friends.',
    note: 'Snapfold can’t read River hands yet. We’re working on it.',
  },
]

/** The front page, scrolled to its sign-up form (Front.tsx reads this). */
const ACCESS = '/?access'

export default function Join() {
  useEffect(() => {
    document.title = 'Snapfold: where to play'
  }, [])
  return (
    <div className="fr">
      <header className="fr-top">
        <a className="fr-mark" href="/">Snapfold</a>
        <a className="fr-btn small" href={ACCESS}>Request access</a>
      </header>
      <main>
        <section className="jn-hero">
          <h1>First, you need somewhere to play.</h1>
          <p>Snapfold goes through hands you’ve played online. This is the room we recommend.</p>
        </section>
        <ul className="jn-rooms">
          {ROOMS.map(r => (
            <li className="jn-room" key={r.name}>
              <h2>{r.name}</h2>
              <div>
                <p className="jn-what">{r.what}</p>
                <p>{r.how}</p>
                {r.note && <p>{r.note}</p>}
              </div>
              <a className="fr-btn" href={r.url} target="_blank" rel="noopener sponsored">Join {r.name}</a>
            </li>
          ))}
        </ul>
        <p className="jn-paid">
          This is a referral link: we may earn money if you join through it, and that helps keep Snapfold free. Check
          that you’re allowed to play where you live.
        </p>
        <section className="jn-next">
          <h2>Played a few? Bring them here.</h2>
          <div>
            <p>Snapfold grades your decisions and tells you why. It’s free.</p>
            <a className="fr-btn" href={ACCESS}>Request access</a>
          </div>
        </section>
        <p className="jn-safe">
          18+ only. Play with money you can afford to lose. If it stops being fun, stop and talk to someone:{' '}
          <a href="https://www.gamblingtherapy.org" target="_blank" rel="noreferrer">gamblingtherapy.org</a> is free,
          wherever you live.
        </p>
      </main>
      <footer className="fr-foot">
        <span className="fr-mark">Snapfold</span>
      </footer>
    </div>
  )
}

// Settings: which poker room the app shows, how it looks, the keys, and the coach's AI key.
//
// The poker room comes first and full width: it changes every page, and as a
// small switch among the upload steps nobody saw that it did. Under it, per the
// full-app design (Dec 2026): Appearance (colour, a live felt preview, reduce
// motion) and the keyboard shortcuts on the left; the coach's connection on the
// right. Sending hands has its own page: views/UploadHands.tsx.
import { useState } from 'react'
import { loadAccount, providerName, removeKey } from '../lib/account'
import { useAccount } from '../lib/useAccount'
import KeyForm from '../components/KeyForm'
import { SITE_NAME, SITES, type Site } from '../lib/site'
import ReportBug from '../components/ReportBug'
import { SOURCE_URL } from '../lib/sourceUrl'
import MiniTable from '../components/MiniTable'
import { dictationSupported } from '../components/useDictation'
import Shortcuts from '../components/Shortcuts'
import Guide from '../components/Guide'
import { applyHue, applyReduceMotion, HUE_PRESETS, saveHome, savedHome, savedHue, savedReduceMotion, type HomeTab, saveDictation, savedDictation, type DictationChoice } from '../components/appearance'
import '../styles/account.css'

/** The poker rooms, for the selector. Absent on the empty-account screen: there is nothing to choose from yet. */
export interface Rooms {
  /** The one on screen. */
  site: Site
  hands: Record<Site, number>
  onSite: (s: Site) => void
  onUpload: () => void
}

export default function Settings({ rooms }: { rooms?: Rooms }) {
  const acct = useAccount()
  const [changing, setChanging] = useState(false)
  const [bugOpen, setBugOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const remove = async () => {
    setBusy(true)
    setError(null)
    const r = await removeKey()
    setBusy(false)
    if (!r.ok) setError(r.error)
  }

  const coach = acct.status === 'ready' ? acct.account.coach : null
  const [hue, setHue] = useState(savedHue)
  const pickHue = (h: number) => {
    setHue(h)
    applyHue(h)
  }
  const [home, setHome] = useState<HomeTab>(savedHome)
  const pickHome = (t: HomeTab) => {
    setHome(t)
    saveHome(t)
  }
  const [dictLang, setDictLang] = useState<DictationChoice>(savedDictation)
  const [still, setStill] = useState(savedReduceMotion)
  const toggleStill = () => {
    setStill(!still)
    applyReduceMotion(!still)
  }

  return (
    <div className="st">
      <div className="st-heading">
        <h2>Settings</h2>
        <p>Appearance and account preferences</p>
      </div>
      {rooms && (
        <section className="st-card st-rooms" aria-labelledby="st-room">
          <h3 id="st-room">Poker room</h3>
          <p>
            Snapfold currently shows one site at a time. Select the site you want to analyze: every page and the coach
            switch to it. Saved on this device.
          </p>
          <div className="st-room-list" role="radiogroup" aria-labelledby="st-room">
            {SITES.map(s => {
              const on = rooms.site === s
              const n = rooms.hands[s]
              return (
                <button
                  key={s}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  className={`st-room${on ? ' on' : ''}`}
                  disabled={!n}
                  onClick={() => rooms.onSite(s)}
                >
                  <i aria-hidden="true" />
                  <b>{SITE_NAME[s]}</b>
                  <span>{n ? `${n.toLocaleString('en')} hand${n === 1 ? '' : 's'}` : 'No hands yet'}</span>
                </button>
              )
            })}
          </div>
          <p className="st-note">
            Playing somewhere else too? <button type="button" className="st-link" onClick={rooms.onUpload}>Upload hands</button>
          </p>
        </section>
      )}
      <div className="st-columns">
        <div className="st-pile">
          <section className="st-card" aria-labelledby="st-appearance">
            <h3 id="st-appearance">Appearance</h3>
            <div className="st-appearance">
              <div>
                <h4>Theme color</h4>
                <p>Change the felt, charts and interface together. Saved on this device.</p>
                <div className="st-themes" role="radiogroup" aria-label="Theme color">
                  {HUE_PRESETS.map(p => (
                    <button
                      key={p.hue}
                      type="button"
                      role="radio"
                      aria-checked={hue === p.hue}
                      className={`st-theme${hue === p.hue ? ' on' : ''}`}
                      onClick={() => pickHue(p.hue)}
                    >
                      <i style={{ background: `hsl(${p.hue} 98% 77%)` }} aria-hidden="true" />
                      {p.name}
                    </button>
                  ))}
                </div>
                <label className="st-hue-label" htmlFor="st-hue">
                  Custom hue <output htmlFor="st-hue">{hue}°</output>
                </label>
                <input
                  id="st-hue"
                  className="st-hue"
                  type="range"
                  min={0}
                  max={359}
                  step={1}
                  value={hue}
                  onChange={e => pickHue(Number(e.target.value))}
                />
              </div>
              <div className="st-preview" aria-label="Preview of the table in this colour">
                <MiniTable board={['Kh', '9s', '4c', 'Qs']} hole={['As', 'Ks']} pot="17.25 bb" />
              </div>
            </div>
            <div className="st-motion">
              <div>
                <h4 id="st-motion-label">Reduce motion</h4>
                <p>Skip the deal and chip animations. Your device preference also applies.</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={still}
                aria-labelledby="st-motion-label"
                className="st-switch"
                onClick={toggleStill}
              >
                <i aria-hidden="true" />
              </button>
            </div>
            <div className="st-motion">
              <div>
                <h4 id="st-home-label">Home page</h4>
                <p>Where Snapfold opens, and where the Snapfold name takes you. Saved on this device.</p>
              </div>
              <div className="st-seg" role="radiogroup" aria-labelledby="st-home-label">
                {(['report', 'trends'] as HomeTab[]).map(t => (
                  <button
                    key={t}
                    type="button"
                    role="radio"
                    aria-checked={home === t}
                    className={home === t ? 'on' : ''}
                    onClick={() => pickHome(t)}
                  >
                    {t === 'report' ? 'Report' : 'Trends'}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="st-card" aria-labelledby="st-keys">
            <h3 id="st-keys">Keyboard shortcuts</h3>
            <Shortcuts />
          </section>
        </div>

        <div className="st-pile">
          <section className="st-card" aria-labelledby="st-coach">
            <h3 id="st-coach">Coach connection</h3>
            {acct.status === 'loading' || acct.status === 'idle' ? (
              <p>Loading…</p>
            ) : acct.status === 'error' ? (
              <>
                <p className="login-error">{acct.message}</p>
                <button className="btn" onClick={() => void loadAccount()}>
                  Try again
                </button>
              </>
            ) : acct.status === 'out' ? (
              <p>Log in to manage your coach.</p>
            ) : coach?.connected ? (
              <>
                <div className="acct-state">
                  <span>
                    Connected: {providerName(coach.provider)} …{coach.last4 ?? '????'}
                  </span>
                  <button className="btn" onClick={() => void remove()} disabled={busy}>
                    {busy ? 'Removing…' : 'Remove key'}
                  </button>
                </div>
                {error && <p className="login-error">{error}</p>}
                <p className="login-note">
                  Your key is stored encrypted on this app's server and used only for your coach. Set a low spending
                  limit on it with Claude or DeepSeek, and remove it here any time.
                </p>
              </>
            ) : coach?.serverKey && !changing ? (
              <>
                <p>The coach uses the app's own key.</p>
                <div>
                  <button className="btn" onClick={() => setChanging(true)}>
                    Connect my own key instead
                  </button>
                </div>
              </>
            ) : (
              <KeyForm replacing={!!coach?.serverKey} />
            )}
            {dictationSupported() && (
              <div className="st-motion st-dictation">
                <div>
                  <h4 id="st-dict-label">Dictation language</h4>
                  <p>What the mic in the coach listens for. Auto follows your browser.</p>
                </div>
                <div className="st-seg" role="radiogroup" aria-labelledby="st-dict-label">
                  {(
                    [
                      ['auto', 'Auto'],
                      ['en-US', 'English'],
                      ['fr-FR', 'Français'],
                    ] as [DictationChoice, string][]
                  ).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={dictLang === v}
                      className={dictLang === v ? 'on' : ''}
                      onClick={() => {
                        setDictLang(v)
                        saveDictation(v)
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
        <p className="st-note">
          Not sure where to start? <button type="button" className="st-link" onClick={() => setGuideOpen(true)}>How Snapfold works</button>
        </p>
        {acct.status === 'ready' && (
          <p className="st-note">
            Something broken? <button type="button" className="st-link" onClick={() => setBugOpen(true)}>Report a bug</button>
          </p>
        )}
        {SOURCE_URL && (
          <p className="st-note">
            Snapfold is open source (AGPL-3.0). <a href={SOURCE_URL} target="_blank" rel="noreferrer">Source code</a>
          </p>
        )}
      </div>
      {guideOpen && <Guide last="Done" onClose={() => setGuideOpen(false)} />}
      {bugOpen && <ReportBug hand={null} onClose={() => setBugOpen(false)} />}
    </div>
  )
}

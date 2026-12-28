// Settings: how the app looks, the keys, the coach's AI key, and the hands.
//
// Laid out per the full-app design (Dec 2026): Appearance (colour, a live felt
// preview, reduce motion) and the keyboard shortcuts on the left; the coach's
// connection and the hand history on the right. Refresh and Link folder moved
// here from the old top bar — they are things he does now and then, not
// places he goes.
import { useState } from 'react'
import { loadAccount, providerName, removeKey } from '../lib/account'
import { useAccount } from '../lib/useAccount'
import KeyForm from '../components/KeyForm'
import Upload from '../components/Upload'
import { SITE_NAME, type Site } from '../lib/site'
import ReportBug from '../components/ReportBug'
import { SOURCE_URL } from '../lib/sourceUrl'
import MiniTable from '../components/MiniTable'
import { dictationSupported } from '../components/useDictation'
import Shortcuts from '../components/Shortcuts'
import Guide from '../components/Guide'
import { applyHue, applyReduceMotion, HUE_PRESETS, saveHome, savedHome, savedHue, savedReduceMotion, type HomeTab, saveDictation, savedDictation, type DictationChoice } from '../components/appearance'
import '../styles/account.css'

/** What Settings → Hand history needs from the app. Absent on the empty-account screen. */
export interface HistoryControls {
  /** Hosted, hands arrive by upload, so there is nothing for Refresh to read. */
  hosted: boolean
  refreshing: boolean
  onRefresh: () => void
  hands: number
  /** The poker site on screen, and the ones there are hands from. */
  site: Site
  sites: Site[]
  onSite: (s: Site) => void
}

export default function Settings({ onOpenHands, history }: { onOpenHands: () => void; history?: HistoryControls }) {
  const acct = useAccount()
  const [changing, setChanging] = useState(false)
  const [bugOpen, setBugOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploaded, setUploaded] = useState(false)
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

          <section className="st-card" aria-labelledby="st-history">
            <h3 id="st-history">Hand history</h3>
            {history && (
              <>
                {/* After an upload the old count would sit above the new one. */}
                {!uploaded && <p>
                  {history.hands.toLocaleString()} {SITE_NAME[history.site]} hands in your account.
                  {!history.hosted && ' New hands are picked up on their own; Refresh is for when you do not want to wait.'}
                </p>}
                {!history.hosted && (
                  <div className="st-actions">
                    <button className="btn" onClick={history.onRefresh} disabled={history.refreshing}>
                      {history.refreshing ? 'Refreshing…' : 'Refresh'}
                    </button>
                  </div>
                )}
              </>
            )}
            {history && history.sites.length > 1 && (
              <div className="st-motion st-dictation">
                <div>
                  <h4 id="st-site-label">Poker site</h4>
                  <p>Reports, trends and the coach show one site at a time.</p>
                </div>
                <div className="st-seg" role="radiogroup" aria-labelledby="st-site-label">
                  {history.sites.map(s => (
                    <button
                      key={s}
                      type="button"
                      role="radio"
                      aria-checked={history.site === s}
                      className={history.site === s ? 'on' : ''}
                      onClick={() => history.onSite(s)}
                    >
                      {SITE_NAME[s]}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <h4 className="st-sub">Upload hands</h4>
            <Upload key={history?.site} onOpen={onOpenHands} onSent={() => setUploaded(true)} site={history?.site} />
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

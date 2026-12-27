// "Report a bug": one box, and what the app adds to it, said on the page.
//
// Opened from the bug in the rail on a desktop, and from Settings anywhere (on a
// phone that is the only way). Saved by online/lib/bugReport.ts. Hosted only: the
// local version has nobody to send a report to.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { VERSION } from '../buildInfo'
import { reportBug } from '../lib/account'
import { Drawer } from './Drawer'
import '../styles/account.css'

const MAX = 4000
/** What he had typed, kept when the panel is closed by a stray click. */
let draft = ''

export default function ReportBug({ hand, onClose }: { hand: string | null; onClose: () => void }) {
  const [text, setText] = useState(draft)
  const [state, setState] = useState<'writing' | 'sending' | 'sent'>('writing')
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  // The page he was on when he opened it.
  const [page] = useState(() => window.location.hash || '/')

  // After the drawer has put the focus on its close button.
  useEffect(() => {
    const t = window.setTimeout(() => box.current?.focus({ preventScroll: true }), 0)
    return () => window.clearTimeout(t)
  }, [])

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (state !== 'writing' || !text.trim()) return
    setState('sending')
    setError(null)
    const r = await reportBug({ text, page, hand, version: VERSION, browser: navigator.userAgent })
    if (!r.ok) {
      setError(r.error)
      return setState('writing')
    }
    draft = ''
    setState('sent')
  }

  return (
    <Drawer title="Report a bug" label="report a bug" onClose={onClose}>
      {state === 'sent' ? (
        <div className="bug" role="status">
          <p>Sent. Thank you for telling us.</p>
          <div>
            <button className="btn" onClick={onClose}>Close</button>
          </div>
        </div>
      ) : (
        <form className="bug" onSubmit={send}>
          <label className="login-label" htmlFor="bug-text">What went wrong?</label>
          <textarea
            id="bug-text"
            ref={box}
            className="login-input"
            rows={7}
            maxLength={MAX}
            value={text}
            onChange={e => {
              draft = e.target.value
              setText(e.target.value)
            }}
            placeholder="What you did, and what happened instead"
            disabled={state === 'sending'}
          />
          {error && <p className="login-error" role="alert">{error}</p>}
          <p className="login-note">
            Sent with it: your email address, the page you are on{hand ? ` (${hand})` : ''}, the app version and your browser.
          </p>
          <div>
            <button className="btn primary" type="submit" disabled={state === 'sending' || !text.trim()}>
              {state === 'sending' ? 'Sending…' : 'Send'}
            </button>
          </div>
        </form>
      )}
    </Drawer>
  )
}

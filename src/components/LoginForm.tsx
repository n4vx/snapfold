// The way in, as a form rather than the browser's popup.
//
// An ordinary form, in two steps: his email, then the 6-digit code that was
// sent to it. No password exists any more, so there is nothing for a manager to
// save — `autocomplete="one-time-code"` is what lets a phone or Safari offer the
// code straight from the email. The session then lasts a year and renews itself
// each time he uses it.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import '../styles/login.css'

interface Props {
  /** Called once the code was accepted and the session cookie is set. */
  onIn: () => void
  /** Whether to offer "I have an access code". Off on the admin page, which nobody signs up to. */
  signup?: boolean
}

const EMAIL_KEY = 'snapfold.loginEmail'
const RESEND_SECONDS = 60

function rememberedEmail(): string {
  try {
    return localStorage.getItem(EMAIL_KEY) ?? ''
  } catch {
    return ''
  }
}

async function post(payload: object): Promise<{ ok: boolean; error: string | null }> {
  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (res.ok) return { ok: true, error: null }
    const body = await res.json().catch(() => ({}))
    // The firewall's own answer (429) has no words for him.
    if (res.status === 429 && !body.error) return { ok: false, error: 'Too many tries from your connection. Wait ten minutes, then try again.' }
    return { ok: false, error: body.error || `Could not log in (${res.status}).` }
  } catch {
    // The network's fault, not his: say so, or he checks the wrong thing.
    return { ok: false, error: 'Could not reach the server. Is the connection alive?' }
  }
}

export default function LoginForm({ onIn, signup = true }: Props) {
  const [email, setEmail] = useState(rememberedEmail)
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [wait, setWait] = useState(0)
  const [invite, setInvite] = useState('')
  const [hasCode, setHasCode] = useState(false)
  // State updates land a render late; Enter and the sixth digit can both arrive
  // in the same tick, and a second verify would spend one of his five tries.
  const inFlight = useRef(false)
  const codeRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(w => w - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  const send = async () => {
    const address = email.trim()
    if (!address || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    const r = await post({ action: 'send', email: address, ...(invite.trim() ? { invite: invite.trim() } : {}) })
    inFlight.current = false
    setBusy(false)
    if (!r.ok) return setError(r.error)
    try {
      localStorage.setItem(EMAIL_KEY, address)
    } catch {
      /* not worth failing a login over */
    }
    setCode('')
    setStep('code')
    setWait(RESEND_SECONDS)
    setTimeout(() => codeRef.current?.focus(), 0)
  }

  const verify = async (digits: string) => {
    if (digits.length !== 6 || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    const r = await post({ action: 'verify', email: email.trim(), code: digits })
    if (r.ok) {
      onIn()
      return
    }
    inFlight.current = false
    setBusy(false)
    setError(r.error)
  }

  const onCode = (value: string) => {
    const digits = value.replace(/\D/g, '').slice(0, 6)
    setCode(digits)
    if (digits.length === 6) void verify(digits)
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (step === 'email') void send()
    else void verify(code)
  }

  return (
    <form className="login" onSubmit={submit}>
      {step === 'email' ? (
        <>
          <label className="login-label" htmlFor="snapfold-email">
            Email
          </label>
          <div className="login-row">
            <input
              id="snapfold-email"
              className="login-input"
              type="email"
              name="email"
              autoComplete="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoFocus
              disabled={busy}
            />
            <button className="btn primary" type="submit" disabled={busy || !email.trim()}>
              {busy ? 'Sending…' : 'Send code'}
            </button>
          </div>
          {hasCode ? (
            <>
              <label className="login-label" htmlFor="snapfold-invite">
                Access code
              </label>
              <input
                id="snapfold-invite"
                className="login-input"
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                value={invite}
                onChange={e => setInvite(e.target.value)}
                disabled={busy}
              />
            </>
          ) : signup && (
            <button type="button" className="login-link" onClick={() => setHasCode(true)}>
              New here? I have an access code
            </button>
          )}
        </>
      ) : (
        <>
          <p className="login-note">
            If this email has an account — or your access code is right — a code is on its way to{' '}
            {email.trim()}. Type it in this same browser. If nothing arrives within a minute, check spam, then
            send a new one.
          </p>
          <label className="login-label" htmlFor="snapfold-code">
            6-digit code
          </label>
          <div className="login-row">
            <input
              id="snapfold-code"
              ref={codeRef}
              className="login-input"
              type="text"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={e => onCode(e.target.value)}
              placeholder="123456"
              disabled={busy}
            />
            <button className="btn primary" type="submit" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Log in'}
            </button>
          </div>
          <div className="login-row">
            <button className="btn" type="button" disabled={busy || wait > 0} onClick={() => void send()}>
              {wait > 0 ? `Send a new code (${wait})` : 'Send a new code'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={busy}
              onClick={() => {
                setStep('email')
                setError(null)
                setCode('')
              }}
            >
              Use a different email
            </button>
          </div>
        </>
      )}
      {error && <p className="login-error">{error}</p>}
      <p className="login-note">
        You stay logged in on this device for a year, and it renews every time you use it.
      </p>
    </form>
  )
}

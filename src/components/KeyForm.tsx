// Connecting an AI key, in plain words. Used on the Settings page and in place of
// the coach when there is no key yet.
import { useState, type FormEvent } from 'react'
import { connectKey, providerName, type Provider } from '../lib/account'
import '../styles/account.css'

export default function KeyForm({ replacing = false }: { replacing?: boolean }) {
  const [provider, setProvider] = useState<Provider>('anthropic')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || !key.trim()) return
    setBusy(true)
    setError(null)
    const r = await connectKey(provider, key.trim())
    setBusy(false)
    if (r.ok) setKey('')
    else setError(r.error)
  }

  return (
    <form className="login acct-form" onSubmit={submit}>
      <span className="login-label">Which one</span>
      <div className="acct-choice">
        {(['anthropic', 'deepseek'] as Provider[]).map(p => (
          <label key={p} className={provider === p ? 'on' : ''}>
            <input type="radio" name="provider" checked={provider === p} onChange={() => setProvider(p)} disabled={busy} />
            {providerName(p)}
          </label>
        ))}
      </div>
      <label className="login-label" htmlFor="snapfold-key">
        Your key
      </label>
      <div className="login-row">
        <input
          id="snapfold-key"
          className="login-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={e => setKey(e.target.value)}
          placeholder={provider === 'anthropic' ? 'sk-ant-…' : 'sk-…'}
          disabled={busy}
        />
        <button className="btn primary" type="submit" disabled={busy || !key.trim()}>
          {busy ? 'Checking the key…' : replacing ? 'Use this key' : 'Connect'}
        </button>
      </div>
      {error && <p className="login-error">{error}</p>}
      <p className="login-note">
        Get a key at{' '}
        <a href="https://console.anthropic.com" target="_blank" rel="noreferrer">
          console.anthropic.com
        </a>{' '}
        (Claude) or{' '}
        <a href="https://platform.deepseek.com" target="_blank" rel="noreferrer">
          platform.deepseek.com
        </a>{' '}
        (DeepSeek).
      </p>
      <p className="login-note">
        Your key is stored encrypted on this app's server and used only for your coach. Set a low spending limit
        on it with Claude or DeepSeek, and remove it here any time.
      </p>
    </form>
  )
}

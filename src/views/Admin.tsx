// The admin page — who wants in, who uses it, what it costs.
//
// Everything here comes from /api/admin (online/lib/admin.ts), which answers
// the owner's account and refuses every other. This page holds nothing of its
// own: logged out it is a login form, logged in as anyone else it says so.
import { useCallback, useEffect, useState } from 'react'
import LoginForm from '../components/LoginForm'
import type { AccessRequest, BugReport, AccountRow, MonthUse, Overview } from '../../online/lib/adminStore'
import '../styles/admin.css'

type Month = MonthUse & { solveUsd: number }
type Account = Omit<AccountRow, 'thisMonth' | 'lastMonth'> & { thisMonth: Month; lastMonth: Month }
interface Data extends Omit<Overview, 'accounts'> {
  accounts: Account[]
  requests: AccessRequest[]
  /** Everyone waiting; `requests` holds only the newest. */
  waiting: number
  bugs: BugReport[]
  free: { databaseBytes: number; solverUsdPerMonth: number }
}

type State =
  | { status: 'loading' }
  | { status: 'out' }
  | { status: 'refused' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: Data }

const usd = (n: number) => (n > 0 && n < 0.01 ? 'under $0.01' : `$${n.toFixed(2)}`)
const count = (n: number) => n.toLocaleString('en-GB')
const minutes = (ms: number) => (ms === 0 ? '0 min' : ms < 60_000 ? 'under 1 min' : `${count(Math.round(ms / 60_000))} min`)
const mb = (bytes: number) => `${(bytes / 1024 ** 2).toFixed(bytes < 10 * 1024 ** 2 ? 1 : 0)} MB`
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

const add = (accounts: Account[], when: 'thisMonth' | 'lastMonth', key: keyof Month) =>
  accounts.reduce((n, a) => n + a[when][key], 0)

export default function Admin() {
  const [state, setState] = useState<State>({ status: 'loading' })

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin')
      if (res.status === 401) return setState({ status: 'out' })
      if (res.status === 403) return setState({ status: 'refused' })
      if (!res.ok) return setState({ status: 'error', message: `The server answered with an error (${res.status}).` })
      setState({ status: 'ready', data: (await res.json()) as Data })
    } catch {
      setState({ status: 'error', message: 'Could not reach the server.' })
    }
  }, [])

  useEffect(() => {
    document.title = 'Snapfold admin'
    void load()
  }, [load])

  const logOut = async () => {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'logout' }),
    }).catch(() => null)
    if (res?.ok) setState({ status: 'out' })
    else setState({ status: 'error', message: 'Could not log out.' })
  }

  return (
    <div className="ad">
      <header className="ad-top">
        <h1>Snapfold admin</h1>
        {(state.status === 'ready' || state.status === 'refused') && (
          <div className="ad-top-links">
            <a href={`${location.protocol}//${location.host.replace(/^admin\./, '')}/`}>Open the app</a>
            <button type="button" onClick={() => void logOut()}>Log out</button>
          </div>
        )}
      </header>
      {state.status === 'loading' && <p className="ad-quiet">Loading…</p>}
      {state.status === 'out' && <LoginForm signup={false} onIn={() => void load()} />}
      {state.status === 'refused' && <p>This page is only for the owner of Snapfold. You are logged in with another account.</p>}
      {state.status === 'error' && (
        <div className="ad-error">
          <p>{state.message}</p>
          <button className="btn" onClick={() => void load()}>Try again</button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          <Requests requests={state.data.requests} total={state.data.waiting} reload={load} />
          <Bugs bugs={state.data.bugs} reload={load} />
          <Costs data={state.data} />
          <People accounts={state.data.accounts} />
        </>
      )}
    </div>
  )
}

function Requests({ requests, total, reload }: { requests: AccessRequest[]; total: number; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<{ bad: boolean; text: string } | null>(null)
  const waiting = requests.filter(r => r.status === 'pending')
  const decided = requests.filter(r => r.status !== 'pending')

  const act = async (r: AccessRequest, action: 'approve' | 'decline' | 'resend') => {
    if (busy) return
    setBusy(r.id)
    setMessage(null)
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id: r.id }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) setMessage({ bad: true, text: body.error || `That did not work (${res.status}).` })
      else if (action === 'decline') setMessage({ bad: false, text: `${r.email} was declined. No email was sent.` })
      else if (body.emailed) setMessage({ bad: false, text: `${r.email} can log in now, and was emailed to say so.` })
      else setMessage({ bad: true, text: `${r.email} can log in now, but the email could not be sent. Try “Send the email again”.` })
      await reload()
    } catch {
      setMessage({ bad: true, text: 'Could not reach the server. Reload the page to see whether it went through.' })
    }
    setBusy(null)
  }

  return (
    <section>
      <h2>Access requests</h2>
      {message && <p className={message.bad ? 'ad-msg bad' : 'ad-msg'} role="status">{message.text}</p>}
      {waiting.length === 0 && <p className="ad-quiet">Nobody is waiting.</p>}
      {total > waiting.length && (
        <p className="ad-quiet">{total} people are waiting. The newest {waiting.length} are shown.</p>
      )}
      <ul className="ad-reqs">
        {waiting.map(r => (
          <li key={r.id}>
            <div className="ad-req-who">
              <strong>{r.email}</strong>
              <span className="ad-quiet">{day(r.createdAt)}</span>
              {r.note && <p>{r.note}</p>}
            </div>
            <div className="ad-req-do">
              <button className="btn primary" disabled={busy !== null} onClick={() => void act(r, 'approve')}>
                {busy === r.id ? 'Saving…' : 'Approve'}
              </button>
              <button className="btn" disabled={busy !== null} onClick={() => void act(r, 'decline')}>Decline</button>
            </div>
          </li>
        ))}
      </ul>
      {decided.length > 0 && (
        <details className="ad-decided">
          <summary>Already answered ({decided.length})</summary>
          <ul className="ad-reqs">
            {decided.map(r => (
              <li key={r.id}>
                <div className="ad-req-who">
                  <strong>{r.email}</strong>
                  <span className="ad-quiet">
                    {r.status === 'approved' ? 'Approved' : 'Declined'} {r.decidedAt && day(r.decidedAt)}
                    {r.status === 'approved' && !r.invitedAt && ', email not sent'}
                  </span>
                </div>
                <div className="ad-req-do">
                  {r.status === 'approved' ? (
                    <button className="btn" disabled={busy !== null} onClick={() => void act(r, 'resend')}>Send the email again</button>
                  ) : (
                    <button className="btn" disabled={busy !== null} onClick={() => void act(r, 'approve')}>Approve after all</button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function Bugs({ bugs, reload }: { bugs: BugReport[]; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const open = bugs.filter(b => !b.doneAt)
  const done = bugs.filter(b => b.doneAt)

  const mark = async (b: BugReport, action: 'bug-done' | 'bug-open') => {
    if (busy) return
    setBusy(b.id)
    setError(null)
    try {
      const res = await fetch('/api/admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id: b.id }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) setError(body.error || `That did not work (${res.status}).`)
      await reload()
    } catch {
      setError('Could not reach the server. Reload the page to see whether it went through.')
    }
    setBusy(null)
  }

  const row = (b: BugReport) => (
    <li key={b.id}>
      <div className="ad-req-who">
        <strong>{b.email ?? 'Unknown'}</strong>
        <span className="ad-quiet">{day(b.createdAt)}</span>
        <p className="ad-bug-text">{b.text}</p>
        <p className="ad-quiet">{[b.hand, b.page, b.version && `v${b.version}`, b.browser].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="ad-req-do">
        <button className="btn" disabled={busy !== null} onClick={() => void mark(b, b.doneAt ? 'bug-open' : 'bug-done')}>
          {busy === b.id ? 'Saving…' : b.doneAt ? 'Open again' : 'Mark as done'}
        </button>
      </div>
    </li>
  )

  return (
    <section>
      <h2>Bug reports</h2>
      {error && <p className="ad-msg bad" role="status">{error}</p>}
      {open.length === 0 && <p className="ad-quiet">No open reports.</p>}
      <ul className="ad-reqs">{open.map(row)}</ul>
      {done.length > 0 && (
        <details className="ad-decided">
          <summary>Done ({done.length})</summary>
          <ul className="ad-reqs">{done.map(row)}</ul>
        </details>
      )}
    </section>
  )
}

function Costs({ data }: { data: Data }) {
  const { accounts, free, coachSince } = data
  const sum = (key: keyof Month) => [add(accounts, 'thisMonth', key), add(accounts, 'lastMonth', key)] as const
  const coach = sum('coachUsd')
  const unpriced = sum('coachUnpriced')
  const solver = sum('solveUsd')
  const grading = sum('gradeMs')
  const full = data.databaseBytes / free.databaseBytes
  // An answer on a model with no known price is said, not counted as free.
  const coachCell = (i: 0 | 1) => (unpriced[i] ? `${usd(coach[i])} + ${count(unpriced[i])} unpriced` : usd(coach[i]))

  return (
    <section>
      <h2>What it costs you</h2>
      <div className="ad-scroll">
        <table className="data">
          <thead>
            <tr><th>Estimated</th><th className="num">This month</th><th className="num">Last month</th><th>Real bill</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>
                Coach
                <small>
                  {coachSince ? `Answers on your key, counted since ${day(coachSince)}` : 'Answers on your key. None counted yet; earlier ones were not recorded'}
                </small>
              </td>
              <td className="num">{coachSince ? coachCell(0) : '–'}</td>
              <td className="num">{coachSince && new Date(coachSince) < monthStart() ? coachCell(1) : '–'}</td>
              <td><a href="https://platform.claude.com/spending/billing" target="_blank" rel="noreferrer">Anthropic</a></td>
            </tr>
            <tr>
              <td>Solver<small>Saved solves. The first ${free.solverUsdPerMonth} each month are free</small></td>
              <td className="num">{usd(solver[0])}</td>
              <td className="num">{usd(solver[1])}</td>
              <td><a href="https://modal.com/settings/usage" target="_blank" rel="noreferrer">Modal</a></td>
            </tr>
            <tr>
              <td>Grading<small>Server time on the free plan, no charge per hand</small></td>
              <td className="num">{minutes(grading[0])}</td>
              <td className="num">{minutes(grading[1])}</td>
              <td><a href="https://vercel.com/dashboard/usage" target="_blank" rel="noreferrer">Vercel</a></td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="ad-db">
        <div className="ad-db-k">
          <span>Database</span>
          <span>{mb(data.databaseBytes)} of the free {mb(free.databaseBytes)}</span>
        </div>
        <div className={full > 0.8 ? 'ad-bar high' : 'ad-bar'}><i style={{ width: `${Math.min(100, full * 100)}%` }} /></div>
      </div>
    </section>
  )
}

/** Months are UTC, as on the bills and in online/lib/adminStore.ts. */
function monthStart(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

function People({ accounts }: { accounts: Account[] }) {
  return (
    <section>
      <h2>People <span className="ad-quiet">{accounts.length}</span></h2>
      <div className="ad-scroll">
        <table className="data">
          <thead>
            <tr>
              <th>Account</th>
              <th>Last active</th>
              <th className="num">Hands</th>
              <th className="num">Uploads</th>
              <th className="num">Coach answers</th>
              <th className="num">Solves</th>
              <th className="num">Cost to you</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map(a => (
              <tr key={a.email}>
                <td>{a.email}<small>{a.owner ? 'You' : `Joined ${day(a.joinedAt)}`}{a.ownKey && ', own AI key'}</small></td>
                <td>{a.lastActiveAt ? day(a.lastActiveAt) : 'Not yet'}</td>
                <td className="num">{count(a.hands)}</td>
                <td className="num">{mb(a.storedBytes)}</td>
                <td className="num">{count(a.thisMonth.coachAnswers)}</td>
                <td className="num">{count(a.thisMonth.solves)}</td>
                <td className="num">{usd(a.thisMonth.coachUsd + a.thisMonth.solveUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="ad-quiet">Coach answers, solves and cost are for this month.</p>
    </section>
  )
}

// The admin page — who wants in, who uses it, what it costs.
//
// Everything here comes from /api/admin (online/lib/admin.ts), which answers
// the owner's account and refuses every other. This page holds nothing of its
// own: logged out it is a login form, logged in as anyone else it says so.
import { Fragment, useCallback, useEffect, useState } from 'react'
import { errorSaid } from '../lib/errorSaid'
import LoginForm from '../components/LoginForm'
import type { AccessRequest, BugReport, AccountRow, MonthUse, Overview } from '../../online/lib/adminStore'
import '../styles/admin.css'

type Month = MonthUse & { solveUsd: number; gradeUsd: number }
type Account = Omit<AccountRow, 'thisMonth' | 'lastMonth' | 'dataId'> & {
  thisMonth: Month
  lastMonth: Month
  /** Null for the owner, for a user without hands, and when it was not read. */
  grading: { handsTotal: number; handsDone: number; handsFailed: number; handsRemaining: number } | null
  /** Null means no limit. */
  maxBytes: number | null
}
interface Data extends Omit<Overview, 'accounts'> {
  accounts: Account[]
  requests: AccessRequest[]
  /** Everyone waiting; `requests` holds only the newest. */
  waiting: number
  bugs: BugReport[]
  /** What the database's storage costs a month at its size today. */
  databaseUsd: number
  free: { solverUsdPerMonth: number }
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
const mb = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0).replace(/\.0$/, '')} MB`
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
    <div className="own">
      <header className="own-top">
        <h1>Snapfold admin</h1>
        {(state.status === 'ready' || state.status === 'refused') && (
          <div className="own-top-links">
            <a href={`${location.protocol}//${location.host.replace(/^admin\./, '')}/`}>Open the app</a>
            <button type="button" onClick={() => void logOut()}>Log out</button>
          </div>
        )}
      </header>
      {state.status === 'loading' && <p className="own-quiet">Loading…</p>}
      {state.status === 'out' && <LoginForm signup={false} onIn={() => void load()} />}
      {state.status === 'refused' && <p>This page is only for the owner of Snapfold. You are logged in with another account.</p>}
      {state.status === 'error' && (
        <div className="own-error">
          <p>{state.message}</p>
          <button className="btn" onClick={() => void load()}>Try again</button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          <Requests requests={state.data.requests} total={state.data.waiting} reload={load} />
          <Users accounts={state.data.accounts} />
          <Bugs bugs={state.data.bugs} reload={load} />
          <Costs data={state.data} />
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
      if (!res.ok) setMessage({ bad: true, text: errorSaid(body, res.status) || `That did not work (${res.status}).` })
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
      {message && <p className={message.bad ? 'own-msg bad' : 'own-msg'} role="status">{message.text}</p>}
      {waiting.length === 0 && <p className="own-quiet">Nobody is waiting.</p>}
      {total > waiting.length && (
        <p className="own-quiet">{total} people are waiting. The newest {waiting.length} are shown.</p>
      )}
      <ul className="own-reqs">
        {waiting.map(r => (
          <li key={r.id}>
            <div className="own-req-who">
              <strong>{r.email}</strong>
              <span className="own-quiet">{day(r.createdAt)}</span>
              {r.note && <p>{r.note}</p>}
            </div>
            <div className="own-req-do">
              <button className="btn primary" disabled={busy !== null} onClick={() => void act(r, 'approve')}>
                {busy === r.id ? 'Saving…' : 'Approve'}
              </button>
              <button className="btn" disabled={busy !== null} onClick={() => void act(r, 'decline')}>Decline</button>
            </div>
          </li>
        ))}
      </ul>
      {decided.length > 0 && (
        <details className="own-decided">
          <summary>Already answered ({decided.length})</summary>
          <ul className="own-reqs">
            {decided.map(r => (
              <li key={r.id}>
                <div className="own-req-who">
                  <strong>{r.email}</strong>
                  <span className="own-quiet">
                    {r.status === 'approved' ? 'Approved' : 'Declined'} {r.decidedAt && day(r.decidedAt)}
                    {r.status === 'approved' && !r.invitedAt && ', email not sent'}
                  </span>
                </div>
                <div className="own-req-do">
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
      if (!res.ok) setError(errorSaid(body, res.status) || `That did not work (${res.status}).`)
      await reload()
    } catch {
      setError('Could not reach the server. Reload the page to see whether it went through.')
    }
    setBusy(null)
  }

  const row = (b: BugReport) => (
    <li key={b.id}>
      <div className="own-req-who">
        <strong>{b.email ?? 'Unknown'}</strong>
        <span className="own-quiet">{day(b.createdAt)}</span>
        <p className="own-bug-text">{b.text}</p>
        <p className="own-quiet">{[b.hand, b.page, b.version && `v${b.version}`, b.browser].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="own-req-do">
        <button className="btn" disabled={busy !== null} onClick={() => void mark(b, b.doneAt ? 'bug-open' : 'bug-done')}>
          {busy === b.id ? 'Saving…' : b.doneAt ? 'Open again' : 'Mark as done'}
        </button>
      </div>
    </li>
  )

  return (
    <section>
      <h2>Bug reports</h2>
      {error && <p className="own-msg bad" role="status">{error}</p>}
      {open.length === 0 && <p className="own-quiet">No open reports.</p>}
      <ul className="own-reqs">{open.map(row)}</ul>
      {done.length > 0 && (
        <details className="own-decided">
          <summary>Done ({done.length})</summary>
          <ul className="own-reqs">{done.map(row)}</ul>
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
  const gradingUsd = sum('gradeUsd')
  // An answer on a model with no known price is said, not counted as free.
  const coachCell = (i: 0 | 1) => (unpriced[i] ? `${usd(coach[i])} + ${count(unpriced[i])} unpriced` : usd(coach[i]))

  return (
    <section>
      <h2>What it costs you</h2>
      <div className="own-wide">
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
              <td>Grading<small>{minutes(grading[0])} of server time this month. Comes out of the $20 your Vercel plan includes</small></td>
              <td className="num">{usd(gradingUsd[0])}</td>
              <td className="num">{usd(gradingUsd[1])}</td>
              <td><a href="https://vercel.com/dashboard/usage" target="_blank" rel="noreferrer">Vercel</a></td>
            </tr>
            <tr>
              <td>Database storage<small>{mb(data.databaseBytes)} now. Its running time is billed on top</small></td>
              <td className="num">{usd(data.databaseUsd)}</td>
              <td className="num">–</td>
              <td><a href="https://vercel.com/dashboard/stores" target="_blank" rel="noreferrer">Neon, on Vercel</a></td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** Months are UTC, as on the bills and in online/lib/adminStore.ts. */
function monthStart(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

const WEEK_MS = 7 * 86_400_000
const activeThisWeek = (a: Account) => !!a.lastActiveAt && Date.now() - Date.parse(a.lastActiveAt) < WEEK_MS

/** How far somebody has got, so whoever is stuck stands out. */
function statusOf(a: Account): 'Invited' | 'Logged in' | 'Uploaded' | 'Active' {
  if (!a.hands) return a.loggedIn ? 'Logged in' : 'Invited'
  return activeThisWeek(a) ? 'Active' : 'Uploaded'
}
const STATUS_MEANS = {
  Invited: 'Approved, never logged in',
  'Logged in': 'Logged in, no hands uploaded yet',
  Uploaded: 'Has hands, not here in the last 7 days',
  Active: 'Has hands, here in the last 7 days',
}

const gradingText = (a: Account): string => {
  if (!a.hands) return '–'
  if (a.owner) return `${count(Math.min(a.gradedHands, a.hands))} of ${count(a.hands)}`
  if (!a.grading) return 'Not checked'
  return `${count(a.grading.handsDone)} of ${count(a.grading.handsTotal)}`
}
const uploadText = (a: Account): string => {
  if (!a.lastUpload) return 'Never'
  const how = { app: 'Mac app', site: 'website' }
  return `${day(a.lastUpload.at)}${a.lastUpload.via ? `, ${how[a.lastUpload.via]}` : a.owner ? ', sync script' : ''}`
}
const costOf = (m: Month) => m.coachUsd + m.solveUsd + m.gradeUsd

function Users({ accounts }: { accounts: Account[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const sorted = [...accounts].sort((a, b) => (b.lastActiveAt ?? '').localeCompare(a.lastActiveAt ?? ''))
  const never = accounts.filter(a => !a.loggedIn && !a.lastActiveAt).length
  const plural = (n: number) => `${count(n)} user${n === 1 ? '' : 's'}`

  return (
    <section>
      <h2>Users</h2>
      <p className="own-sum">
        {plural(accounts.length)}, {count(accounts.filter(activeThisWeek).length)} active this week, {count(never)} never
        logged in
      </p>
      <div className="own-wide">
        <table className="data">
          <thead>
            <tr>
              <th>User</th>
              <th>Status</th>
              <th>Last active</th>
              <th className="num">Hands</th>
              <th className="num">Graded</th>
              <th className="num">Cost this month</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map(a => {
              const status = statusOf(a)
              const isOpen = open === a.email
              const failed = a.grading?.handsFailed ?? 0
              const full = a.maxBytes ? a.storedBytes / a.maxBytes : 0
              return (
                <Fragment key={a.email}>
                  <tr>
                    <td>
                      <button className="own-user" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : a.email)}>
                        {a.email}
                      </button>
                      {a.owner && <small>You</small>}
                    </td>
                    <td title={STATUS_MEANS[status]}>
                      <span className={`own-status s-${status.replace(' ', '-').toLowerCase()}`}>{status}</span>
                    </td>
                    <td>{a.lastActiveAt ? day(a.lastActiveAt) : 'Not yet'}</td>
                    <td className="num">{count(a.hands)}</td>
                    <td className="num">
                      {gradingText(a)}
                      {failed > 0 && <small className="own-warn">{count(failed)} failed</small>}
                    </td>
                    <td className="num">{usd(costOf(a.thisMonth))}</td>
                  </tr>
                  {isOpen && (
                    <tr className="own-more">
                      <td colSpan={6}>
                        <dl>
                          <div><dt>Joined</dt><dd>{day(a.joinedAt)}</dd></div>
                          <div><dt>Last upload</dt><dd>{uploadText(a)}</dd></div>
                          <div>
                            <dt>Storage</dt>
                            <dd className={full > 0.8 ? 'own-warn' : undefined}>
                              {a.maxBytes ? `${mb(a.storedBytes)} of ${mb(a.maxBytes)}` : `${mb(a.storedBytes)}, no limit`}
                            </dd>
                          </div>
                          <div>
                            <dt>Coach</dt>
                            <dd>
                              {count(a.thisMonth.coachAnswers)} answer{a.thisMonth.coachAnswers === 1 ? '' : 's'},{' '}
                              {a.ownKey ? 'own AI key' : usd(a.thisMonth.coachUsd)}
                            </dd>
                          </div>
                          <div><dt>Solves</dt><dd>{count(a.thisMonth.solves)}, {usd(a.thisMonth.solveUsd)}</dd></div>
                          <div><dt>Grading</dt><dd>{count(a.thisMonth.gradedHands)} hands, {usd(a.thisMonth.gradeUsd)}</dd></div>
                          <div><dt>Cost last month</dt><dd>{usd(costOf(a.lastMonth))}</dd></div>
                        </dl>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="own-quiet">Click a user for details. Coach, solves and grading are for this month.</p>
    </section>
  )
}

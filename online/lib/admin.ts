// Asking for access, and the owner's admin page (/admin).
//
// Both are answered by the login function (online/functions/login.ts), because
// Vercel's plan stops at twelve functions:
//
//   POST /api/login {action:'request-access', email, note?}   anyone
//   GET  /api/admin                                            the owner
//   POST /api/admin {action:'approve'|'decline'|'resend', id}  the owner
//
// The subdomain is only an address. What keeps others out is the check below,
// on every call: the account in the signed session must be his ('me'). The page
// itself holds nothing until this answers.
//
// Approving makes the account at once, so the person logs in with their email
// and the ordinary emailed code; no access code is involved. The email he gets
// about a request links to the page and never approves by itself: mail scanners
// open links, and one would be letting strangers in.
import { accountOf } from './account'
import {
  decideAccessRequest,
  findAccessRequest,
  listAccessRequests,
  markInvited,
  readOverview,
  saveAccessRequest,
  type AccessRequest,
  type MonthUse,
} from './adminStore'
import { FREE, solveCostUsd } from './aiCost'
import { sendAccessRequested, sendWelcome } from './email'
import { createUser, normaliseEmail } from './store'

/** Requests kept in any 24 hours, from everyone together. */
export const REQUESTS_PER_DAY = 50
/**
 * Emails to him about them in the same 24 hours. The free email plan sends 100
 * a day and login codes come out of the same 100, so a flood of requests must
 * not be able to stop people logging in. Later ones still show on the page.
 */
export const REQUEST_EMAILS_PER_DAY = 10
export const NOTE_MAX = 500
/** createUser's daily cap, out of the way (it is a Postgres int). */
const NO_CAP = 1_000_000

const EMAIL = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+\.[^\s@<>"',;:]{2,}$/

/** Someone asks to be let in. The same "ok" whether or not the address is already known. */
export async function requestAccess(body: Record<string, unknown>): Promise<[number, object]> {
  const email = normaliseEmail(body.email)
  if (email.length > 254 || !EMAIL.test(email)) return [400, { error: 'That does not look like an email address.' }]
  const note = String(body.note ?? '').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) || null
  const saved = await saveAccessRequest(email, note, REQUESTS_PER_DAY)
  if (saved.state === 'full') return [429, { error: 'Too many requests today. Please try again tomorrow.' }]
  const owner = normaliseEmail(process.env.SNAPFOLD_OWNER_EMAIL)
  if (saved.state === 'new' && owner && saved.today <= REQUEST_EMAILS_PER_DAY) {
    // The request is saved and on the page either way, so it did not fail.
    await sendAccessRequested(owner, email, note).catch(err => console.error('admin: request email not sent', err))
  }
  return [200, { ok: true }]
}

const withCost = (m: MonthUse) => ({ ...m, solveUsd: solveCostUsd(m.solves, m.solveMs) })

/** Send "you're in". The account exists already, so a failed email is reported as only that. */
async function invite(r: AccessRequest): Promise<object> {
  try {
    await sendWelcome(r.email)
  } catch (err) {
    console.error('admin: welcome email not sent', err)
    return { ok: true, emailed: false }
  }
  await markInvited(r.id)
  return { ok: true, emailed: true }
}

/** /api/admin. `body` is the parsed JSON of a POST, or null when it was not JSON. */
export async function admin(req: any, res: any, body: Record<string, unknown> | null) {
  const who = await accountOf(req, res)
  if (!who) return res.status(401).json({ error: 'Locked.' })
  if (!who.owner) return res.status(403).json({ error: 'This page is only for the owner of Snapfold.' })

  if (req.method === 'GET') {
    const [overview, requests] = await Promise.all([readOverview(), listAccessRequests()])
    return res.status(200).json({
      ...overview,
      accounts: overview.accounts.map(a => ({ ...a, thisMonth: withCost(a.thisMonth), lastMonth: withCost(a.lastMonth) })),
      requests,
      free: FREE,
    })
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'GET or POST only' })
  if (!body) return res.status(415).json({ error: 'Send JSON.' })

  const { action } = body
  if (action !== 'approve' && action !== 'decline' && action !== 'resend') {
    return res.status(400).json({ error: 'Unknown admin action.' })
  }
  const r = await findAccessRequest(String(body.id ?? ''))
  if (!r) return res.status(404).json({ error: 'That request is no longer there.' })

  if (action === 'decline') {
    // Declining an approved request would say "declined" over a working account.
    if (r.status === 'approved') return res.status(409).json({ error: 'Already approved: this person has an account.' })
    await decideAccessRequest(r.id, 'declined')
    return res.status(200).json({ ok: true })
  }
  if (action === 'resend') {
    if (r.status !== 'approved') return res.status(409).json({ error: 'Approve the request first.' })
    return res.status(200).json(await invite(r))
  }
  // Approved twice (two tabs, a double click): the first one did it all.
  if (r.status === 'approved') return res.status(200).json({ ok: true, emailed: !!r.invitedAt })
  // The daily cap on new accounts is there for the shared access code. Here he
  // is choosing each person himself.
  if (!(await createUser(r.email, NO_CAP))) {
    return res.status(500).json({ error: 'The account could not be made. Nothing was sent.' })
  }
  await decideAccessRequest(r.id, 'approved')
  return res.status(200).json(await invite(r))
}

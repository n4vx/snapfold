// Sending email: the login code, and the two messages about access requests
// (online/lib/admin.ts).
//
// Resend's REST endpoint, called with fetch. No SDK: this is one POST, and an
// SDK would be a dependency in every bundle that imports login.ts for the sake
// of one request.
//
// Not to be confused with ./send.ts, which sends the app's payloads to the
// browser. This one sends email.
//
// A failure is thrown, never swallowed. A login form that says "code sent" when
// nothing was sent leaves him staring at an empty inbox with no idea why — the
// exact "failure reported as a fact" this codebase refuses (CLAUDE.md).

import { adminUrl, siteUrl } from './siteUrl'

/** The sender: an address on a domain verified with Resend, e.g. `Snapfold <login@example.com>`. */
function from(): string {
  const sender = process.env.RESEND_FROM
  if (!sender) throw new Error('RESEND_FROM is not set')
  return sender
}

/**
 * Short, and the code is in the subject so it shows in the notification
 * without opening anything — and so the phone's keyboard can offer it.
 */
export function loginEmail(code: string): { subject: string; text: string } {
  return {
    subject: `Your Snapfold code: ${code}`,
    text:
      `Your Snapfold login code is ${code}\n\n` +
      `It works for 10 minutes. If you did not ask for it, ignore this email — ` +
      `nobody can get in without the code.\n`,
  }
}

export const sendLoginCode = (to: string, code: string): Promise<void> => send(to, loginEmail(code))

/** To him: someone wants in. The link opens the page; it approves nothing by itself. */
export const sendAccessRequested = async (to: string, email: string, note: string | null): Promise<void> =>
  send(to, {
    subject: `Snapfold: ${email} is asking for access`,
    text:
      `${email} is asking for access to Snapfold.\n\n` +
      (note ? `They wrote: ${note}\n\n` : '') +
      `Approve or decline: ${adminUrl()}\n`,
  })

/** To the shared inbox: something is broken. Replying answers the person who said so. */
export const sendBugReported = async (
  to: string,
  r: { email: string | null; text: string; page: string | null; hand: string | null; version: string | null; browser: string | null }
): Promise<void> =>
  send(
    to,
    {
      subject: `Snapfold bug: ${r.text.replace(/\s+/g, ' ').slice(0, 70)}`,
      text:
        `${r.text}\n\n` +
        `From: ${r.email ?? 'unknown'}\nPage: ${r.page ?? 'unknown'}\n` +
        (r.hand ? `Hand: ${r.hand}\n` : '') +
        `Version: ${r.version ?? 'unknown'}\nBrowser: ${r.browser ?? 'unknown'}\n\n` +
        `All reports: ${adminUrl()}\n`,
    },
    r.email
  )

/** To them: approved. No code or link that logs anyone in, only where to go. */
export const sendWelcome = async (to: string): Promise<void> =>
  send(to, {
    subject: `You're in: your Snapfold account is ready`,
    text:
      `Your request was approved.\n\n` +
      `Go to ${siteUrl()} and log in with this email address (${to}). ` +
      `You will be sent a 6-digit code; there is no password.\n\n` +
      `If you did not ask for this, ignore this email.\n`,
  })

async function send(
  to: string,
  { subject, text }: { subject: string; text: string },
  replyTo?: string | null
): Promise<void> {
  const key = process.env.RESEND_API_KEY
  if (!key) throw new Error('RESEND_API_KEY is not set')
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: from(), to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) }),
  })
  if (!res.ok) {
    // Resend's own message, for the function log. The person at the form gets a
    // plain sentence; see login.ts.
    const detail = await res.text().catch(() => '')
    throw new Error(`Resend answered ${res.status}: ${detail.slice(0, 300)}`)
  }
}

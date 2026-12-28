// "Report a bug": someone logged in says what went wrong. Kept for the admin
// page (/admin, "Bug reports") and emailed to the shared inbox.
//
// The email is the notice, the saved row is the report: a report is kept even
// when the email is not sent. Replying to the email answers the person.

import { saveBugReport } from './adminStore'
import { sendBugReported } from './email'
import { normaliseEmail, OWNER_DATA_ID } from './store'

/**
 * Reports emailed in any 24 hours. They come out of the same daily allowance as
 * login codes (see REQUEST_EMAILS_PER_DAY in ./admin.ts), so they must not be
 * able to use it up. Later ones are kept without an email.
 */
export const BUG_EMAILS_PER_DAY = 20
/** Reports kept from one account in any 24 hours. The owner's has no limit. */
export const BUGS_PER_DAY = 20
export const BUG_TEXT_MAX = 4000

/** One line of something the page sent about itself, or null. */
const line = (v: unknown, max: number): string | null =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) || null : null

export async function reportBug(
  who: { dataId: string; email: string | null },
  body: Record<string, unknown>
): Promise<[number, object]> {
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text) return [400, { error: 'Say what went wrong first.' }]
  if (text.length > BUG_TEXT_MAX) return [400, { error: `That is too long. Keep it under ${BUG_TEXT_MAX} characters.` }]
  const report = {
    dataId: who.dataId,
    email: who.email,
    text,
    page: line(body.page, 300),
    hand: line(body.hand, 200),
    version: line(body.version, 40),
    browser: line(body.browser, 300),
  }
  const kept = await saveBugReport(report, who.dataId === OWNER_DATA_ID ? null : BUGS_PER_DAY, BUG_EMAILS_PER_DAY + 1)
  if (!kept.saved) {
    return [429, { error: `You have sent ${BUGS_PER_DAY} reports in the last day, which is the limit. This one was not sent. Try again tomorrow.` }]
  }
  const inbox = normaliseEmail(process.env.SNAPFOLD_NOTIFY_EMAIL) || normaliseEmail(process.env.SNAPFOLD_OWNER_EMAIL)
  if (inbox && kept.today <= BUG_EMAILS_PER_DAY) {
    await sendBugReported(inbox, report).catch(err => console.error('bug report: email not sent', err))
  }
  return [200, { ok: true }]
}

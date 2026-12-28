// A coaching turn, streamed.
//
// The turn itself is server/coach/agent.mjs — the same agent, the same tools, the
// same persona and the same rules about what may be written down. Only the
// plumbing differs: the local server holds an Express response open and writes
// server-sent events into it, and so does this, because Vercel's Node runtime
// gives a function the same ServerResponse.
//
// What is genuinely different is that the process does not survive the request.
// Anything the coach chose to remember — an exchange appended to a thread, a note
// written, a rule established — exists only in /tmp until it is pushed back to
// storage, and /tmp goes away. So the memory is written up before the
// response ends, and the request does not finish until that has happened.
import { coachErrorStatus, persistCoach, serializeTree, withCoach, siteWanted } from '../../lib/coach'
import { requireAccount, type Account } from '../../lib/account'
import { recordCoachUsage } from '../../lib/adminStore'
import { coachCostUsd } from '../../lib/aiCost'
import { coachModelFor, NEEDS_KEY, redactKey, type CoachModel } from '../../lib/aiKey'

/**
 * Whose key the turn runs on — online/lib/aiKey.ts has the rules. An account
 * with no key of its own, other than his, is answered 409 here before anything
 * else is read: the server's key is his and paid by him.
 */
export default async function handler(req: any, res: any) {
  const account = requireAccount(req)
  let use: CoachModel
  try {
    use = await coachModelFor(account)
  } catch (err: any) {
    return res.status(500).json({ error: String(err?.message ?? err) })
  }
  if (use.kind === 'none') return res.status(409).json(NEEDS_KEY)
  const { dataId } = account
  const apiKey = use.kind === 'own' ? use.apiKey : null
  return withCoach({ dataId, site: siteWanted(req) }, () => turn(dataId, use, req, res)).catch((err: any) => {
    const message = redactKey(String(err?.message ?? err), apiKey)
    if (!res.headersSent) return res.status(coachErrorStatus(err)).json({ error: message })
    if (!res.writableEnded) res.end()
  })
}

/** One turn, inside this account's coach. */
async function turn(dataId: Account['dataId'], use: CoachModel, req: any, res: any) {
  const apiKey = use.kind === 'own' ? use.apiKey : null
  const { scope = 'global', message, viewing = null, openingOnly = false, readOnly = false } = req.body ?? {}
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'A message is required.' })
  }

  let before = ''
  let held: unknown = null
  try {
    before = serializeTree(dataId)
  } catch (err: any) {
    return res.status(500).json({ error: String(err?.message ?? err) })
  }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')
  // Vercel buffers a response it thinks it can compress, which would hold every
  // event back until the turn ended and make a streaming coach look like a slow
  // one. Same header the local server sets, for the same reason.
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()

  // Everything sent is scrubbed of the key: an upstream error can echo what it
  // was given, and an error event is shown to him verbatim.
  const send = (o: unknown) => {
    if (!res.writableEnded) res.write(`data: ${redactKey(JSON.stringify(o), apiKey)}\n\n`)
  }

  // Watch res, not req — see the local route: since Node 16 the request stream
  // emits 'close' as soon as the body is drained, which would abort every turn
  // the instant it started.
  const ac = new AbortController()
  res.on('close', () => {
    if (!res.writableEnded) ac.abort()
  })

  /** What this turn used so far, for the admin page. A stopped turn keeps its finished steps. */
  const used = { model: '', steps: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }

  try {
    const { runTurn, resolveModel } = await import('../../../server/coach/agent.mjs')
    // His account with no key of its own: undefined, and runTurn takes the
    // environment's model and key exactly as the local server does.
    const model = use.kind === 'own' ? resolveModel(`${use.provider}:${use.model}`, use.apiKey) : undefined
    await runTurn({
      model: model as any,
      scope: String(scope),
      message,
      viewing: (typeof viewing === 'string' && viewing ? viewing : null) as any,
      openingOnly: !!openingOnly,
      readOnly: !!readOnly,
      // 'done' is held back until the memory is saved, below. The browser stops
      // reading at 'done', and a changed verdict it re-reads before the save
      // lands is the verdict from before the change.
      onEvent: (e: any) => (e?.type === 'done' ? (held = e) : send(e)),
      signal: ac.signal,
      onUsage: (u: any) => {
        used.model = u.model
        used.steps++
        used.input += u.input
        used.cacheRead += u.cacheRead
        used.cacheWrite += u.cacheWrite
        used.output += u.output
      },
      // The question goes to storage before the answer is written, not with it.
      // A turn takes the better part of a minute, and until this runs, a request
      // that lands on another instance hydrates a thread that still looks empty
      // — which is how one tournament came to open itself twice.
      afterAsk: async () => {
        await persistCoach(dataId, before)
        before = serializeTree(dataId)
      },
    })
  } catch (err: any) {
    // Configuration failures — a missing key, most likely — land here rather than
    // in the stream, and they are the ones worth stating plainly.
    send({ type: 'error', message: String(err?.message ?? err).slice(0, 300) })
  }

  // Before ending, not after. A function is free to be frozen the moment it
  // responds, and the coach's memory is the one thing here that cannot be
  // recomputed from anything else.
  try {
    const saved = await persistCoach(dataId, before)
    if (saved) send({ type: 'saved' })
    if (held) send(held)
  } catch (err: any) {
    send({ type: 'error', message: `Memory not saved: ${String(err?.message ?? err).slice(0, 200)}` })
  }

  // After the memory, and never in its way: a missing row on the admin page is
  // not a reason to tell him his answer failed.
  if (used.steps) {
    await recordCoachUsage(dataId, { ...used, ownKey: use.kind === 'own', costUsd: coachCostUsd(used.model, used) }).catch(err =>
      console.error('coach: usage not recorded', err)
    )
  }

  if (!res.writableEnded) res.end()
}

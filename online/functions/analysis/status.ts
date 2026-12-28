// What the analysis is doing, as /api/analysis/status has always reported it.
//
// The app polls this to decide whether to show progress. Nothing computes on this
// side — the reports are uploaded, already finished — so it answers "idle" and
// says how many hands it holds. Reported honestly rather than dressed up as work
// in progress: a progress bar that never moves because there is nothing behind it
// is worse than no progress bar.
//
// It is also the most-called endpoint in the app, and it used to answer by
// downloading the entire 594KB analysis payload and counting the keys in it. Every
// open tab, every twenty seconds, on whichever instance the poll happened to land.
// That once used up a free plan — not the 1.4MB stored, the traffic of
// reading it — and it is why payloads now carry a `meta` alongside them. A
// question about the payload must never cost the payload.
import { deleteSolve, listSolves, loadCoachFile, readPayload, readPayloadMeta, readSolve, saveSolve, SolvesFull, type DataId } from '../../lib/store'
import { cancelSolve, collectSolves, pollSolve, SolverUnreachable, startSolve } from '../../lib/solveRun'
import { requireAccount } from '../../lib/account'
import {
  checkSolveUpload,
  MAX_SOLVE_BYTES,
  summarizeSolve,
} from '../../../src/lib/solveRecord'

/**
 * /api/coach/verdicts, answered here — vercel.json rewrites it to this function
 * with `?part=verdicts`.
 *
 * Its own file would be a thirteenth function, and the Hobby plan refuses a
 * deploy with more than twelve: the build goes green and the upload fails. It
 * lives here because it is the same kind of request — tiny, read on every page
 * load, one row from Postgres — and the local route (server/coach/routes.mjs)
 * keeps its own address, so the browser asks the same URL in both places.
 *
 * Read straight from storage rather than through the coach's filesystem:
 * hydrating would download the whole tree and rewrite /tmp under a turn that
 * may be running on the same instance, undoing a change it had not saved yet.
 */
async function verdicts(dataId: DataId, res: any) {
  const raw = await loadCoachFile(dataId, 'verdicts.json')
  const items = raw ? JSON.parse(raw)?.items : []
  res.setHeader('cache-control', 'no-store')
  res.status(200).json({ items: Array.isArray(items) ? items : [] })
}

/**
 * /api/solves, answered here too — vercel.json rewrites it with `?part=solves`,
 * for the same reason as verdicts: a file of its own would be another function.
 * Vercel routes by path, not method, so all four live together (as
 * coach/thread.ts does GET and DELETE):
 *
 *   GET              the account's solves as summaries (`?hand=` for one hand)
 *   GET    ?key=     one solve in full
 *   POST   {handId, step, game, spot, result}   save one (upsert by spot.key)
 *   DELETE ?key=     remove one
 *
 * The solve itself ran elsewhere (his browser, or the solver service — see
 * remoteRun below for the ?run / ?call / ?cancel routes). A list never
 * carries a result — see the solves table in online/lib/store.ts.
 */
async function solves(dataId: DataId, req: any, res: any, url: URL) {
  res.setHeader('cache-control', 'no-store')
  const method = String(req.method ?? 'GET').toUpperCase()
  const key = url.searchParams.get('key')

  const call = url.searchParams.get('call')
  const cancel = url.searchParams.get('cancel')
  if (method === 'POST' && url.searchParams.get('run') === '1') return remoteRun(dataId, req, res)
  if (method === 'GET' && call) return remotePoll(dataId, call, res)
  if (method === 'POST' && cancel) return remoteCancel(dataId, cancel, res)

  if (method === 'POST') {
    let body = req.body
    let bytes: number
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      bytes = Buffer.byteLength(body)
      if (bytes > MAX_SOLVE_BYTES) return res.status(413).json({ error: `solve too large: ${bytes} bytes` })
      try {
        body = JSON.parse(String(body))
      } catch {
        return res.status(400).json({ error: 'body is not JSON' })
      }
    } else {
      bytes = Number(req.headers?.['content-length']) || Buffer.byteLength(JSON.stringify(body ?? null))
    }
    const checked = checkSolveUpload(body, bytes)
    if (!checked.ok) return res.status(/too large/.test(checked.error) ? 413 : 400).json({ error: checked.error })
    const summary = summarizeSolve(checked.upload, new Date().toISOString())
    try {
      await saveSolve(dataId, summary, checked.upload.spot, checked.upload.result)
    } catch (e) {
      if (e instanceof SolvesFull) return res.status(409).json({ error: e.message })
      throw e
    }
    return res.status(200).json({ summary })
  }

  if (method === 'DELETE') {
    if (!key) return res.status(400).json({ error: 'key is required' })
    return res.status(200).json({ key, deleted: await deleteSolve(dataId, key) })
  }

  if (method !== 'GET') return res.status(405).json({ error: 'GET, POST or DELETE only' })
  if (key) {
    const one = await readSolve(dataId, key)
    if (!one) return res.status(404).json({ error: 'no solve with that key' })
    return res.status(200).json(one)
  }
  // Save any solve that finished while nothing was watching it, so the list
  // is complete (one small query when there are none).
  await collectSolves(dataId)
  return res.status(200).json({ items: await listSolves(dataId, url.searchParams.get('hand')) })
}

/**
 * The ?run / ?call / ?cancel routes: forward, poll and — when done — save, all
 * through online/lib/solveRun.ts, which the coach's solve_spot tool uses too.
 *
 *   POST ?run=1     {handId, step, game, spot}  -> {callId}
 *   GET  ?call=<id>                             -> {state, progress?, result?, summary?, saveError?, error?}
 *   POST ?cancel=<id>                           -> {state: 'cancelled'}
 *
 * Missing, down or refusing service → 503 with `unreachable: true`, which the
 * card turns into an offer to solve on the device instead.
 */
async function remoteRun(dataId: DataId, req: any, res: any) {
  let body = req.body
  let bytes: number
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    bytes = Buffer.byteLength(body)
    try {
      body = JSON.parse(String(body))
    } catch {
      return res.status(400).json({ error: 'body is not JSON' })
    }
  } else {
    bytes = Number(req.headers?.['content-length']) || Buffer.byteLength(JSON.stringify(body ?? null))
  }
  const out = await startSolve(dataId, body, bytes)
  if (out.ok) return res.status(200).json({ callId: out.callId })
  return res.status(out.status).json({ error: out.error, ...(out.unreachable ? { unreachable: true } : {}) })
}

async function remotePoll(dataId: DataId, call: string, res: any) {
  const out = await pollSolve(dataId, call)
  if (out.state === 'missing') return res.status(404).json({ error: 'no solve with that id' })
  if (out.state === 'unreachable') return res.status(503).json({ error: out.error, unreachable: true })
  return res.status(200).json(out)
}

async function remoteCancel(dataId: DataId, call: string, res: any) {
  try {
    if (!(await cancelSolve(dataId, call))) return res.status(404).json({ error: 'no solve with that id' })
    return res.status(200).json({ state: 'cancelled' })
  } catch (e) {
    if (e instanceof SolverUnreachable) return res.status(503).json({ error: e.message, unreachable: true })
    throw e
  }
}

export default async function handler(req: any, res: any) {
  try {
    const { dataId } = requireAccount(req)
    const url = new URL(req.url ?? '/', 'http://localhost')
    const part = url.searchParams.get('part')
    if (part === 'verdicts') return await verdicts(dataId, res)
    if (part === 'solves') return await solves(dataId, req, res, url)
    const meta = await readPayloadMeta(dataId, 'analysis.json.gz')
    // Falling back to the whole payload only when there is no meta beside it,
    // which means an upload from before this existed. Correct, and the expensive
    // path — the next sync writes meta and it stops happening.
    const hands =
      typeof meta?.hands === 'number'
        ? meta.hands
        : Object.keys((await readPayload<{ reports: Record<string, unknown> }>(dataId, 'analysis.json.gz'))?.reports ?? {}).length

    res.setHeader('content-type', 'application/json')
    res.status(200).end(
      JSON.stringify({
        state: 'idle',
        file: null,
        filesTotal: 0,
        filesDone: 0,
        handsTotal: 0,
        handsDone: 0,
        error: null,
        handsRemaining: 0,
        handsCached: hands,
        // Moves when a sync lands, so a page left open notices there is something
        // new to fetch — and does not fetch while there is not.
        revision: meta?.at ?? null,
        source: 'uploaded',
      })
    )
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message ?? err) })
  }
}

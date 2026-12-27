// The precomputed reports, as /api/analysis has always returned them.
//
// Locally these are computed in the background by server/analyze.mjs and served
// from memory. Here they are whatever was last uploaded — the same reports, from
// the same engine, keyed by the same hand ids.
//
// `status` and `files` are reported honestly rather than faked into looking busy:
// nothing is being computed on this side, and a progress indicator that claims
// otherwise would be inventing work.
import { readPayload, readPayloadMeta } from '../lib/store'
import { notModified, sendJsonGzipped } from '../lib/send'
import { requireAccount } from '../lib/account'

export default async function handler(req: any, res: any) {
  try {
    const { dataId } = requireAccount(req)
    // Unchanged since the browser's copy: answer from the meta row and send
    // nothing. Changed: built here, so it is gzipped here — see lib/send.ts.
    const at = (await readPayloadMeta(dataId, 'analysis.json.gz'))?.at ?? null
    if (notModified(req, res, at)) return
    const payload = await readPayload<{ reports: Record<string, unknown>; files: number }>(
      dataId,
      'analysis.json.gz'
    )
    const reports = payload?.reports ?? {}
    sendJsonGzipped(res, {
      status: {
        state: payload ? 'idle' : 'empty',
        hands: Object.keys(reports).length,
        source: 'uploaded',
        // The same revision /api/analysis/status reports. Without it the
        // browser stored `undefined`, saw the status's revision differ on
        // every poll, and re-downloaded every report every 20 seconds in every
        // open tab, from 17 August until this — most of what paused the plan.
        revision: at,
      },
      files: [],
      reports,
    })
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message ?? err) })
  }
}

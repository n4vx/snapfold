// The parsed history, as /api/data has always returned it.
//
// The local server parses the Winamax folder on every request and serves the
// result. There is no Winamax folder here, so the same object is read from
// Postgres instead — uploaded by scripts/upload-hands.mjs, produced by the same
// parseHistoryDirs, and therefore the same shape down to the field.
//
// That sameness is the point: the frontend is not modified for the hosted
// version, so anything this returns that the local server would not is a bug
// waiting to be found on one of the two.
import { readPayloadGzip, readPayloadMeta } from '../lib/store'
import { requireAccount } from '../lib/account'
import { parseHistoryDirs } from '../../server/parser.mjs'
import { notModified, sendGzippedJson } from '../lib/send'

export default async function handler(req: any, res: any) {
  try {
    const { dataId } = requireAccount(req)
    // The stored bytes, sent as they are — see lib/send.ts for what sending the
    // unpacked JSON cost. `hosted` rides in a header because it can no longer be
    // spliced into a body this function never opens.
    const meta = await readPayloadMeta(dataId, 'data.json.gz')
    if (notModified(req, res, meta?.at)) return
    const stored = await readPayloadGzip(dataId, 'data.json.gz')
    if (stored) return sendGzippedJson(res, stored.gz, { 'x-snapfold-hosted': '1' })

    // Nothing uploaded to this account — a new account, most often. That is an
    // answer, not an error: the normal shape with no hands (exactly what the
    // parser makes of an empty folder) and `empty: true`, so the app can offer
    // the upload rather than report a failure.
    res.setHeader('cache-control', 'no-store')
    res.status(200).json({ ...parseHistoryDirs([]), hosted: true, empty: true })
  } catch (err: any) {
    res.status(500).json({ error: String(err?.message ?? err) })
  }
}

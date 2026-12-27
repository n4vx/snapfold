// Sending a big payload without spending the plan on it.
//
// The Hobby plan allows 10GB a month from these functions to Vercel's edge, and
// on 5 October 2026 the account went over and Vercel paused every site on it.
// Two habits did it: /api/data and /api/analysis went out as uncompressed JSON
// (the history alone is 16MB that way, 1.1MB gzipped), and every page load
// fetched both in full even when nothing had been uploaded since the last one.
//
// So: the browser is told which upload it has (an ETag of the upload's time)
// and asks again with it; an unchanged payload answers 304 and sends nothing.
// A changed one goes out gzipped. A 304 reads only the payload's meta row, so
// the common case costs a few hundred bytes from Postgres and none to the edge.
import zlib from 'node:zlib'

export const etagOf = (at: string) => `"${at}"`

/** True — and the 304 already sent — when the browser holds this upload. */
export function notModified(req: any, res: any, at: string | null | undefined): boolean {
  if (!at) return false
  res.setHeader('etag', etagOf(at))
  // Behind a password, so a private cache; no-cache means "ask each time",
  // which is cheap now that asking costs nothing when the answer is the same.
  res.setHeader('cache-control', 'private, no-cache')
  const sent = req?.headers?.['if-none-match']
  if (sent && String(sent).split(/\s*,\s*/).includes(etagOf(at))) {
    res.status(304).end()
    return true
  }
  return false
}

/** Gzip bytes out as JSON, with the header that tells the browser to unpack them. */
export function sendGzippedJson(res: any, gz: Buffer, extraHeaders: Record<string, string> = {}) {
  res.setHeader('content-type', 'application/json')
  res.setHeader('content-encoding', 'gzip')
  res.setHeader('vary', 'accept-encoding')
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
  res.status(200).end(gz)
}

/** A value out as gzipped JSON — for responses built here rather than stored. */
export function sendJsonGzipped(res: any, value: unknown, extraHeaders: Record<string, string> = {}) {
  sendGzippedJson(res, zlib.gzipSync(Buffer.from(JSON.stringify(value)), { level: 6 }), extraHeaders)
}

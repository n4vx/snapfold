// Sending the history and the grades without spending the plan.
//
// On 5 October 2026 Vercel paused the account for going over 10GB of function
// transfer: /api/data went out as 16MB of plain JSON on every page load. These
// pin the two things that stop it — an unchanged upload answers 304 with no
// body, and a changed one goes out gzipped and arrives intact.
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(ROOT, 'node_modules/.cache/felt-test/send.mjs')
await esbuild.build({
  entryPoints: [path.join(ROOT, 'online/lib/send.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: out,
  logLevel: 'silent',
})
const send = await import(pathToFileURL(out).href)

/** Just enough of a Vercel response to see what was sent. */
function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.status = code => { res.statusCode = code; return res }
  res.end = body => { res.body = body; return res }
  return res
}

test('an upload the browser already holds answers 304 and sends nothing', () => {
  const at = '2026-10-04T20:00:00.000Z'
  const res = fakeRes()
  const done = send.notModified({ headers: { 'if-none-match': `"${at}"` } }, res, at)
  assert.equal(done, true)
  assert.equal(res.statusCode, 304)
  assert.equal(res.body, undefined)
})

test('a new upload is not answered 304, and says which upload it is', () => {
  const res = fakeRes()
  const done = send.notModified({ headers: { 'if-none-match': '"2026-10-01T00:00:00.000Z"' } }, res, '2026-10-04T20:00:00.000Z')
  assert.equal(done, false)
  assert.equal(res.statusCode, 0)
  assert.equal(res.headers.etag, '"2026-10-04T20:00:00.000Z"')
  // A payload with no upload time cannot be matched, so it is always sent.
  assert.equal(send.notModified({ headers: {} }, fakeRes(), null), false)
})

test('a payload goes out gzipped and unpacks to what was put in', () => {
  const value = { hands: Array.from({ length: 500 }, (_, i) => ({ id: `wx:${i}`, pot: i })) }
  const res = fakeRes()
  send.sendJsonGzipped(res, value, { 'x-snapfold-hosted': '1' })
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['content-encoding'], 'gzip')
  assert.equal(res.headers['x-snapfold-hosted'], '1')
  assert.ok(res.body.length < JSON.stringify(value).length / 3)
  assert.deepEqual(JSON.parse(zlib.gunzipSync(res.body).toString('utf8')), value)
})

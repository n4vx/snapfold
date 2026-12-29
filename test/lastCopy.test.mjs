// The page opens on what this browser had last time. That must never outlive a
// logout, nor show anything to a browser the server has not answered.
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({ entryPoints: ['src/lib/api.ts'], bundle: true, write: false, format: 'esm', platform: 'node', packages: 'external', outdir: 'x' })
const fs = await import('node:fs')
const file = 'node_modules/.cache/last-copy-test.mjs'
fs.mkdirSync('node_modules/.cache', { recursive: true })
fs.writeFileSync(file, outputFiles[0].text + '\n')

const kept = new Map()
globalThis.window = {
  addEventListener() {},
  localStorage: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) },
}
const asked = []
let answer
globalThis.fetch = async (url, init) => {
  asked.push(init?.cache ?? 'network')
  return answer()
}
const hands = tag => () => new Response(JSON.stringify({ hands: [{ id: tag }], tournaments: [] }), { headers: { etag: tag, 'x-snapfold-hosted': '1' } })
const { fetchHistory, lastHistory, LockedError } = await import('../' + file)

test('a browser nobody has logged in on is shown nothing, and its cache is not read', async () => {
  answer = hands('"a"')
  assert.equal(await lastHistory(), null)
  assert.deepEqual(asked, [])
})

test('after one answer, the last copy is read without the network, and the same upload is not unpacked again', async () => {
  const first = await fetchHistory()
  assert.equal(first.tag, '"a"')
  asked.length = 0
  const last = await lastHistory()
  assert.deepEqual(asked, ['only-if-cached'])
  assert.equal(last.data.hosted, true)
  assert.equal(await fetchHistory(last.tag), null)
  answer = hands('"b"')
  assert.equal((await fetchHistory(last.tag)).data.hands[0].id, '"b"')
})

test('an empty cache is not an error', async () => {
  answer = () => {
    throw new TypeError('Failed to fetch')
  }
  assert.equal(await lastHistory(), null)
  answer = () => new Response(null, { status: 504 })
  assert.equal(await lastHistory(), null)
})

test('logged out: the last copy is forgotten', async () => {
  answer = () => new Response('{}', { status: 401 })
  await assert.rejects(fetchHistory(), LockedError)
  assert.equal(kept.size, 0)
  answer = hands('"b"')
  assert.equal(await lastHistory(), null)
})

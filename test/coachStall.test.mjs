// The coach's model calls: a request the provider sits on is sent again, and
// nothing else is. See stallGuardFetch in server/coach/agent.mjs for the night
// that put it there — 99s for an answer whose own work took under a second.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stallGuardFetch } from '../server/coach/agent.mjs'

/** A fetch that never answers until aborted — the stall. */
const hang = (_u, init) =>
  new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))

test('a request with no reply is sent again, and the retry answers', async () => {
  let calls = 0
  const f = stallGuardFetch((u, init) => (++calls === 1 ? hang(u, init) : Promise.resolve(new Response('ok'))), 30, () => {})
  const res = await f('https://api.example/v1', { method: 'POST', body: '{}' })
  assert.equal(await res.text(), 'ok')
  assert.equal(calls, 2)
})

test('gives up after three stalls rather than waiting forever', async () => {
  let calls = 0
  const f = stallGuardFetch((u, init) => (calls++, hang(u, init)), 20, () => {})
  await assert.rejects(f('https://api.example/v1', {}))
  assert.equal(calls, 3)
})

test('his own stop is not retried', async () => {
  let calls = 0
  const stop = new AbortController()
  const f = stallGuardFetch((u, init) => (calls++, hang(u, init)), 10_000, () => {})
  const p = f('https://api.example/v1', { signal: stop.signal })
  stop.abort(new Error('stopped'))
  await assert.rejects(p, /stopped/)
  assert.equal(calls, 1)
})

test('an answer that has started is never cut off, however long it runs', async () => {
  // Headers at once, then a body that trickles in for well past the stall limit.
  const slowBody = () =>
    new Response(
      new ReadableStream({
        async start(c) {
          for (const w of ['a', 'b', 'c']) {
            await new Promise(r => setTimeout(r, 40))
            c.enqueue(new TextEncoder().encode(w))
          }
          c.close()
        },
      })
    )
  const f = stallGuardFetch(() => Promise.resolve(slowBody()), 30, () => {})
  const res = await f('https://api.example/v1', {})
  assert.equal(await res.text(), 'abc')
})

test('his stop still ends an answer that has already started', async () => {
  const stop = new AbortController()
  const f = stallGuardFetch(
    (_u, init) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('a'))
              init.signal.addEventListener('abort', () => c.error(init.signal.reason))
            },
          })
        )
      ),
    30,
    () => {}
  )
  const res = await f('https://api.example/v1', { signal: stop.signal })
  const reader = res.body.getReader()
  await reader.read()
  stop.abort(new Error('stopped'))
  await assert.rejects(reader.read(), /stopped/)
})

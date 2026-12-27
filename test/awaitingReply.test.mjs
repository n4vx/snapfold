// A question whose page went away is still being answered: the coach must wait for it.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awaiting-'))
const outfile = path.join(dir, 'chat.mjs')
await esbuild.build({ entryPoints: [new URL('../src/lib/coachChat.ts', import.meta.url).pathname], outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'error' })
const { awaitingReply, REPLY_WAIT_MS } = await import(pathToFileURL(outfile).href)
fs.rmSync(dir, { recursive: true, force: true })

const now = Date.parse('2026-12-27T19:16:50Z')
const asked = { role: 'user', content: 'q', at: '2026-12-27T19:16:45Z' }

test('a recent stored question with nothing under it is being answered', () => {
  assert.equal(awaitingReply([asked], now), true)
})

test('an answered, old, empty or just-typed one is not', () => {
  assert.equal(awaitingReply([asked, { role: 'assistant', content: 'a' }], now), false)
  assert.equal(awaitingReply([asked], now + REPLY_WAIT_MS), false)
  assert.equal(awaitingReply([], now), false)
  assert.equal(awaitingReply([{ role: 'user', content: 'q' }], now), false)
})

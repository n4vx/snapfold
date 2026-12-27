// The hosted coach's engine and the local one must export the same list.
//
// server/coach/data.mjs builds its engine by running esbuild over a string of
// export statements; online/lib/engine.ts is the same list written as real
// imports, compiled at build time because a serverless sandbox cannot compile at
// request time. Two spellings of one list.
//
// Nothing links them, so nothing stops one from gaining an export the other does
// not have — and the failure is invisible until the coach reaches for the missing
// one mid-conversation and the turn dies. That is the worst place to find out, so
// it is found here instead.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** Every name in `export { a, b } from '...'` statements, across a file. */
function exportedNames(source) {
  const names = new Set()
  for (const m of source.matchAll(/export\s*\{([^}]*)\}\s*from/g)) {
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop()?.trim()
      if (name) names.add(name)
    }
  }
  return names
}

test('the hosted engine exports exactly what the local one does', () => {
  const dataSrc = fs.readFileSync(path.join(ROOT, 'server', 'coach', 'data.mjs'), 'utf8')
  const entry = /const ENGINE_ENTRY = `([\s\S]*?)`/.exec(dataSrc)
  assert.ok(entry, 'ENGINE_ENTRY not found in server/coach/data.mjs')

  const local = exportedNames(entry[1])
  const hosted = exportedNames(fs.readFileSync(path.join(ROOT, 'online', 'lib', 'engine.ts'), 'utf8'))

  assert.ok(local.size > 5, 'parsed suspiciously few exports — the regex has drifted from the file')

  const missing = [...local].filter(n => !hosted.has(n))
  const extra = [...hosted].filter(n => !local.has(n))
  assert.deepEqual(missing, [], 'online/lib/engine.ts is missing exports the coach uses')
  assert.deepEqual(extra, [], 'online/lib/engine.ts exports things the local engine does not')
})

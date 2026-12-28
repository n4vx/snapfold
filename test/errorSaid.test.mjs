// What a refused request says on screen. A request the platform stops never
// reaches our routes, and its answer carries an object where ours has a sentence:
// rendered as it is, that takes the page down.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(ROOT, 'node_modules', '.cache', 'error-said-test.mjs')
esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src/lib/errorSaid.ts')], outfile: out, bundle: true, format: 'esm' })
const { errorSaid } = await import(out)

test('our own sentence is shown as it is, whatever the status', () => {
  assert.equal(errorSaid({ error: 'Your library is full.' }, 409), 'Your library is full.')
  assert.equal(errorSaid({ error: 'Try again tomorrow.' }, 429), 'Try again tomorrow.')
})

test("the platform's answer never reaches the screen as an object", () => {
  const theirs = { error: { code: '429', message: 'Too Many Requests' } }
  assert.match(errorSaid(theirs, 429), /Wait ten minutes/)
  for (const body of [{}, null, undefined]) assert.match(errorSaid(body, 429), /Wait ten minutes/)
  assert.equal(errorSaid({ error: { code: '500' } }, 500), null)
  assert.equal(errorSaid({}, 500), null)
})

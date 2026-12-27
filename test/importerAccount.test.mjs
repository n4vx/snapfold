// Which account a hand file belongs to, read off the folders above it.
//
// The store keys files as `<account>/<file>`, because two Winamax accounts can
// hold a tournament of the same name. That key has to come out the same whichever
// folder he picked in the browser's dialog — otherwise the same fifty-three files
// arrive a second time under different names, and the history quietly contains
// everything twice.
//
// The first version read the trail without the chosen folder's own name in it, so
// picking a single account folder produced `history/<file>` and would have done
// exactly that.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(ROOT, 'node_modules', '.cache', 'importer-test.mjs')
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'lib', 'importer.ts')],
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  packages: 'external',
})
const { accountFor } = await import(out)

test('picking the accounts folder finds the account', () => {
  assert.equal(accountFor(['accounts', 'novaplays', 'history']), 'novaplays')
  assert.equal(accountFor(['accounts', 'rioplays', 'history']), 'rioplays')
})

test('picking one account folder finds the same account', () => {
  // The case the first version got wrong: it answered "history".
  assert.equal(accountFor(['novaplays', 'history']), 'novaplays')
})

test('picking a bare history folder is refused, not guessed', () => {
  // The account is the folder above, and a browser cannot look upward. Guessing
  // would key the same files under a second name and duplicate the history.
  assert.equal(accountFor(['history']), null)
})

test('a folder that is not the Winamax layout still yields a name', () => {
  assert.equal(accountFor(['exports']), 'exports')
  assert.equal(accountFor([]), null)
})

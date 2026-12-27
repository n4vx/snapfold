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
//
// Later: a bare `history` folder and loose files, which say nothing about the
// account. They were refused, on a page that told people to choose exactly that
// folder. The player named inside the file settles it — and settles it as the
// name the store already uses for him, or the history is again held twice.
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
const { accountFor, nameFiles, readDrop, readPicked, sendFiles } = await import(out)

test('picking the accounts folder finds the account', () => {
  assert.equal(accountFor(['accounts', 'novaplays', 'history']), 'novaplays')
  assert.equal(accountFor(['accounts', 'rioplays', 'history']), 'rioplays')
})

test('picking one account folder finds the same account', () => {
  // The case the first version got wrong: it answered "history".
  assert.equal(accountFor(['novaplays', 'history']), 'novaplays')
})

test('folders that do not say the account give none, rather than their own name', () => {
  // "exports/x.txt" beside "novaplays/x.txt" is one file stored twice.
  for (const trail of [['history'], ['exports'], ['accounts', 'novaplays'], []]) assert.equal(accountFor(trail), null)
})

const hand = hero => `Winamax Poker - Tournament "T" buyIn: 1€\nDealt to ${hero} [As Ks]\n`
const summary = hero => `Winamax Poker - Tournament summary : T(1)\nPlayer : ${hero}\n`
const found = (trail, name, body) => ({
  trail,
  name,
  size: Buffer.byteLength(body),
  head: async () => body.slice(0, 65536),
  text: async () => body,
})
const nobodyYet = async () => ({})
const keysOf = async (list, accounts = nobodyYet) => Object.keys((await nameFiles(list, accounts)).files).sort()

test('a bare history folder gets the same names as the whole accounts folder', async () => {
  const at = trail => [found(trail, 'a.txt', hand('novaplays')), found(trail, 'a_summary.txt', summary('novaplays'))]
  const whole = await keysOf(at(['accounts', 'novaplays', 'history']))
  assert.deepEqual(whole, ['novaplays/a.txt', 'novaplays/a_summary.txt'])
  for (const trail of [['history'], ['novaplays'], ['my hands'], []]) assert.deepEqual(await keysOf(at(trail)), whole)
})

test('a player already stored under another folder name keeps that folder', async () => {
  const keys = await keysOf([found([], 'a.txt', hand('novaplays'))], async () => ({ novaplays: 'Nova (old)' }))
  assert.deepEqual(keys, ['Nova (old)/a.txt'])
})

test("two players' files of one name stay two files", async () => {
  const keys = await keysOf(
    [found(['a'], 't.txt', hand('novaplays')), found(['b'], 't.txt', hand('rioplays'))],
    async () => ({ novaplays: 'novaplays' })
  )
  assert.deepEqual(keys, ['novaplays/t.txt', 'rioplays/t.txt'])
})

test('a file naming nobody takes its name from its pair or its folder, never a guess', async () => {
  const silent = 'Winamax Poker - Tournament "T" buyIn: 1€\n'
  assert.deepEqual(await keysOf([found([], 'a.txt', silent), found([], 'a_summary.txt', summary('novaplays'))]), [
    'novaplays/a.txt',
    'novaplays/a_summary.txt',
  ])
  const mixed = await nameFiles(
    [found([], 'x.txt', silent), found([], 'a.txt', hand('novaplays')), found([], 'b.txt', hand('rioplays'))],
    nobodyYet
  )
  assert.deepEqual(Object.keys(mixed.files).sort(), ['novaplays/a.txt', 'rioplays/b.txt'])
  assert.equal(mixed.skipped, 1)
})

test('a .txt that is not from Winamax is left alone, and the store is not asked', async () => {
  const r = await nameFiles([found([], 'shopping.txt', 'eggs')], () => assert.fail('asked'))
  assert.deepEqual(r, { files: {}, skipped: 0 })
})

// ── what the browser hands over ────────────────────────────────────────────────

const fileEntry = (name, body) => ({ name, isDirectory: false, file: ok => ok(new File([body], name)) })
/** A dropped folder. Browsers list it in pieces; stopping at the first loses files. */
const dirEntry = (name, children) => ({
  name,
  isDirectory: true,
  createReader() {
    const left = [...children]
    return { readEntries: ok => ok(left.splice(0, 1)) }
  },
})
const dropOf = (...entries) => ({ items: entries.map(e => ({ webkitGetAsEntry: () => e })) })

test('a dropped accounts folder is read whole, with its folders', async () => {
  const tree = dirEntry('accounts', [
    dirEntry('novaplays', [dirEntry('history', [fileEntry('a.txt', hand('novaplays')), fileEntry('b.txt', hand('novaplays')), fileEntry('c.png', 'x')])]),
  ])
  assert.deepEqual(await keysOf(await readDrop(dropOf(tree))), ['novaplays/a.txt', 'novaplays/b.txt'])
})

test('loose .txt files can be dropped or picked', async () => {
  assert.deepEqual(await keysOf(await readDrop(dropOf(fileEntry('a.txt', hand('novaplays'))))), ['novaplays/a.txt'])
  assert.deepEqual(await keysOf(await readPicked([new File([hand('novaplays')], 'a.txt')])), ['novaplays/a.txt'])
})

test('sending: only what the server asks for, and its words about the limit are passed on', async t => {
  const asked = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body)
    asked.push(body)
    const answer = body.manifest
      ? { need: ['novaplays/b.txt'], cap: { leftOut: 1, note: 'One was left out.' } }
      : { added: 1, hands: 12, tournaments: 1 }
    return new Response(JSON.stringify(answer))
  })
  const trail = ['novaplays', 'history']
  const r = await sendFiles([found(trail, 'a.txt', hand('novaplays')), found(trail, 'b.txt', hand('novaplays'))])
  assert.deepEqual([r.sent, r.hands, r.capNote], [1, 12, 'One was left out.'])
  assert.equal(asked.length, 2)
  assert.deepEqual(Object.keys(asked[1].files), ['novaplays/b.txt'])
  assert.equal(asked[1].final, true)
})

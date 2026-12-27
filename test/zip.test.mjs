// The zip reader, on zips built here byte by byte.
//
// A zip comes from outside, and each way it can lie has a test: a name that
// climbs out of its folder, a size that is not the real one, a few bytes that
// unpack to gigabytes. None of them would throw in a reader that trusted it.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(ROOT, 'node_modules', '.cache', `zip-test-${process.pid}.mjs`)
fs.mkdirSync(path.dirname(out), { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src', 'lib', 'zip.ts')],
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
})
const { readZip } = await import(out)
test.after(() => fs.rmSync(out, { force: true }))

/** A zip of [{ name, body, store?, claim?, flags? }]; `claim` is the size it declares. */
function zipOf(entries, comment = '') {
  const parts = []
  const directory = []
  let at = 0
  for (const e of entries) {
    const name = Buffer.from(e.name)
    const body = Buffer.from(e.body)
    const data = e.store ? body : zlib.deflateRawSync(body)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(name.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(e.flags ?? 0, 8)
    c.writeUInt16LE(e.store ? 0 : 8, 10)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(e.claim ?? body.length, 24)
    c.writeUInt16LE(name.length, 28)
    c.writeUInt32LE(at, 42)
    parts.push(local, name, data)
    directory.push(c, name)
    at += 30 + name.length + data.length
  }
  const dir = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(at, 16)
  end.writeUInt16LE(comment.length, 20)
  return new Blob([...parts, dir, end, comment])
}

test('reads packed and plain entries, with their folders', async () => {
  const body = 'Winamax Poker - 2€\n'.repeat(9000)
  const files = await readZip(zipOf([
    { name: 'novaplays/history/', body: '', store: true },
    { name: 'novaplays/history/2€.txt', body },
    { name: 'loose.txt', body: 'hello', store: true },
  ], 'a comment'))
  assert.deepEqual(files.map(f => f.path), [['novaplays', 'history', '2€.txt'], ['loose.txt']])
  assert.equal(files[0].size, Buffer.byteLength(body))
  assert.equal(await files[0].text(), body)
  assert.ok(body.startsWith((await files[0].head()).slice(0, 1000)))
  assert.equal(await files[1].text(), 'hello')
})

test('ignores everything that is not a plain .txt path', async () => {
  const names = ['../../up.txt', 'a/../../b.txt', '/root.txt', 'C:\\win.txt', '..\\up.txt', '__MACOSX/a/._x.txt', 'a/._x.txt', 'a/pic.png', 'a/ok.txt']
  const files = await readZip(zipOf(names.map(name => ({ name, body: 'x' }))))
  assert.deepEqual(files.map(f => f.path), [['a', 'ok.txt']])
})

test('a file that unpacks past the size it declared is stopped, not unpacked', async () => {
  const [f] = await readZip(zipOf([{ name: 'bomb.txt', body: Buffer.alloc(30_000_000), claim: 100 }]))
  await assert.rejects(f.text(), /damaged/)
  assert.equal((await f.head()).length, 100)
})

test('a file that declares more than any history is refused before unpacking', async () => {
  await assert.rejects(readZip(zipOf([{ name: 'big.txt', body: 'x', claim: 2_000_000_000 }])), /too big/)
})

test('a short file, a cut-off zip, a password and a non-zip are said plainly', async () => {
  const [short] = await readZip(zipOf([{ name: 'a.txt', body: 'abc', claim: 50 }]))
  await assert.rejects(short.text(), /damaged/)
  const whole = zipOf([{ name: 'a.txt', body: 'abc' }])
  await assert.rejects(readZip(whole.slice(0, whole.size - 5)), /damaged/)
  await assert.rejects(readZip(whole.slice(30)), /damaged/)
  await assert.rejects(readZip(new Blob(['not a zip'])), /damaged/)
  await assert.rejects(readZip(zipOf([{ name: 'a.txt', body: 'abc', flags: 1 }])), /password/)
})

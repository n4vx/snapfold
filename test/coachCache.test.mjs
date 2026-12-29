// A coach request reads the coach's memory only when it changed.
//
// Every coach request — the thread list, the Lessons page, every chat turn —
// used to read the whole coach_files table to hydrate /tmp, almost always to
// find exactly what the warm instance already held. Postgres transfer is
// metered, and the free plan has already run out once. Now hydration asks for
// a stamp (count and newest write time, a few dozen bytes) and reads the tree
// only when that moved.
//
// What must not change with it, pinned here too: a write made here is not read
// straight back; a write made elsewhere is read; and a file deleted elsewhere
// is still deleted here — the bug where a deleted note came back.
//
// And, since accounts: one instance's coach holds one account at a time. A
// change of account empties /tmp/coach before the next account's memory is
// read, and a tree is never saved under an account that is not the one held.
//
// online/lib/coach.ts is bundled with its storage stubbed by a counting copy,
// keyed by account the way coach_files is.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const COACH_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-coach-'))
process.env.COACH_DIR = COACH_DIR

const STORE = `
// 'me' is the store the existing tests use; any other account has its own.
const S = new Proxy({}, { get: (_, k) => globalThis.__coachStore[k], set: (_, k, v) => ((globalThis.__coachStore[k] = v), true) })
const of = id => {
  if (typeof id !== 'string' || !id) throw new Error('coach store called without an account')
  if (id === 'me') return S
  return (globalThis.__otherStores[id] ??= { files: {}, version: 1, reads: { stamp: 0, tree: 0, saves: 0 } })
}
const stamp = st => Object.keys(st.files).length + '|v' + st.version
export const coachTreeStamp = async id => { const st = of(id); st.reads.stamp++; return id + ':' + stamp(st) }
export const loadTree = async id => { const st = of(id); st.reads.tree++; return { ...st.files } }
export const saveTree = async (id, files) => { const st = of(id); st.reads.saves++; st.files = { ...files }; st.version++; return id + ':' + stamp(st) }
export const saveChanged = async (id, changed, removed) => { const st = of(id); st.reads.saves++; st.files = { ...st.files, ...changed }; for (const r of removed) delete st.files[r]; st.version++ }
export const readPayload = async (id, name) => globalThis.__payloads?.[id]?.[name] ?? null
export const readPayloadMeta = async () => null
export const readSolve = async () => null
export const listSolves = async () => []
const noRun = async () => { throw new Error('these tests never run a solve') }
export const reserveSolveRun = noRun, OWNER_DATA_ID = "me", setSolveRunCall = noRun, finishSolveRun = noRun, saveSolve = noRun
export const openSolveCalls = async () => [], solvesStamp = async () => "0@", runningCallFor = async () => null
`

const stub = (name, filter, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter }, () => ({ path: name, namespace: name }))
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  },
})

const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })
const dir = fs.mkdtempSync(path.join(cache, 'coach-'))
const outfile = path.join(dir, 'coach.mjs')
await esbuild.build({
  entryPoints: [path.join(ROOT, 'online', 'lib', 'coach.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  logLevel: 'silent',
  plugins: [stub('stub-store', /\/store$/, STORE), stub('stub-engine', /^\.\/engine$/, 'export {}')],
})
const coach = await import(pathToFileURL(outfile).href)
fs.rmSync(dir, { recursive: true, force: true })

globalThis.__coachStore = {
  files: { 'journal.md': 'first night', 'notes/a.md': 'a note' },
  version: 1,
  reads: { stamp: 0, tree: 0, saves: 0 },
}
globalThis.__otherStores = {}
const S = globalThis.__coachStore
/** Everything these tests do, inside his account's gate, as a coach route would. */
const asMe = fn => coach.withCoachAccount('me', fn)
const hydrate = () => coach.hydrateCoach('me')
const local = rel => path.join(COACH_DIR, rel)
const tick = () => new Promise(r => setTimeout(r, 25))

test('the first request reads the tree; the next ones only ask whether it moved', () => asMe(async () => {
  await hydrate()
  assert.equal(S.reads.tree, 1)
  assert.equal(fs.readFileSync(local('notes/a.md'), 'utf8'), 'a note')

  await hydrate()
  await hydrate()
  assert.equal(S.reads.tree, 1, 'unchanged storage is not read again')
  assert.equal(S.reads.stamp, 3)
}))

test('a write from another instance is read on the next request', () => asMe(async () => {
  S.files = { ...S.files, 'threads/t1.json': '{"messages":[]}' }
  S.version++
  await hydrate()
  assert.equal(S.reads.tree, 2)
  assert.ok(fs.existsSync(local('threads/t1.json')))
}))

test('a write made here is not read straight back', () => asMe(async () => {
  const before = coach.serializeTree('me')
  fs.writeFileSync(local('notes/b.md'), 'written by a turn on this instance')
  assert.equal(await coach.persistCoach('me', before), true)
  assert.equal(S.reads.saves, 1)
  const reads = S.reads.tree
  await hydrate()
  assert.equal(S.reads.tree, reads, 'its own write is already what it holds')
}))

test('a save from an older copy cannot undo a save made elsewhere', () => asMe(async () => {
  // 20 Dec 2026: he corrected a grade, refreshed, and it was gone — the list
  // it lives in had been written back from a copy loaded before his save.
  await hydrate()
  const before = coach.serializeTree('me')
  // Another instance saves his correction while this one is mid-request.
  S.files = { ...S.files, 'verdicts.json': '{"items":[{"hand":"wx:1","step":5,"verdict":"good"}]}' }
  S.version++
  // This request changed something else, from its older copy.
  fs.writeFileSync(local('notes/c.md'), 'written by a turn that loaded before the correction')
  assert.equal(await coach.persistCoach('me', before), true)
  assert.match(S.files['verdicts.json'], /"good"/, 'the correction survives')
  assert.equal(S.files['notes/c.md'], 'written by a turn that loaded before the correction')
  // And this instance has not seen it, so it reads it on the next request.
  const reads = S.reads.tree
  await hydrate()
  assert.equal(S.reads.tree, reads + 1)
  assert.match(fs.readFileSync(local('verdicts.json'), 'utf8'), /"good"/)
}))

test('a file deleted elsewhere is still deleted here, and an unsaved one is kept', () => asMe(async () => {
  await tick()
  await hydrate() // a request after notes/a.md was last touched: moves the marker past it
  await tick()
  fs.writeFileSync(local('notes/unsaved.md'), 'a turn in progress on this instance')
  const { ['notes/a.md']: _gone, ...rest } = S.files
  S.files = rest
  S.version++
  await hydrate()
  assert.equal(fs.existsSync(local('notes/a.md')), false, 'the delete made elsewhere stays deleted')
  assert.equal(fs.existsSync(local('notes/unsaved.md')), true, 'a newer local file is not mistaken for a delete')
}))

// ── accounts ───────────────────────────────────────────────────────────────────

test("another account's coach starts from its own rows, with none of his files on disk", async () => {
  const F = (globalThis.__otherStores.u42 = { files: { 'notes/friend.md': 'theirs' }, version: 1, reads: { stamp: 0, tree: 0, saves: 0 } })
  await coach.withCoachAccount('u42', async () => {
    await coach.hydrateCoach('u42')
    assert.equal(fs.existsSync(local('journal.md')), false, 'his journal is gone from /tmp')
    assert.equal(fs.existsSync(local('notes/b.md')), false)
    assert.equal(fs.readFileSync(local('notes/friend.md'), 'utf8'), 'theirs')
    const before = coach.serializeTree('u42')
    fs.writeFileSync(local('notes/new.md'), 'a friend wrote this')
    await coach.persistCoach('u42', before)
  })
  assert.deepEqual(Object.keys(F.files).sort(), ['notes/friend.md', 'notes/new.md'], 'saved under their account')
  assert.equal('notes/new.md' in S.files, false, 'and never into his')
  assert.equal(S.files['notes/friend.md'], undefined)

  // Back to him: his tree is read again in full, and theirs is gone from disk.
  const reads = S.reads.tree
  await asMe(async () => {
    await hydrate()
    assert.equal(S.reads.tree, reads + 1, 'a change of account always reads the tree')
    assert.equal(fs.existsSync(local('notes/friend.md')), false)
    assert.equal(fs.existsSync(local('notes/new.md')), false)
    assert.equal(fs.readFileSync(local('journal.md'), 'utf8'), 'first night')
  })
})

test('the memory cannot be used, or saved, outside its own account', async () => {
  assert.throws(() => coach.serializeTree('me'), /outside its own withCoach/, 'nobody inside the gate')
  await assert.rejects(coach.persistCoach('me', ''), /outside its own withCoach/)
  await asMe(async () => {
    assert.throws(() => coach.serializeTree('u42'), /outside its own withCoach/)
    await assert.rejects(coach.persistCoach('u42', ''), /outside its own withCoach/, "never his tree into a friend's rows")
    await assert.rejects(async () => coach.hydrateCoach('u42'), /outside its own withCoach/)
  })
  await assert.rejects(coach.withCoachAccount(undefined, async () => {}), /no account/)
})

test('requests of two accounts on one instance take turns; the same account overlaps', async () => {
  const order = []
  let releaseMe
  const mine = asMe(async () => {
    order.push('me in')
    await new Promise(r => (releaseMe = r))
    order.push('me out')
  })
  const mine2 = asMe(async () => order.push('me again'))
  const theirs = coach.withCoachAccount('u42', async () => {
    order.push('u42 in')
    assert.equal(fs.existsSync(local('journal.md')), false, 'switched only once he was out')
  })
  await tick()
  assert.deepEqual(order, ['me in', 'me again'], 'his second request did not wait; theirs did')
  releaseMe()
  await Promise.all([mine, mine2, theirs])
  assert.deepEqual(order, ['me in', 'me again', 'me out', 'u42 in'])
})

test.after(() => fs.rmSync(COACH_DIR, { recursive: true, force: true }))

test("once another account waits, the holder's new requests wait behind it — a busy friend cannot starve him", async () => {
  const order = []
  let releaseFirst
  const first = coach.withCoachAccount('u42', async () => {
    order.push('u42 first in')
    await new Promise(r => (releaseFirst = r))
    order.push('u42 first out')
  })
  await tick()
  const his = asMe(async () => order.push('me in'))
  await tick()
  // Their next request arrives while he waits: drained, not admitted.
  const second = coach.withCoachAccount('u42', async () => order.push('u42 second in'))
  await tick()
  assert.deepEqual(order, ['u42 first in'])
  releaseFirst()
  await Promise.all([first, his, second])
  assert.deepEqual(order, ['u42 first in', 'u42 first out', 'me in', 'u42 second in'])
})

test('a request that waits too long is told the coach is busy (503), and the holder carries on', async () => {
  let release
  const holder = coach.withCoachAccount('u42', () => new Promise(r => (release = r)))
  await tick()
  const order = []
  const late = asMe(async () => order.push('me in'))
  const tooLong = coach.withCoachAccount('u77', async () => order.push('u77 in'), { waitMs: 40 })
  await assert.rejects(tooLong, err => {
    assert.ok(err instanceof coach.CoachBusyError)
    assert.equal(coach.coachErrorStatus(err), 503)
    assert.equal(err.message, 'The coach is busy — try again in a moment.')
    return true
  })
  assert.equal(coach.coachErrorStatus(new Error('x')), 500)
  release()
  await late
  assert.deepEqual(order, ['me in'], 'the one that gave up never ran')
})

test("when the account being drained for gives up, the holder's held-back requests go in", async () => {
  let release
  const holder = coach.withCoachAccount('u42', () => new Promise(r => (release = r)))
  await tick()
  const quitter = coach.withCoachAccount('u77', async () => {}, { waitMs: 40 })
  await tick()
  let entered = false
  const sameAccount = coach.withCoachAccount('u42', async () => (entered = true))
  await assert.rejects(quitter, coach.CoachBusyError)
  await sameAccount
  assert.equal(entered, true, 'admitted while the first request still holds the coach')
  release()
  await holder
})

test('the coach reads the hands of the site on screen, even while another tab shows the other', async () => {
  const hand = (id, site, heroName) => ({ id, site, heroName })
  globalThis.__payloads = {
    u90: { 'data.json.gz': { hands: [hand('wx:1', 'winamax', 'nova'), hand('wx:2', 'winamax', 'nova'), hand('gg:1', 'ggpoker', 'Hero')], tournaments: [], heroNames: ['nova', 'Hero'] } },
  }
  const seen = site => coach.withCoach({ dataId: 'u90', site }, async ({ data }) => {
    const before = data.appData().hands.map(h => h.id)
    await tick() // the other request is inside now
    assert.deepEqual(data.appData().hands.map(h => h.id), before)
    return [before, data.appData().heroNames]
  })
  const [gg, wx, none] = await Promise.all([seen('ggpoker'), seen('winamax'), seen(null)])
  assert.deepEqual(gg, [['gg:1'], ['Hero']])
  assert.deepEqual(wx, [['wx:1', 'wx:2'], ['nova']])
  assert.deepEqual(none, wx, 'no choice made: the site played most')
  assert.equal(coach.siteWanted({ headers: { cookie: 'a=b; snapfold_site=ggpoker' } }), 'ggpoker')
})

test('the coach is told about the site on screen, and a hand from the other one is not called missing', async () => {
  const data = await import('../server/coach/data.mjs')
  const { FORMAT_NOTE, formatNotes, noHand, noSession, noTournament } = await import('../server/coach/tools.mjs')
  let site = 'winamax'
  data.setDataSource({ getData: () => ({ hands: [{ id: 'x', site }], tournaments: [], heroNames: [] }), getReports: () => ({}) })
  assert.equal(formatNotes(), FORMAT_NOTE, 'Winamax text is untouched')
  assert.match(noHand('gg:RC1'), /is a GGPoker hand/)
  assert.match(noHand('wx:1'), /^No hand matching/)
  site = 'ggpoker'
  assert.doesNotMatch(formatNotes().cash, /Winamax|Escape/i)
  assert.match(noHand('wx:1'), /is a Winamax hand/)
  assert.match(noSession('2026-12-28|cash'), /is a Winamax session/)
  assert.match(noSession('2026-12-28'), /^No session matching/)
  assert.match(noHand('cp:1'), /is a CoinPoker hand, and Snapfold is showing GGPoker/)
  assert.match(noSession('2026-12-28|cash|cp'), /is a CoinPoker session/)
  assert.match(noTournament('CP20261228 x.txt'), /is a CoinPoker tournament/)
  assert.match(noTournament('20261228_BIG(1)_real_holdem_no-limit.txt'), /is a Winamax tournament/)
  assert.match(noTournament('GG20261228-1423 - Big.txt'), /^No tournament matching/)
})

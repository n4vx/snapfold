// The solve library: what /api/solves keeps, for whom, and what it costs.
//
// Three things that would fail without throwing:
//   - a friend's solve list showing his solves (or a save landing under 'me');
//   - the list downloading every result to show a row of summaries — the
//     transfer that has suspended the database before;
//   - a result stored at full precision, three times the size it needs to be.
//
// The route is the real bundle behind the real guard (scripts/build-functions.mjs)
// over a store stub that keeps rows the way the table does. The store's own SQL
// is checked separately, by bundling the real online/lib/store.ts over a fake
// Postgres driver that records every statement. Nothing here touches Neon.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

import { bundleFunctions } from '../scripts/build-functions.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SRC = path.join(ROOT, 'online', 'functions')
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })
const outdir = fs.mkdtempSync(path.join(cache, 'solves-'))
test.after(() => fs.rmSync(outdir, { recursive: true, force: true }))

const stub = (name, filter, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter }, () => ({ path: name, namespace: name }))
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  },
})

/** The solves table as Maps: (account, key) is the row, a list returns summaries only. */
const STORE = `
export const touchUser = async () => {}
const W = () => globalThis.__solves
const acct = (fn, id) => {
  if (typeof id !== 'string' || !/^(?:me|u\\d+)$/.test(id)) throw new Error(fn + ': no account given')
  W().calls.push({ fn, id })
  return (W().rows[id] ??= {})
}
export const OWNER_DATA_ID = 'me'
export const asDataId = v => v
export const normaliseEmail = e => String(e ?? '').trim().toLowerCase()
export class SolvesFull extends Error {}
export async function saveSolve(id, s, spot, result) { if (globalThis.__libraryFull) throw new SolvesFull('Your solve library is full. Delete some solves first.'); acct('saveSolve', id)[s.key] = JSON.stringify({ summary: s, spot, result }) }
export async function listSolves(id, hand) {
  return Object.values(acct('listSolves', id)).map(r => JSON.parse(r).summary).filter(s => !hand || s.handId === hand)
}
export async function readSolve(id, key) { const r = acct('readSolve', id)[key]; return r ? JSON.parse(r) : null }
export async function deleteSolve(id, key) { const d = acct('deleteSolve', id); const had = key in d; delete d[key]; return had }
const unused = async () => { throw new Error('not in these tests') }
export const loadCoachFile = unused, readPayload = unused, readPayloadMeta = unused, findUser = unused,
  findUserById = unused, createUser = unused, reserveLoginSend = unused, invitesLocked = unused, recordInviteMiss = unused,
  releaseLoginSend = unused, saveLoginCode = unused, spendLoginAttempt = unused, dropLoginCode = unused,
  reserveSolveRun = unused, setSolveRunCall = unused, finishSolveRun = unused, openSolveCalls = async () => [], solvesStamp = async () => "0@", runningCallFor = async () => null
`

await bundleFunctions({
  entries: [path.join(SRC, 'analysis', 'status.ts')],
  outdir,
  plugins: [stub('stub-store', /\/store$/, STORE)],
})
const status = (await import(pathToFileURL(path.join(outdir, 'analysis', 'status.js')).href)).default

// The pure half, for building bodies and measuring.
const recordOut = path.join(outdir, 'solveRecord.mjs')
await esbuild.build({ entryPoints: [path.join(ROOT, 'src', 'lib', 'solveRecord.ts')], outfile: recordOut, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
const { compactResult, checkSolveUpload, MAX_SOLVE_BYTES } = await import(pathToFileURL(recordOut).href)

const SECRET = 'test-secret-solves'
process.env.SESSION_SECRET = SECRET
process.env.SNAPFOLD_API_TOKEN = 'tok-owner'

const sessionOut = path.join(outdir, 'session.mjs')
await esbuild.build({ entryPoints: [path.join(ROOT, 'online', 'lib', 'session.ts')], outfile: sessionOut, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
const session = await import(pathToFileURL(sessionOut).href)
const FRIEND = await session.issue(5, 'u5', SECRET)
const HIM = await session.issue(7, 'me', SECRET)

function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.status = code => { res.statusCode = code; return res }
  res.json = body => { res.body = body; return res }
  res.end = body => { if (body !== undefined) res.body = typeof body === 'string' ? JSON.parse(body) : body; return res }
  return res
}

/** /api/solves as the rewrite delivers it: the original query plus part=solves. */
async function call(cookie, { method = 'GET', query = '', body } = {}) {
  const res = fakeRes()
  const url = '/api/analysis/status?part=solves' + (query ? '&' + query : '')
  await status({ method, url, headers: { cookie: `snapfold_session=${cookie}`, 'content-type': 'application/json' }, body }, res)
  return res
}

function world() {
  globalThis.__solves = { calls: [], rows: {} }
  return globalThis.__solves
}

// ── a realistic result ─────────────────────────────────────────────────────────

const RANKS = '23456789TJQKA'
const SUITS = 'cdhs'
const DECK = [...RANKS].flatMap(r => [...SUITS].map(s => r + s))
const comboKey = (a, b) => {
  const ra = RANKS.indexOf(a[0]), rb = RANKS.indexOf(b[0])
  const hi = ra > rb || (ra === rb && SUITS.indexOf(a[1]) > SUITS.indexOf(b[1])) ? [a, b] : [b, a]
  return hi[0] + hi[1]
}

/** Every combo of a 52-card deck minus the board, full-precision floats as the solver hands back. */
function fakeResult({ actions = 3, combos = 1000, zeroShare = 0.25, seed = 1 } = {}) {
  let x = seed
  const rnd = () => ((x = (x * 16807) % 2147483647) / 2147483647)
  const board = new Set(['Kh', 'Td', '4c'])
  const keys = []
  for (let i = 0; i < DECK.length; i++)
    for (let j = i + 1; j < DECK.length; j++)
      if (!board.has(DECK[i]) && !board.has(DECK[j])) keys.push(comboKey(DECK[i], DECK[j]))
  const acts = [
    { kind: 'check', label: 'Check' },
    { kind: 'bet', to: 2.4, label: 'Bet 2.4' },
    { kind: 'bet', to: 5.5, label: 'Bet 5.5' },
    { kind: 'bet', to: 11, label: 'Bet 11' },
    { kind: 'allin', to: 40, label: 'All-in 40' },
  ].slice(0, actions)
  const strategy = {}, ev = {}, weights = {}
  for (const k of keys.slice(0, combos)) {
    const raw = acts.map(() => rnd())
    const sum = raw.reduce((a, b) => a + b, 0)
    strategy[k] = raw.map(r => r / sum)
    ev[k] = acts.map(() => (rnd() - 0.3) * 20)
    weights[k] = rnd() < zeroShare ? 0 : rnd()
  }
  return {
    node: { player: 'oop', actions: acts, strategy, ev, weights, overall: acts.map(() => 1 / actions) },
    approximations: [],
    exploitability: 0.0041234567,
    iterations: 412,
    ms: 8123.456,
    memoryMB: 312.3456,
  }
}

const HERO = 'AhKd'
function spot(key, heroLabel = 'Check', deals = 0) {
  return {
    input: {
      oopRange: 'AA,KK,AKs', ipRange: 'QQ,JJ', flop: ['Kh', 'Td', '4c'], startingPot: 5.5, effectiveStack: 40,
      sizes: { oop: {}, ip: {} },
      line: Array.from({ length: deals }, () => ({ kind: 'deal', card: '2s' })),
    },
    hero: 'oop',
    heroCombo: HERO,
    heroAction: heroLabel === 'Check' ? { kind: 'check', label: 'Check' } : { kind: 'bet', to: 5.5, label: heroLabel },
    provenance: { oop: 'BB defend', ip: 'BTN open' },
    chipEvOnly: true,
    key,
  }
}
function upload(key, { handId = 'wx:1', step = 2, deals = 0, heroLabel } = {}) {
  const result = fakeResult()
  result.node.weights[HERO] = 0.8
  // Check 5% (under MIXED_FREQ: its gap counts), Bet 5.5 35% (mixed: nothing given up)
  result.node.strategy[HERO] = [0.05, 0.6, 0.35]
  result.node.ev[HERO] = [1, 2.5, 0.75] // best: Bet 2.4; check gives up 1.5
  return { handId, step, game: 'mtt', spot: spot(key, heroLabel, deals), result }
}

// ── size ───────────────────────────────────────────────────────────────────────

test('bytes per solve: compacting a 1,000-combo result keeps it well under the limit', () => {
  const lines = []
  for (const actions of [2, 3, 5]) {
    const raw = fakeResult({ actions })
    const small = compactResult(raw, HERO)
    const a = Buffer.byteLength(JSON.stringify(raw)), b = Buffer.byteLength(JSON.stringify(small))
    lines.push(`${actions} actions: ${a} -> ${b} bytes`)
    assert.ok(b < a * 0.6, `compaction saved too little (${a} -> ${b})`)
    assert.ok(b < 120_000, `a compacted solve is ${b} bytes`)
    // nothing more precise than three decimals survives
    for (const v of Object.values(small.node.strategy).flat()) assert.equal(v, Math.round(v * 1000) / 1000)
  }
  console.log('  solve size (1,000 combos, 25% at zero weight):\n    ' + lines.join('\n    '))
})

test('compaction drops zero-weight combos — except hero’s own', () => {
  const r = fakeResult()
  r.node.weights[HERO] = 0
  r.node.strategy[HERO] = [0.2, 0.3, 0.5]
  r.node.ev[HERO] = [1, 1, 1]
  const zero = Object.keys(r.node.weights).filter(k => k !== HERO && r.node.weights[k] === 0)
  assert.ok(zero.length > 100)
  const c = compactResult(r, HERO)
  for (const k of zero) assert.ok(!(k in c.node.strategy) && !(k in c.node.ev) && !(k in c.node.weights))
  assert.deepEqual(c.node.strategy[HERO], [0.2, 0.3, 0.5])
  assert.equal(c.node.weights[HERO], 0)
})

test('a body over the limit is refused, by size and before anything is parsed', async () => {
  world()
  assert.equal(checkSolveUpload({}, MAX_SOLVE_BYTES + 1).ok, false)
  const big = JSON.stringify({ ...upload('k-big'), pad: 'x'.repeat(MAX_SOLVE_BYTES) })
  const res = await call(HIM, { method: 'POST', body: big })
  assert.equal(res.statusCode, 413)
  assert.equal(globalThis.__solves.calls.length, 0)
})

test('a malformed solve is refused with a reason, not stored', async () => {
  world()
  const bad = upload('k-bad')
  bad.result.node.strategy[HERO] = [1] // three actions, one frequency
  const res = await call(HIM, { method: 'POST', body: bad })
  assert.equal(res.statusCode, 400)
  assert.match(res.body.error, /strategy/)
  assert.equal((await call(HIM, { method: 'POST', body: { ...upload('k'), handId: '' } })).statusCode, 400)
  assert.equal(globalThis.__solves.calls.length, 0)
})

// ── the route ──────────────────────────────────────────────────────────────────

test('save, list, read, delete — and the list carries summaries, never a result', async () => {
  world()
  const saved = await call(HIM, { method: 'POST', body: upload('k1', { deals: 1 }) })
  assert.equal(saved.statusCode, 200)
  assert.deepEqual(
    { ...saved.body.summary, createdAt: 'x' },
    { key: 'k1', handId: 'wx:1', step: 2, street: 'turn', game: 'mtt', heroAction: 'Check', bestAction: 'Bet 2.4', evLossBb: 1.5, heroFreq: 0.05, chipEvOnly: true, exploitability: 0.0041, createdAt: 'x' }
  )
  await call(HIM, { method: 'POST', body: upload('k2', { handId: 'wx:2', heroLabel: 'Bet 5.5' }) })

  const list = await call(HIM)
  assert.equal(list.statusCode, 200)
  assert.deepEqual(list.body.items.map(s => s.key).sort(), ['k1', 'k2'])
  const text = JSON.stringify(list.body)
  assert.ok(!text.includes('strategy') && !text.includes('oopRange'), 'a list must not carry results or spots')
  assert.ok(text.length < 1000, `list of two is ${text.length} bytes`)
  // Bet 5.5 is 1.75bb behind Bet 2.4 in EV, but the solver plays it 35% of the
  // time: a mixed action gives up nothing, on the row as on the card.
  assert.equal(list.body.items.find(s => s.key === 'k2').evLossBb, 0)
  assert.equal(list.body.items.find(s => s.key === 'k2').heroFreq, 0.35)

  const one = (await call(HIM, { query: 'hand=wx:2' })).body.items
  assert.deepEqual(one.map(s => s.key), ['k2'])

  const full = await call(HIM, { query: 'key=k1' })
  assert.equal(full.statusCode, 200)
  assert.equal(full.body.spot.heroCombo, HERO)
  assert.ok(Object.keys(full.body.result.node.strategy).length > 500)

  const del = await call(HIM, { method: 'DELETE', query: 'key=k1' })
  assert.deepEqual(del.body, { key: 'k1', deleted: true })
  assert.equal((await call(HIM, { query: 'key=k1' })).statusCode, 404)
  assert.equal((await call(HIM, { method: 'DELETE', query: 'key=k1' })).body.deleted, false)
  assert.equal((await call(HIM, { method: 'PUT' })).statusCode, 405)
})

test('saving the same spot again replaces it — one row per key', async () => {
  world()
  await call(HIM, { method: 'POST', body: upload('k1') })
  await call(HIM, { method: 'POST', body: upload('k1', { step: 5 }) })
  const items = (await call(HIM)).body.items
  assert.equal(items.length, 1)
  assert.equal(items[0].step, 5)
})

test('a friend’s library is the friend’s: his solves are invisible, and hers land under her id', async () => {
  const w = world()
  await call(HIM, { method: 'POST', body: upload('his-key', { handId: 'wx:HIS' }) })
  const from = w.calls.length

  assert.deepEqual((await call(FRIEND)).body.items, [])
  assert.equal((await call(FRIEND, { query: 'key=his-key' })).statusCode, 404)
  assert.equal((await call(FRIEND, { method: 'DELETE', query: 'key=his-key' })).body.deleted, false)
  await call(FRIEND, { method: 'POST', body: upload('her-key', { handId: 'wx:HERS' }) })

  assert.deepEqual([...new Set(w.calls.slice(from).map(c => c.id))], ['u5'])
  assert.deepEqual(Object.keys(w.rows.u5), ['her-key'])
  assert.deepEqual(Object.keys(w.rows.me), ['his-key'])
  assert.deepEqual((await call(HIM)).body.items.map(s => s.key), ['his-key'])
})

test('a full library is said to be full, not a server error', async () => {
  world()
  globalThis.__libraryFull = true
  try {
    const r = await call(FRIEND, { method: 'POST', body: upload('k1') })
    assert.equal(r.statusCode, 409)
    assert.match(r.body.error, /library is full/)
  } finally {
    delete globalThis.__libraryFull
  }
})

// ── the store's own SQL ────────────────────────────────────────────────────────

test('the store: every statement is scoped to the account, upserts by key, and lists without the result', async () => {
  const out = path.join(outdir, 'store.mjs')
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'online', 'lib', 'store.ts')],
    outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'error',
    plugins: [
      stub('stub-neon', /^@neondatabase\/serverless$/, `
        export const neon = () => ({ query: async (text, params = []) => { globalThis.__sql.push({ text, params }); return globalThis.__full ? [] : [{ key: 'k', created_at: 0 }] }, transaction: async qs => Promise.all(qs) })`),
    ],
  })
  process.env.DATABASE_URL = 'postgres://fake'
  globalThis.__sql = []
  const store = await import(pathToFileURL(out).href)
  const s = { key: 'k', handId: 'wx:1', step: 0, street: 'flop', game: null, heroAction: 'Check', bestAction: null, evLossBb: null, chipEvOnly: true, exploitability: 0.01, createdAt: '' }

  await store.saveSolve('u5', s, { a: 1 }, { b: 2 })
  await store.listSolves('u5')
  await store.listSolves('u5', 'wx:1')
  await store.readSolve('u5', 'k')
  await store.deleteSolve('u5', 'k')
  const solveSql = globalThis.__sql.filter(q => /solves/.test(q.text) && !/create (table|index)|alter table/.test(q.text))
  assert.equal(solveSql.length, 5)
  for (const q of solveSql) assert.equal(q.params[0], 'u5', q.text)
  assert.match(solveSql[0].text, /on conflict \(user_id, key\) do update/)
  for (const q of solveSql.slice(1, 3)) {
    assert.match(q.text, /where user_id = \$1/)
    assert.doesNotMatch(q.text, /\bresult\b|\bspot\b/, 'a list must not select the result')
  }
  assert.ok(globalThis.__sql.some(q => /create table if not exists solves/.test(q.text)))
  // A friend's library has a size limit, the owner's does not, and a full one says so.
  assert.deepEqual(solveSql[0].params.slice(-2), [store.FRIEND_SOLVE_BYTES, 1000])
  assert.match(solveSql[0].text, /count\(\*\) < \$17::int\s+from solves where user_id = \$1 and key <> \$2/, 'a saved one can be saved again')
  await store.saveSolve('me', s, {}, {})
  assert.equal(globalThis.__sql.at(-1).params.at(-2), null)
  globalThis.__full = true
  await assert.rejects(store.saveSolve('u5', s, {}, {}), /library is full/)
  delete globalThis.__full
  await assert.rejects(store.listSolves('ME'), /not an account data id/)
  delete process.env.DATABASE_URL
})

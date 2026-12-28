// An account's own AI key: sealed, checked, and the only key its coach runs on.
//
// The coach costs money per turn and the server's key is his. Before this, the
// gate was "only the owner may chat" — a friend got a 409 and nothing else. Now
// an account can connect a key, and what this file guards against is the quiet
// failure: a friend's turn silently running on HIS env key (nothing would throw,
// he would just be paying), a key readable in a response or a stored row, or one
// account's sealed key opening for another.
//
// The real bundles (scripts/build-functions.mjs, guard included), a store stub
// keyed by data id, and the providers' HTTP faked at `fetch` — so the key that
// reaches the network is the thing asserted, through the real AI SDK code.
// Nothing here calls Anthropic, DeepSeek or Neon.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { bundleFunctions } from '../scripts/build-functions.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SRC = path.join(ROOT, 'online', 'functions')
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })
const outdir = fs.mkdtempSync(path.join(cache, 'aikey-'))
const COACH_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-aikey-coach-'))
process.env.COACH_DIR = COACH_DIR

const STORE = `
import zlib from 'node:zlib'
const W = () => globalThis.__world
const touch = (fn, id) => {
  if (typeof id !== 'string' || !/^(?:me|u\\d+)$/.test(id)) throw new Error(fn + ': no account given')
  W().calls.push({ fn, id })
  return (W().db[id] ??= { payloads: {}, coach: {}, v: 1 })
}
const ungz = b => JSON.parse(zlib.gunzipSync(b).toString('utf8'))
export const OWNER_DATA_ID = 'me'
export const asDataId = v => { if (typeof v !== 'string' || !/^(?:me|u\\d+)$/.test(v)) throw new Error('not a data id'); return v }
export const normaliseEmail = e => String(e ?? '').trim().toLowerCase()
export async function loadTree(id) { return { ...touch('loadTree', id).coach } }
export async function loadCoachFile(id, rel) { return touch('loadCoachFile', id).coach[rel] ?? null }
export async function coachTreeStamp(id) { const d = touch('coachTreeStamp', id); return Object.keys(d.coach).length + '|' + d.v }
export async function saveTree(id, files) { const d = touch('saveTree', id); d.coach = { ...files }; d.v++; return Object.keys(d.coach).length + '|' + d.v }
export async function saveChanged(id, changed, removed) { const d = touch('saveChanged', id); d.coach = { ...(d.coach ?? {}), ...changed }; for (const r of removed) delete d.coach[r]; d.v++ }
export async function readPayload(id, name) { const p = touch('readPayload', id).payloads[name]; return p ? ungz(p.gz) : null }
export async function readPayloadGzip(id, name) { const p = touch('readPayloadGzip', id).payloads[name]; return p ? { gz: p.gz, at: null } : null }
export async function readPayloadMeta(id, name) { const p = touch('readPayloadMeta', id).payloads[name]; return p ? p.meta : null }
export async function savePayload(id, name, gz, meta = {}) { touch('savePayload', id).payloads[name] = { gz, meta } }
const users = () => W().users
const row = u => ({ id: u.id, email: u.email, dataId: u.dataId, owner: u.dataId === 'me' })
export async function findUser(email) { const u = users().find(u => u.email === normaliseEmail(email)); return u ? row(u) : null }
export async function findUserById(id) { const u = users().find(u => u.id === id); return u ? row(u) : null }
export async function readAiKey(id) { const k = touch('readAiKey', id).aiKey; return k ? { ...k } : null }
export async function saveAiKey(id, r) { touch('saveAiKey', id).aiKey = { ...r } }
export async function deleteAiKey(id) { delete touch('deleteAiKey', id).aiKey }
export async function reserveKeyCheck(id, perHour) { const d = touch('reserveKeyCheck', id); d.keyChecks = (d.keyChecks ?? 0) + 1; return d.keyChecks <= perHour }
export async function readSolve(id) { touch('readSolve', id); return null }
export async function listSolves(id) { touch('listSolves', id); return [] }
const noRun = async () => { throw new Error('these tests never run a solve') }
export const saveSolve = noRun
const never = async () => { throw new Error('these tests never send a login code') }
export const reserveSolveRun = never, setSolveRunCall = never, finishSolveRun = never
export const openSolveCalls = async () => [], solvesStamp = async () => "0@", runningCallFor = async () => null
export const createUser = never, reserveLoginSend = never, releaseLoginSend = never, invitesLocked = never, recordInviteMiss = never,
  saveLoginCode = never, spendLoginAttempt = never, dropLoginCode = never
// The admin page's counts: written after a coach answer, never read by these tests.
export const touchUser = async () => {}, adminDb = async () => ({ query: async () => [] })
`

const stub = (name, filter, contents) => ({
  name,
  setup(build) {
    build.onResolve({ filter }, () => ({ path: name, namespace: name }))
    build.onLoad({ filter: /.*/, namespace: name }, () => ({ contents, loader: 'js' }))
  },
})

const COACH_ROUTES = ['coach/threads.ts', 'coach/notes.ts', 'coach/thread.ts', 'coach/thread/title.ts', 'coach/focus.ts', 'coach/chat.ts']
const ROUTES = ['login.ts', ...COACH_ROUTES]
// The admin page's grading progress: not looked at here, and it wants the whole store.
const GRADE_RUN = stub('stub-grade-run', /\/gradeRun$/, 'export const gradeProgress = async () => null')
await bundleFunctions({ entries: ROUTES.map(f => path.join(SRC, f)), outdir, plugins: [stub('stub-store', /\/store$/, STORE), GRADE_RUN] })
const fn = {}
for (const r of ROUTES) {
  const name = r.replace(/\.ts$/, '')
  fn[name] = (await import(pathToFileURL(path.join(outdir, `${name}.js`)).href)).default
}
const aiKey = await (async () => {
  const esbuild = (await import('esbuild')).default
  const out = path.join(outdir, 'aiKeyLib.mjs')
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'online', 'lib', 'aiKey.ts')],
    outfile: out, bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent',
    plugins: [stub('stub-store', /\/store$/, STORE), GRADE_RUN],
  })
  return import(pathToFileURL(out).href)
})()
const session = await (async () => {
  const esbuild = (await import('esbuild')).default
  const out = path.join(outdir, 'session.mjs')
  await esbuild.build({ entryPoints: [path.join(ROOT, 'online', 'lib', 'session.ts')], outfile: out, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
  return import(pathToFileURL(out).href)
})()

const realFetch = globalThis.fetch
test.after(() => {
  globalThis.fetch = realFetch
  fs.rmSync(outdir, { recursive: true, force: true })
  fs.rmSync(COACH_DIR, { recursive: true, force: true })
})

const SECRET = 'test-secret-aikey'
const SEAL = 'test-key-encryption-secret'
const ENV_ANTHROPIC = 'sk-ant-ENVKEY-his-server-key-0000'
const ENV_DEEPSEEK = 'sk-ENVKEY-his-deepseek-key-0000'
process.env.SESSION_SECRET = SECRET
process.env.KEY_ENCRYPTION_SECRET = SEAL
process.env.SNAPFOLD_API_TOKEN = 'tok-owner'
process.env.SNAPFOLD_OWNER_EMAIL = 'him@example.com'
process.env.ANTHROPIC_API_KEY = ENV_ANTHROPIC
process.env.DEEPSEEK_API_KEY = ENV_DEEPSEEK
delete process.env.COACH_MODEL

const FRIEND_KEY = 'sk-ant-api03-FRIENDS-OWN-KEY-abcd1234wxyz'
const HIS_OWN_KEY = 'sk-ant-api03-HIS-OWN-KEY-qrst5678mnop'
const DS_KEY = 'sk-deepseekFRIENDkey99887766'

const gz = v => zlib.gzipSync(Buffer.from(JSON.stringify(v)))

function world() {
  globalThis.__world = {
    calls: [],
    users: [
      { id: 7, email: 'him@example.com', dataId: 'me' },
      { id: 5, email: 'pal@example.com', dataId: 'u5' },
      { id: 6, email: 'other@example.com', dataId: 'u6' },
    ],
    db: {
      me: {
        v: 1,
        payloads: {
          'data.json.gz': { gz: gz({ hands: [], tournaments: [], heroNames: ['novaplays'] }), meta: { at: 'x' } },
          'analysis.json.gz': { gz: gz({ reports: {}, files: 0 }), meta: { at: 'x', hands: 0 } },
        },
        coach: {},
      },
    },
  }
  return globalThis.__world
}

/**
 * The providers, at the network. Records the key every request carried, and
 * answers each with `answer(key)`: 'ok' or 'refuse'. A refusal echoes the key
 * back in its message — the worst an upstream could do — so redaction is tested.
 */
let seen = []
function provider(answer = () => 'ok') {
  seen = []
  globalThis.fetch = async (url, init = {}) => {
    const h = new Headers(init.headers)
    const key = h.get('x-api-key') ?? (h.get('authorization') ?? '').replace(/^Bearer /, '')
    const deepseek = String(url).includes('deepseek')
    seen.push({ url: String(url), key, body: JSON.parse(init.body ?? '{}') })
    if (answer(key) === 'refuse') {
      const message = `invalid x-api-key: ${key}`
      return new Response(JSON.stringify(deepseek ? { error: { message, type: 'authentication_error' } } : { type: 'error', error: { type: 'authentication_error', message } }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    }
    const body = deepseek
      ? { id: 'x', object: 'chat.completion', created: 1, model: 'deepseek-chat', choices: [{ index: 0, message: { role: 'assistant', content: 'o' }, finish_reason: 'length' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }
      : { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'text', text: 'o' }], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
}
const keysSeen = () => seen.map(s => s.key)

function fakeRes() {
  const res = { headers: {}, statusCode: 0, body: undefined, headersSent: false, writableEnded: false, chunks: [] }
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.status = code => { res.statusCode = code; return res }
  res.json = body => { res.body = body; res.writableEnded = true; return res }
  res.end = body => { if (body !== undefined) res.body = body; res.writableEnded = true; return res }
  res.write = c => { res.chunks.push(c); return true }
  res.on = () => res
  res.flushHeaders = () => { res.headersSent = true }
  return res
}
const everything = res => JSON.stringify(res.body ?? null) + res.chunks.join('')

async function call(name, { cookie, authorization, method = 'GET', url = '/api/' + name, body, type = 'application/json' } = {}) {
  const res = fakeRes()
  const headers = { 'content-type': type }
  if (cookie) headers.cookie = `snapfold_session=${cookie}`
  if (authorization) headers.authorization = authorization
  await fn[name]({ method, url, headers, body }, res)
  return res
}
const ACCOUNT = '/api/login?account=1'
const account = (cookie, body) => call('login', { cookie, url: ACCOUNT, ...(body ? { method: 'POST', body } : {}) })
const chat = cookie => call('coach/chat', { cookie, method: 'POST', body: { message: 'was my fold fine?' } })

const FRIEND = await session.issue(5, 'u5', SECRET)
const OTHER = await session.issue(6, 'u6', SECRET)
const HIM = await session.issue(7, 'me', SECRET)

// ── sealing ─────────────────────────────────────────────────────────────────────

test('a sealed key opens to itself, and is not the key', () => {
  const sealed = aiKey.sealKey(FRIEND_KEY, 'u5', SEAL)
  assert.ok(!sealed.includes(FRIEND_KEY))
  assert.ok(!sealed.includes(Buffer.from(FRIEND_KEY).toString('base64url')))
  assert.match(sealed, /^v1\./)
  assert.equal(aiKey.openKey(sealed, 'u5', SEAL), FRIEND_KEY)
  assert.notEqual(aiKey.sealKey(FRIEND_KEY, 'u5', SEAL), sealed, 'a fresh IV every time')
})

test('an altered, moved or re-keyed seal does not open', () => {
  const sealed = aiKey.sealKey(FRIEND_KEY, 'u5', SEAL)
  const [v, iv, ct, tag] = sealed.split('.')
  const flip = s => { const b = Buffer.from(s, 'base64url'); b[0] ^= 1; return b.toString('base64url') }
  assert.throws(() => aiKey.openKey([v, iv, flip(ct), tag].join('.'), 'u5', SEAL))
  assert.throws(() => aiKey.openKey([v, iv, ct, flip(tag)].join('.'), 'u5', SEAL))
  assert.throws(() => aiKey.openKey([v, flip(iv), ct, tag].join('.'), 'u5', SEAL))
  assert.throws(() => aiKey.openKey(sealed, 'u6', SEAL), 'bound to its account')
  assert.throws(() => aiKey.openKey(sealed, 'u5', 'another-secret'))
})

// ── /api/account ────────────────────────────────────────────────────────────────

test('set-key: a key the provider takes is stored sealed, and only its last four come back', async () => {
  const W = world()
  provider()
  const res = await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })
  assert.equal(res.statusCode, 200, everything(res))
  assert.deepEqual(res.body, {
    ok: true,
    coach: { connected: true, provider: 'anthropic', last4: 'wxyz', model: 'claude-sonnet-5-6', serverKey: false },
  })
  assert.deepEqual(keysSeen(), [FRIEND_KEY], 'one check, on the key given')
  assert.equal(seen[0].body.max_tokens, 1, 'the smallest call there is')
  const stored = W.db.u5.aiKey
  assert.ok(!JSON.stringify(stored).includes(FRIEND_KEY))
  assert.equal(aiKey.openKey(stored.keyCiphertext, 'u5', SEAL), FRIEND_KEY)

  const read = await account(FRIEND)
  assert.equal(read.statusCode, 200)
  assert.deepEqual(read.body.coach, { connected: true, provider: 'anthropic', last4: 'wxyz', model: 'claude-sonnet-5-6', serverKey: false })
  for (const r of [res, read]) assert.ok(!everything(r).includes(FRIEND_KEY))
  assert.ok(!W.calls.some(c => c.id !== 'u5'), 'nothing of anyone else touched')
})

test('set-key: a key the provider refuses is not stored, and the refusal does not repeat it', async () => {
  const W = world()
  provider(() => 'refuse')
  const res = await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })
  assert.equal(res.statusCode, 400)
  assert.match(res.body.error, /^Claude refused that key: /)
  assert.ok(!everything(res).includes(FRIEND_KEY), res.body.error)
  assert.equal(W.db.u5.aiKey, undefined)

  provider(() => 'refuse')
  const ds = await account(FRIEND, { action: 'set-key', provider: 'deepseek', key: DS_KEY })
  assert.match(ds.body.error, /^DeepSeek refused that key: /)
  assert.ok(!everything(ds).includes(DS_KEY))
})

test('set-key: DeepSeek keys are checked against DeepSeek and run deepseek-chat', async () => {
  world()
  provider()
  const res = await account(FRIEND, { action: 'set-key', provider: 'deepseek', key: DS_KEY })
  assert.equal(res.statusCode, 200, everything(res))
  assert.equal(res.body.coach.model, 'deepseek-chat')
  assert.ok(seen[0].url.includes('deepseek'))
  assert.deepEqual(keysSeen(), [DS_KEY])
})

test('set-key: bad input, no secret, the hourly cap and form posts are all refused before anything is stored', async () => {
  const W = world()
  provider()
  assert.equal((await account(FRIEND, { action: 'set-key', provider: 'openai', key: FRIEND_KEY })).statusCode, 400)
  assert.equal((await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: 'short' })).statusCode, 400)
  const form = await call('login', { cookie: FRIEND, url: ACCOUNT, method: 'POST', type: 'text/plain', body: { action: 'remove-key' } })
  assert.equal(form.statusCode, 415)
  assert.equal(seen.length, 0)

  delete process.env.KEY_ENCRYPTION_SECRET
  try {
    const none = await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })
    assert.equal(none.statusCode, 503)
    assert.equal(seen.length, 0, 'no check when nothing could be stored')
  } finally {
    process.env.KEY_ENCRYPTION_SECRET = SEAL
  }

  provider(() => 'refuse')
  for (let i = 0; i < aiKey.KEY_CHECKS_PER_HOUR; i++) {
    assert.equal((await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })).statusCode, 400)
  }
  const capped = await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })
  assert.equal(capped.statusCode, 429)
  assert.equal(seen.length, aiKey.KEY_CHECKS_PER_HOUR, 'the eleventh never reached the provider')
  assert.equal(W.db.u5.aiKey, undefined)
  assert.equal((await account(undefined, { action: 'remove-key' })).statusCode, 401)
})

test('remove-key forgets the key, and the friend is back to needing one', async () => {
  const W = world()
  provider()
  await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })
  const res = await account(FRIEND, { action: 'remove-key' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.body, { ok: true, coach: { connected: false, provider: null, last4: null, model: null, serverKey: false } })
  assert.equal(W.db.u5.aiKey, undefined)
  assert.equal((await chat(FRIEND)).statusCode, 409)
})

// ── the coach, on whose key ─────────────────────────────────────────────────────

test('a friend with no key gets 409 needsKey from the coach, and his env key never leaves', async () => {
  world()
  provider()
  const res = await chat(FRIEND)
  assert.equal(res.statusCode, 409)
  assert.deepEqual(res.body, { error: 'Connect an AI key first.', needsKey: true })
  assert.equal(seen.length, 0)
})

test('the coach routes that call no model are the only ones without the gate', () => {
  // A model-calling route that skipped the gate would run on his key for
  // anyone. Only chat may reach a provider; if another route starts to, it
  // needs the same gate, and this fails until it has one.
  for (const r of COACH_ROUTES) {
    const src = fs.readFileSync(path.join(outdir, r.replace(/\.ts$/, '.js')), 'utf8')
    const callsModel = /server\/coach\/agent\.mjs|from ['"]ai['"]|@ai-sdk\//.test(src)
    if (r === 'coach/chat.ts') {
      assert.ok(callsModel)
      assert.ok(src.includes('coachModelFor'), 'chat is gated')
    } else assert.ok(!callsModel, `${r} calls a model without the key gate`)
  }
})

test("a friend with a key: the turn runs on the friend's key, never his — and an echoed key is scrubbed", async () => {
  const W = world()
  provider()
  await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })
  provider(() => 'refuse') // the turn's call fails, echoing the key it was sent
  const res = await chat(FRIEND)
  assert.ok(seen.length >= 1, 'the turn reached the provider')
  assert.deepEqual([...new Set(keysSeen())], [FRIEND_KEY])
  assert.ok(!everything(res).includes(FRIEND_KEY), 'key echoed into the stream')
  assert.match(everything(res), /"type":"error"/)
  assert.ok(!JSON.stringify(W.db.u5.coach).includes(FRIEND_KEY), 'key in the coach memory')
  assert.ok(!W.calls.some(c => c.id !== 'u5'))
})

test('his account with no key of its own runs on the server key; with one, on his own', async () => {
  world()
  provider(() => 'refuse')
  await chat(HIM)
  assert.deepEqual([...new Set(keysSeen())], [ENV_ANTHROPIC])

  provider()
  const set = await account(HIM, { action: 'set-key', provider: 'anthropic', key: HIS_OWN_KEY })
  assert.equal(set.statusCode, 200)
  assert.equal(set.body.coach.serverKey, false)
  provider(() => 'refuse')
  await chat(HIM)
  assert.deepEqual([...new Set(keysSeen())], [HIS_OWN_KEY])

  provider()
  const removed = await account(HIM, { action: 'remove-key' })
  assert.equal(removed.body.coach.serverKey, true, 'back on the server key')
})

test("one account's key is neither readable nor usable by another", async () => {
  const W = world()
  provider()
  await account(FRIEND, { action: 'set-key', provider: 'anthropic', key: FRIEND_KEY })
  const other = await account(OTHER)
  assert.deepEqual(other.body.coach, { connected: false, provider: null, last4: null, model: null, serverKey: false })
  provider()
  assert.equal((await chat(OTHER)).statusCode, 409)
  assert.equal(seen.length, 0)

  // Even the sealed row itself, copied onto the other account, does not open.
  W.db.u6 = { payloads: {}, coach: {}, v: 1, aiKey: { ...W.db.u5.aiKey } }
  const moved = await chat(OTHER)
  assert.equal(moved.statusCode, 500)
  assert.match(moved.body.error, /could not be read/)
  assert.equal(seen.length, 0)
})

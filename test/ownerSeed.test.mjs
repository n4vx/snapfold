// The owner's row is seeded on every cold start of the login tables — and must
// never be what breaks logging in.
//
// users has two unique keys now, email and data_id. The seed used to be
// `insert … ('me') on conflict (email) do nothing`, which answers a clash on
// the email and throws on a clash on data_id: change SNAPFOLD_OWNER_EMAIL once,
// and the insert of a second 'me' row failed on every cold start, taking every
// login on the site with it. Now it cannot throw, and the mismatch is said out
// loud instead.
//
// store.ts is bundled with the Neon driver replaced by a fake that holds a
// users table in memory and enforces both unique keys the way Postgres does.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
fs.mkdirSync(cache, { recursive: true })

/** Just enough Postgres for the statements authDb and findUser send to users. */
const FAKE_NEON = `
export function neon() {
  const T = globalThis.__users
  const unique = row => {
    for (const r of T.rows) {
      if (r.email === row.email) return 'email'
      if (row.data_id && r.data_id === row.data_id) return 'data_id'
    }
    return null
  }
  return {
    async query(sql, params = []) {
      const q = sql.replace(/\\s+/g, ' ').trim()
      T.log.push(q)
      if (/^insert into users \\(email, data_id, is_owner\\)/.test(q)) {
        const row = { id: ++T.next, email: params[0], data_id: 'me', is_owner: true }
        const clash = unique(row)
        if (clash) {
          // ON CONFLICT with no target swallows any unique violation; with a
          // target, only that one.
          const target = /on conflict \\((\\w+)\\)/.exec(q)?.[1]
          if (/on conflict do nothing/.test(q) || target === clash) return []
          throw new Error('duplicate key value violates unique constraint on ' + clash)
        }
        T.rows.push(row)
        return []
      }
      if (/^update users set data_id = 'me'/.test(q)) {
        const exists = T.rows.some(r => r.data_id === 'me')
        if (/not exists/.test(q) && exists) return []
        for (const r of T.rows) if (r.email === params[0] && r.data_id == null) {
          if (exists) throw new Error('duplicate key value violates unique constraint on data_id')
          r.data_id = 'me'
        }
        return []
      }
      if (/^update users set data_id = 'u' \\|\\| id/.test(q)) {
        for (const r of T.rows) if (r.data_id == null && r.email !== params[0]) r.data_id = 'u' + r.id
        return []
      }
      if (/^select email from users where data_id = 'me'/.test(q)) return T.rows.filter(r => r.data_id === 'me').map(r => ({ email: r.email }))
      if (/^select id, email, data_id from users where email = \\$1/.test(q)) return T.rows.filter(r => r.email === params[0])
      return []
    },
  }
}
`

async function freshStore() {
  const outfile = path.join(cache, `ownerSeed-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`)
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'online', 'lib', 'store.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    logLevel: 'silent',
    plugins: [
      {
        name: 'fake-neon',
        setup(build) {
          build.onResolve({ filter: /^@neondatabase\/serverless$/ }, () => ({ path: 'neon', namespace: 'fake-neon' }))
          build.onLoad({ filter: /.*/, namespace: 'fake-neon' }, () => ({ contents: FAKE_NEON, loader: 'js' }))
        },
      },
    ],
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    fs.rmSync(outfile, { force: true })
  }
}

process.env.DATABASE_URL = 'postgres://fake/fake'

test('an owner address that changed does not break logging in — it is warned about', async () => {
  globalThis.__users = { rows: [{ id: 1, email: 'him@old.example', data_id: 'me', is_owner: true }], next: 1, log: [] }
  process.env.SNAPFOLD_OWNER_EMAIL = 'him@new.example'
  const store = await freshStore()
  const warned = []
  const warn = console.warn
  console.warn = m => warned.push(String(m))
  try {
    // findUser runs the seed first; it used to throw here on every cold start.
    assert.equal(await store.findUser('him@new.example'), null)
    const old = await store.findUser('him@old.example')
    assert.equal(old.dataId, 'me', 'his account is untouched, under the address it had')
  } finally {
    console.warn = warn
  }
  assert.equal(globalThis.__users.rows.length, 1, 'no second owner row')
  assert.ok(
    warned.some(m => m.includes('him@new.example') && m.includes('him@old.example')),
    'the mismatch is said, naming both addresses'
  )
})

test('first run after accounts: his existing row becomes me, everyone else u<id>, and nobody is warned', async () => {
  globalThis.__users = {
    rows: [
      { id: 1, email: 'him@example.com', data_id: null, is_owner: false },
      { id: 2, email: 'pal@example.com', data_id: null, is_owner: false },
    ],
    next: 2,
    log: [],
  }
  process.env.SNAPFOLD_OWNER_EMAIL = 'him@example.com'
  const store = await freshStore()
  const warned = []
  const warn = console.warn
  console.warn = m => warned.push(String(m))
  try {
    assert.equal((await store.findUser('him@example.com')).dataId, 'me')
    assert.equal((await store.findUser('pal@example.com')).dataId, 'u2')
  } finally {
    console.warn = warn
  }
  assert.deepEqual(warned.filter(m => /OWNER_EMAIL/.test(m)), [])
})

// The scripts that talk to the hosted app stop themselves before they can
// burn a plan's quota again.
//
// On 7 October 2026 a grading run with nobody watching it read several GB out
// of Postgres and Neon suspended the project, taking the site down; the run
// kept retrying into the 402s. These run the real scripts against a fake
// server and hold each safeguard to what it promises: a run too big to start
// refuses to; a quota error stops everything at once; a run of failures, or
// too many of them, stops the run; and so does receiving more than the budget.
// Nothing is published in any of those cases.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** A server that answers with `handler(url, body, calls)` and records every request. */
async function fakeServer(handler) {
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', c => (raw += c))
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : {}
      calls.push({ url: req.url, ...body })
      const { status = 200, json } = await handler(req.url, body, calls)
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(json))
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { port: server.address().port, calls, close: () => new Promise(r => server.close(r)) }
}

/** Run a script against the fake server; resolves with its exit code and output. */
function run(script, args, port) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', script), '--base', `http://127.0.0.1:${port}`, ...args], {
      cwd: ROOT,
      env: { ...process.env, SNAPFOLD_API_TOKEN: 'test', SNAPFOLD_URL: '' },
    })
    let out = ''
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (out += d))
    const killer = setTimeout(() => child.kill('SIGKILL'), 60_000)
    child.on('exit', code => {
      clearTimeout(killer)
      resolve({ code, out })
    })
  })
}

const planOf = (n, { bytes = 1000, hands = 1 } = {}) => {
  const files = Array.from({ length: n }, (_, i) => ({
    file: `rioplays/f${String(i).padStart(4, '0')}.txt`,
    sourceKey: 's',
    bytes,
    hands,
    graded: false,
    fresh: false,
    gradedAt: null,
    failures: [],
    split: null,
  }))
  return {
    model: 'v1',
    codeKey: 'k',
    version: 8,
    files,
    outside: [],
    orphans: [],
    handCounts: Object.fromEntries(files.map(f => [f.file, hands])),
  }
}

const graded = { hands: 1, failed: 0, ms: 5, slowest: [] }
const count = (calls, action) => calls.filter(c => c.action === action).length
const FAST = ['--poll', '0.05']

test('a run too big to start refuses, and says which flag allows it', async () => {
  const srv = await fakeServer((url, b) => (b.action === 'plan' ? { json: planOf(650) } : { json: graded }))
  const r = await run('grade-online.mjs', FAST, srv.port)
  await srv.close()
  assert.equal(r.code, 2)
  assert.match(r.out, /Refusing to start/)
  assert.match(r.out, /--budget \d+/)
  assert.equal(count(srv.calls, 'grade'), 0, 'not one grade was sent')
})

test('a run estimated over 50MB refuses; with --budget it starts', async () => {
  const handler = (url, b) => (b.action === 'plan' ? { json: planOf(1, { bytes: 400e6 }) } : { json: graded })
  let srv = await fakeServer(handler)
  let r = await run('grade-online.mjs', FAST, srv.port)
  await srv.close()
  assert.equal(r.code, 2)
  assert.equal(count(srv.calls, 'grade'), 0)

  srv = await fakeServer(handler)
  r = await run('grade-online.mjs', [...FAST, '--budget', '200'], srv.port)
  await srv.close()
  assert.equal(r.code, 0, r.out)
  assert.equal(count(srv.calls, 'grade'), 1)
})

test('a quota error on a grade stops everything at once — no retry, no publish', async () => {
  const srv = await fakeServer((url, b) =>
    b.action === 'plan'
      ? { json: planOf(5) }
      : { status: 500, json: { error: 'Your project has exceeded the data transfer quota. Upgrade your plan.' } }
  )
  const r = await run('grade-online.mjs', [...FAST, '--publish'], srv.port)
  await srv.close()
  assert.equal(r.code, 3)
  assert.match(r.out, /STOPPED: database\/plan quota hit/)
  assert.equal(count(srv.calls, 'grade'), 1, 'the first quota answer is the last request')
  assert.equal(count(srv.calls, 'publish'), 0)
})

test('an HTTP 402 stops it, even on the first request', async () => {
  const srv = await fakeServer(() => ({ status: 402, json: { error: 'Payment Required' } }))
  const r = await run('grade-online.mjs', FAST, srv.port)
  await srv.close()
  assert.equal(r.code, 3)
  assert.equal(srv.calls.length, 1)
})

test('a grade that failed on a quota in the background stops it too', async () => {
  const srv = await fakeServer((url, b) => {
    if (b.action === 'plan') return { json: planOf(3) }
    if (b.action === 'grade') return { status: 202, json: { accepted: true, file: b.file, part: 0, parts: 1, startedAt: 't1' } }
    if (b.action === 'status') {
      return {
        json: {
          jobs: b.jobs.map(j => ({ ...j, state: 'failed', startedAt: 't1', error: 'NeonDbError: {"neon:retryable":false} project suspended' })),
        },
      }
    }
    return { json: {} }
  })
  const r = await run('grade-online.mjs', [...FAST, '--concurrency', '1', '--publish'], srv.port)
  await srv.close()
  assert.equal(r.code, 3)
  assert.match(r.out, /STOPPED: database\/plan quota hit/)
  assert.equal(count(srv.calls, 'grade'), 1, 'never resubmitted')
  assert.equal(count(srv.calls, 'publish'), 0)
})

test('five failures in a row stop the run, with nothing published', async () => {
  const srv = await fakeServer((url, b) =>
    b.action === 'plan' ? { json: planOf(10) } : { status: 500, json: { error: 'boom' } }
  )
  const r = await run('grade-online.mjs', [...FAST, '--publish'], srv.port)
  await srv.close()
  assert.equal(r.code, 2)
  assert.match(r.out, /STOPPED: 5 failures in a row/)
  assert.equal(count(srv.calls, 'grade'), 5)
  assert.equal(count(srv.calls, 'publish'), 0)
})

test('more than one grade in ten failing stops the run once twenty have finished', async () => {
  // Every fourth file fails twice (its try and its retry); the rest grade.
  // Never five in a row — the rate is what trips.
  const srv = await fakeServer((url, b) => {
    if (b.action === 'plan') return { json: planOf(40) }
    const i = Number(b.file?.match(/f(\d+)/)?.[1])
    return i % 4 === 0 ? { status: 500, json: { error: 'boom' } } : { json: graded }
  })
  const r = await run('grade-online.mjs', [...FAST, '--publish'], srv.port)
  await srv.close()
  assert.equal(r.code, 2)
  assert.match(r.out, /grades failed \(over 10%\)/)
  assert.ok(count(srv.calls, 'grade') < 50, 'stopped well before the end')
  assert.equal(count(srv.calls, 'publish'), 0)
})

test('the run stops once more than the budget has actually been received', async () => {
  const padding = 'x'.repeat(300_000)
  const srv = await fakeServer((url, b) =>
    b.action === 'plan' ? { json: planOf(10) } : { json: { ...graded, padding } }
  )
  const r = await run('grade-online.mjs', [...FAST, '--budget', '1', '--publish'], srv.port)
  await srv.close()
  assert.equal(r.code, 2)
  assert.match(r.out, /received — over the 1MB budget/)
  assert.ok(count(srv.calls, 'grade') <= 4)
  assert.equal(count(srv.calls, 'publish'), 0)
  assert.match(r.out, /MB received/, 'progress lines carry the running meter')
})

test('compare-grades stops at the first quota error instead of going on to the next file', async () => {
  const srv = await fakeServer((url, b) =>
    b.action === 'plan' ? { json: planOf(5) } : { status: 402, json: { error: 'quota' } }
  )
  const r = await run('compare-grades.mjs', [], srv.port)
  await srv.close()
  assert.equal(r.code, 3)
  assert.equal(count(srv.calls, 'export'), 1)
})

test('compare-models stops at the first quota error', async () => {
  const srv = await fakeServer(() => ({ status: 500, json: { error: 'Your account or project has exceeded the quota' } }))
  const r = await run('compare-models.mjs', [], srv.port)
  await srv.close()
  assert.equal(r.code, 3)
  assert.equal(srv.calls.length, 1)
})

test('the sync stops on a database quota error, and passes any other error through', async () => {
  const { guardQuota } = await import('../scripts/syncPayloads.mjs')
  const other = guardQuota({ query: async () => { throw new Error('relation does not exist') } })
  await assert.rejects(other.query('select 1'), /relation does not exist/)

  // The quota case exits the process, so it runs in its own.
  const code = await new Promise(resolve => {
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { guardQuota } from ${JSON.stringify(path.join(ROOT, 'scripts', 'syncPayloads.mjs'))}
         const sql = guardQuota({ query: async () => { throw new Error('Your project has exceeded the data transfer quota') } })
         await sql.query('select 1')
         console.log('kept going')`,
      ],
      { cwd: ROOT, env: { ...process.env, SNAPFOLD_API_TOKEN: 'test' } }
    )
    let out = ''
    child.stdout.on('data', d => (out += d))
    child.on('exit', c => resolve({ c, out }))
  })
  assert.equal(code.c, 3)
  assert.doesNotMatch(code.out, /kept going/)
})

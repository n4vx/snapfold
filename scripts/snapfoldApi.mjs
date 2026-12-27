// Talking to the hosted app from a terminal: the token, the address, a POST.
//
// Shared by grade-online.mjs and compare-grades.mjs. Not fetch: Node's fetch
// stops waiting for a response's headers after five minutes, and grading one
// big tournament on the server takes longer than that — the request would be
// reported as failed while the server finished it and saved the result. A plain
// https request waits as long as the server does.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

// .env.local first (that is where `vercel env pull` puts the token), then .env.
// Same reading as scripts/upload-hands.mjs.
for (const f of ['.env.local', '.env']) {
  const p = path.join(ROOT, f)
  if (!fs.existsSync(p)) continue
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const eq = t.indexOf('=')
    if (eq < 1) continue
    const k = t.slice(0, eq).trim()
    if (process.env[k] === undefined) {
      process.env[k] = t.slice(eq + 1).trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
    }
  }
}

/** `--name value` from argv, or the fallback. */
export function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback
}

export const BASE = (arg('base') ?? process.env.SNAPFOLD_URL ?? '').replace(/\/+$/, '')

/** Never a default address: hands sent to somebody else's site cannot be unsent. */
export function needBase() {
  if (BASE) return BASE
  console.error('SNAPFOLD_URL is not set. Put the address of your Snapfold site in .env.local, e.g. SNAPFOLD_URL=https://example.com')
  process.exit(1)
}

/**
 * What a hit plan limit looks like, from Neon, Vercel or anything between.
 *
 * A database that exceeds its free transfer is suspended: the site answers 500
 * everywhere, each carrying Neon's 402, and a script that keeps retrying makes it
 * worse. Broad on purpose: stopping
 * a script that did not need stopping costs a rerun; not stopping one that did
 * costs the site.
 */
export const QUOTA_RE = /\b402\b|quota|exceeded|suspended|neon:retryable/i

/**
 * Stop the whole process, now, because a quota was hit.
 *
 * Exits rather than throws: a thrown error lands in some caller's catch, and
 * every script here has a retry or a loop that would send the next request.
 * Nothing after this line runs — no retry, no further submit, no publish.
 */
export function stopForQuota(message) {
  console.error(
    `\nSTOPPED: database/plan quota hit — ${String(message).slice(0, 400)}\n` +
      '  Nothing further was sent. Check the Neon and Vercel usage pages before running anything again.'
  )
  process.exit(3)
}

/**
 * Bytes received from the server so far, in total and by action — what came
 * back over the wire, compressed, which is the nearest a script can see to
 * what the server read out of the database to answer it.
 */
export const meter = { total: 0, by: {} }

/** `≈1.23 MB` */
export const mb = bytes => `≈${(bytes / 1e6).toFixed(2)} MB`

/**
 * POST JSON to the app and read JSON back, gzipped or not.
 *
 * Resolves with `{ status, body }` for any answer the server gave, so the caller
 * decides what a 409 means; rejects only when there was no answer at all. An
 * answer that says a quota was hit never reaches the caller — see stopForQuota.
 */
export const post = (route, payload) => request('POST', route, payload, payload?.action ?? route)

/** GET JSON from the app — /api/data, for the scripts that need the hands themselves. */
export const get = route => request('GET', route, null, route)

function request(method, route, payload, label) {
  const token = process.env.SNAPFOLD_API_TOKEN
  if (!token) {
    return Promise.reject(
      new Error('SNAPFOLD_API_TOKEN missing — run `vercel env pull .env.local --environment=production` first.')
    )
  }
  const url = new URL(route, needBase() + '/')
  const data = payload == null ? null : Buffer.from(JSON.stringify(payload))
  const lib = url.protocol === 'http:' ? http : https
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method,
        headers: {
          ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}),
          'accept-encoding': 'gzip',
          // A bearer token, not a login: scripts have no inbox to read a code from.
          authorization: `Bearer ${token}`,
        },
      },
      res => {
        const chunks = []
        res.on('data', c => chunks.push(c))
        res.on('error', reject)
        res.on('end', () => {
          let buf = Buffer.concat(chunks)
          meter.total += buf.length
          meter.by[label] = (meter.by[label] ?? 0) + buf.length
          try {
            if (res.headers['content-encoding'] === 'gzip') buf = zlib.gunzipSync(buf)
            const text = buf.toString('utf8')
            // Only failures are read for it: a successful body is his data, and
            // a player called "Suspended" must not stop a comparison.
            const status = res.statusCode ?? 0
            if (status === 402 || (status >= 400 && QUOTA_RE.test(text))) stopForQuota(`HTTP ${status}: ${text}`)
            let body
            try {
              body = JSON.parse(text)
            } catch {
              body = { error: text.slice(0, 300) || `HTTP ${res.statusCode}` }
            }
            resolve({ status: res.statusCode ?? 0, body })
          } catch (err) {
            reject(err)
          }
        })
      }
    )
    req.on('error', err => (QUOTA_RE.test(String(err?.message ?? err)) ? stopForQuota(err.message) : reject(err)))
    // A ceiling, not a deadline: just past the function's own 800s limit, so a
    // live grade is never cut short. Without one, a connection that died while
    // the Mac slept was waited on forever — the run sat at 394/395 for an hour
    // with every file already saved. Erroring lets grade-online re-check plan
    // and find out the server finished.
    req.setTimeout(860_000, () => req.destroy(new Error('no response in 860s')))
    req.end(data ?? undefined)
  })
}

/**
 * His most recent `n` hands, oldest first, from /api/data — the parsed history
 * the site itself reads, so "the last 200 hands" means the same 200 here as on
 * his screen. Ordered by timestamp the way the parser orders them.
 *
 * Throws rather than returning nothing: a history that could not be read is
 * not a history with no recent hands.
 */
export async function recentHands(n) {
  const { status, body } = await get('/api/data')
  if (status !== 200 || !Array.isArray(body?.hands)) {
    throw new Error(`could not read /api/data: ${body?.error ?? `HTTP ${status}`}`)
  }
  const hands = [...body.hands].sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''))
  return hands.slice(-n)
}

// A pretend Snapfold for the Mac app's tests: node server.mjs <test program>.
// Same routes and answers as online/functions/login.ts and import.ts, invented hands.
import http from 'node:http'
import { spawn } from 'node:child_process'

const stored = { 'Nova/old.txt': 'old hand\n' }
const batches = []
const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', c => (raw += c))
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {}
    const cookie = req.headers.cookie ?? ''
    const say = (code, json, set) => {
      res.writeHead(code, { 'content-type': 'application/json', ...(set ? { 'set-cookie': set } : {}) })
      res.end(JSON.stringify(json))
    }
    if (req.url === '/api/login' && body.action === 'send') return say(200, { ok: true }, 'login_nonce=abc; Path=/api/login; HttpOnly')
    if (req.url === '/api/login' && body.action === 'verify')
      return cookie.includes('login_nonce=abc') && body.code === '123456'
        ? say(200, { ok: true }, 'snapfold_session=s3cret; Path=/; HttpOnly; Max-Age=9999')
        : say(401, { error: 'That code is not right.' })
    if (!cookie.includes('snapfold_session=s3cret')) return say(401, { error: 'Locked.' })
    if (req.url === '/api/account') return say(200, { email: 'nova@example.com' })
    if (req.url === '/api/import' && body.manifest)
      return say(200, { cap: { note: 'Older hands were left out.', leftOutRecent: 0 }, need: Object.keys(body.manifest).filter(k => Buffer.byteLength(stored[k] ?? '') !== body.manifest[k]) })
    if (req.url === '/api/import' && body.files) {
      batches.push({ n: Object.keys(body.files).length, final: body.final })
      Object.assign(stored, body.files)
      return say(200, { hands: 7 })
    }
    if (req.url === '/seen') return say(200, { batches, stored: Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, Buffer.byteLength(v)])) })
    say(404, { error: 'no such route' })
  })
})
server.listen(0, '127.0.0.1', () => {
  const p = spawn(process.argv[2], [`http://127.0.0.1:${server.address().port}`], { stdio: 'inherit' })
  p.on('exit', code => process.exit(code ?? 1))
})

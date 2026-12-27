// Reading a .env without a dependency.
//
// One file, loaded before anything reads process.env, because the coach's API key
// and the database URL both arrive this way and a missing one has to fail with a
// sentence rather than with `undefined` three call frames later.
import fs from 'node:fs'
import path from 'node:path'

// The app is local-only, so a plain .env at the repo root is the least-friction place
// to keep the DeepSeek key. A real environment variable always wins over the file.
export function loadEnvFile(dir) {
  const file = path.join(dir, '.env')
  if (!fs.existsSync(file)) return
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    const key = line.slice(0, eq).trim()
    const val = line.slice(eq + 1).trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
    if (process.env[key] === undefined) process.env[key] = val
  }
}

// Talk to the coach from a terminal, against the running server.
//
// The point of this script is that the coach is testable before any UI exists —
// the loop, the tools and the notebook are all exercised here, and the chat tab
// in the app is then only a view onto something already known to work.
//
//   node scripts/coach-chat.mjs "what should I work on tonight?"
//   node scripts/coach-chat.mjs --scope hand_<id> "why was the 4-bet bad?"
//   node scripts/coach-chat.mjs            # interactive
//
// Reads the app's data from the running server, the same way coach-brief.mjs
// does, so it sees exactly the hands the app sees.
import readline from 'node:readline/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadEnvFile } from '../server/env.mjs'
import { setDataSource } from '../server/coach/data.mjs'
import { runTurn, resolveModel } from '../server/coach/agent.mjs'
import { reindex } from '../server/coach/search.mjs'

loadEnvFile(path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url)))))

const PORT = process.env.PORT || 4321
const args = process.argv.slice(2)
const opt = name => {
  const i = args.indexOf(name)
  return i >= 0 ? args.splice(i, 2)[1] : null
}
const flag = name => {
  const i = args.indexOf(name)
  if (i < 0) return false
  args.splice(i, 1)
  return true
}
const SCOPE = opt('--scope') || 'global'
const QUIET = flag('--quiet')

const get = async p => {
  const res = await fetch(`http://localhost:${PORT}${p}`)
  if (!res.ok) throw new Error(`${p} -> HTTP ${res.status}`)
  return res.json()
}

let data, analysis
try {
  ;[data, analysis] = await Promise.all([get('/api/data'), get('/api/analysis')])
} catch (err) {
  console.error(
    `Could not reach the app on port ${PORT} — start it first (npm run serve).\n  ${err.message}`
  )
  process.exit(1)
}

setDataSource({ getData: () => data, getReports: () => analysis.reports ?? {} })
reindex()

const C = { dim: '\x1b[2m', gold: '\x1b[33m', green: '\x1b[32m', red: '\x1b[31m', off: '\x1b[0m' }

async function ask(message) {
  let wrote = false
  const t0 = Date.now()
  const res = await runTurn({
    scope: SCOPE,
    message,
    onEvent: e => {
      switch (e.type) {
        case 'text':
          process.stdout.write(e.text)
          wrote = true
          break
        case 'tool':
          if (!QUIET) {
            process.stdout.write(
              `${wrote ? '\n' : ''}${C.dim}· ${e.name}(${JSON.stringify(e.input ?? {}).slice(0, 120)})${C.off}\n`
            )
            wrote = false
          }
          break
        case 'tool-done':
          if (e.write && !QUIET) process.stdout.write(`${C.green}· wrote to the notebook via ${e.name}${C.off}\n`)
          break
        case 'focus-proposal':
          process.stdout.write(
            `\n${C.gold}· focus points PROPOSED (not set — the app asks him to confirm):${C.off}\n` +
              JSON.stringify(e.proposal, null, 2) + '\n'
          )
          break
        case 'error':
          process.stdout.write(`\n${C.red}error: ${e.message}${C.off}\n`)
          break
        case 'done':
          process.stdout.write(
            `\n${C.dim}— ${e.model}, ${e.steps} step(s), ${((Date.now() - t0) / 1000).toFixed(1)}s${C.off}\n`
          )
          break
      }
    },
  })
  return res
}

const oneShot = args.filter(a => !a.startsWith('--')).join(' ').trim()

console.log(
  `${C.dim}coach · ${resolveModel().modelId ?? '?'} · scope ${SCOPE} · ${data.hands?.length ?? 0} hands, ` +
    `${Object.keys(analysis.reports ?? {}).length} analysed${C.off}\n`
)

if (oneShot) {
  await ask(oneShot)
  process.exit(0)
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
for (;;) {
  const line = (await rl.question(`${C.gold}> ${C.off}`)).trim()
  if (!line || line === 'exit' || line === 'quit') break
  await ask(line)
  console.log()
}
rl.close()

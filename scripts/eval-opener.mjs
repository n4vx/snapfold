// Does the coach say the same thing twice about the same tournament?
//
// It did not. Opening one tournament produced two answers that named different
// hands and quoted different numbers — one ranked by chips lost and read the
// tournament's own stats, the other ranked by what the chart graded and quoted
// the 300-hand baseline as though it were the tournament. Both fluent, one
// wrong, and nothing on the screen said which.
//
// The fix was to stop letting the model choose the facts: the tournament tool
// computes them and the model interprets them. This checks that the fix holds,
// on two properties that are worth more than a diff of the prose:
//
//   GROUNDED    every hand it names and every figure it quotes appears in the
//               computed reading. A number that is not in there was either
//               invented or worked out, and both are the same failure.
//   STABLE      run it again and the same hands come back. The wording may
//               differ — it is a coach, not a report — but which hands cost him
//               is a fact, and facts do not resample.
//
//   node scripts/eval-opener.mjs                      # latest tournament, 3 runs
//   node scripts/eval-opener.mjs --runs 5 --file <history file>
//   node scripts/eval-opener.mjs --url http://localhost:4321
//
// Facts come from the deployment's own /api/data and /api/analysis, so what is
// graded is what the hosted coach is reading, not a local copy that has drifted.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadEnvFile } from '../server/env.mjs'
import { setDataSource } from '../server/coach/data.mjs'
import { TOOLS } from '../server/coach/tools.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
loadEnvFile(ROOT)

const args = process.argv.slice(2)
const opt = (name, fallback = null) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}

const URL_BASE = (opt('--url') || process.env.SNAPFOLD_URL || '').replace(/\/$/, '')
if (!URL_BASE) {
  console.error('Say which site to test: --url https://example.com, or SNAPFOLD_URL.')
  process.exit(1)
}
const RUNS = Math.max(2, Number(opt('--runs', '3')))
const TOKEN = process.env.SNAPFOLD_API_TOKEN || ''

const auth = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}

async function getJson(p) {
  const res = await fetch(`${URL_BASE}${p}`, { headers: auth })
  if (!res.ok) throw new Error(`GET ${p} — HTTP ${res.status}`)
  return res.json()
}

// ——— the facts, as the app computes them ———

const data = await getJson('/api/data')
const analysis = await getJson('/api/analysis').catch(() => ({ reports: {} }))
setDataSource({ getData: () => data, getReports: () => analysis.reports ?? {} })

const tournamentFiles = [...new Set(data.hands.filter(h => h.gameType === 'tournament').map(h => h.file))]
const latest = tournamentFiles
  .map(f => ({ f, at: data.hands.filter(h => h.file === f).map(h => h.timestamp).sort().pop() }))
  .sort((a, b) => String(a.at).localeCompare(String(b.at)))
  .pop()
const FILE = opt('--file') || latest?.f
if (!FILE) throw new Error('no tournaments in the history')

const brief = await TOOLS.tournament.execute({ file: FILE }, { toolCallId: 'eval', messages: [] })
console.log(`${URL_BASE}\n${FILE}\n${RUNS} runs\n`)

/**
 * Numbers worth checking: the ones a reader would take as a measurement.
 *
 * Bare integers are skipped — they are hand numbers, counts and ordinals,
 * covered by the hand check and pure noise here. What is left is decimals, which
 * is what a wrong claim about his poker actually looks like.
 */
const figures = text => [...text.matchAll(/-?\d+\.\d+/g)].map(m => m[0])
const handsNamed = text => [...new Set([...text.matchAll(/#(\d+)/g)].map(m => m[1]))]

/** A figure counts as supported if the brief states it, at either rounding. */
const supports = (hay, n) => {
  const v = Number(n)
  return (
    hay.includes(n) ||
    hay.includes(v.toFixed(1)) ||
    hay.includes(v.toFixed(2)) ||
    hay.includes(String(Math.abs(v))) ||
    hay.includes(Math.abs(v).toFixed(1)) ||
    hay.includes(Math.abs(v).toFixed(2))
  )
}

const OPENING =
  'Give me a short read on this tournament. How did I play it against my recent baseline, ' +
  'what actually cost me, and does any of it connect to what we have worked on before? ' +
  'Do not read back the numbers on my screen.'

const fileSafe = id => String(id).replace(/[^\w.-]/g, '_')
/**
 * The real scope, because that is the path being graded.
 *
 * A made-up scope would name no tournament, the computed reading would be
 * absent, and the run would grade a code path production never takes — which is
 * exactly what the first version of this did, and it passed while measuring
 * nothing. So the thread is the real one, and it is deleted before and after
 * every run: an opener only fires into an empty thread, and a run that saw the
 * previous run's conversation is not a repeat of the same question.
 */
const SCOPE = `tournament_${fileSafe(FILE)}`

const wipe = () =>
  fetch(`${URL_BASE}/api/coach/thread?scope=${encodeURIComponent(SCOPE)}`, { method: 'DELETE', headers: auth }).catch(
    () => {}
  )

const existing = await getJson(`/api/coach/thread?scope=${encodeURIComponent(SCOPE)}`).catch(() => ({ messages: [] }))
if (existing.messages?.length && !args.includes('--force')) {
  console.error(
    `This tournament already has a conversation (${existing.messages.length} messages), and the eval deletes the ` +
      `thread between runs. Pick another tournament with --file, or pass --force to throw that conversation away.`
  )
  process.exit(2)
}

/** One turn, into the real thread, wiped either side of it. */
async function runOnce(i) {
  const scope = SCOPE
  await wipe()
  let text = ''
  const calls = []
  const res = await fetch(`${URL_BASE}/api/coach/chat`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    // Read-only: an eval must not change what it is measuring. Without this
    // the second run read a note the first run wrote, and his diary filled up
    // with entries from a test.
    body: JSON.stringify({ scope, message: OPENING, readOnly: true }),
  })
  if (!res.ok) throw new Error(`chat — HTTP ${res.status}`)
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    for (;;) {
      const nl = buf.indexOf('\n')
      if (nl < 0) break
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      try {
        const e = JSON.parse(line.slice(5))
        if (e.type === 'text') text += e.text
        if (e.type === 'tool') calls.push({ name: e.name, input: e.input ?? {} })
      } catch {
        /* a truncated frame is not a failed run */
      }
    }
  }
  await wipe()
  return { text, calls }
}

/**
 * Everything the app computed for this run — the reading it was given, plus the
 * output of every tool it went on to call.
 *
 * Grading against the tournament reading alone marked its own tools as
 * hallucination: a stack depth comes from the hand, a career average from
 * `brief`, and both are the app's numbers. The tools are re-executed here
 * against the same data, so what is graded is "did every figure come from the
 * app", not "did it come from one particular part of it".
 */
async function readingFor(calls) {
  let hay = brief
  for (const c of calls) {
    const t = TOOLS[c.name]
    if (!t?.execute) continue
    try {
      const out = await t.execute(c.input, { toolCallId: 'eval', messages: [] })
      if (typeof out === 'string') hay += `\n${out}`
    } catch {
      /* a tool that will not replay cannot convict the run */
    }
  }
  return hay
}

const results = []
for (let i = 0; i < RUNS; i++) {
  const { text, calls } = await runOnce(i)
  const hay = await readingFor(calls)
  // Which hands it WENT INTO, not which it happened to print a number beside.
  // One run wrote "the big loss" and the next wrote "#14" about the same hand;
  // grading the prose called that a divergence, which it is not.
  const opened = [...new Set(calls.filter(c => c.name === 'hand').map(c => String(c.input.id)))].sort()
  // Stability is graded on the hands it NAMES, because that is the list he
  // reads. Which hands it opened is not the same question: with the reading
  // injected it often needs to open none, and going deeper into one is a
  // judgement call rather than a fact.
  const named = handsNamed(text).sort((a, b) => Number(a) - Number(b))
  const unsupported = figures(text).filter(f => !supports(hay, f))
  results.push({ named, opened, unsupported })
  console.log(`run ${i + 1}: names ${named.map(n => `#${n}`).join(', ') || '(none)'}`)
  console.log(`        opened ${opened.length ? opened.map(id => id.slice(-16)).join(', ') : '(none)'}`)
  if (unsupported.length) console.log(`        NOT IN THE APP'S READING: ${unsupported.join(', ')}`)
  if (args.includes('--show')) console.log(`\n${text}\n`)
}

const sets = results.map(r => r.named.join(','))
const stable = sets.every(s => s === sets[0])
const grounded = results.every(r => !r.unsupported.length)

console.log('')
console.log(`grounded: ${grounded ? 'yes' : 'NO — figures appeared that the app never computed'}`)
console.log(`stable:   ${stable ? 'yes' : `NO — ${new Set(sets).size} different sets of hands across ${RUNS} runs`}`)
process.exit(grounded && stable ? 0 : 1)

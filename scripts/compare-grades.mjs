// Do the server's grades match the Mac's? Read-only, both sides.
//
// The server grades with the same routine as the Mac (server/gradeHand.mjs),
// seeded the same way, so for the same file under the same code every report
// should be identical — not close, identical, down to the last decimal of
// every simulated equity. This checks that hand by hand, before the Mac's
// grader is retired on the strength of it.
//
//   node scripts/compare-grades.mjs [--files a,b] [--model v1] [--base URL]
//
// Without --files, every file the server knows about. For each file: how many
// hands are identical, how many differ, and how many exist on one side only;
// for a difference, the first path where the two reports part ways.
//
// Before reading a difference as a grading difference, check the two keys
// printed beside it. A different sourceKey means the two sides graded different
// text (a tournament he was still playing when one of them read it); a
// different codeKey means different code. Either explains a difference without
// anything being wrong.
import fs from 'node:fs'
import path from 'node:path'

import { arg, BASE, ROOT, post } from './snapfoldApi.mjs'
import { cachePathFor, readAnalysisFile } from '../server/analyze.mjs'

const MODEL = arg('model', 'v1')
const ONLY = arg('files')
  ?.split(',')
  .map(s => s.trim())
  .filter(Boolean)
const ANALYSIS_DIR = path.join(ROOT, '.analysis')

/** The first place two JSON values differ, as a path, or null when equal. */
function firstDiff(a, b, at = '') {
  if (Object.is(a, b)) return null
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    return `${at || '(root)'}: ${JSON.stringify(a)?.slice(0, 80)} ≠ ${JSON.stringify(b)?.slice(0, 80)}`
  }
  if (Array.isArray(a) !== Array.isArray(b)) return `${at}: array vs object`
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const k of keys) {
    const d = firstDiff(a[k], b[k], Array.isArray(a) ? `${at}[${k}]` : `${at}.${k}`)
    if (d) return d
  }
  return null
}

const plan = await post('/api/grade', { model: MODEL, action: 'plan' })
if (plan.status !== 200) {
  console.error(`plan failed: ${plan.body?.error ?? plan.status}`)
  process.exit(1)
}
const known = [...plan.body.files.map(f => f.file), ...plan.body.outside, ...plan.body.orphans]
const files = ONLY
  ? known.filter(k => ONLY.includes(k) || ONLY.includes(k.slice(k.indexOf('/') + 1)))
  : known

console.log(`Comparing ${files.length} file(s) · ${BASE} model ${MODEL} vs ${path.relative(ROOT, ANALYSIS_DIR)}/\n`)

const total = { identical: 0, different: 0, serverOnly: 0, macOnly: 0, filesMissingServer: 0, filesMissingMac: 0 }

for (const file of files) {
  const name = file.slice(file.indexOf('/') + 1)
  const mac = readAnalysisFile(cachePathFor(ANALYSIS_DIR, name))
  const res = await post('/api/grade', { model: MODEL, action: 'export', file })
  const server = res.status === 200 ? res.body : null
  if (res.status !== 200 && res.status !== 404) {
    console.log(`  ${file}: export failed — ${res.body?.error ?? res.status}`)
    continue
  }
  if (!server || !mac) {
    if (!server) total.filesMissingServer++
    if (!mac) total.filesMissingMac++
    console.log(`  ${file}: ${!server ? 'not graded on the server' : ''}${!server && !mac ? ', ' : ''}${!mac ? 'no .analysis file on the Mac' : ''}`)
    continue
  }

  const s = server.hands ?? {}
  const m = mac.hands ?? {}
  const n = { identical: 0, different: 0, serverOnly: 0, macOnly: 0 }
  const diffs = []
  for (const id of new Set([...Object.keys(s), ...Object.keys(m)])) {
    if (!(id in m)) n.serverOnly++
    else if (!(id in s)) n.macOnly++
    else {
      const d = firstDiff(s[id], m[id])
      if (d) {
        n.different++
        diffs.push(`${id} ${d}`)
      } else n.identical++
    }
  }
  for (const k of Object.keys(n)) total[k] += n[k]

  const keys =
    server.sourceKey !== mac.sourceKey || server.codeKey !== mac.codeKey
      ? `  [source ${server.sourceKey === mac.sourceKey ? 'same' : 'DIFFERENT'}, code ${server.codeKey === mac.codeKey ? 'same' : `server ${server.codeKey} / mac ${mac.codeKey}`}]`
      : ''
  const odd = n.different || n.serverOnly || n.macOnly
  console.log(
    `  ${odd ? '✗' : '✓'} ${file}: ${n.identical} identical` +
      (n.different ? `, ${n.different} different` : '') +
      (n.serverOnly ? `, ${n.serverOnly} server only` : '') +
      (n.macOnly ? `, ${n.macOnly} Mac only` : '') +
      keys
  )
  for (const d of diffs.slice(0, 3)) console.log(`      ${d}`)
  if (diffs.length > 3) console.log(`      … ${diffs.length - 3} more`)
}

console.log(
  `\n${total.identical} identical · ${total.different} different · ${total.serverOnly} server only · ${total.macOnly} Mac only` +
    (total.filesMissingServer ? ` · ${total.filesMissingServer} file(s) not graded on the server` : '') +
    (total.filesMissingMac ? ` · ${total.filesMissingMac} file(s) with no .analysis on the Mac` : '')
)
process.exit(total.different || total.serverOnly || total.macOnly ? 1 : 0)

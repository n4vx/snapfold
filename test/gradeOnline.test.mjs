// The server grades exactly as the Mac does.
//
// Grading moved to the server (online/functions/grade.ts) so his laptop stops
// running it — and the only reason that is safe is that nothing about a verdict
// changes with the machine. Three ways it could quietly stop being true, each
// pinned here:
//
//   - the server's engine is a second spelling of the Mac's export list, and a
//     name missing from it fails one hand at a time, which reads as a few
//     ungraded hands rather than a broken grader;
//   - the grading fingerprint is computed at build time for the server, and a
//     key that did not make it into the bundle stamps every row with something
//     no Mac would write;
//   - the server grades in-process, one hand after another, where the Mac uses
//     worker threads — any state that leaks between hands, or any difference in
//     what each path hands the routine, shows up as a different report.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import esbuild from 'esbuild'

import { analyseHistoryFile, keyFor } from '../server/analyze.mjs'
import { parseHandFile } from '../server/parser.mjs'
import { functionDefines } from '../scripts/build-functions.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** Every name in `export { a, b } from '...'` statements — as onlineEngine.test.mjs reads them. */
function exportedNames(source) {
  const names = new Set()
  for (const m of source.matchAll(/export\s*\{([^}]*)\}\s*from/g)) {
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/).pop()?.trim()
      if (name) names.add(name)
    }
  }
  return names
}

const stubReact = {
  name: 'stub-react',
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub-react' }))
    build.onLoad({ filter: /.*/, namespace: 'stub-react' }, () => ({
      contents: 'export const useEffect = () => {}; export const useState = () => []',
      loader: 'js',
    }))
  },
}

/**
 * online/lib/grader.ts bundled the way scripts/build-functions.mjs bundles a
 * function — same defines, same stub — into a private directory, so this runs
 * the server's grader and not a stand-in for it.
 */
async function bundledGrader({ define = functionDefines() } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-grader-'))
  const outfile = path.join(dir, 'grader.mjs')
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'online', 'lib', 'grader.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    define,
    plugins: [stubReact],
    logLevel: 'silent',
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test("the server's grading engine exports exactly what the Mac's does", () => {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'analyze.mjs'), 'utf8')
  const entry = /const ENGINE_ENTRY = `([\s\S]*?)`/.exec(src)
  assert.ok(entry, 'ENGINE_ENTRY not found in server/analyze.mjs')
  const mac = exportedNames(entry[1])
  const server = exportedNames(fs.readFileSync(path.join(ROOT, 'online', 'lib', 'gradingEngine.ts'), 'utf8'))
  assert.ok(mac.size > 10, 'parsed suspiciously few exports — the regex has drifted from the file')
  assert.deepEqual([...mac].filter(n => !server.has(n)), [], 'online/lib/gradingEngine.ts is missing exports')
  assert.deepEqual([...server].filter(n => !mac.has(n)), [], 'online/lib/gradingEngine.ts exports extras')
})

test('the build stamps the server with the grading key the Mac computes', async () => {
  const built = await bundledGrader()
  assert.equal(built.GRADING_KEY, keyFor('v1'))
  // And without the build's definitions there is no key at all, rather than a
  // plausible-looking wrong one — which is what lets the route refuse to write.
  const unbuilt = await bundledGrader({ define: {} })
  assert.equal(unbuilt.GRADING_KEY, null)
})

// Four hands from one tournament, covering every branch of the per-hand
// routine: a solved push/fold spot, a heads-up preflop call graded on the exact
// equity table, a flop bet graded on fold equity, and a multiway flop facing a
// raise on betting and raising ranges. The last is his OUTERSPACE #12 from
// raiseOverShove.test.mjs; the others reuse its table so the opponent reads
// have more than one hand to work from.
const SEATS = `Seat 1: Comet2020 (20000, 1€ bounty)
Seat 2: Pancake10 (42427, 1.20€ bounty)
Seat 3: Nightowl042 (43605, 2€ bounty)
Seat 4: Marble7- (39530, 1€ bounty)
Seat 5: rioplays (21050, 1€ bounty)
Seat 6: SAM EXAMPLE (4762, 1€ bounty)`
const ANTES = `Marble7- posts ante 70
rioplays posts ante 70
Comet2020 posts ante 70
Pancake10 posts ante 70
Nightowl042 posts ante 70
SAM EXAMPLE posts ante 70`
const header = (n, time, button) =>
  `Winamax Poker - Tournament "OUTERSPACE" buyIn: 1.80€ + 0.20€ level: 7 - HandId: #5010584414963219279-${n}-${time} - Holdem no limit (70/300/600) - 2026/09/23 20:41:52 UTC
Table: 'OUTERSPACE(1180742581)#0151' 6-max (real money) Seat #${button} is the button`

const FIXTURE = [
  `${header(28, 1790195900, 4)}
Seat 1: Comet2020 (20000, 1€ bounty)
Seat 2: Pancake10 (42427, 1.20€ bounty)
Seat 3: Nightowl042 (43605, 2€ bounty)
Seat 4: Marble7- (39530, 1€ bounty)
Seat 5: rioplays (4200, 1€ bounty)
Seat 6: SAM EXAMPLE (4762, 1€ bounty)
*** ANTE/BLINDS ***
${ANTES}
rioplays posts small blind 300
SAM EXAMPLE posts big blind 600
Dealt to rioplays [Ah 7d]
*** PRE-FLOP *** 
Comet2020 folds
Pancake10 folds
Nightowl042 folds
Marble7- folds
rioplays raises 3530 to 4130 and is all-in
SAM EXAMPLE folds
rioplays collected 1620 from pot
*** SUMMARY ***
Total pot 1620 | No rake
`,
  `${header(29, 1790195980, 4)}
${SEATS}
*** ANTE/BLINDS ***
${ANTES}
rioplays posts small blind 300
SAM EXAMPLE posts big blind 600
Dealt to rioplays [9s 9h]
*** PRE-FLOP ***
Comet2020 folds
Pancake10 raises 600 to 1200
Nightowl042 folds
Marble7- folds
rioplays calls 900
SAM EXAMPLE folds
*** FLOP *** [Kd 7c 2h]
rioplays checks
Pancake10 checks
*** TURN *** [Kd 7c 2h][3s]
rioplays bets 1500
Pancake10 folds
rioplays collected 3420 from pot
*** SUMMARY ***
Total pot 3420 | No rake
Board: [Kd 7c 2h 3s]
`,
  `${header(30, 1790196050, 5)}
${SEATS}
*** ANTE/BLINDS ***
${ANTES}
SAM EXAMPLE posts small blind 300
Comet2020 posts big blind 600
Dealt to rioplays [Ac Qd]
*** PRE-FLOP ***
Pancake10 folds
Nightowl042 folds
Marble7- folds
rioplays raises 600 to 1200
SAM EXAMPLE folds
Comet2020 calls 600
*** FLOP *** [Qs 8h 4c]
Comet2020 checks
rioplays bets 1100
Comet2020 folds
rioplays collected 3220 from pot
*** SUMMARY ***
Total pot 3220 | No rake
Board: [Qs 8h 4c]
`,
  `${header(31, 1790196112, 3)}
${SEATS}
*** ANTE/BLINDS ***
${ANTES}
Marble7- posts small blind 300
rioplays posts big blind 600
Dealt to rioplays [Kc 8h]
*** PRE-FLOP ***
SAM EXAMPLE calls 600
Comet2020 folds
Pancake10 folds
Nightowl042 raises 900 to 1500
Marble7- calls 1200
rioplays calls 900
SAM EXAMPLE calls 900
*** FLOP *** [8c 5c Js]
Marble7- checks
rioplays checks
SAM EXAMPLE bets 3192 and is all-in
Nightowl042 raises 4806 to 7998
Marble7- folds
rioplays folds
*** TURN *** [8c 5c Js][Qh]
*** RIVER *** [8c 5c Js Qh][2s]
*** SHOW DOWN ***
SAM EXAMPLE shows [7h 8s] (One pair : 8)
Nightowl042 shows [Jd Qs] (Two pairs : Queens and Jacks)
Nightowl042 collected 17610 from pot
*** SUMMARY ***
Total pot 17610 | No rake
Board: [8c 5c Js Qh 2s]
`,
].join('\n\n')

const NAME = '20260923_OUTERSPACE(1180742581)_real_holdem_no-limit.txt'

test('the server grades a file into exactly the reports the Mac writes', async () => {
  const { hands } = parseHandFile(FIXTURE, NAME)
  assert.equal(hands.length, 4, 'the fixture parses into its four hands')

  // The Mac: worker threads, the engine esbuilt on demand. JSON round trip
  // because that is what both sides store, and what the site reads.
  const mac = JSON.parse(JSON.stringify(await analyseHistoryFile(hands, { concurrency: 2 })))
  // The server: online/lib/grader.ts as the build bundles it, in-process.
  const server = await bundledGrader()
  const graded = await server.gradeHistoryText(FIXTURE, NAME)
  assert.deepEqual(graded.errors, [])
  const online = JSON.parse(JSON.stringify(graded.reports))

  assert.equal(Object.keys(mac).length, 4)
  assert.deepStrictEqual(online, mac)
  // Same order too: stored bytes, not just stored meaning.
  assert.deepEqual(Object.keys(online), hands.map(h => h.id))
  assert.equal(JSON.stringify(online), JSON.stringify(mac))

  // The fixture is only worth something if it reached the branches it claims to.
  const decisions = Object.values(online).flatMap(r => r.decisions)
  assert.ok(decisions.some(d => d.solution?.source === 'nash'), 'a solved spot')
  assert.ok(decisions.some(d => d.foldEquity), 'a fold-equity spot')
  assert.ok(decisions.some(d => d.boardLen === 0 && d.equityVsRange != null), 'a preflop range equity')
  assert.ok(decisions.some(d => d.boardLen >= 3 && d.villainRange), 'a flop graded on a betting range')
})

// A long tournament is graded in parts — OUTERSPACE, 139 hands, did not finish
// inside one function's 800 seconds. The parts read their opponents off the
// WHOLE file, not off their own few hands, so merged in order they must be the
// file graded whole, byte for byte. A part that built its reads from its own
// slice would still produce plausible reports — just different ones.
test('a file graded in parts merges to exactly the file graded whole', async () => {
  const server = await bundledGrader()
  const whole = await server.gradeHistoryText(FIXTURE, NAME)
  for (const parts of [2, 3, 4]) {
    const merged = {}
    const covered = []
    for (let part = 0; part < parts; part++) {
      const g = await server.gradeHistoryText(FIXTURE, NAME, 'v1', { part, parts })
      assert.deepEqual(g.errors, [])
      assert.equal(g.parsed, 4, 'a part still knows how many hands the whole file has')
      covered.push(...Array.from({ length: g.to - g.from }, (_, i) => g.from + i))
      Object.assign(merged, g.reports)
    }
    assert.deepEqual(covered, [0, 1, 2, 3], `${parts} parts cover every hand exactly once, in order`)
    assert.equal(JSON.stringify(merged), JSON.stringify(whole.reports), `${parts} parts merge to the whole`)
  }
  // And the timing the route reports, so a slow file can be looked into.
  assert.equal(whole.slowest.length, 4)
  assert.ok(whole.slowest.every((h, i, a) => i === 0 || a[i - 1].ms >= h.ms), 'slowest first')
})

/**
 * online/lib/store.ts's resolve(), bundled — which stored rows speak for a file.
 *
 * Bundled inside the repo, not the system temp folder: store.ts imports the
 * database driver, left external, and it only resolves from beside node_modules.
 */
async function bundledResolve() {
  const cache = path.join(ROOT, 'node_modules', '.cache', 'felt-test')
  fs.mkdirSync(cache, { recursive: true })
  const dir = fs.mkdtempSync(path.join(cache, 'store-'))
  const outfile = path.join(dir, 'store.mjs')
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'online', 'lib', 'store.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'external',
    logLevel: 'silent',
  })
  try {
    return (await import(pathToFileURL(outfile).href)).resolve
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('a half-finished split never takes a graded file off the site', async () => {
  const resolve = await bundledResolve()
  const row = (part, parts, gradedAt = '2026-10-07T12:00:00.000Z') => ({
    row: { file: 'f', part, parts, sourceKey: 's', codeKey: 'c', version: 8, failed: 0, gradedAt },
  })
  const whole = row(0, 1, '2026-10-06T12:00:00.000Z')

  // Three parts of four done: the whole-file row still speaks, and the plan
  // can see which parts are done so a rerun sends only the fourth.
  const half = resolve('f', whole, [row(0, 4), row(1, 4), row(3, 4)])
  assert.deepEqual(half.chosen, [whole])
  assert.equal(half.complete, true)
  assert.deepEqual(half.split.map(p => p.row.part), [0, 1, 3])

  // All four done: they replace it, in part order whatever order they landed in.
  const all = resolve('f', whole, [row(2, 4), row(0, 4), row(3, 4), row(1, 4)])
  assert.deepEqual(all.chosen.map(p => p.row.part), [0, 1, 2, 3])
  assert.equal(all.complete, true)

  // Never graded whole and not finished: what exists, marked incomplete, so
  // the plan reads the file as not done and publish refuses it.
  const partial = resolve('f', undefined, [row(0, 4)])
  assert.equal(partial.complete, false)

  // Rows from an older split that a crash left behind do not complete a newer one.
  const mixed = resolve('f', undefined, [row(0, 3, '2026-10-01T00:00:00.000Z'), row(1, 2), row(0, 2)])
  assert.deepEqual(mixed.chosen.map(p => [p.row.part, p.row.parts]), [[0, 2], [1, 2]])
})

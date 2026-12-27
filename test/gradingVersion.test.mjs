// A rule change is a new grading version, not a regrade of his history.
//
// Before this, any edit to a grading file moved the code fingerprint, every
// stored grade read as stale, and the next sync regraded all ~14,000 hands —
// a month of server time — for a one-line fix to one preflop spot. Now stored
// grades count for as long as the hands behind them are unchanged, and say
// which rules made them.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function load() {
  const dir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache', 'grading-'))
  const outfile = path.join(dir, 'm.mjs')
  await esbuild.build({
    stdin: {
      contents: `
        export * from './src/lib/gradingVersion'
        export { gradedFor, toCached, ANALYSIS_VERSION } from './src/lib/analysisCache'
      `,
      resolveDir: ROOT,
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
    // analysisCache reaches report.ts → units.ts, which exports a React hook
    // nothing here calls.
    external: ['react', 'react-dom'],
  })
  try {
    return await import(pathToFileURL(outfile).href)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

fs.mkdirSync(path.join(ROOT, 'node_modules', '.cache'), { recursive: true })
const m = await load()

test('stored grades count while the hands are unchanged, whatever code made them', () => {
  const row = { version: m.ANALYSIS_VERSION, sourceKey: 's1', codeKey: 'old-code' }
  assert.equal(m.gradedFor(row, 's1'), true, 'a rule change alone regrades nothing')
  assert.equal(m.gradedFor(row, 's2'), false, 'new hands in the file: regraded, with today\'s rules')
  assert.equal(m.gradedFor({ ...row, version: m.ANALYSIS_VERSION - 1 }, 's1'), false, 'a format break still forces it')
})

test('every report written says which rules made it; older ones read as the first version', () => {
  const r = m.toCached({ decisions: [], streetEquity: [], potType: 'unopened', heroPosition: null, startBB: 100, mistakes: 0, debatable: 0 })
  assert.equal(r.grading, m.GRADING_VERSION)
  assert.equal(m.gradingOf({}), m.FIRST_GRADING)
  assert.equal(m.gradingOf(r), m.GRADING_VERSION)
})

test('versions compare as numbers, and a tournament is as old as its oldest hand', () => {
  assert.ok(m.compareGrading('1.10', '1.9') > 0)
  assert.ok(m.compareGrading('1.0', '1.0') === 0)
  assert.equal(m.oldestGrading([{ grading: '1.2' }, {}, null, { grading: '1.1' }]), '1.0')
  assert.equal(m.oldestGrading([{ grading: '1.2' }, { grading: '1.1' }]), '1.1')
  assert.equal(m.oldestGrading([]), null)
  assert.equal(m.isOlderGrading(m.GRADING_VERSION), false)
})

test('the current version has a note, so an older tag can say what changed', () => {
  assert.ok(m.GRADING_CHANGES.some(c => c.version === m.GRADING_VERSION))
})

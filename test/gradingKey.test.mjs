// Which code edits make his saved grades stale.
//
// The old rule hashed every file in src/lib, so a trends-page layout change or
// a fix to how the browser polls made all ~8,400 saved reports read as stale,
// and his next sync re-graded every hand at full CPU for most of an hour to
// produce identical verdicts. Pinned both ways: the page-side files are out,
// and the files grading runs are in — leaving one of those out would be worse,
// because then a real grading change would serve yesterday's verdicts.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { gradingFiles } from '../server/analyze.mjs'

const rel = () => gradingFiles().files.map(f => path.relative(process.cwd(), f))

test('the grading fingerprint covers the code that produces a verdict', () => {
  const files = rel()
  for (const f of ['report.ts', 'solution.ts', 'nashSpot.ts', 'pushfold.ts', 'gto.ts', 'replay.ts', 'equityNode.ts', 'analysisCache.ts']) {
    assert.ok(files.includes(`src/lib/${f}`), `${f} must count`)
  }
  assert.deepEqual(gradingFiles().unresolved, [])
})

test('page-side code does not make saved grades stale', () => {
  const files = rel()
  for (const f of ['trends.ts', 'api.ts', 'luck.ts', 'sessionStats.ts', 'coachChat.ts']) {
    assert.ok(!files.includes(`src/lib/${f}`), `${f} must not count`)
  }
})

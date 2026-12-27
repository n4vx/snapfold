// Close calls he has marked reviewed on the report's review page.
//
// Saved on his account beside the grade corrections, one file per mark
// (reviewed/<hand>@<step>.json in the coach memory), keyed by hand id and step,
// so a mark survives a regrade and two marks saved at once from two server
// instances cannot overwrite each other. Same function serves both routes.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-reviewed-'))
process.env.COACH_DIR = TMP
const mem = await import('../server/coach/memory.mjs')

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }))

const today = () => new Date().toISOString().slice(0, 10)

test('nothing reviewed reads as an empty list', () => {
  assert.deepEqual(mem.readReviewed(), [])
})

test('a mark is kept by hand and step, once, dated by the server', () => {
  mem.editReviewed({ hand: 'wx:1', step: 14, reviewed: true, date: '1999-01-01' })
  const again = mem.editReviewed({ hand: 'wx:1', step: 14, reviewed: true })
  assert.equal(again.items.length, 1, 'marking twice does not duplicate')
  assert.deepEqual(again.items[0], { hand: 'wx:1', step: 14, at: today() }, 'a date in the request is ignored')
  mem.editReviewed({ hand: 'wx:1', step: 20, reviewed: true })
  assert.equal(mem.readReviewed().length, 2, 'another step of the same hand is its own decision')
})

test('each mark is its own file, so one save cannot drop another', () => {
  // The hosted save writes only the files a request changed. Two instances
  // marking two decisions each write one different file.
  const files = fs.readdirSync(path.join(TMP, 'reviewed')).sort()
  assert.deepEqual(files, ['wx_1@14.json', 'wx_1@20.json'])
  // A mark written by "another instance" straight into storage is read back
  // alongside, not replaced by this instance's next write.
  fs.writeFileSync(path.join(TMP, 'reviewed', 'wx_2@3.json'), JSON.stringify({ hand: 'wx:2', step: 3, at: '2026-12-20' }))
  const out = mem.editReviewed({ hand: 'wx:1', step: 30, reviewed: true })
  assert.deepEqual(out.items.map(i => `${i.hand}#${i.step}`).sort(), ['wx:1#14', 'wx:1#20', 'wx:1#30', 'wx:2#3'])
})

test('reviewed: false takes the mark off and leaves the others', () => {
  const out = mem.editReviewed({ hand: 'wx:1', step: 14, reviewed: false })
  assert.ok(!out.items.some(i => i.hand === 'wx:1' && i.step === 14))
  assert.equal(out.items.length, 3)
  // undoing something never marked is not an error
  assert.equal(mem.editReviewed({ hand: 'wx:9', step: 1, reviewed: false }).error, undefined)
})

test('a bad request is refused with a reason and changes nothing', () => {
  const before = mem.readReviewed()
  assert.match(mem.editReviewed({ step: 3, reviewed: true }).error, /hand/)
  assert.match(mem.editReviewed({ hand: '../../etc/passwd', step: 3, reviewed: true }).error, /hand/, 'only real hand ids')
  assert.match(mem.editReviewed({ hand: 'file.txt#3', step: 3, reviewed: true }).error, /hand/, 'not the old <file>#<index> form')
  assert.match(mem.editReviewed({ hand: 'wx:1', step: 1.5, reviewed: true }).error, /step/)
  assert.match(mem.editReviewed({ hand: 'wx:1', step: -1, reviewed: true }).error, /step/)
  assert.match(mem.editReviewed({ hand: 'wx:1', step: 3, reviewed: 'yes' }).error, /reviewed/)
  assert.deepEqual(mem.readReviewed(), before)
})

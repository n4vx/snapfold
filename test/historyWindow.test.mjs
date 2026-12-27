// HISTORY_SINCE decides which tournaments get analysed at all, so getting it
// wrong either silently drops the user's hands or quietly re-analyses everything
// he asked to skip. Both are invisible until he notices hands missing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { withinHistoryWindow } from '../server/parser.mjs'

const CYGNUS = '20260731_CYGNUS(1149454713)_real_holdem_no-limit.txt'
const OLD = '20260510_Expresso(1119424263)_real_holdem_no-limit.txt'
const LATER = '20260802_SPACE KO(1155029576)_real_holdem_no-limit.txt'

/** Run `fn` with HISTORY_SINCE set to `value`, then put the environment back. */
function withSince(value, fn) {
  const before = process.env.HISTORY_SINCE
  if (value === undefined) delete process.env.HISTORY_SINCE
  else process.env.HISTORY_SINCE = value
  try {
    fn()
  } finally {
    if (before === undefined) delete process.env.HISTORY_SINCE
    else process.env.HISTORY_SINCE = before
  }
}

test('unset analyses everything', () => {
  withSince(undefined, () => {
    for (const f of [OLD, CYGNUS, LATER, 'whatever.txt']) {
      assert.equal(withinHistoryWindow(f), true, `${f} must be kept when no window is set`)
    }
  })
})

test('an empty value is treated as unset, not as a window of nothing', () => {
  withSince('   ', () => assert.equal(withinHistoryWindow(OLD), true))
})

test('the boundary date is inside the window', () => {
  withSince('20260731', () => {
    assert.equal(withinHistoryWindow(OLD), false, 'May is before the window')
    assert.equal(withinHistoryWindow(CYGNUS), true, 'the boundary day itself is in scope')
    assert.equal(withinHistoryWindow(LATER), true)
  })
})

test('a filename with no date is kept rather than silently dropped', () => {
  // losing hands to an odd filename is far worse than analysing one extra file
  withSince('20260731', () => {
    for (const f of ['notadate.txt', 'summary.txt', '2026_partial.txt']) {
      assert.equal(withinHistoryWindow(f), true, `${f} must not be dropped`)
    }
  })
})

// The window is read on every call, deliberately: the server loads .env in its
// own body, which runs after this module is evaluated, so hoisting the lookup
// into a module-level const would capture an unset variable and silently widen
// the window back to every tournament. That refactor looks like tidying up,
// which is exactly why it needs a test standing in front of it.
test('the window is read per call, not captured at module load', () => {
  withSince('20260731', () => assert.equal(withinHistoryWindow(OLD), false))
  withSince(undefined, () => assert.equal(withinHistoryWindow(OLD), true))
  withSince('20260731', () => assert.equal(withinHistoryWindow(OLD), false))
})

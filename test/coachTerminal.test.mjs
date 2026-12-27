// The small pure pieces the coach terminal navigates by.
//
// These look cosmetic and are not. The hand label goes on a button he clicks to
// jump the replayer, so a label that reads `Colorado_real_holdem_no-limit #3`
// is a button nobody presses; and the popout flag decides whether a window
// mounts the whole app or just the chat, so getting it wrong loads the entire
// history into a 560px pane.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const app = await engine()

test('a hand label is what a human would say out loud', async () => {
  const cases = [
    ['20260808_OUTERSPACE(1167458317)_real_holdem_no-limit.txt#5', 'OUTERSPACE #6'],
    // Winamax writes this one's tournament number without brackets; it is still
    // an internal number and still not what he calls the tournament.
    ['20260731_CYGNUS_1149454713__real_holdem_no-limit.txt#14', 'CYGNUS #15'],
    ['20260808_BUSTER - SPACE KO(1136000628)_real_holdem_no-limit.txt#0', 'BUSTER - SPACE KO #1'],
    ['20260808_Colorado_real_holdem_no-limit.txt#2', 'Colorado #3'],
  ]
  for (const [id, want] of cases) assert.equal(app.shortHand(id), want, id)
})

test('the file-safe form of an id gets the same label as the real one', async () => {
  // The hand panel works in the file-safe id, so a label that only understood
  // the real form printed "BUSTER - SPACE KO 1136000628" — the tournament's
  // internal number, and no hand number at all, on the button he clicks.
  const real = '20260808_BUSTER - SPACE KO(1136000628)_real_holdem_no-limit.txt#1'
  const safe = '20260808_BUSTER_-_SPACE_KO_1136000628__real_holdem_no-limit.txt_1'
  assert.equal(app.shortHand(safe), app.shortHand(real))
  assert.equal(app.shortHand(safe), 'BUSTER - SPACE KO #2')
})

test('the hand number is index + 1, the number the app prints', async () => {
  // Quoting the id's trailing digits is one lower than the Replayer and Review
  // screens show, and it has already caused confusion in real conversation.
  assert.equal(app.shortHand('20260808_X_real_holdem_no-limit.txt#0'), 'X #1')
  assert.equal(app.shortHand('20260808_X_real_holdem_no-limit.txt#101'), 'X #102')
})

test('a missing or shapeless hand id degrades instead of throwing', async () => {
  assert.equal(app.shortHand(undefined), 'a hand')
  assert.equal(app.shortHand(''), 'a hand')
  assert.equal(app.shortHand('#7'), 'hand #8')
})

test('a current hand id names no hand at all rather than the wrong one', async () => {
  // `wx:<room hand number>` carries no file name and no hand number — the middle
  // segment only looks like one, and it is the room's counter, which usually
  // agrees with the app's number and is not it. Every regex here missed it, and
  // what reached the screen was the raw id on the button. Saying nothing is the
  // honest answer; anything with a real label to show uses a HandCard instead.
  assert.equal(app.shortHand('wx:4969711164441688497-27-1786911870'), 'a hand')
  assert.equal(app.shortHand('wx:4910140755878585425-30-1785535405'), 'a hand')
  // And in the file-safe spelling a thread stores its ref in, which is the one
  // the conversation list reads — it printed the raw digits under every hand
  // conversation in the sidebar, long after the button beside it was fixed.
  assert.equal(app.shortHand('wx_4923944716114070846-39-1786486964'), 'a hand')
})

test('a hand conversation with nothing to name says how much was said instead', async () => {
  // Sooner than "a hand" repeated down the whole list: the title above it is
  // already the question he asked, so the second line has to earn its place.
  const hand = { kind: 'hand', ref: 'wx_4923944716114070846-39-1786486964', messages: 4 }
  assert.equal(app.threadSubtitle(hand), '4 messages')
  assert.equal(app.threadSubtitle({ ...hand, messages: 1 }), '1 message')
  // A named one still names itself.
  const old = { kind: 'hand', ref: '20260808_BUSTER_-_SPACE_KO_1136000628__real_holdem_no-limit.txt_1', messages: 2 }
  assert.equal(app.threadSubtitle(old), 'BUSTER - SPACE KO #2 · 2 messages')
})

test('a tournament thread names its tournament', async () => {
  // The header's label, which is built off the scope. Tournament threads arrived
  // after it did and fell through to "everything you have played" — a
  // conversation about one tournament, labelled as one about his whole career.
  assert.equal(app.shortHand('20260816_OUTERSPACE_1175695075__real_holdem_no-limit.txt'), 'OUTERSPACE')
  assert.equal(app.shortHand('20260808_BUSTER_-_SPACE_KO_1136000628__real_holdem_no-limit.txt'), 'BUSTER - SPACE KO')
})

test('a second buy-in is labelled as one, not as a hand', async () => {
  // The scope for a second entry ends `.txt_2`, which shortHand reads as a hand
  // index — so the header over his second MILKY WAY run said "MILKY WAY #3".
  const flat = '20260905_MILKY_WAY_-_ROAD_TO_WINAMAX_SERIES_50___1159291586__real_holdem_no-limit.txt'
  assert.equal(app.entryHeading(flat), 'MILKY WAY - ROAD TO WINAMAX SERIES 50')
  assert.equal(app.entryHeading(`${flat}_2`), 'MILKY WAY - ROAD TO WINAMAX SERIES 50 (2nd entry)')
  assert.equal(app.entryHeading(`${flat}#3`), 'MILKY WAY - ROAD TO WINAMAX SERIES 50 (3rd entry)')
  assert.equal(app.entryHeading('20260816_OUTERSPACE_1175695075__real_holdem_no-limit.txt'), 'OUTERSPACE')
})

test('the popout flag needs both the coach route and the flag', async () => {
  assert.equal(app.isPopout('#/coach?popout=1'), true)
  assert.equal(app.isPopout('#/coach?scope=all&popout=1'), true)
  assert.equal(app.isPopout('#/coach'), false, 'the in-app tab is not a popout')
  assert.equal(app.isPopout('#/replayer/x/0?popout=1'), false, 'only the coach route pops out')
  assert.equal(app.isPopout('#/coach?popout=12'), false, 'a prefix match is not the flag')
  assert.equal(app.isPopout(''), false)
})

test('only the hands it actually opened become links, in order, once each', async () => {
  const actions = [
    { name: 'brief', input: {} },
    { name: 'hand', input: { id: 'a.txt#1' } },
    { name: 'find_hands', input: { verdict: 'mistake' } },
    { name: 'hand', input: { id: 'b.txt#2' } },
    { name: 'hand', input: { id: 'a.txt#1' } },
    { name: 'note', input: { title: 'x', body: 'y' } },
  ]
  assert.deepEqual(
    app.handsTouched(actions).map(h => h.id),
    ['a.txt#1', 'b.txt#2']
  )
  assert.deepEqual(app.handsTouched([]), [])
  // A tool call the model made without an id must not become a dead link.
  assert.deepEqual(app.handsTouched([{ name: 'hand', input: {} }]), [])
})

test('one hand asked for two ways is one link', async () => {
  // The coach passes the tool whatever fragment it was holding — a full id here,
  // a substring there — and both resolve to the same hand. The server says which
  // hand it actually opened, and that is what decides sameness; going by the
  // fragment gives him two chips that turn out to be one hand, which he only
  // finds out by clicking both.
  const card = { id: 'wx:49444-27-178', n: 28, tournament: 'CYGNUS', cards: 'J7s', netBB: -9.13, netChips: -1826 }
  const links = app.handsTouched([
    { name: 'hand', input: { id: 'wx:49444-27-178' }, card },
    { name: 'hand', input: { id: '49444-27' }, card },
  ])
  assert.equal(links.length, 1)
  assert.equal(links[0].card.cards, 'J7s')
})

test('a hand reads as number, cards and result — never as its id', async () => {
  const card = { id: 'wx:49444-27-178', n: 13, tournament: 'CYGNUS', cards: 'J7s', netBB: -9.13, netChips: -1826 }
  assert.equal(app.handCardText(card), '#13 · J7s · −9.13bb')
  // The tournament only when the answer ranged across more than one of them.
  assert.equal(app.handCardText(card, true), 'CYGNUS #13 · J7s · −9.13bb')
  assert.match(app.handCardTitle(card), /^CYGNUS #13 · J7s · −9\.13bb \(−1,826 chips\)$/)

  // A fold before hero ever put money in is 0, and that is worth saying: it is
  // the difference between a hand that cost nothing and a hand not counted.
  assert.equal(app.bbText(0), '0bb')
  assert.equal(app.bbText(2.5), '+2.50bb')
  assert.equal(app.bbText(-9.128), '−9.13bb')
  // Rounded exactly the way sgn() in server/coach/tools.mjs rounds it, so the
  // chip and the sentence above it cannot print one hand as two figures. A .5
  // is where the two ways of rounding part company: toFixed goes away from
  // zero, Math.round(x * 100) goes up, and -9.125 lands on -9.13 or -9.12.
  assert.equal(app.bbText(-9.125), '−9.13bb')
  // Not dealt in is not a result of zero.
  assert.equal(app.bbText(null), null)
})

test('a hand hero saw no cards in still gets a working label', async () => {
  const card = { id: 'wx:1', n: 4, tournament: 'CYGNUS', cards: null, netBB: null, netChips: null }
  assert.equal(app.handCardText(card), '#4')
  assert.equal(app.handCardTitle(card), 'CYGNUS #4')
})

test('the activity line reads as English, not as tool names', async () => {
  assert.equal(app.describeAction({ name: 'brief', input: {} }), 'reading your numbers')
  assert.equal(
    app.describeAction({ name: 'hand', input: { id: '20260808_OUTERSPACE(1)_real_holdem_no-limit.txt#4' } }),
    'looking at OUTERSPACE #5'
  )
  assert.equal(app.describeAction({ name: 'session', input: { id: '2026-08-07|tournament' } }), 'reading the session 2026-08-07')
  assert.equal(app.describeAction({ name: 'note', input: {} }), 'writing a diary entry')
  // An unknown tool falls back to its name rather than rendering as undefined.
  assert.equal(app.describeAction({ name: 'something_new', input: {} }), 'something_new')
})

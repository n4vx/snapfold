// Position is not decoration: it picks the preflop chart, so a mislabelled seat
// grades the hand against the wrong range. A big blind read as UTG is the widest
// range in the game judged as the tightest.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { positionsForHand, tableSizeOf, chartPosition, openRangeFor } = await engine()

/** Only the fields positionsForHand reads. */
function hand({ seats, buttonSeat, blinds, actors = [] }) {
  const actions = []
  for (const name of seats.map(s => s.name)) {
    if (blinds.antes === false || (blinds.skip ?? []).includes(name)) continue
    actions.push({ street: 'blinds', type: 'ante', player: name, amount: 25 })
  }
  if (blinds.sb) actions.push({ street: 'blinds', type: 'sb', player: blinds.sb, amount: 100 })
  if (blinds.bb) actions.push({ street: 'blinds', type: 'bb', player: blinds.bb, amount: 200, oop: false })
  if (blinds.oopBB) actions.push({ street: 'blinds', type: 'bb', player: blinds.oopBB, amount: 200, oop: true })
  for (const p of actors) actions.push({ street: 'preflop', type: 'fold', player: p })
  // showdown/heroCards are part of a Hand and dealtIn reads both — a fixture
  // missing them tests a shape the app never sees.
  return { seats, buttonSeat, actions, showdown: [], heroName: null, heroCards: null }
}

const six = [1, 2, 3, 4, 5, 6].map(n => ({ seat: n, name: `p${n}`, stack: 20000 }))
const eight = [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ seat: n, name: `p${n}`, stack: 20000 }))

test('a full table reads straight off the button', () => {
  // button p2 → p3 small, p4 big, and the rest fall out behind them
  const pos = positionsForHand(
    hand({ seats: six, buttonSeat: 2, blinds: { sb: 'p3', bb: 'p4' } })
  )
  assert.deepEqual(pos, {
    p2: 'BTN', p3: 'SB', p4: 'BB', p5: 'UTG', p6: 'HJ', p1: 'CO',
  })
})

test('a player sitting out is skipped, exactly as the dealer skips them', () => {
  // This is the reported bug. p3 holds a seat and a stack but posts nothing and
  // never acts, so the blinds move on to p4 and p5 — and p5, the big blind, was
  // being labelled UTG because the walk counted p3.
  const pos = positionsForHand(
    hand({
      seats: six,
      buttonSeat: 2,
      blinds: { sb: 'p4', bb: 'p5', skip: ['p3'] },
    })
  )
  assert.equal(pos.p5, 'BB', 'the player who posted the big blind is the big blind')
  assert.equal(pos.p4, 'SB')
  assert.equal(pos.p2, 'BTN')
  assert.equal(pos.p3, undefined, 'someone who was never dealt in holds no position')
})

test('a dead small blind does not hand the label to the button', () => {
  // Tournaments deal hands with no small blind at all when the player who owed
  // it busts. The big blind then sits directly after the button.
  const seats = [1, 2, 4, 6].map(n => ({ seat: n, name: `p${n}`, stack: 20000 }))
  const pos = positionsForHand(hand({ seats, buttonSeat: 4, blinds: { bb: 'p6' } }))
  assert.equal(pos.p6, 'BB')
  assert.equal(pos.p4, 'BTN')
  assert.ok(!Object.values(pos).includes('SB'), 'nobody posted a small blind, so nobody is in it')
})

test('a returning player’s dead blind is not the big blind', () => {
  // "posts big blind out of position" is a penalty payment from a player who sat
  // out. Anchoring on it would rotate the table by however far away they sit.
  const pos = positionsForHand(
    hand({ seats: six, buttonSeat: 2, blinds: { sb: 'p3', bb: 'p4', oopBB: 'p6' } })
  )
  assert.equal(pos.p4, 'BB')
  assert.equal(pos.p6, 'HJ')
})

test('a player all-in for less than the ante still holds his seat', () => {
  // He is dealt cards and then appears nowhere in the log: nothing left to post,
  // nothing left to decide. Reading the log alone drops him from the table and
  // shifts every position behind him — which is how hero lost his label
  // entirely in one real hand at 550 chips against a 1,000 ante.
  const h = hand({ seats: six, buttonSeat: 3, blinds: { sb: 'p4', bb: 'p5', skip: ['p2'] } })
  h.heroName = 'p2'
  h.heroCards = ['9c', 'Qh']
  const pos = positionsForHand(h)
  assert.equal(pos.p5, 'BB')
  assert.equal(pos.p3, 'BTN')
  assert.equal(pos.p2, 'CO', 'the seat before the button, not missing')
})

test('heads-up, the button is the small blind', () => {
  const seats = [{ seat: 1, name: 'a', stack: 1 }, { seat: 2, name: 'b', stack: 1 }]
  const pos = positionsForHand(hand({ seats, buttonSeat: 2, blinds: { sb: 'b', bb: 'a' } }))
  assert.deepEqual(pos, { b: 'SB', a: 'BB' })
})

test('with no blinds recorded it still falls back to the button', () => {
  const pos = positionsForHand(hand({ seats: six, buttonSeat: 2, blinds: {} }))
  assert.equal(pos.p2, 'BTN')
  assert.equal(pos.p3, 'SB')
  assert.equal(pos.p4, 'BB')
})

// The invariant that needs no convention: preflop, players act in position
// order. It caught 20 real hands across the histories and is the check that
// proves a labelling is coherent rather than merely self-consistent.
test('preflop action order never contradicts the labels', () => {
  const RANK = { UTG: 0, 'UTG+1': 1, LJ: 2, HJ: 3, CO: 4, BTN: 5, SB: 6, BB: 7 }
  const cases = [
    hand({ seats: six, buttonSeat: 2, blinds: { sb: 'p3', bb: 'p4' }, actors: ['p5', 'p6', 'p1', 'p2', 'p3', 'p4'] }),
    hand({ seats: six, buttonSeat: 2, blinds: { sb: 'p4', bb: 'p5', skip: ['p3'] }, actors: ['p6', 'p1', 'p2', 'p4', 'p5'] }),
    hand({
      seats: [1, 2, 4, 6].map(n => ({ seat: n, name: `p${n}`, stack: 1 })),
      buttonSeat: 4,
      blinds: { bb: 'p6' },
      actors: ['p1', 'p2', 'p4', 'p6'],
    }),
    hand({
      seats: eight,
      buttonSeat: 1,
      blinds: { sb: 'p2', bb: 'p3' },
      actors: ['p4', 'p5', 'p6', 'p7', 'p8', 'p1', 'p2', 'p3'],
    }),
  ]
  for (const h of cases) {
    const pos = positionsForHand(h)
    const acted = h.actions.filter(a => a.street === 'preflop').map(a => a.player)
    const ranks = acted.map(p => RANK[pos[p]])
    assert.ok(
      ranks.every((r, i) => r !== undefined && (i === 0 || r >= ranks[i - 1])),
      `acted ${acted.map(p => pos[p]).join(' → ')}`
    )
  }
})

// ——— Full ring ———
//
// The old ladder was ['CO', 'HJ', 'UTG'] with a clamp, so every seat earlier than
// the hijack came back 'UTG'. At eight handed that is three different seats — under
// the gun, UTG+1 and the lojack — collapsed into one label and then graded against
// one chart, the loosest of the three. This is the bug those tests pin.

test('eight handed fills the whole ladder instead of collapsing into UTG', () => {
  const pos = positionsForHand(
    hand({ seats: eight, buttonSeat: 1, blinds: { sb: 'p2', bb: 'p3' } })
  )
  assert.deepEqual(pos, {
    p1: 'BTN', p2: 'SB', p3: 'BB',
    p4: 'UTG', p5: 'UTG+1', p6: 'LJ', p7: 'HJ', p8: 'CO',
  })
})

test('seven handed drops UTG+1, not UTG — first to act is always under the gun', () => {
  const seven = [1, 2, 3, 4, 5, 6, 7].map(n => ({ seat: n, name: `p${n}`, stack: 1 }))
  const pos = positionsForHand(
    hand({ seats: seven, buttonSeat: 1, blinds: { sb: 'p2', bb: 'p3' } })
  )
  assert.deepEqual(pos, {
    p1: 'BTN', p2: 'SB', p3: 'BB', p4: 'UTG', p5: 'LJ', p6: 'HJ', p7: 'CO',
  })
})

test('six handed and shorter are untouched — no historical label moves', () => {
  // The whole point of naming backwards from the button was to add seats without
  // renaming the ones he already has thousands of hands in.
  const six6 = positionsForHand(hand({ seats: six, buttonSeat: 2, blinds: { sb: 'p3', bb: 'p4' } }))
  assert.deepEqual(six6, { p2: 'BTN', p3: 'SB', p4: 'BB', p5: 'UTG', p6: 'HJ', p1: 'CO' })

  const five = [1, 2, 3, 4, 5].map(n => ({ seat: n, name: `p${n}`, stack: 1 }))
  const pos5 = positionsForHand(hand({ seats: five, buttonSeat: 1, blinds: { sb: 'p2', bb: 'p3' } }))
  assert.deepEqual(pos5, { p1: 'BTN', p2: 'SB', p3: 'BB', p4: 'HJ', p5: 'CO' })
})

test('an 8-max table playing 6-handed is 6-max for that hand', () => {
  // maxSeats says eight; four of them are sitting out. What decides the chart is
  // how many players are actually behind you, which is six.
  const h = hand({
    seats: eight,
    buttonSeat: 1,
    blinds: { sb: 'p2', bb: 'p3', skip: ['p7', 'p8'] },
  })
  const pos = positionsForHand(h)
  assert.equal(tableSizeOf(h), 6)
  assert.equal(pos.p4, 'UTG')
  assert.ok(!Object.values(pos).includes('UTG+1'), 'six live players, so no UTG+1 seat exists')
  assert.equal(chartPosition(pos.p4, tableSizeOf(h)), 'LJ', 'and its chart is the 6-max one')
})

// ——— The chart the label resolves to ———

test('UTG means a different range at six handed than at eight', () => {
  assert.equal(chartPosition('UTG', 6), 'LJ')
  assert.equal(chartPosition('UTG', 7), 'UTG+1')
  assert.equal(chartPosition('UTG', 8), 'UTG')
  // Every other seat means itself: CO has one player behind it at any table size.
  for (const p of ['HJ', 'CO', 'BTN', 'SB', 'BB', 'LJ', 'UTG+1']) {
    assert.equal(chartPosition(p, 8), p)
    assert.equal(chartPosition(p, 6), p)
  }
})

test('the 6-max UTG chart is exactly what it always was', () => {
  // Regression guard on the whole rework: this is the string the app has graded
  // his 6-max opens against from the start, and it must not have moved.
  assert.equal(
    openRangeFor('UTG', 6),
    '22+, A9s+, A5s-A4s, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, ATo+, KQo'
  )
  assert.equal(openRangeFor('UTG', 6), openRangeFor('LJ', 8))
})

test('full-ring UTG opens tighter than any 6-max seat', () => {
  const combos = str => str.split(',').length
  assert.ok(
    combos(openRangeFor('UTG', 8)) < combos(openRangeFor('UTG', 6)),
    'seven players behind is not five players behind'
  )
  // And the ladder widens monotonically as the seats behind you run out.
  const ladder = ['UTG', 'UTG+1', 'LJ', 'HJ', 'CO', 'BTN'].map(p => combos(openRangeFor(p, 8)))
  assert.ok(
    ladder.every((n, i) => i === 0 || n >= ladder[i - 1]),
    `opening ranges should never tighten towards the button: ${ladder.join(' → ')}`
  )
})

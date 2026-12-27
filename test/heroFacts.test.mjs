// Three lessons quote these numbers back to the user as facts about his own
// play. A lesson built on a miscount is worse than no lesson — it teaches
// confidently in the wrong direction.
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine } from './helpers/engine.mjs'

const { heroFacts } = await engine()

const HERO = 'rioplays'

/** A preflop-only hand: `script` is [player, type, extra?] in order. */
function hand(id, script, { heroCards = ['As', 'Kd'], seats = ['p1', HERO, 'p3', 'p4'] } = {}) {
  const actions = seats.map(name => ({ street: 'blinds', type: 'ante', player: name, amount: 25 }))
  actions.push({ street: 'blinds', type: 'sb', player: seats[0], amount: 100 })
  actions.push({ street: 'blinds', type: 'bb', player: seats[1], amount: 200, oop: false })
  for (const [player, type, to] of script) {
    actions.push({ street: 'preflop', type, player, amount: to ?? 200, to })
  }
  return {
    id,
    file: 'f.txt',
    index: 0,
    gameType: 'tournament',
    timestamp: '2026-08-05T00:00:00.000Z',
    bb: 200,
    sb: 100,
    ante: 25,
    currency: 'chips',
    tableName: 't',
    tournamentName: 'T',
    maxSeats: 6,
    buttonSeat: 4,
    seats: seats.map((name, i) => ({ seat: i + 1, name, stack: 20000 })),
    heroName: HERO,
    heroCards,
    board: [],
    actions,
    showdown: [],
    winners: [],
    totalPot: 400,
    rake: 0,
  }
}

test('the entry mix is a partition — every hand lands in exactly one bucket', () => {
  const hands = [
    hand('a', [['p3', 'fold'], ['p4', 'raise', 600], ['p1', 'fold'], [HERO, 'call']]),
    hand('b', [['p3', 'call'], ['p4', 'fold'], ['p1', 'fold'], [HERO, 'check']]),
    hand('c', [['p3', 'fold'], ['p4', 'fold'], ['p1', 'call'], [HERO, 'check']]),
    hand('d', [['p3', 'raise', 600], [HERO, 'fold']]),
    hand('e', [['p3', 'fold'], ['p4', 'fold'], ['p1', 'fold'], [HERO, 'raise', 600]]),
  ]
  const { entries: e } = heroFacts(hands, [HERO])
  assert.equal(e.hands, 5)
  assert.equal(e.raised + e.limped + e.calledARaise + e.folded + e.checked, e.hands)
})

test('a limp and a call of a raise are not the same thing', () => {
  // Both are "call" in the log. What separates them is whether anyone had
  // raised first, which is the whole distinction the lesson rests on.
  const limped = heroFacts(
    [hand('x', [['p3', 'call'], ['p4', 'fold'], ['p1', 'fold'], [HERO, 'call']], {
      seats: ['p1', 'p2', 'p3', HERO],
    })],
    [HERO]
  )
  assert.equal(limped.entries.limped, 1)
  assert.equal(limped.entries.calledARaise, 0)

  const called = heroFacts(
    [hand('y', [['p3', 'raise', 600], ['p4', 'fold'], ['p1', 'fold'], [HERO, 'call']], {
      seats: ['p1', 'p2', 'p3', HERO],
    })],
    [HERO]
  )
  assert.equal(called.entries.limped, 0)
  assert.equal(called.entries.calledARaise, 1)
})

test('checking the big blind is not entering the pot', () => {
  // The big blind is already in. Counting a check as a hand he chose to play
  // would inflate VPIP and quietly weaken the argument the lesson makes.
  const f = heroFacts(
    [hand('z', [['p3', 'fold'], ['p4', 'fold'], ['p1', 'fold'], [HERO, 'check']], {
      seats: ['p3', HERO, 'p1', 'p4'],
    })],
    [HERO]
  )
  assert.equal(f.entries.checked, 1)
  assert.equal(f.entries.limped, 0)
  assert.equal(f.entries.raised, 0)
})

test('hands are labelled by their 169-class, suit included', () => {
  const f = heroFacts(
    [
      hand('1', [['p3', 'raise', 600], [HERO, 'call']], { heroCards: ['Ah', '6c'] }),
      hand('2', [['p3', 'raise', 600], [HERO, 'call']], { heroCards: ['6d', 'Ad'] }),
      hand('3', [['p3', 'raise', 600], [HERO, 'call']], { heroCards: ['Ts', 'Td'] }),
    ],
    [HERO]
  )
  const labels = Object.fromEntries(f.calledWith.map(c => [c.label, c.count]))
  assert.equal(labels['A6o'], 1, 'offsuit, high card first')
  assert.equal(labels['A6s'], 1, 'suited, and not merged with the offsuit one')
  assert.equal(labels['TT'], 1, 'a pair has no suffix')
})

test('the seat split separates playing it from being made to post it', () => {
  // Folding the small blind still loses the blind. Comparing "played" against
  // "folded" is the only way to see what playing it costs.
  const seats = [HERO, 'p2', 'p3', 'p4']
  const played = hand('p', [['p3', 'fold'], ['p4', 'fold'], [HERO, 'call']], { seats })
  const folded = hand('f', [['p3', 'fold'], ['p4', 'fold'], [HERO, 'fold']], { seats })
  const f = heroFacts([played, folded], [HERO])
  assert.equal(f.sb.played, 1)
  assert.equal(f.sb.folded, 1)
})

test('no hero means no claims', () => {
  const f = heroFacts([hand('a', [[HERO, 'fold']])], ['someone-else'])
  assert.equal(f.entries.hands, 0)
  assert.equal(f.calledWith.length, 0)
})

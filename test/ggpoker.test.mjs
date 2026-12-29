// GGPoker hands, from a PokerCraft download to a result on screen.
//
// Nobody documents this format, so the parser refuses a hand whose money does not
// add up to the pot GG printed and counts it. That check, the refund of an
// uncalled bet, and the newest-first order of the file are what these hold in
// place: each one, wrong, gives a believable number rather than an error.
//
// Invented players, hand numbers and amounts.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { parseHandFile, parseHistoryDirs, parseTournamentSummary, withinHistoryWindow } from '../server/parser.mjs'
import { engine } from './helpers/engine.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gg-')), 'lib.mjs')
await esbuild.build({
  stdin: {
    contents: `export * from './src/lib/site'; export { nameFiles } from './src/lib/importer'; export { newestFirst } from './src/lib/historyFiles'; export { fmtAmount, money } from './src/lib/format'`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { onSite, pickSite, handsBySite, nameFiles, newestFirst, money, fmtAmount } = await import(out)
const { handStats, buildReplay, buildReport, gameOf, villainStats, positionsForHand } = await engine()

const seats = `Seat 1: Hero ($10 in chips)
Seat 2: aaaa1111 ($10 in chips)
Seat 3: bbbb2222 ($1,010.50 in chips)`
const kept = (pot, rake = 0) => `*** SUMMARY ***\nTotal pot $${pot} | Rake $${rake} | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0`
const cash = ({ id = 'RC100', at = '2026/01/02 20:00:00', table = 'RushAndCash1', before = '', play, end }) => `Poker Hand #${id}: Hold'em No Limit ($0.05/$0.1) - ${at}
Table '${table}' 6-max Seat #1 is the button
${seats}
${before}aaaa1111: posts small blind $0.05
bbbb2222: posts big blind $0.1
*** HOLE CARDS ***
Dealt to Hero [Ah Kd]
Dealt to aaaa1111 
Dealt to bbbb2222 
${play}
${end}
`
/** Hero opens, everyone folds: wins 0.15 of blinds, and gets the uncalled 0.2 back. */
const steal = (more = {}) => cash({
  play: 'Hero: raises $0.2 to $0.3\naaaa1111: folds\nbbbb2222: folds\nUncalled bet ($0.2) returned to Hero\n*** SHOWDOWN ***\nHero collected $0.25 from pot',
  end: kept('0.25'), ...more,
})
const one = text => {
  const r = parseHandFile(text, 'GG20260102-2000 - x.txt')
  assert.equal(r.unread, 0)
  return r.hands[0]
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} is not ${b}`)
const net = h => handStats([h], 'Hero')[0].netChips

test('a cash hand is read, in dollars, under its own id', () => {
  const h = one(steal())
  assert.equal(h.id, 'gg:RC100')
  assert.equal(h.currency, '$')
  assert.equal(h.cashVariant, 'Rush & Cash')
  assert.equal(h.seats[2].stack, 1010.5)
  assert.deepEqual(h.heroCards, ['Ah', 'Kd'])
  assert.deepEqual(positionsForHand(h), { Hero: 'BTN', aaaa1111: 'SB', bbbb2222: 'BB' })
})

test('an uncalled bet comes back: a steal wins the blinds, not minus the raise', () => {
  const h = one(steal())
  near(net(h), 0.15)
  near(buildReplay(h).at(-1).stacks.Hero, 10.15)
})

test('straddles are money posted, as totals, and nothing before the flop is graded', () => {
  // Hero straddles twice (0.2, then 0.4 in all), the big blind to 0.8. The pot check holds the reading.
  const h = one(
    cash({ play: 'Hero: calls $0.4\naaaa1111: folds\nbbbb2222: checks\n*** FLOP *** [2c 7d 9h]\nbbbb2222: checks\nHero: bets $1\nbbbb2222: folds\nUncalled bet ($1) returned to Hero\n*** SHOWDOWN ***\nHero collected $1.65 from pot', end: kept('1.65') })
      .replace('*** HOLE', 'Hero: straddle $0.2\nHero: straddle $0.4\nbbbb2222: straddle $0.8\n*** HOLE')
  )
  assert.equal(h.straddle, 0.8)
  near(net(h), 0.85)
  assert.deepEqual(positionsForHand(h), { Hero: 'BTN', aaaa1111: 'SB', bbbb2222: 'BB' }, 'a straddle moves no seat')
  const snaps = buildReplay(h)
  near(snaps.at(-1).stacks.Hero, 10.85)
  const [pre, flop] = buildReport(h, snaps).decisions
  assert.deepEqual([pre.street, pre.verdict, pre.solution.source], ['preflop', 'good', 'unsolved'])
  assert.match(pre.advice.headline, /not graded/)
  assert.notEqual(flop.solution.source, 'unsolved')
})

test('a cash drop is dead money in the pot, like an Escape bonus', () => {
  const h = one(steal({ before: 'Cash Drop to Pot : total $1 \n', end: kept('1.25') , play:
    'Hero: raises $0.2 to $0.3\naaaa1111: folds\nbbbb2222: folds\nUncalled bet ($0.2) returned to Hero\n*** SHOWDOWN ***\nHero collected $1.25 from pot' }))
  assert.equal(h.escapePot, 1)
  near(net(h), 1.15)
})

const allIn = (tail, more = '') => cash({
  play: `Hero: raises $9.9 to $10 and is all-in
aaaa1111: calls $9.95 and is all-in
bbbb2222: folds
Hero: shows [Ah Kd]
aaaa1111: shows [Qs Qh]
${more}${tail}`,
  end: kept('20.1', '0.1'),
})

test('a board run twice: the first board is the board, both wins count', () => {
  const h = one(allIn(`*** FIRST FLOP *** [2c 7d Ks]
*** FIRST TURN *** [2c 7d Ks] [3h]
*** FIRST RIVER *** [2c 7d Ks 3h] [9c]
*** SECOND FLOP *** [2h 7s 8s]
*** SECOND TURN *** [2h 7s 8s] [4h]
*** SECOND RIVER *** [2h 7s 8s 4h] [5c]
*** FIRST SHOWDOWN ***
Hero collected $10 from pot
*** SECOND SHOWDOWN ***
aaaa1111 collected $10 from pot`).replace('Tax $0', 'Tax $0\nHand was run two times\nFIRST Board [2c 7d Ks 3h 9c]\nSECOND Board [2h 7s 8s 4h 5c]'))
  assert.deepEqual(h.board, ['2c', '7d', 'Ks', '3h', '9c'])
  assert.deepEqual(h.otherBoards, [['2h', '7s', '8s', '4h', '5c']])
  near(net(h), 0)
})

test('a cashout is part of the result: paid when losing, charged when winning', () => {
  const run = '*** FLOP *** [2c 7d 3s]\n*** TURN *** [2c 7d 3s] [3h]\n*** RIVER *** [2c 7d 3s 3h] [9c]\n*** SHOWDOWN ***\n'
  near(net(one(allIn(`${run}aaaa1111 collected $20 from pot`, 'Hero: Chooses to EV Cashout\nHero: Receives Cashout ($8.5)\n'))), -1.5)
  near(net(one(allIn(`${run}Hero collected $20 from pot`, 'Hero: Chooses to EV Cashout\nHero: Pays Cashout Risk ($11.5)\n'))), -1.5)
})

test('a folded player who shows his cards was not at the showdown', () => {
  const h = one(allIn('*** FLOP *** [2c 7d 3s]\n*** TURN *** [2c 7d 3s] [3h]\n*** RIVER *** [2c 7d 3s 3h] [9c]\nbbbb2222: shows [Jh Ad] (a pair of Threes)\n*** SHOWDOWN ***\naaaa1111 collected $20 from pot'))
  assert.deepEqual(h.showdown.map(s => s.player), ['Hero', 'aaaa1111'])
})

test('a hand whose money does not add up is counted, never guessed at', () => {
  const strange = steal({ id: 'HD7', before: 'aaaa1111: posts a new kind of blind $5\n', end: kept('5.25') })
  const r = parseHandFile(steal() + '\n\n' + strange, 'f.txt')
  assert.deepEqual(r.hands.map(h => h.handId), ['RC100'])
  assert.equal(r.unread, 1)
})

test('Omaha, Short Deck and other currencies are counted as not read', () => {
  const omaha = steal().replace("Hold'em No Limit", 'Omaha Pot Limit')
  assert.equal(parseHandFile(tourney(1, '2026/01/02 20:00:00').replace("Hold'em No Limit", 'ShortDeck No Limit'), 'f.txt').unread, 1)
  assert.deepEqual(parseHandFile(omaha + '\n' + steal().replaceAll('$', '¥'), 'f.txt'), { hands: [], heroName: null, unread: 2 })
})

test('the file is newest first; hand #1 is still the first one played', () => {
  const text = '\uFEFF' + [steal({ id: 'RC102', at: '2026/01/02 20:05:00' }), steal({ id: 'RC101' })].join('\n\n').replace(/\n/g, '\r\n')
  assert.deepEqual(parseHandFile(text, 'f.txt').hands.map(h => [h.handId, h.index]), [['RC101', 0], ['RC102', 1]])
})

const tourney = (id, at, name = 'Spin&Gold #4', prefix = 'SG') => `Poker Hand #${prefix}${id}: Tournament #900, ${name} Hold'em No Limit - Level10(600/1,200(100)) - ${at}
Table '1' 3-max Seat #1 is the button
Seat 1: Hero (10,000 in chips)
Seat 2: aaaa1111 (10,000 in chips)
Seat 3: bbbb2222 (10,000 in chips)
Hero: posts the ante 100
aaaa1111: posts the ante 100
bbbb2222: posts the ante 100
aaaa1111: posts small blind 600
bbbb2222: posts big blind 1,200
*** HOLE CARDS ***
Dealt to Hero [Ah Kd]
Hero: folds
aaaa1111: folds
Uncalled bet (600) returned to bbbb2222
*** SHOWDOWN ***
bbbb2222 collected 1,500 from pot
*** SUMMARY ***
Total pot 1,500 | Rake 0 | Jackpot 0 | Bingo 0 | Fortune 0 | Tax 0
`
const result = `Tournament #900, Big One, Sunday $10, Hold'em No Limit
Buy-in: $9+$1
1,100 Players
Total Prize Pool: $9,900
Tournament started 2026/01/02 20:00:00
5th : Hero, $50

You made 2 re-entries and received a total of $50
`

test('tournaments: chips, level and ante; Spin & Gold is an expresso', () => {
  const h = one(tourney(1, '2026/01/02 20:00:00'))
  assert.deepEqual([h.currency, h.level, h.ante, h.sb, h.bb, h.tournamentId], ['chips', 10, 100, 600, 1200, '900'])
  assert.equal(gameOf(h), 'expresso')
  assert.equal(gameOf(one(tourney(1, '2026/01/02 20:00:00', 'Bounty Hunters $10.80', 'TM'))), 'mtt')
  assert.equal(net(h), -100)
})

test('a result with re-entries charges every buy-in', () => {
  const t = parseTournamentSummary(result, 'x_summary.txt')
  assert.equal(t.name, 'Big One, Sunday $10')
  assert.deepEqual([t.buyInTotal, t.winnings, t.net, t.registered, t.finishPlace], [30, 50, 20, 1100, 5])
  assert.deepEqual(t.entries.map(e => [e.life, e.net, e.finishPlace]), [[1, -10, null], [2, -10, null], [3, 40, 5]])
  assert.equal(parseTournamentSummary(result.replace(/Buy-in: .*/, 'Buy-in: ¥100'), 'x'), null)
})

test('hands and result find each other, and a second download adds nothing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-hist-'))
  const dir = path.join(root, 'ggpoker', 'history')
  fs.mkdirSync(dir, { recursive: true })
  const first = tourney(1, '2026/01/02 23:58:00')
  fs.writeFileSync(path.join(dir, 'GG20260102-2358 - Big One.txt'), first)
  fs.writeFileSync(path.join(dir, 'GG20260103-0001 - Big One.txt'), tourney(2, '2026/01/03 00:01:00') + '\n\n' + first)
  fs.writeFileSync(path.join(dir, 'GG20260102 - Tournament #900 - Big One_summary.txt'), result.replace('made 2 re-entries and ', ''))
  fs.writeFileSync(path.join(dir, 'GG20260102 - Tournament #900 - Big One (1)_summary.txt'), result)
  try {
    const d = parseHistoryDirs([dir])
    assert.deepEqual(d.hands.map(h => [h.id, h.file, h.index]), [
      ['gg:SG1', 'GG20260102-2358 - Big One.txt', 0],
      ['gg:SG2', 'GG20260102-2358 - Big One.txt', 1],
    ])
    assert.deepEqual(d.tournaments.map(t => t.file), ['GG20260102-2358 - Big One_summary.txt'])
    assert.equal(d.tournaments[0].entries.length, 3, 'the later download, with the re-entries, is the one kept')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('files are named on upload, dated, and none swallows another', async () => {
  const found = (name, text) => ({ trail: ['Downloads'], name, size: text.length, head: async () => text, text: async () => text })
  const { files, skipped } = await nameFiles(
    [found('GG20260102-2000 - x.txt', steal()), found('GG20260102-2000 - x (1).txt', steal()), found('GG20260102 - Tournament #900 - y.txt', result), found('notes.txt', 'hello')],
    async () => assert.fail('GG files need no account lookup')
  )
  assert.deepEqual(Object.keys(files).sort(), ['ggpoker/GG20260102 - Tournament #900 - y_summary.txt', 'ggpoker/GG20260102-2000 - x (1).txt', 'ggpoker/GG20260102-2000 - x.txt'])
  assert.equal(skipped, 0)
  assert.ok(newestFirst('ggpoker/GG20260102-2000 - x.txt', 'me/20250101_y.txt') < 0, 'GG names carry a date')
  process.env.HISTORY_SINCE = '20260201'
  try {
    assert.equal(withinHistoryWindow('GG20260102-2000 - x.txt'), false)
  } finally {
    delete process.env.HISTORY_SINCE
  }
})

test('one site at a time: euros and dollars never meet', () => {
  const gg = one(steal())
  const wx = { ...gg, id: 'wx:1', site: 'winamax', currency: '€', heroName: 'nova' }
  const data = { hands: [wx, gg, { ...wx, id: 'wx:2' }], tournaments: [{ file: 'a' }, { file: 'b', site: 'ggpoker' }], heroNames: ['Hero', 'nova'], heroName: 'Hero' }
  assert.deepEqual(Object.entries(handsBySite(data.hands)).filter(e => e[1]).map(e => e[0]), ['winamax', 'ggpoker'])
  assert.equal(pickSite(data.hands, null), 'winamax')
  assert.equal(pickSite(data.hands, 'ggpoker'), 'ggpoker')
  assert.equal(pickSite([wx], 'ggpoker'), 'winamax', 'a site with no hands is not shown')
  const shown = onSite(data, 'winamax')
  assert.deepEqual([shown.hands.length, shown.tournaments.length, shown.heroName, shown.heroNames], [2, 1, 'nova', ['nova']])
  assert.equal(money(1.5, '$'), '$1.50')
  assert.equal(fmtAmount(1.5, '€'), '1.50€')
})

test('no reads on opponents who are only codes', () => {
  assert.equal(villainStats([one(steal())]).size, 0)
})

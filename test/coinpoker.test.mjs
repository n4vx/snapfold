// CoinPoker hands, from the emailed file to a result on screen.
//
// As with GGPoker nobody documents the format, so a hand whose money does not add
// up is refused and counted. Invented players, hand numbers and amounts.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import { parseHandFile, withinHistoryWindow, parseTournamentSummary } from '../server/parser.mjs'
import { pairTournaments } from '../server/ggParser.mjs'
import { engine } from './helpers/engine.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-')), 'lib.mjs')
await esbuild.build({
  stdin: {
    contents: `export * from './src/lib/site'; export { nameFiles } from './src/lib/importer'; export * from './src/lib/historyFiles'`,
    resolveDir: ROOT, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
})
const { onSite, pickSite, handsBySite, nameFiles, cpDays, markOf, mergeCpDay, newestFirst, siteOfKey } = await import(out)
const { handStats, buildReplay, buildReport, villainStats, positionsForHand, groupSessions, sessionStats } = await engine()

const FILE = 'CP20260102 cash.txt'
const hand = ({ id = 100, at = '2026/01/02 20:00:00 GMT', game = 'NLH (₮0.05/₮0.10)', before = '', blinds, play, pot, rake = '0', more = '' }) =>
  `CoinPoker Hand #${id}: ${game} ${at}
Table '900001' 4-max Seat #1 is the button
Seat 1: Hero (₮10 in chips)
Seat 2: aaaa1111 (₮10 in chips)
Seat 3: bbbb2222 (₮1,010.50 in chips)
Seat 4: cccc3333 (₮4 in chips)
${before}${blinds ?? 'aaaa1111: posts small blind ₮0.05\nbbbb2222: posts big blind ₮0.10\n'}*** HOLE CARDS ***
Dealt to Hero [Ah Kd]
Dealt to aaaa1111
${play}
*** SUMMARY ***
Total pot ₮${pot} | Rake ₮${rake}${more}
Hand was run once
Game ended: 2026/01/02 20:01:00 GMT
Seat 1: Hero showed [Ah Kd] and won (₮1)
`
const steal = (o = {}) => hand({
  play: 'cccc3333: folds\nHero: raises ₮0.20 to ₮0.30\naaaa1111: folds\nbbbb2222: folds\nHero: RETURN ₮0.20\n*** SHOWDOWN ***\nHero collected ₮0.25 from pot',
  pot: '0.25', ...o,
})
const read = text => parseHandFile(text, FILE)
const one = text => { const r = read(text); assert.equal(r.unread, 0); return r.hands[0] }
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} is not ${b}`)
const net = h => handStats([h], 'Hero')[0].netChips
/** What the replay ends on must be the result the stats give. */
const agrees = h => { const s = buildReplay(h).at(-1).stacks.Hero - 10; near(s, net(h)); return s }

test('a cash hand is read, in dollars, under its own id', () => {
  const h = one(steal())
  assert.equal(h.id, 'cp:100')
  assert.equal(h.site, 'coinpoker')
  assert.equal(h.currency, '$')
  assert.equal(h.seats[2].stack, 1010.5)
  assert.deepEqual(h.showdown, [])
  assert.deepEqual(positionsForHand(h), { Hero: 'BTN', aaaa1111: 'SB', bbbb2222: 'BB', cccc3333: 'CO' })
  near(agrees(h), 0.15)
})

test('the time is read in the zone the file names', () => {
  const at = z => one(steal({ at: `2026/01/02 20:00:00${z}` })).timestamp.slice(11, 16)
  assert.deepEqual([' GMT', ' CEST', ' +03', ' -0330', ' EST', ''].map(at), ['20:00', '18:00', '17:00', '23:30', '01:00', '20:00'])
})

test('ALLIN is a bet, a raise or a call, whichever the chips make it', () => {
  const h = one(hand({
    play: `cccc3333: raises ₮0.20 to ₮0.30
Hero: calls ₮0.30
aaaa1111: folds
bbbb2222: folds
*** FLOP *** [2c 7d 9h]
cccc3333: ALLIN ₮3.70
Hero: ALLIN ₮9.70
Hero: RETURN ₮6
*** TURN *** [2c 7d 9h] [3s]
*** RIVER *** [2c 7d 9h 3s] [Ks]
*** SHOWDOWN ***
Hero: shows [Ah Kd] (One Pair)
Hero collected ₮7.75 from pot
cccc3333: shows [Qc Qd] (One Pair)`,
    pot: '8.15', rake: '0.40',
  }))
  assert.deepEqual(h.actions.filter(a => a.allIn).map(a => [a.type, a.amount, a.to]), [['bet', 3.7, undefined], ['raise', 6, 9.7]])
  assert.deepEqual(h.board, ['2c', '7d', '9h', '3s', 'Ks'])
  assert.equal(h.showdown.length, 2)
  near(agrees(h), 3.75)
  const short = one(hand({
    play: `cccc3333: folds
Hero: raises ₮4.90 to ₮5
aaaa1111: folds
bbbb2222: raises ₮995 to ₮1,000
Hero: ALLIN ₮5
bbbb2222: RETURN ₮990
*** FLOP *** [2c 7d 9h]
*** TURN *** [2c 7d 9h] [3s]
*** RIVER *** [2c 7d 9h 3s] [Ks]
*** SHOWDOWN ***
bbbb2222: shows [Kc Ks] (Three Of A Kind)
bbbb2222 collected ₮20.05 from pot`,
    pot: '20.05',
  }))
  assert.equal(short.actions.at(-1).type, 'call')
  near(agrees(short), -10)
})

test('a player paying to join moves no seat, and his blind counts once', () => {
  const joining = (line, raise) => hand({
    blinds: `aaaa1111: posts small blind ₮0.05\nbbbb2222: posts big blind ₮0.10\n${line}`,
    play: `cccc3333: folds\nHero: ${raise}\naaaa1111: folds\nbbbb2222: folds\nHero: RETURN ₮0.20\n*** SHOWDOWN ***\nHero collected ₮0.25 from pot`,
    pot: '0.25',
  })
  // The raise is written with the blind in it, or without.
  for (const raise of ['raises ₮0.20 to ₮0.30', 'raises ₮0.10 to ₮0.20']) {
    const h = one(joining('Hero: posts auto big blind ₮0.10\n', raise))
    assert.equal(positionsForHand(h).Hero, 'BTN')
    assert.equal(h.actions.find(a => a.type === 'raise').to, 0.3)
    near(agrees(h), 0.15)
  }
  // Older files say AUTOBB, after the cards; and he "checks" before anyone raised.
  const h = one(hand({
    play: 'Hero: AUTOBB ₮0.10\ncccc3333: folds\nHero: checks\naaaa1111: folds\nbbbb2222: raises ₮0.30 to ₮0.40\nHero: folds\nbbbb2222: RETURN ₮0.30\n*** SHOWDOWN ***\nbbbb2222 collected ₮0.25 from pot',
    pot: '0.25',
  }))
  assert.equal(h.actions[2].street, 'blinds')
  near(agrees(h), -0.1)
  const said = buildReport(h, buildReplay(h)).decisions
  assert.deepEqual(said.map(d => [d.actionType, d.verdict]), [['check', said[0].verdict], ['fold', said[1].verdict]])
  near(said[1].toCall, 0.3)
})

test('a straddle is the price to enter', () => {
  const h = one(hand({
    play: 'cccc3333: STRADDLE ₮0.20\nHero: calls ₮0.20\naaaa1111: folds\nbbbb2222: folds\ncccc3333: checks\n*** FLOP *** [2c 7d 9h]\ncccc3333: bets ₮0.30\nHero: folds\ncccc3333: RETURN ₮0.30\n*** SHOWDOWN ***\ncccc3333 collected ₮0.55 from pot',
    pot: '0.55',
  }))
  assert.equal(h.straddle, 0.2)
  near(agrees(h), -0.2)
})

test('half of a Splash is in the pot, the rest never touches the table', () => {
  const h = one(steal({ before: 'SPLASH dropped ₮1\n', pot: '1.25' }))
  assert.equal(h.escapePot, 0.5)
  near(agrees(h), 0.65)
  const big = one(steal({ before: 'MEGA SPLASH dropped ₮10\n', pot: '10.25', game: 'NLH (₮0.05/₮0.10)' }))
  near(agrees(big), 5.15)
})

test('a board run twice pays both halves', () => {
  const h = one(hand({
    play: `cccc3333: ALLIN ₮4
Hero: calls ₮4
aaaa1111: folds
bbbb2222: folds
*** FIRST FLOP *** [2c 7d 9h]
*** SECOND FLOP *** [Ac 7c 9c]
*** FIRST TURN *** [2c 7d 9h] [3s]
*** SECOND TURN *** [Ac 7c 9c] [3c]
*** FIRST RIVER *** [2c 7d 9h 3s] [4s]
*** SECOND RIVER *** [Ac 7c 9c 3c] [4h]
*** FIRST SHOWDOWN ***
cccc3333: shows [Qc Qd] (One Pair)
cccc3333 collected ₮4.07 from pot
Hero: shows [Ah Kd] (High Card)
*** SECOND SHOWDOWN ***
Hero: shows [Ah Kd] (One Pair)
Hero collected ₮4.08 from pot
cccc3333: shows [Qc Qd] (One Pair)`,
    pot: '8.15', more: '\nSECOND Board [ Ac 7c 9c 3c 4h ]',
  }))
  assert.deepEqual(h.board, ['2c', '7d', '9h', '3s', '4s'])
  assert.deepEqual(h.otherBoards, [['Ac', '7c', '9c', '3c', '4h']])
  assert.equal(h.showdown.length, 2)
  near(agrees(h), 0.08)
})

test('insurance is kept apart from the pot', () => {
  const allIn = end => hand({
    play: `cccc3333: ALLIN ₮4\nHero: calls ₮4\naaaa1111: folds\nbbbb2222: folds\n*** FLOP *** [2c 7d 9h]\n*** TURN *** [2c 7d 9h] [3s]\n*** RIVER *** [2c 7d 9h 3s] [4s]\n*** SHOWDOWN ***\ncccc3333: shows [Qc Qd] (One Pair)\nHero: shows [Ah Kd] (High Card)\n${end}`,
    pot: '8.15', rake: '0.15',
  })
  const lost = one(allIn('cccc3333 collected ₮8 from pot\nHero collected ₮3 from pot'))
  assert.deepEqual(lost.cashouts, [{ player: 'Hero', amount: 3 }])
  assert.deepEqual(lost.winners, [{ player: 'cccc3333', amount: 8 }])
  near(agrees(lost), -1)
  const twice = one(allIn('cccc3333 collected ₮8 from pot\nHero collected ₮1 from pot\nHero collected ₮2 from pot'))
  assert.deepEqual(twice.cashouts, [{ player: 'Hero', amount: 3 }])
  const won = one(allIn('Hero collected ₮6 from pot'))
  near(agrees(won), 2)
})

test('money that does not add up, Omaha and bomb pots are refused and counted', () => {
  const bad = [
    steal({ pot: '0.45' }),
    steal({ game: 'PLO 4 (₮0.05/₮0.10)' }),
    steal({ game: 'NLH BombPot (₮0.05/₮0.10/₮0.30)' }),
    steal().replace('Hero: RETURN ₮0.20\n', ''),
    steal().split('*** SUMMARY')[0],
    steal().replace('aaaa1111: posts small', 'aaaa1111: leaves small'),
    steal({ before: 'aaaa1111: does something new ₮0.01\n' }),
  ]
  for (const b of bad) assert.deepEqual([read(b).hands.length, read(b).unread], [0, 1])
  const r = read(`\uFEFF${steal({ id: 2, at: '2026/01/02 21:00:00 GMT' })}\r\n\n${bad[1]}\n${steal({ id: 1 })}`)
  assert.deepEqual(r.hands.map(h => [h.id, h.index]), [['cp:1', 0], ['cp:2', 1]])
  assert.equal(r.unread, 1)
  assert.equal(read(steal().replace('[Ah Kd]', '[Ah Kd Qs 2c]')).unread, 1, 'four cards is Omaha, whatever the header says')
})

const found = (name, text) => ({ trail: [], name, size: Buffer.byteLength(text), head: async () => text.slice(0, 400), text: async () => text })
test('a download is stored by day, under no name of his', async () => {
  const a = steal({ id: 1 })
  const b = steal({ id: 2, at: '2026/01/03 00:10:00 GMT' })
  const c = steal({ id: 3, at: '2026/01/03 00:20:00 GMT' })
  const { files } = await nameFiles([found('CoinPoker_someone_Cash.txt', `${a}\n\n${b}\n`), found('renamed.txt', c)], async () => ({}))
  assert.deepEqual(Object.keys(files).sort(), ['coinpoker/CP20260102 cash.txt', 'coinpoker/CP20260103 cash.txt'])
  const text = await files['coinpoker/CP20260103 cash.txt'].text()
  assert.deepEqual(read(text).hands.map(h => h.id), ['cp:2', 'cp:3'])
  assert.equal(files['coinpoker/CP20260103 cash.txt'].size, Buffer.byteLength(text))
  assert.equal(siteOfKey('coinpoker/x.txt'), 'coinpoker')
  assert.ok(newestFirst('coinpoker/CP20260103 cash.txt', 'winamax-name/20260102_x.txt') < 0)
  assert.equal(withinHistoryWindow('CP20260103 cash.txt'), true)
})

const inTournament = (id, at, tid = '55') =>
  steal({ id, at, game: 'NLH (0.05/0.10)' }).replace("Table '900001'", `Tournament '₮5 Daily [Hyper]' '${tid}'`).replace(/₮(?!5 )/g, '')
test('a tournament is one file, across midnight and across downloads', async () => {
  const t = await nameFiles([found('t.txt', [inTournament(2, '2026/01/03 00:05:00 GMT'), inTournament(1, '2026/01/02 23:55:00 GMT'), steal({ id: 3 })].join('\n'))], async () => ({}))
  assert.deepEqual(Object.keys(t.files).sort(), ['coinpoker/CP20260102 T55.txt', 'coinpoker/CP20260102 cash.txt'])
  const { hands, unread } = read(await t.files['coinpoker/CP20260102 T55.txt'].text())
  assert.equal(unread, 0)
  const [h] = hands
  assert.deepEqual([h.gameType, h.tournamentName, h.tournamentId, h.currency, h.cashVariant, h.maxSeats, h.buttonSeat], ['tournament', '₮5 Daily [Hyper]', '55', 'chips', null, 4, 1])
  agrees(h)
  // A download that starts after midnight names it after the next day.
  const late = { ...hands[1], file: 'CP20260103 T55.txt' }
  const summary = parseTournamentSummary('CoinPoker Tournament #55\nName : ₮5 Daily [Hyper]\nBuy-in : 5\nPlayers : 90\nPrizepool : 420.5\nEntry : ? / 0\nEntry : 3 / 41.2\n', 'CP20260103 T55_summary.txt')
  const all = [h, late]
  const results = [summary]
  pairTournaments(all, results)
  assert.deepEqual(all.map(x => [x.file, x.index]), [[h.file, 0], [h.file, 1]])
  assert.equal(results[0].file, h.file.replace('.txt', '_summary.txt'))
  assert.deepEqual([summary.buyInTotal, summary.winnings, summary.net, summary.finishPlace, summary.registered], [10, 41.2, 31.2, 3, 90])
  assert.deepEqual(summary.entries.map(e => [e.life, e.finishPlace, e.net]), [[1, null, -5], [2, 3, 36.2]])
  assert.equal(parseTournamentSummary('CoinPoker Tournament #55\nName : x\n', 'x_summary.txt'), null)
})

test('a file is known by its text, wherever it lies, and an odd date is not lost', async () => {
  const inHistory = await nameFiles([{ ...found('CoinPoker_x_Cash.txt', steal()), trail: ['poker', 'history'] }], async () => ({}))
  assert.deepEqual(Object.keys(inHistory.files), ['coinpoker/CP20260102 cash.txt'])
  const odd = steal({ at: '02.01.2026 20:00:00 GMT' })
  const { files } = await nameFiles([found('a.txt', odd)], async () => ({}))
  assert.equal(read(await Object.values(files)[0].text()).unread, 1)
  assert.notEqual(markOf('hand 10'), markOf('hand 11'))
  // The app writes GMT and the emailed file his own zone: one hand, one day.
  assert.deepEqual(Object.keys(cpDays(steal({ at: '2026/01/03 00:30:00 CET' }))), Object.keys(cpDays(steal({ at: '2026/01/02 23:30:00 GMT' }))))
})

test('two downloads of one day add up, whichever came first', () => {
  const day = ids => Object.values(cpDays(ids.map(id => steal({ id, at: `2026/01/02 20:0${id}:00 GMT` })).join('\n')))[0]
  assert.equal(mergeCpDay(day([1, 2]), day([2, 3])), day([1, 2, 3]))
  assert.equal(mergeCpDay(day([1, 2, 3]), day([2])), day([1, 2, 3]))
  // A hand stored cut short is replaced by the whole one, and never the other way.
  const whole = day([1])
  const cut = whole.split('*** SUMMARY')[0]
  const reads = b => read(b).hands.length > 0
  assert.equal(mergeCpDay(cut, whole, reads), whole)
  assert.equal(mergeCpDay(whole, cut, reads), whole)
  // The codes may differ from one download to the next: what is stored stays.
  assert.equal(mergeCpDay(day([1]), day([1]).replaceAll('aaaa1111', 'dddd4444')), day([1]))
})

test('one site at a time, and no reads on codes', () => {
  const cp = one(steal())
  const gg = { ...cp, id: 'gg:1', site: 'ggpoker' }
  const wx = { ...cp, id: 'wx:1', site: 'winamax' }
  assert.deepEqual(handsBySite([cp, wx, gg]), { winamax: 1, ggpoker: 1, coinpoker: 1 })
  assert.equal(pickSite([cp, wx, gg], 'coinpoker'), 'coinpoker')
  assert.equal(pickSite([wx, gg, cp, cp], null), 'coinpoker')
  assert.equal(pickSite([wx], 'coinpoker'), 'winamax')
  assert.deepEqual(onSite({ hands: [cp, wx, gg], tournaments: [], heroNames: ['Hero'] }, 'coinpoker').hands, [cp])
  assert.equal(villainStats([cp]).size, 0)
  assert.equal(new Set(groupSessions([cp, gg, wx]).map(s => s.id)).size, 3)
})

test('a tournament whose result the file does not give is unknown, not zero', () => {
  const hands = read([inTournament(1, '2026/01/02 20:00:00 GMT'), inTournament(2, '2026/01/02 20:05:00 GMT', '56')].join('\n')).hands.map((h, i) => ({ ...h, file: `CP20260102 T${55 + i}.txt` }))
  const [session] = groupSessions(hands)
  const known = parseTournamentSummary('CoinPoker Tournament #55\nName : x\nBuy-in : 5\nEntry : 3 / 20\n', 'CP20260102 T55_summary.txt')
  const stats = t => sessionStats(session, hands, t, {}, ['Hero'])
  const none = stats([])
  assert.deepEqual([none.money.unknown, none.tournaments.every(t => t.unknown)], [2, true])
  assert.equal(none.tournaments[0].name, '₮5 Daily [Hyper]')
  const one = stats([known])
  assert.deepEqual([one.money.unknown, one.money.net], [1, 15])
})

/**
 * Build public/preflop-equity.bin — exact heads-up preflop equity for every
 * distinct matchup.
 *
 * Source: github.com/tryabin/Poker-Calculator (Apache-2.0), whose
 * holeCardComboTallies.dat holds win/tie/loss counts from full C(48,5)
 * enumeration. It's a gzipped Java object stream, so decoding needs one
 * dev-only package — it is NOT a runtime dependency and the generated binary
 * is committed, so you only need this to regenerate.
 *
 *   npm i --no-save java-deserialization
 *   npx esbuild scripts/build-equity-table.ts --bundle --platform=node \
 *     --format=esm --outfile=/tmp/bet.mjs --external:java-deserialization
 *   node --max-old-space-size=6144 /tmp/bet.mjs
 *
 * The script proves coverage over all 1,624,350 ordered matchups and
 * cross-checks a sample against our own evaluator before writing anything.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
// @ts-ignore — dev-only, no type declarations
import { parse } from 'java-deserialization'
import { matchupKey, decodeTable, MAGIC } from '../src/lib/preflopEquity'
import { evaluate7 } from '../src/lib/evaluator'
import { cardToInt, FULL_DECK } from '../src/lib/cards'

const SRC_URL =
  'https://raw.githubusercontent.com/tryabin/Poker-Calculator/master/holeCardComboTallies.dat'
const CACHE = path.join('node_modules', '.cache', 'holeCardComboTallies.dat')
const OUT = path.join('public', 'preflop-equity.bin')

const RANKS: Record<string, number> = {
  TWO: 0, THREE: 1, FOUR: 2, FIVE: 3, SIX: 4, SEVEN: 5, EIGHT: 6,
  NINE: 7, TEN: 8, JACK: 9, QUEEN: 10, KING: 11, ACE: 12,
}
// matches SUIT_CHARS = 'shdc' in lib/cards
const SUITS: Record<string, number> = { SPADES: 0, HEARTS: 1, DIAMONDS: 2, CLUBS: 3 }
const toInt = (c: any) => RANKS[c.rank] * 4 + SUITS[c.suit]
const num = (v: any) => (typeof v === 'object' && v && 'low' in v ? v.low : Number(v))

async function source(): Promise<Buffer> {
  if (fs.existsSync(CACHE)) return fs.readFileSync(CACHE)
  console.log('downloading source table…')
  const res = await fetch(SRC_URL)
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  fs.mkdirSync(path.dirname(CACHE), { recursive: true })
  fs.writeFileSync(CACHE, buf)
  return buf
}

/** ground truth: enumerate every C(48,5) runout ourselves */
function exactEquity(hero: number[], vill: number[]): number {
  const used = new Set([...hero, ...vill])
  const deck = FULL_DECK.filter(c => !used.has(c))
  const h = [hero[0], hero[1], 0, 0, 0, 0, 0]
  const v = [vill[0], vill[1], 0, 0, 0, 0, 0]
  let win = 0, tie = 0, n = 0
  for (let a = 0; a < 48; a++)
    for (let b = a + 1; b < 48; b++)
      for (let c = b + 1; c < 48; c++)
        for (let d = c + 1; d < 48; d++)
          for (let e = d + 1; e < 48; e++) {
            h[2] = v[2] = deck[a]; h[3] = v[3] = deck[b]; h[4] = v[4] = deck[c]
            h[5] = v[5] = deck[d]; h[6] = v[6] = deck[e]
            const hs = evaluate7(h), vs = evaluate7(v)
            if (hs > vs) win++
            else if (hs === vs) tie++
            n++
          }
  return ((win + tie / 2) / n) * 100
}

const BOARDS = 1_712_304 // C(48,5)

async function main() {
  console.log('decoding source (17MB Java object stream)…')
  const ann = (parse(zlib.gunzipSync(await source()))[0] as any)['@']

  const equity = new Map<number, number>()
  let entries = 0
  let badTotals = 0

  for (let i = 1; i + 1 < ann.length; i += 2) {
    const k = ann[i]
    const t = ann[i + 1]
    if (!k?.mainPlayerCards || !t) continue
    const h1 = toInt(k.mainPlayerCards.card1)
    const h2 = toInt(k.mainPlayerCards.card2)
    const v1 = toInt(k.otherPlayerCards.card1)
    const v2 = toInt(k.otherPlayerCards.card2)
    const w = num(t.wins), ti = num(t.ties), l = num(t.losses)
    const total = w + ti + l
    // every entry must be a full enumeration, or the source isn't what we think
    if (total !== BOARDS) badTotals++
    entries++
    equity.set(matchupKey(h1, h2, v1, v2), ((w + ti / 2) / total) * 100)
  }

  console.log(`  entries read:      ${entries.toLocaleString()}`)
  console.log(`  distinct classes:  ${equity.size.toLocaleString()}`)
  console.log(`  wrong board count: ${badTotals}`)
  if (badTotals > 0) throw new Error('source contains non-exhaustive entries — aborting')

  // ——— coverage: every ordered matchup must resolve ———
  console.log('\nverifying coverage over all ordered matchups…')
  const combos: [number, number][] = []
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) combos.push([a, b])

  let checked = 0
  let missing = 0
  const missSample: string[] = []
  for (const [h1, h2] of combos) {
    for (const [v1, v2] of combos) {
      if (v1 === h1 || v1 === h2 || v2 === h1 || v2 === h2) continue
      checked++
      if (!equity.has(matchupKey(h1, h2, v1, v2))) {
        missing++
        if (missSample.length < 5) missSample.push(`${h1},${h2} vs ${v1},${v2}`)
      }
    }
  }
  console.log(`  ordered matchups:  ${checked.toLocaleString()}`)
  console.log(`  unresolved:        ${missing.toLocaleString()}`)
  if (missing > 0) {
    console.log('  sample:', missSample.join(' | '))
    throw new Error('table does not cover every matchup — aborting')
  }

  // ——— cross-check against our own enumeration ———
  console.log('\ncross-checking against our evaluator…')
  const CASES: [string, string, string, string][] = [
    ['Ah', 'Ad', 'Kh', 'Kd'],
    ['Ah', 'Kh', 'Qs', 'Qd'],
    ['5h', '5d', 'Ah', 'Kh'],
    ['Ts', '9s', 'Ac', 'Qd'],
    ['2c', '7d', 'Ah', 'As'],
  ]
  let worst = 0
  for (const [a, b, c, d] of CASES) {
    const hero = [cardToInt(a), cardToInt(b)]
    const vill = [cardToInt(c), cardToInt(d)]
    const got = equity.get(matchupKey(hero[0], hero[1], vill[0], vill[1]))!
    const want = exactEquity(hero, vill)
    worst = Math.max(worst, Math.abs(got - want))
    console.log(`  ${a}${b} vs ${c}${d}: table ${got.toFixed(2)}  ours ${want.toFixed(2)}`)
  }
  console.log(`  worst difference: ${worst.toFixed(4)} pp`)
  if (worst > 0.005) throw new Error('table disagrees with our evaluator — aborting')

  // ——— pack: sorted keys + equity in hundredths of a percent ———
  const sorted = [...equity.keys()].sort((a, b) => a - b)
  const count = sorted.length
  const buf = Buffer.alloc(8 + count * 4 + count * 2)
  buf.writeUInt32BE(MAGIC, 0)
  buf.writeUInt32LE(count, 4)
  for (let i = 0; i < count; i++) {
    buf.writeInt32LE(sorted[i], 8 + i * 4)
    buf.writeUInt16LE(Math.round(equity.get(sorted[i])! * 100), 8 + count * 4 + i * 2)
  }

  // round-trip through the runtime decoder before committing to disk
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  const rt = decodeTable(ab as ArrayBuffer)
  if (rt.keys.length !== count) throw new Error('round-trip: key count mismatch')
  for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 1000))) {
    const want = Math.round(equity.get(sorted[i])! * 100)
    if (rt.keys[i] !== sorted[i] || rt.vals[i] !== want) {
      throw new Error(`round-trip mismatch at ${i}`)
    }
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, buf)
  console.log(`\nwrote ${OUT} — ${count.toLocaleString()} entries, ${(buf.length / 1024).toFixed(0)}KB`)
}

main().catch(e => {
  console.error(e)
  process.exit(1)
})

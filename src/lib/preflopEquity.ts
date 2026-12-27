// Exact heads-up preflop equity, by table lookup.
//
// Every entry was produced by enumerating all C(48,5) = 1,712,304 runouts, so
// these are exact values rather than simulations — and because the table is
// keyed on the actual four cards, suit interaction and card removal are exact
// too, not averaged across a 169-hand class.
//
// Source data: github.com/tryabin/Poker-Calculator (Apache-2.0), converted by
// scripts/build-equity-table.ts and verified against our own evaluator.

/**
 * Canonical key for a heads-up matchup.
 *
 * Equity is invariant under permuting suits, so we relabel suits in order of
 * first appearance and index the result. This collapses the 1,624,350 ordered
 * matchups onto the far smaller set of genuinely distinct ones.
 *
 * Shared by the build script and the runtime so the two can never drift.
 */
export function matchupKey(h1: number, h2: number, v1: number, v2: number): number {
  const a0 = Math.min(h1, h2), b0 = Math.max(h1, h2)
  const c0 = Math.min(v1, v2), d0 = Math.max(v1, v2)

  const map = [-1, -1, -1, -1]
  let next = 0
  const relabel = (card: number) => {
    const s = card & 3
    if (map[s] < 0) map[s] = next++
    return (card >> 2) * 4 + map[s]
  }
  // relabel in a fixed order so equivalent matchups agree
  const a = relabel(a0), b = relabel(b0), c = relabel(c0), d = relabel(d0)

  // suit ids changed, so re-sort within each hand
  const x = Math.min(a, b), y = Math.max(a, b)
  const z = Math.min(c, d), w = Math.max(c, d)
  return ((x * 52 + y) * 52 + z) * 52 + w
}

/** All 1326 two-card combinations, ascending. Index space for ranges. */
export const COMBOS: readonly (readonly [number, number])[] = (() => {
  const out: [number, number][] = []
  for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) out.push([a, b])
  return out
})()
export const NUM_COMBOS = COMBOS.length // 1326

const COMBO_INDEX = (() => {
  const ix = new Int16Array(52 * 52).fill(-1)
  COMBOS.forEach(([a, b], i) => {
    ix[a * 52 + b] = i
    ix[b * 52 + a] = i
  })
  return ix
})()

export function comboIndexOf(c1: number, c2: number): number {
  return c1 === c2 ? -1 : COMBO_INDEX[c1 * 52 + c2]
}

let keys: Int32Array | null = null
let vals: Uint16Array | null = null
let loading: Promise<void> | null = null

export const MAGIC = 0x46455131 // "FEQ1"

/** Decode the packed table. Exported so the build script can round-trip it. */
export function decodeTable(buf: ArrayBuffer): { keys: Int32Array; vals: Uint16Array } {
  const dv = new DataView(buf)
  if (dv.getUint32(0, false) !== MAGIC) throw new Error('preflop equity table: bad magic')
  const count = dv.getUint32(4, true)
  // Int32Array needs 4-byte alignment; the header is exactly 8 bytes so we're fine
  return {
    keys: new Int32Array(buf, 8, count),
    vals: new Uint16Array(buf, 8 + count * 4, count),
  }
}

const IS_NODE =
  typeof window === 'undefined' &&
  typeof (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node ===
    'string'

/**
 * Node has no origin to fetch from, so the table comes off disk instead.
 *
 * The specifier is a variable, not a literal: that keeps node:* out of the
 * client bundle (the bundler can't follow it) and out of tsc's module graph
 * (this project carries no @types/node).
 */
async function readTableFromDisk(url: string): Promise<ArrayBuffer> {
  const load = (m: string) => import(/* @vite-ignore */ m)
  const [{ readFile }, { resolve, dirname, basename }] = await Promise.all([
    load('node:fs/promises'),
    load('node:path'),
  ])
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd()

  // an explicit path wins; otherwise walk up from cwd, so the server finds the
  // table whichever directory it was launched from
  const tried: string[] = [url]
  for (let dir: string = cwd; ; dir = dirname(dir)) {
    tried.push(resolve(dir, 'public', basename(url)))
    if (dirname(dir) === dir) break
  }

  for (const p of tried) {
    try {
      const b: Uint8Array = await readFile(p)
      // copy out: Buffers sit at an offset inside a pooled ArrayBuffer, and
      // decodeTable needs a 4-byte-aligned buffer of its own
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
    } catch {
      // try the next candidate
    }
  }
  throw new Error(`preflop equity table: not found (tried ${tried.join(', ')})`)
}

/** Load and cache the table. Safe to call repeatedly. */
export function loadPreflopEquity(url = '/preflop-equity.bin'): Promise<void> {
  if (keys) return Promise.resolve()
  if (!loading) {
    const bytes = IS_NODE
      ? readTableFromDisk(url)
      : fetch(url).then(r => {
          if (!r.ok) throw new Error(`preflop equity table: HTTP ${r.status}`)
          return r.arrayBuffer()
        })
    loading = bytes
      .then(buf => {
        const t = decodeTable(buf)
        keys = t.keys
        vals = t.vals
      })
      .catch(err => {
        loading = null // let a later call retry
        throw err
      })
  }
  return loading
}

export function preflopEquityReady(): boolean {
  return keys != null
}

/**
 * Hero's equity as a percentage (0..100) against one specific villain hand.
 * Returns null when the table isn't loaded yet or the cards conflict.
 */
export function equityVsHand(h1: number, h2: number, v1: number, v2: number): number | null {
  if (!keys || !vals) return null
  if (h1 === h2 || v1 === v2 || h1 === v1 || h1 === v2 || h2 === v1 || h2 === v2) return null

  const want = matchupKey(h1, h2, v1, v2)
  let lo = 0
  let hi = keys.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const k = keys[mid]
    if (k === want) return vals[mid] / 100
    if (k < want) lo = mid + 1
    else hi = mid - 1
  }
  return null
}

/**
 * Hero's equity against a range, weighted by combo.
 *
 * Combos that clash with hero's cards are skipped rather than down-weighted —
 * that's the card-removal effect, and getting it right is most of the reason
 * to work at combo level instead of on the 169 grid.
 */
/**
 * Full 1326x1326 equity matrix as percentages, -1 where the combos clash.
 *
 * ~7MB and about a quarter second to fill, but it doesn't depend on the spot,
 * so it's built once and every equilibrium after that is pure arithmetic over
 * an array instead of a million binary searches.
 */
let matrix: Float32Array | null = null

export function equityMatrix(): Float32Array | null {
  if (matrix) return matrix
  if (!keys) return null
  const m = new Float32Array(NUM_COMBOS * NUM_COMBOS)
  for (let i = 0; i < NUM_COMBOS; i++) {
    const [h1, h2] = COMBOS[i]
    const row = i * NUM_COMBOS
    for (let j = 0; j < NUM_COMBOS; j++) {
      const [v1, v2] = COMBOS[j]
      m[row + j] =
        v1 === h1 || v1 === h2 || v2 === h1 || v2 === h2
          ? -1
          : equityVsHand(h1, h2, v1, v2) ?? -1
    }
  }
  matrix = m
  return m
}

export function equityVsRange(
  hole: [number, number],
  combos: readonly (readonly [number, number])[]
): { equity: number; combos: number } | null {
  if (!keys) return null
  let sum = 0
  let n = 0
  for (const [v1, v2] of combos) {
    const e = equityVsHand(hole[0], hole[1], v1, v2)
    if (e == null) continue
    sum += e
    n++
  }
  return n === 0 ? null : { equity: sum / n, combos: n }
}

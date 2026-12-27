// Range notation parser: "22+, A2s+, KTo+, QJs, T8s-T6s, Ax" → set of 169-grid labels / combos.
import { RANK_CHARS } from './cards'

const R = (ch: string) => RANK_CHARS.indexOf(ch)

/** All 169 labels ordered for a 13x13 grid, row-major, A high first. */
export function gridLabels(): string[][] {
  const out: string[][] = []
  for (let i = 12; i >= 0; i--) {
    const row: string[] = []
    for (let j = 12; j >= 0; j--) {
      if (i === j) row.push(RANK_CHARS[i] + RANK_CHARS[j])
      else if (i > j) row.push(RANK_CHARS[i] + RANK_CHARS[j] + 's')
      else row.push(RANK_CHARS[j] + RANK_CHARS[i] + 'o')
    }
    out.push(row)
  }
  return out
}

function addPair(set: Set<string>, r: number) {
  set.add(RANK_CHARS[r] + RANK_CHARS[r])
}
function addCombo(set: Set<string>, hi: number, lo: number, suffix: 's' | 'o' | 'both') {
  if (hi === lo) return addPair(set, hi)
  if (hi < lo) [hi, lo] = [lo, hi]
  const base = RANK_CHARS[hi] + RANK_CHARS[lo]
  if (suffix === 'both') { set.add(base + 's'); set.add(base + 'o') }
  else set.add(base + suffix)
}

export function parseRange(str: string): Set<string> {
  const set = new Set<string>()
  for (const raw of str.split(',')) {
    const tok = raw.trim()
    if (!tok) continue
    let m
    // Ax / Kx — any hand containing that rank
    if ((m = tok.match(/^([2-9TJQKA])x$/i))) {
      const hi = R(m[1].toUpperCase())
      addPair(set, hi)
      for (let lo = 0; lo < 13; lo++) if (lo !== hi) addCombo(set, hi, lo, 'both')
      continue
    }
    // pair forms: QQ, TT+, 77-22
    if ((m = tok.match(/^([2-9TJQKA])\1(\+)?$/))) {
      const r = R(m[1])
      if (m[2]) for (let x = r; x <= 12; x++) addPair(set, x)
      else addPair(set, r)
      continue
    }
    if ((m = tok.match(/^([2-9TJQKA])\1-([2-9TJQKA])\2$/))) {
      const a = R(m[1]), b = R(m[2])
      for (let x = Math.min(a, b); x <= Math.max(a, b); x++) addPair(set, x)
      continue
    }
    // non-pair: AKs, AK, A2s+, KTo+, T8s-T6s, 76s-54s
    if ((m = tok.match(/^([2-9TJQKA])([2-9TJQKA])([so])?(\+)?$/))) {
      const hi = R(m[1]), lo = R(m[2])
      const suffix = (m[3] as 's' | 'o') || 'both'
      if (m[4]) {
        // kicker from lo up to hi-1
        for (let x = lo; x < hi; x++) addCombo(set, hi, x, suffix)
      } else {
        addCombo(set, hi, lo, suffix)
      }
      continue
    }
    if ((m = tok.match(/^([2-9TJQKA])([2-9TJQKA])([so])-([2-9TJQKA])([2-9TJQKA])([so])$/))) {
      const h1 = R(m[1]), l1 = R(m[2]), h2 = R(m[4]), l2 = R(m[5])
      const suffix = m[3] as 's' | 'o'
      if (h1 === h2) {
        for (let x = Math.min(l1, l2); x <= Math.max(l1, l2); x++) addCombo(set, h1, x, suffix)
      } else {
        // connector run like 76s-54s: same gap, step down
        const gap = h1 - l1
        const from = Math.max(h1, h2), to = Math.min(h1, h2)
        for (let h = from; h >= to; h--) addCombo(set, h, h - gap, suffix)
      }
      continue
    }
    // unknown token — ignore silently (data strings are internal)
  }
  return set
}

/** Expand a label ("AKs","88","T9o") to hole-card int pairs. */
export function labelToCombos(label: string): [number, number][] {
  const hi = R(label[0]), lo = R(label[1])
  const out: [number, number][] = []
  if (hi === lo) {
    for (let s1 = 0; s1 < 4; s1++)
      for (let s2 = s1 + 1; s2 < 4; s2++) out.push([hi * 4 + s1, hi * 4 + s2])
    return out
  }
  const suited = label[2] === 's'
  for (let s1 = 0; s1 < 4; s1++)
    for (let s2 = 0; s2 < 4; s2++) {
      if (suited && s1 !== s2) continue
      if (!suited && s1 === s2) continue
      out.push([hi * 4 + s1, lo * 4 + s2])
    }
  return out
}

export function rangeToCombos(set: Set<string>): [number, number][] {
  const out: [number, number][] = []
  for (const label of set) out.push(...labelToCombos(label))
  return out
}

/** Combos in one 169-grid label: 6 for a pair, 4 suited, 12 offsuit. */
export function comboCountOf(label: string): number {
  return label.length === 2 ? 6 : label[2] === 's' ? 4 : 12
}

export function comboCount(set: Set<string>): number {
  let n = 0
  for (const label of set) n += comboCountOf(label)
  return n
}

export function rangePercent(set: Set<string>): number {
  return (comboCount(set) / 1326) * 100
}

// ——— strength order, for widening and narrowing a range from its edge ———

/**
 * All 169 starting hands, strongest first.
 *
 * Ordered by exact equity against a typical opening range (the CO chart in
 * gto.ts), NOT against a random hand. Both orderings are defensible and they
 * disagree sharply about small pairs — 22 is 86th of 169 against a random hand
 * and 46th against a raising range. This is the ordering that fits the job:
 * these ranks decide which hands enter or leave someone's *raising* range, and a
 * range that gets tighter by discarding 22 before K2s is not a tighter range,
 * it is a broken one.
 *
 * It ranks purely on equity, so it undervalues playability — T9s sits below K9o
 * here, where a real chart keeps the connector. That is the known cost of using
 * one number, and it is the right cost to pay: the range this order produces is
 * immediately fed to an equity simulation, so ranking it by equity keeps the two
 * halves of the model speaking the same language.
 *
 * Generated once (see the comment on ANALYSIS_VERSION about what invalidates
 * caches) from public/preflop-equity.bin rather than computed at load, because
 * that table is fetched asynchronously and buildReport is synchronous.
 */
export const HAND_STRENGTH_ORDER: readonly string[] = (
  'AA KK QQ JJ TT AKs AKo AQs 99 AQo AJs 88 AJo ATs 77 KQs ATo A9s 66 KJs KQo A8s 55 A7s ' +
  'A9o KTs KJo A5s A6s QJs A4s A8o 44 A3s A2s A7o KTo K9s 33 QTs A5o A6o QJo A4o K8s A3o ' +
  '22 K7s JTs A2o K6s Q9s K9o QTo K5s K4s Q8s J9s T9s K8o K3s K2s JTo K7o 98s J8s Q7s ' +
  'T8s Q6s K6o Q9o 87s Q5s 97s K5o J7s Q4s T7s 76s K4o J9o Q8o 86s Q3s T9o 65s 96s K3o ' +
  'J6s Q2s 75s J5s T6s 54s K2o 98o J8o 85s J4s Q7o T8o Q6o 95s 64s 87o J3s Q5o T5s 74s ' +
  '97o 53s T4s J2s J7o Q4o T7o 84s 76o 43s T3s 94s 86o 63s Q3o 65o 93s 96o T2s 73s 52s ' +
  'J6o 75o Q2o 92s J5o 54o T6o 83s 42s 85o 82s J4o 62s 64o 95o 32s 72s J3o T5o 74o 53o ' +
  'T4o J2o 84o 43o T3o 63o 94o 93o 73o T2o 52o 92o 83o 42o 82o 62o 32o 72o'
).split(' ')

const STRENGTH_RANK = new Map(HAND_STRENGTH_ORDER.map((l, i) => [l, i]))

/**
 * The same range, `factor` times as wide — widened from the top of what it does
 * not already hold, narrowed from its own weakest hands.
 *
 * Width is counted in combos, so it means the same thing as rangePercent: a
 * factor of 1.3 on a 20% range aims at 26% of all hands, not at 26 more labels.
 *
 * Adjustment stops rather than overshoots. Removing an offsuit label costs 12
 * combos and a suited one 4, so the last hand that would fit is often not the
 * next one down; taking it anyway would pull a stronger hand out of the range
 * than the one it skipped, which is a worse error than landing a little short of
 * the target. The result is therefore approximate by construction, and monotone,
 * which is the property that matters — more looseness never makes a range
 * narrower.
 *
 * Returns the input untouched when factor is 1, so a neutral read is not merely
 * equivalent to no adjustment but is literally the same object.
 */
export function scaleRangeWidth(base: Set<string>, factor: number): Set<string> {
  if (!Number.isFinite(factor) || factor === 1 || base.size === 0) return base
  const target = comboCount(base) * factor
  const out = new Set(base)
  let have = comboCount(base)

  if (factor > 1) {
    for (const label of HAND_STRENGTH_ORDER) {
      if (have >= target) break
      if (out.has(label)) continue
      if (have + comboCountOf(label) > target) break
      out.add(label)
      have += comboCountOf(label)
    }
  } else {
    for (let i = HAND_STRENGTH_ORDER.length - 1; i >= 0 && out.size > 1; i--) {
      const label = HAND_STRENGTH_ORDER[i]
      if (!out.has(label)) continue
      if (have - comboCountOf(label) < target) break
      out.delete(label)
      have -= comboCountOf(label)
    }
  }
  return out
}

/**
 * A range back as notation, strongest first.
 *
 * Every label is written out individually rather than re-compressed to "22+,
 * A2s+" shorthand: an adjusted range has ragged edges that the shorthand cannot
 * express without rounding them off, and parseRange reads a bare label list
 * exactly as happily.
 */
export function rangeToString(set: Set<string>): string {
  return [...set]
    .sort((a, b) => (STRENGTH_RANK.get(a) ?? 999) - (STRENGTH_RANK.get(b) ?? 999))
    .join(', ')
}

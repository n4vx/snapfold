// Advice sentences are generated in gto.ts and cached to disk as finished
// strings, so by the time anything renders them the amounts are characters, not
// numbers — which is why they used to sit in a bb sentence quoting raw chips
// while every panel around them followed the units toggle.
//
// Rather than restructure `detail` into typed parts (a cache-schema change for
// the sake of two lines out of twenty-five), the generator leaves a token and
// whoever renders it supplies the formatting. The cache still stores plain
// strings; the numbers survive as numbers until they reach a formatter.

/** Chips, verbatim from the hand history — the renderer decides the units. */
const AMOUNT = /\{amt:(-?\d+(?:\.\d+)?)\}/g

/** Emit an amount for later formatting. Used by gto.ts when building advice. */
export function amountToken(chips: number): string {
  return `{amt:${chips}}`
}

/**
 * Replace every token with `fmt(chips)`. Text without tokens passes through
 * untouched, so this is safe to run over every line.
 */
export function resolveAmounts(line: string, fmt: (chips: number) => string): string {
  return line.replace(AMOUNT, (_, n) => fmt(Number(n)))
}

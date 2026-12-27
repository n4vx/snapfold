// What things cost, for the admin page. Estimates: the bill is the provider's.
//
// Prices are dollars per million tokens, from
// https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-26).
// Only the models the coach can be set to run. A model missing here costs
// "unknown", never zero: a price nobody looked up must not read as free.
const PER_MTOK: Record<string, { input: number; cacheWrite: number; cacheRead: number; output: number }> = {
  'claude-sonnet-5': { input: 2, cacheWrite: 2.5, cacheRead: 0.2, output: 10 },
  'claude-sonnet-5-5': { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  'claude-sonnet-5-6': { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  'claude-opus-5-5': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  'claude-opus-5-6': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
}

export interface Tokens {
  /** Input that was neither read from nor written to the cache. */
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

export function coachCostUsd(model: string, t: Tokens): number | null {
  const p = PER_MTOK[model]
  if (!p) return null
  return (t.input * p.input + t.cacheWrite * p.cacheWrite + t.cacheRead * p.cacheRead + t.output * p.output) / 1e6
}

/**
 * The solver service, per second: 16 cores and 8 GiB at Modal's prices
 * (https://modal.com/pricing, read 2026-12-26), plus the 10 seconds a container
 * stays up after a solve. Same numbers as modal/solver_app.py: SOLVE_CPU,
 * SOLVE_MEMORY_MB, scaledown_window — change them together.
 */
const SOLVE_USD_PER_SECOND = 16 * 0.0000131 + 8 * 0.00000222
const SOLVE_IDLE_SECONDS = 10
export const solveCostUsd = (solves: number, ms: number): number =>
  (ms / 1000 + solves * SOLVE_IDLE_SECONDS) * SOLVE_USD_PER_SECOND

/** What the free plans include (neon.com/pricing, modal.com/pricing, read 2026-12-26). */
export const FREE = { databaseBytes: 1024 ** 3, solverUsdPerMonth: 30 }

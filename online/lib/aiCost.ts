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

/**
 * Grading, per hour of server time: one CPU and 2 GB at Vercel's prices for the
 * region the functions run in (read from the plan 2026-12-28). A little high on
 * purpose: Vercel bills only the time the CPU is busy. It comes out of the $20
 * of use the Pro plan includes each month before it costs anything more.
 */
const GRADE_USD_PER_HOUR = 0.128 + 2 * 0.0106
export const gradeCostUsd = (ms: number): number => (ms / 3_600_000) * GRADE_USD_PER_HOUR

/** Neon's price for keeping a GB for a month (the Launch plan, 2026-12-28). Its running time is billed on top. */
export const DATABASE_USD_PER_GB_MONTH = 0.35

/** What Modal gives free each month (modal.com/pricing, read 2026-12-26). */
export const FREE = { solverUsdPerMonth: 30 }

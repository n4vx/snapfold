// Does a serverless function get the shared poker engine, compiled at build time?
//
// This is the one unknown the whole hosted version rests on. Everything else —
// storage, auth, import — is ordinary work, but if a function cannot import
// `src/lib` then the alternative is a second copy of the engine, and a second
// copy of the engine is the thing this project will not do.
//
// Answered by deploying it rather than by reasoning about it. The route does real
// work with the real engine: parses a hand-history block with the real parser,
// evaluates a real seven-card hand, and reads a chart.
//
// Deliberately unauthenticated and deliberately holding no history: it exists to
// be hit before there is a lock on the door, and it must stay safe to leave
// public afterwards.
import { evaluate7, categoryOf, CAT_NAMES } from '../../src/lib/evaluator'
import { cardToInt } from '../../src/lib/cards'
import { openRangeFor, describeRangePct, chartPosition } from '../../src/lib/gto'
import { ANALYSIS_VERSION } from '../../src/lib/analysisCache'
import { parseHandFile, SITE_PREFIX } from '../../server/parser.mjs'

/** A minimal, self-contained hand. Not from his history — invented for this check. */
const SAMPLE = `Winamax Poker - Tournament "CYGNUS" buyIn: 0.90€ + 0.10€ level: 3 - HandId: #4910140755878585425-30-1785535405 - Holdem no limit (10/20/40) - 2026/07/31 20:03:25 UTC
Table: 'CYGNUS(1149454713)#0' 6-max (real money) Seat #3 is the button
Seat 1: alice (2000)
Seat 2: bob (2000)
Seat 3: hero (2000)
*** ANTE/BLINDS ***
alice posts small blind 20
bob posts big blind 40
Dealt to hero [Qs 5c]
*** PRE-FLOP ***
hero folds
alice folds
*** SUMMARY ***
Total pot 100
`

export default function handler(_req: unknown, res: any) {
  // Reported rather than thrown. A function that throws returns
  // FUNCTION_INVOCATION_FAILED and nothing else — no message, no stack, no line —
  // which is the least useful thing a health check could possibly do.
  try {
    const checks: Record<string, unknown> = {}

    const { hands } = parseHandFile(SAMPLE, 'health.txt')
    checks.parser = {
      hands: hands.length,
      id: hands[0]?.id,
      idIsRoomHandNumber: hands[0]?.id === `${SITE_PREFIX}:4910140755878585425-30-1785535405`,
    }

    const board = ['Ah', 'Kd', 'Qc', 'Js', 'Th'].map(cardToInt)
    const hole = ['Qs', '5c'].map(cardToInt)
    checks.evaluator = CAT_NAMES[categoryOf(evaluate7([...hole, ...board]))]

    checks.charts = {
      sixMaxUTG: describeRangePct(openRangeFor('UTG', 6)!),
      eightMaxUTG: describeRangePct(openRangeFor('UTG', 8)!),
      sixMaxUTGResolvesTo: chartPosition('UTG', 6),
    }

    checks.analysisVersion = ANALYSIS_VERSION
    checks.node = process.version

    res.setHeader('content-type', 'application/json')
    res.status(200).end(JSON.stringify({ ok: true, checks }, null, 2))
  } catch (err: any) {
    res.setHeader('content-type', 'application/json')
    res.status(500).end(
      JSON.stringify({ ok: false, error: err?.message ?? String(err) }, null, 2)
    )
  }
}

// What does the second range model change? Read-only, both models.
//
// v2 (src/lib/rangeLine.ts) reads a postflop bettor from his whole line —
// preflop action, earlier bets, the size of this one — where v1 reads him from
// the board alone. Both are graded on the server and stored apart; this puts
// them side by side for his most recent hands, so the difference can be judged
// on real spots. v2 is what the site shows now; this is how a change to either
// model gets judged before it is published.
//
//   node scripts/compare-models.mjs [--recent 200] [--out result.json] [--base URL]
//
// Grade both first: `node scripts/grade-online.mjs --recent 200 --model v1`
// and the same with `--model v2`. A file graded under only one model is reported, not
// guessed at.
//
// For every decision where v2 had something to say (hero facing a postflop bet
// or raise): the verdict before and after, whether the advice moved, the
// equity against the range under each, v2's breakdown of the range, the pot in
// big blinds, and a link to the spot in the replayer. Changes nothing anywhere.
import fs from 'node:fs'

import { arg, BASE, needBase, post, recentHands } from './snapfoldApi.mjs'

const RECENT = Math.max(1, Number(arg('recent', 200)) || 200)
const OUT = arg('out')
const SITE = needBase()

/** Same rule as gameOf in src/lib/gameFormat.ts — the game the link must open on. */
const gameOf = h => (h.gameType !== 'tournament' ? 'cash' : /expresso/i.test(h.tournamentName ?? '') ? 'expresso' : 'mtt')

const linkTo = (h, step) =>
  `${SITE}/#/replayer/${encodeURIComponent(h.id)}/${step}?scope=all&game=${gameOf(h)}`

const r3 = x => (x == null ? null : Math.round(x * 1000) / 1000)

async function call(payload) {
  const { status, body } = await post('/api/grade', payload)
  return { status, body }
}

const hands = await recentHands(RECENT)
const plan = await call({ model: 'v1', action: 'plan' })
if (plan.status !== 200) {
  console.error(`plan failed: ${plan.body?.error ?? plan.status}`)
  process.exit(1)
}
const known = [...plan.body.files.map(f => f.file), ...plan.body.outside, ...plan.body.orphans]
const keysFor = name => known.filter(k => k === name || k.slice(k.indexOf('/') + 1) === name)

/** One model's stored reports for the files holding these hands, merged. */
async function reportsFor(model, files) {
  const out = {}
  const missing = []
  for (const file of files) {
    const res = await call({ model, action: 'export', file })
    if (res.status === 404) {
      missing.push(file)
      continue
    }
    if (res.status !== 200) throw new Error(`${model} export of ${file} failed: ${res.body?.error ?? res.status}`)
    Object.assign(out, res.body.hands ?? {})
  }
  return { reports: out, missing }
}

const files = [...new Set(hands.flatMap(h => keysFor(h.file)))]
console.log(`Comparing v1 and v2 on his last ${hands.length} hands · ${files.length} file(s) · ${BASE}\n`)
const v1 = await reportsFor('v1', files)
const v2 = await reportsFor('v2', files)
for (const [model, r] of [['v1', v1], ['v2', v2]]) {
  if (r.missing.length) console.log(`  ! not graded under ${model}: ${r.missing.join(', ')}`)
}

const perHand = []
const total = {
  hands: hands.length,
  handsGradedBoth: 0,
  decisions: 0,
  v2Decisions: 0,
  verdictChanged: 0,
  adviceChanged: 0,
  verdictMoves: {},
  equityShiftSum: 0,
  equityShiftN: 0,
}

for (const h of hands) {
  const a = v1.reports[h.id]
  const b = v2.reports[h.id]
  if (!a || !b) continue
  total.handsGradedBoth++
  const rows = []
  for (const d1 of a.decisions ?? []) {
    total.decisions++
    const d2 = (b.decisions ?? []).find(x => x.step === d1.step)
    if (!d2 || !d2.rangeV2) continue
    total.v2Decisions++
    const verdictChanged = d1.verdict !== d2.verdict
    const adviceChanged = d1.advice?.tone !== d2.advice?.tone || d1.advice?.headline !== d2.advice?.headline
    const shift = d1.equityVsRange != null && d2.equityVsRange != null ? d2.equityVsRange - d1.equityVsRange : null
    if (verdictChanged) {
      total.verdictChanged++
      const k = `${d1.verdict} → ${d2.verdict}`
      total.verdictMoves[k] = (total.verdictMoves[k] ?? 0) + 1
    }
    if (adviceChanged) total.adviceChanged++
    if (shift != null) {
      total.equityShiftSum += shift
      total.equityShiftN++
    }
    rows.push({
      step: d1.step,
      street: d1.street,
      action: d1.actionType,
      potBB: h.bb ? Math.round((d1.pot / h.bb) * 10) / 10 : null,
      price: d1.toCall > 0 ? r3(d1.toCall / (d1.pot + d1.toCall)) : null,
      verdict: { v1: d1.verdict, v2: d2.verdict, changed: verdictChanged },
      advice: {
        v1: { tone: d1.advice?.tone, headline: d1.advice?.headline },
        v2: { tone: d2.advice?.tone, headline: d2.advice?.headline },
        changed: adviceChanged,
      },
      equityVsRange: { v1: r3(d1.equityVsRange), v2: r3(d2.equityVsRange), shift: r3(shift) },
      rangeV2: d2.rangeV2,
      link: linkTo(h, d1.step),
    })
  }
  if (rows.length) perHand.push({ id: h.id, file: h.file, timestamp: h.timestamp, game: gameOf(h), decisions: rows })
}

const summary = {
  ...total,
  meanEquityShift: total.equityShiftN ? r3(total.equityShiftSum / total.equityShiftN) : null,
}
delete summary.equityShiftSum
delete summary.equityShiftN

const pct = x => (x == null ? '—' : `${(x * 100).toFixed(0)}%`)
for (const h of perHand) {
  for (const d of h.decisions) {
    if (!d.verdict.changed && !d.advice.changed) continue
    const rv = d.rangeV2
    console.log(
      `${h.id} ${d.street} ${d.action} · pot ${d.potBB}bb · price ${pct(d.price)}\n` +
        `    verdict ${d.verdict.v1} → ${d.verdict.v2}` +
        `${d.advice.changed ? ` · advice ${d.advice.v1.tone} → ${d.advice.v2.tone}` : ''}` +
        ` · vs range ${pct(d.equityVsRange.v1)} → ${pct(d.equityVsRange.v2)}\n` +
        `    ${rv.preflop}; ${rv.line} · width ${rv.widthByStreet.map(w => `${w.street} ${pct(w.width)}`).join(' → ')}` +
        ` · ${pct(rv.strong)} strong / ${pct(rv.medium)} medium / ${pct(rv.draws)} draws / ${pct(rv.bluff)} bluffs\n` +
        `    ${d.link}`
    )
  }
}

console.log(
  `\n${summary.handsGradedBoth}/${summary.hands} hands graded under both · ${summary.decisions} decisions, ` +
    `${summary.v2Decisions} facing a postflop bet (where v2 applies)\n` +
    `verdict changed on ${summary.verdictChanged}, advice on ${summary.adviceChanged} · ` +
    `mean equity-vs-range shift ${summary.meanEquityShift == null ? '—' : `${(summary.meanEquityShift * 100).toFixed(1)} points`}`
)
for (const [k, n] of Object.entries(summary.verdictMoves).sort((x, y) => y[1] - x[1])) console.log(`  ${k}: ${n}`)

if (OUT) {
  fs.writeFileSync(
    OUT,
    JSON.stringify({ at: new Date().toISOString(), base: BASE, recent: RECENT, summary, hands: perHand, missing: { v1: v1.missing, v2: v2.missing } }, null, 2)
  )
  console.log(`\nWritten to ${OUT}`)
}

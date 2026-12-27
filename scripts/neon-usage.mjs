// How much the database has been awake this billing period, and what that costs.
//
// Read-only. It changes no setting: the database's size and sleep timer are his
// to decide, in the Neon console. It exists because he moved to Neon's
// pay-as-you-go Launch plan after the free project was suspended (October 2026),
// and asked to track spending — on Launch the hourly history endpoint is a
// Scale-plan feature, and the project's own counters lag, so the most direct
// record is the compute's wake/sleep log: billed time is the time it was awake.
//
//   node scripts/neon-usage.mjs
//
// Needs the Neon CLI signed in (`neon login`, run once by him). The CLI wants
// Node ≥ 22.20, so NEON_NODE can point at a newer node binary if the system's is
// older.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const env = Object.fromEntries(
  fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8')
    .split('\n')
    .map(l => l.match(/^([A-Z_]+)="?([^"\n]*)"?$/))
    .filter(Boolean)
    .map(m => [m[1], m[2]])
)
const PROJECT = env.NEON_PROJECT_ID
if (!PROJECT) throw new Error('NEON_PROJECT_ID missing from .env.local')

/** Launch-plan prices, from the plan screen he accepted (October 2026). */
const PER_CU_HOUR = 0.106
const PER_GB_MONTH = 0.35

const nodeDir = process.env.NEON_NODE ? path.dirname(process.env.NEON_NODE) : null
const neon = route => {
  const out = execFileSync('npx', ['-y', 'neon@latest', 'api', route], {
    encoding: 'utf8',
    env: nodeDir ? { ...process.env, PATH: `${nodeDir}:${process.env.PATH}` } : process.env,
  })
  return JSON.parse(out.slice(out.indexOf('{')))
}

const { project } = neon(`/projects/${PROJECT}`)
const { endpoints } = neon(`/projects/${PROJECT}/endpoints`)
const { operations } = neon(`/projects/${PROJECT}/operations?limit=500`)

const periodStart = new Date(project.consumption_period_start)
const now = new Date()

// Awake intervals inside this period, from start_compute / suspend_compute.
const events = operations
  .filter(o => o.status === 'finished' && (o.action === 'start_compute' || o.action === 'suspend_compute'))
  .map(o => ({ at: new Date(o.created_at), up: o.action === 'start_compute' }))
  .sort((a, b) => a.at - b.at)
let awakeMs = 0
let upSince = null
// A compute already running when the period began counts from the period start.
const before = events.filter(e => e.at < periodStart).at(-1)
if (before?.up) upSince = periodStart
for (const e of events.filter(e => e.at >= periodStart)) {
  if (e.up && !upSince) upSince = e.at
  if (!e.up && upSince) { awakeMs += e.at - upSince; upSince = null }
}
const stillUp = endpoints.some(e => e.current_state === 'active')
if (upSince && stillUp) awakeMs += now - upSince

const hours = awakeMs / 3_600_000
const minCu = Math.min(...endpoints.map(e => e.autoscaling_limit_min_cu))
const maxCu = Math.max(...endpoints.map(e => e.autoscaling_limit_max_cu))
const storageGb = (project.synthetic_storage_size ?? 0) / 1e9
const daysInPeriod = (new Date(project.consumption_period_end) - periodStart) / 86_400_000
const storageCost = storageGb * PER_GB_MONTH * Math.min(1, (now - periodStart) / 86_400_000 / daysInPeriod)
const usd = n => `$${n.toFixed(n < 1 ? 3 : 2)}`

console.log(`Neon project ${project.name} · billing period from ${periodStart.toISOString().slice(0, 16)}Z`)
console.log(`  awake this period:   ${hours.toFixed(2)} h  (now ${stillUp ? 'awake' : 'asleep'})`)
console.log(`  size setting:        ${minCu}–${maxCu} CU, sleeps after ${endpoints[0]?.suspend_timeout_seconds || 300}s idle`)
console.log(`  compute cost so far: ${usd(hours * minCu * PER_CU_HOUR)} at ${minCu} CU` +
  (maxCu > minCu ? ` · at most ${usd(hours * maxCu * PER_CU_HOUR)} if it ran at ${maxCu} CU the whole time` : ''))
console.log(`  storage:             ${(storageGb * 1000).toFixed(0)} MB → ${usd(storageCost)} so far`)
if (project.compute_time_seconds || project.data_transfer_bytes) {
  console.log(`  Neon's own counters: ${(project.compute_time_seconds / 3600).toFixed(2)} compute-h, ` +
    `${(project.data_transfer_bytes / 1e6).toFixed(1)} MB transferred`)
} else {
  console.log(`  Neon's own counters have not updated yet (they lag); the console's Billing page is the final word.`)
}

// One statistic against the band a reg plays it in — the shape that answers "is
// this number bad", which the number alone never does.
interface Props {
  label: string
  /** What the acronym measures, in words — see lib/statNames.ts. */
  meaning: string
  /** The raw number, on the same axis as the band. */
  value: number
  /** How to show it — "39.1%", "9.00". */
  display: string
  /** The reg band, inclusive. */
  lo: number
  hi: number
  /** The visible range of the track, so every stat gets a sensible scale. */
  axis: [number, number]
  /** What the band is, in words: "regs 22–26%". */
  note: string
  /** Words for being above or below the band — "loose", "tight". */
  over?: string
  under?: string
  /**
   * Whether the marker is allowed to grade you.
   *
   * Below a few hundred hands these numbers are noise, and colouring W$SD red
   * off two showdowns is not a leak, it is a rounding error with an opinion.
   */
  graded: boolean
}

/**
 * One stat against the band regs sit in.
 *
 * The number on its own never said whether 39% was a little loose or a lot —
 * that lived in "regs: 22–26" set in grey at 11px beside it, which is a thing
 * you read only if you already know what it means.
 */
export default function StatBand({
  label, meaning, value, display, lo, hi, axis, note, over, under, graded,
}: Props) {
  const [min, max] = axis
  const span = max - min || 1
  // Held a hair inside the track so a marker at either extreme is still a
  // whole marker rather than half of one bleeding off the end.
  const pc = (v: number) => Math.max(0.6, Math.min(99.4, ((v - min) / span) * 100))

  const width = hi - lo || 1
  const dist = value < lo ? lo - value : value > hi ? value - hi : 0
  const state = !graded || dist === 0 ? '' : dist > width * 1.5 ? 'far' : 'off'

  const word = dist === 0 ? null : value > hi ? over : under
  const full = word && graded ? `${note} · ${word}` : note

  return (
    <div className="ledger-row">
      <div className="lr-k">
        <span className="lr-label">{label}</span>
        <span className="lr-meaning">{meaning}</span>
      </div>
      <div className={`lr-v ${state === 'far' ? 'lr-flag' : ''}`}>{display}</div>
      <div className="band" role="img" aria-label={`${label}, ${meaning}: ${display}, ${note}`}>
        <span className="band-ok" style={{ left: `${pc(lo)}%`, right: `${100 - pc(hi)}%` }} />
        <span className={`band-you ${state}`} style={{ left: `${pc(value)}%` }} />
      </div>
      <div className="lr-note">{full}</div>
    </div>
  )
}

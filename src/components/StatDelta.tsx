// A stat beside what it was coming in — the delta is the point, not the value.
//
// A VPIP of 31% says nothing on its own and a great deal against 24% coming in.
// Lifted out of NightReport because the tournament report needed the same row and
// copying it is how two pages start disagreeing about what counts as a thin
// sample.

/**
 * Below this, a percentage is arithmetic rather than a finding.
 *
 * A WTSD of 75% off 29 hands is four showdowns. Printed in the same weight as a
 * 300-hand figure it reads as a finding, and the delta beside it reads as a
 * trend — so the numbers get dimmed and the delta withheld entirely. The coach
 * has always said "that is a direction, not a verdict"; the page said the
 * opposite by showing it in full confidence.
 */
export const THIN_HANDS = 100

const n1 = (v: number | null | undefined) =>
  v == null || !Number.isFinite(v) ? '—' : (Math.round(v * 10) / 10).toFixed(1)

export default function StatDelta({
  stat,
  now,
  was,
  unit = '%',
  better,
  hands,
  deltaFloor,
}: {
  stat: { label: string; meaning: string }
  now: number
  was: number | null
  unit?: string
  better?: 'up' | 'down'
  /** Sample this stat was read over. */
  hands: number
  /**
   * Below this many hands, the delta is withheld rather than dimmed.
   *
   * Defaults to THIN_HANDS — a night withholds what it considers thin, which is
   * the behaviour it has always had.
   *
   * A tournament passes 0: it shows the delta whatever the sample, because a
   * tournament has no typical length. They run from three hands to a hundred and
   * sixty-nine, and any cut-off picked for them is a guess about how deep he ran.
   * The sample is on the row and in the note; that is the honest way to say
   * "small", rather than deciding on his behalf that he cannot see it.
   */
  deltaFloor?: number
}) {
  const thin = hands < THIN_HANDS
  const hide = hands < (deltaFloor ?? THIN_HANDS)
  const delta = was == null ? null : now - was
  const good = delta == null || !better ? null : better === 'up' ? delta > 0 : delta < 0
  const why = thin ? `${hands} hands — too few to read this as a change` : undefined
  return (
    <tr>
      <td>
        <span className="sx-stat">{stat.label}</span>
        <span className="sx-stat-meaning">{stat.meaning}</span>
      </td>
      <td className={`num ${thin ? 'muted' : 'hi'}`} title={why}>{n1(now)}{unit}</td>
      <td className="num muted">{was == null ? '—' : `${n1(was)}${unit}`}</td>
      <td
        className={`num ${hide || delta == null ? 'muted' : good == null ? '' : good ? 'pos' : 'neg'}`}
        title={why}
      >
        {delta == null ? '' : hide ? '·' : `${delta >= 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)}`}
      </td>
    </tr>
  )
}

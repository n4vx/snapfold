// Who "hero" is, when hero has had more than one name.
//
// Renaming a Winamax account rewrites the name in every hand history written
// after the rename, and leaves the earlier ones alone. Both names are the same
// person, so anything that asks "did I play this hand" has to accept the whole
// set — a single-string test silently halves the sample at the rename, and
// silently is the bad part: the stats stay plausible, they just stop being about
// all of you.
//
// Inside a hand there is no ambiguity and no need for this: `hand.heroName` is
// whatever the "Dealt to" line said, which is the name hero was using that day,
// and it is the name his actions carry.
import type { Hand } from './types'

/** One name, several names, or none — whatever the caller happens to hold. */
export type HeroRef = string | readonly string[] | null | undefined

export function heroAliases(hero: HeroRef): Set<string> {
  if (!hero) return new Set()
  return new Set(typeof hero === 'string' ? [hero] : hero)
}

/**
 * The name hero used in this hand, or null when it is not one of his.
 *
 * An empty alias set means "no hero known" and matches nothing, which is the
 * safe direction: an empty dashboard is obviously wrong, whereas a dashboard
 * built from every player at the table looks fine and is nonsense.
 */
export function heroIn(hand: Hand, aliases: Set<string>): string | null {
  const name = hand.heroName
  return name && aliases.has(name) ? name : null
}

// What the acronyms actually mean.
//
// VPIP, PFR, WTSD and W$SD are the vocabulary of a tracker, not of a person
// learning the game, and the app printed them bare on two different screens
// with nothing to say what they measured. One list, so the two screens cannot
// explain the same stat differently.
//
// The wording is deliberately what you would say out loud rather than the
// textbook expansion: "voluntarily put money in pot" is the phrase the letters
// stand for, and it is no use at all to someone wondering what the number is.

export interface StatName {
  label: string
  /** One clause, lowercase, readable straight after the label. */
  meaning: string
}

export const STAT: Record<'vpip' | 'pfr' | 'threeBet' | 'wtsd' | 'wsd' | 'af', StatName> = {
  vpip: { label: 'VPIP', meaning: 'hands you chose to put money in' },
  pfr: { label: 'PFR', meaning: 'hands you raised before the flop' },
  threeBet: { label: '3-bet', meaning: 'how often you re-raised a raiser' },
  wtsd: { label: 'WTSD', meaning: 'hands you carried to showdown' },
  wsd: { label: 'W$SD', meaning: 'showdowns you won' },
  af: { label: 'Aggression', meaning: 'bets and raises per call' },
}

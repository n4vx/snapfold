// What each coded lesson teaches, as plain words the coach can quiz him on.
//
// The six lessons in src/lessons are React components that compute their own
// figures, so the coach cannot read them — and a quiz on "Raise or fold" needs
// to know what that page actually teaches, or it quizzes him on whatever the
// model thinks the title means. This is the page's argument, section by
// section, with no figures in it: the lessons compute theirs from his hands,
// and a number frozen here would be the stale one the coach then marks him
// against.
//
// Here rather than beside the lessons because the engine bundles (the coach's
// in server/coach/data.mjs, the hosted one in online/lib/engine.ts, the tests'
// in test/helpers/engine.mjs) are cached on the contents of src/lib — an edit
// under src/lessons would leave the coach reading last week's outline.
//
// Keyed by the lesson id in src/lessons/index.ts. A lesson without an entry
// here can still be quizzed; the coach just teaches from the title and says so.

export interface LessonOutline {
  title: string
  /** The ideas the page teaches, in the order it teaches them. */
  ideas: string[]
}

export const LESSON_OUTLINES: Record<string, LessonOutline> = {
  'raise-or-fold': {
    title: 'Raise or fold',
    ideas: [
      'A limp gives up three things: the pots a raise would have won without a flop, knowing where you stand after the flop, and the lead.',
      'A limp tells the table your hand is weak, because strong hands raise; a decent opponent can play well against you without seeing your cards.',
      'VPIP is how often you put money in voluntarily; PFR is how often you raised. The gap between them is your limping and calling.',
      'The rule: if a hand is good enough to play, raise it; if not, fold it. The one exception is a very short stack, where it becomes shove or fold.',
      'Expect VPIP to fall when you stop: fewer pots, played with the lead, against fewer opponents, and some won without a flop.',
    ],
  },
  'how-much-to-raise': {
    title: 'How much to raise',
    ideas: [
      'With antes in, a min-raise is standard: it risks little to win the dead money, and raising bigger buys no extra folds against anyone paying attention.',
      'Add a big blind for every limper, or fold; a min-raise over limpers gets called by everyone and leaves you the aggressor with none of its benefits.',
      'Size up a little before the antes start and from the small blind; when short, the choice stops being how much and becomes shove or fold.',
      'Never let your hand move the size: raising bigger with strong hands is a tell everyone reads eventually.',
    ],
  },
  bluffing: {
    title: 'When a bluff works',
    ideas: [
      'Ask two questions in order: will this player ever fold, and do I have enough chips to make folding hurt?',
      'The price you offer is what he calls divided by the pot after he calls; a bigger bet makes his call harder but means your bluff must work more often.',
      'Against a player who calls too much, every bluff is a donation; beat him by betting your good hands, and thinner ones, for value.',
      'Leverage is a stack size, not an attitude: a short stack cannot bluff a big pot. Look at what he has to call, not at what you put in.',
      'Before you bluff, name the hand he folds. If you cannot, check and give up instead.',
    ],
  },
  'calling-a-raise': {
    title: 'Calling a raise',
    ideas: [
      'A raiser has already told you his range is stronger than a random hand.',
      'Domination is the specific problem: one big card with a small one (an ace with a six) pairs and is still beaten by the raiser\'s better kicker.',
      'Calling keeps the raiser\'s advantage and adds nothing; you are out of position, without the lead, against a stronger range.',
      'Raise or fold applies here too: reraise hands you genuinely like; call only in position, with hands that play well after the flop, at a good price.',
      'Dominated calls show up three streets later as showdowns lost; fix the call and the showdown problem goes away with it.',
    ],
  },
  'where-you-sit': {
    title: 'Where you sit',
    ideas: [
      'Position is acting last, every street; it is the largest free edge in poker. The blinds are meant to lose, the question is whether they lose more than what you posted.',
      'The small blind is where the money goes: playing it rather than folding it costs more than the seat itself.',
      'The half-blind discount is a trap: what it buys is every street of the hand out of position.',
      'From the small blind, raise or fold, and fold most of it; a hand played out of position must be clearly better than one you would play in position.',
    ],
  },
  'counting-outs': {
    title: 'Counting outs',
    ideas: [
      'An out is a card still to come that gives you the best hand.',
      'With roughly fifty unseen cards, each out is worth about two percent on the next card.',
      'Multiply your outs by twice the number of cards still to come to estimate how often you hit.',
      'Compare that chance with the price you are getting to decide whether a call is close.',
      'Outs lie when some of them also improve your opponent, or when hitting still leaves you second best.',
      'Preflop, three cards come at once, and even big unpaired hands miss the flop most of the time.',
    ],
  },
}

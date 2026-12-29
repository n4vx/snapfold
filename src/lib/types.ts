// The shapes the parser produces, and everything downstream reads.
//
// One definition, imported by the browser, the server, the coach and the tests —
// so "what a Hand is" cannot drift between them. server/parser.mjs is the only
// thing that constructs these; it is JavaScript, so this file is the contract it
// is held to rather than a type it satisfies.
/** What a hand is counted in: chips at a tournament, the room's money at a cash table. */
export type Currency = 'chips' | '€' | '$'

export type Street = 'blinds' | 'preflop' | 'flop' | 'turn' | 'river' | 'showdown'

export interface HandAction {
  street: Street
  type: 'ante' | 'sb' | 'bb' | 'fold' | 'check' | 'call' | 'bet' | 'raise'
  player: string
  amount?: number
  to?: number
  allIn?: boolean
  oop?: boolean
}

export interface Seat {
  seat: number
  name: string
  stack: number
  bounty: number | null
}

export interface Hand {
  /**
   * `<site>:<the room's own hand number>` — identity, and stable across
   * re-imports, renamed files and re-parses. See parseHandBlock in parser.mjs.
   */
  id: string
  /** Which room it came from. Hand numbers are only unique within one. */
  site: string
  /** Where it sits on disk: a location, not an identity. Still what orders it. */
  file: string
  index: number
  gameType: 'tournament' | 'cashgame'
  tournamentName: string | null
  buyIn: string | null
  level: number | null
  handId: string
  ante: number
  sb: number
  bb: number
  currency: Currency
  timestamp: string
  tableName: string
  maxSeats: number
  buttonSeat: number
  seats: Seat[]
  heroName: string | null
  heroCards: string[] | null
  board: string[]
  actions: HandAction[]
  showdown: { player: string; cards: string[]; desc: string | null }[]
  winners: { player: string; amount: number }[]
  totalPot: number | null
  rake: number
  /**
   * Cash only: money the room dropped into the pot before the blinds, in €.
   * Winamax Escape tables do this at random — 5 to 125 big blinds on about one
   * hand in eight. Dead money, nobody's bet, and the winner's result includes
   * it, so a big win here may be a bonus rather than a hand well played. Zero
   * or absent means none.
   */
  escapePot?: number
  /** Cash only: the room's name for the format — `ESCAPE`, `CashGame`. */
  cashVariant?: string | null
  /** GGPoker only: the room's tournament number, which pairs hands with their result. */
  tournamentId?: string | null
  /**
   * GGPoker and CoinPoker cash only: the biggest straddle, as a total. The price to enter was this
   * and not `bb`, so no preflop chart or push/fold solve describes the hand.
   */
  straddle?: number
  /** GGPoker and CoinPoker only: uncalled bets handed back. Not winnings, and not in totalPot. */
  returned?: { player: string; amount: number }[]
  /** GGPoker and CoinPoker only: all-in insurance. Money received, or (negative) the fee paid out of a win. */
  cashouts?: { player: string; amount: number }[]
  /** GGPoker and CoinPoker only: the second and third boards of a hand run more than once. `board` is the first. */
  otherBoards?: string[][]
}

/**
 * One buy-in, as Winamax described it when that run of the tournament ended.
 *
 * A summary FILE can hold several of these — he busts a re-entry event, buys in
 * again, and a second whole summary is appended to it. See the header of
 * server/parser.mjs's parseTournamentSummary, and lib/tournamentEntry.ts for the
 * matching split on the hands side.
 */
export interface TournamentSummaryEntry {
  /** 1-based, in the order he played them. Matches TournamentEntry.life. */
  life: number
  buyInTotal: number
  buyInText: string | null
  /** How many had registered by the time this run of it ended. */
  registered: number | null
  prizepool: number | null
  finishPlace: number | null
  winnings: number
  bounty: number
  net: number
}

export interface TournamentSummary {
  file: string
  /** Absent on Winamax's. */
  site?: string
  name: string
  tournamentId: string | null
  player: string | null
  /** Every buy-in summed — what the tournament cost him, not what one go cost. */
  buyInTotal: number
  buyInText: string | null
  registered: number | null
  mode: string | null
  type: string | null
  speed: string | null
  prizepool: number | null
  started: string | null
  /** The last run's, because that is how the tournament ended for him. */
  finishPlace: number | null
  winnings: number
  bounty: number
  net: number
  /**
   * One per buy-in, oldest first. Always at least one.
   *
   * Optional only because a payload uploaded before this existed has none;
   * read it through `summaryEntries` in lib/tournamentEntry.ts, which falls
   * back to the file-level figures rather than showing nothing.
   */
  entries?: TournamentSummaryEntry[]
}

export interface HistoryData {
  dirs: string[]
  hands: Hand[]
  tournaments: TournamentSummary[]
  /** The alias hero plays under now. Display only — never filter on it alone. */
  heroName: string | null
  /**
   * Every alias hero has played under, most recent first. Renaming a Winamax
   * account changes the name in the hand histories from that day on, so any
   * "was this my hand" test has to accept all of them or half the history stops
   * counting.
   */
  heroNames: string[]
}

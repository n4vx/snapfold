// CoinPoker's Mac app keeps no hand histories, but its log holds every message the
// table received. This turns that log into the text CoinPoker emails when hands are
// downloaded from PokerIntel, so one parser reads both (server/coinPokerParser.mjs)
// and the same hand sent both ways is one hand.
//
// It runs inside the Mac app (JavaScriptCore), and in test/coinpokerLog.test.mjs. So:
// plain script, no imports, nothing from Node or a browser.
//
// The log also holds chat, balances and account details. Nothing leaves this file but
// the hands the player was dealt into, and other players' names are replaced by a code
// that changes every hand, which is what CoinPoker's own download does.
//
// What the log does not prove is left out, never guessed: a hand on a table that is
// neither clearly cash nor tied to a tournament, a result when the log starts after he
// registered. One odd message costs its own hand and nothing else.
//
//   const log = coinPokerLog(code)     code(text) → 8 characters nobody can turn back into a
//                                      name; the app's is keyed with a secret kept on this Mac
//   log.add(text)      the log files, oldest first; a hand may start in one and end in the next
//   log.gap()          a log between two others could not be read
//   log.files()        { name: text }: finished hands and results, named as cpDays names them
//                      (src/lib/historyFiles.ts: change one and change the other)
//   log.skipped()      finished hands of his that could not be written
function coinPokerLog(code) {
  const MARK = 'SendMessageToPipe - {'
  // A long message is cut in pieces, each new piece under its own time stamp.
  const PIECE = /\r?\n\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[:.]\d{3} \[\w+\]\s+\[UNITY\] Stdout: (?!\[\w+\] ->)/g
  const RANK = { TWO: '2', THREE: '3', FOUR: '4', FIVE: '5', SIX: '6', SEVEN: '7', EIGHT: '8', NINE: '9', TEN: 'T', JACK: 'J', QUEEN: 'Q', KING: 'K', ACE: 'A' }
  const SUIT = { SPADES: 's', HEARTS: 'h', DIAMONDS: 'd', CLUBS: 'c' }
  const card = c => RANK[c.value] + SUIT[c.suit]
  const round = n => Math.round(n * 100) / 100
  const two = n => String(n).padStart(2, '0')

  const events = new Map() // hand number → its messages, in order
  const tournaments = new Map() // tournament number → what the lobby says about it
  const tableOf = new Map() // a table's room name → its tournament number
  const runs = new Map() // tournament number → what happened to him in it, in order
  const sizes = new Map() // a table's room name → seats
  const accounts = new Set() // the players the app was logged in as, said whenever a table opens
  let account = null // the last of them
  let skipped = 0
  let rest = ''

  function take(line) {
    // A tournament often runs every day under one name, so a table is tied to it by number.
    const link = / table=(.+) room=Comm_Tournament_(\d+) /.exec(line)
    if (link) tableOf.set(link[1], link[2])
    const size = /"room_?[nN]ame":"([^"]+)".{0,60}"api":"hud_stats","data":\{"tableSize":(\d+)/.exec(line)
    if (size) sizes.set(size[1], +size[2])
    const at = line.indexOf(MARK)
    if (at < 0) return
    // Most of the log is the lobby. Reading only the table's lines keeps this quick.
    if (!/gameHandId|tournamentlobby\.(room_properties|join_table|registration|user_tournament_status|(user_)?dynamic_lobby_data)/.test(line)) return
    let data
    try {
      data = JSON.parse(line.slice(at + MARK.length - 1)).Data
    } catch {
      return
    }
    const number = /^Comm_Tournament_(\d+)$/.exec(data?.room_name ?? '')?.[1]
    if (number) {
      const said = parse(data.data)
      if (data.request_id === 'tournamentlobby.room_properties' && said?.tournamentName) tournaments.set(number, said)
      if (data.request_id === 'tournamentlobby.join_table' && said?.tableName) {
        tableOf.set(said.tableName, number)
        if (said.roomProperties?.tournamentName && !tournaments.has(number)) tournaments.set(number, said.roomProperties)
      }
      const run = runOf(number)
      if (data.request_id === 'tournamentlobby.registration' && said?.isSuccess) {
        // The first the log knows of him there is that he was not in it: it has all of it.
        if (run.fresh && !run.steps.length && !run.wasOut) run.whole = true
        run.steps.push({ in: true })
      }
      if (data.request_id === 'tournamentlobby.user_tournament_status' && said) {
        run.fresh ??= said.isBurstOut === false && said.isRegistered === false
        if (said.isBurstOut) run.wasOut = true
      }
      if (data.request_id === 'tournamentlobby.dynamic_lobby_data' && said) {
        if (typeof said.isBounty === 'boolean') run.bounty = said.isBounty
        if (said.totalPrizePool > 0) run.pool = said.totalPrizePool
      }
      if (data.request_id === 'tournamentlobby.user_dynamic_lobby_data' && said?.isUserBurstout) {
        run.wasOut = true
        // Asked again and again while the lobby is open. The place keeps moving after he is
        // out, for as long as others can still buy back in, so the last answer is the right one.
        const last = run.steps[run.steps.length - 1]
        if (last?.out && last.place !== 1 && said.myRank > 0) {
          last.place = said.myRank
          if (said.totalPlayerCount > 0) run.players = said.totalPlayerCount
        }
      }
      return
    }
    const cmd = data?.cmd_bean?.Cmd
    const bean = parse(data?.cmd_bean?.BeanData)
    if (cmd === 'game.game_alldata' && bean?.userName) accounts.add((account = bean.userName))
    if (cmd === 'tournamentgame.message' && bean?.rank > 0 && tableOf.has(data.cmd_bean.RoomName)) {
      const run = runOf(tableOf.get(data.cmd_bean.RoomName))
      run.steps.push({ out: true, place: bean.rank, won: typeof bean.prize === 'number' && !(bean.totalUserBounty > 0) ? bean.prize : null, coin: bean.prizeCoinTypeId })
      if (bean.totalTournamentParticipants > 0) run.players = bean.totalTournamentParticipants
      return
    }
    if (typeof cmd !== 'string' || !cmd.startsWith('game.') || !bean?.gameHandId) return
    const id = String(bean.gameHandId)
    if (!/^\d+$/.test(id)) return
    if (!events.has(id)) events.set(id, { id, room: String(data.cmd_bean.RoomName ?? ''), me: null, list: [] })
    if (cmd === 'game.hole_cards') {
      events.get(id).me = account
      if (tableOf.has(events.get(id).room)) runOf(tableOf.get(events.get(id).room)).steps.push({ in: true, hand: id })
    }
    events.get(id).list.push([cmd.slice(5), bean])
  }
  function runOf(number) {
    if (!runs.has(number)) runs.set(number, { steps: [], fresh: undefined, whole: false, wasOut: false })
    return runs.get(number)
  }
  function keep(line) {
    try {
      take(line)
    } catch {
      // the hand it belonged to will not add up, and is counted there
    }
  }
  function parse(v) {
    if (typeof v !== 'string') return v
    try {
      return JSON.parse(v)
    } catch {
      return null
    }
  }

  /** Another player's name in one hand: the same all through it, different in the next. */
  const codes = new Map()
  function codeOf(id, name) {
    const key = `${id}/${name}`
    if (!codes.has(key)) codes.set(key, code(key))
    return codes.get(key)
  }

  /** One hand: null when it is not his, not finished or its start is missing; 'odd' when it cannot be written. */
  function read({ id, room, me, list }) {
    const first = cmd => list.find(e => e[0] === cmd)?.[1]
    const start = first('pre_hand_start_info')
    const cards = first('hole_cards')?.holeCards
    const seats = first('seatInfo')?.seatResponseDataList?.filter(s => s.userName && s.isPlaying)
    // Joined halfway, only watched, or not finished yet.
    if (!start || !cards?.length || !seats?.length || list[0][0] !== 'pre_hand_start_info') return null
    const wins = list.filter(e => e[0] === 'winnerInfo').map(e => e[1])
    if (!wins.length) return null

    // The table was opened in a log that is gone: he is the only player the app has known since.
    if (!me && accounts.size === 1) me = [...accounts][0]
    if (!me || !seats.some(s => s.userName === me)) return 'odd'
    if (cards.length !== 2) return 'odd' // Omaha
    const name = n => (n === me ? 'Hero' : codeOf(id, n))
    const bySeat = new Map(seats.map(s => [s.seatId, s.userName]))
    const number = tableOf.get(room)
    // "14R NL 0.01-0.02 … 900001". A tournament whose link to its table is lost must not pass for cash.
    if (!number && !/(^|\s)NLH? [\d.]+-[\d.]+(\s|$)/.test(room)) return 'odd'
    const tournament = number
      ? { ...tournaments.get(number), tournamentName: tournaments.get(number)?.tournamentName ?? room.replace(/ \d+$/, ''), tournamentId: number }
      : null
    const coin = tournament ? '' : '₮'
    const money = n => coin + String(round(n))

    const chips = new Map(seats.map(s => [s.userName, s.userChips]))
    let front = new Map() // what each player has put in on this street
    let put = 0
    const blinds = []
    const play = []
    const board = [[], []]
    const names = ['FLOP', 'TURN', 'RIVER']
    let splash = 0
    let bomb = false
    let dealt = false
    const posted = new Set()

    for (const [cmd, b] of list) {
      if (cmd === 'game_start') {
        dealt = true
      } else if (cmd === 'potInfo') {
        splash = Math.max(splash, b.splashPotDropAmount || 0)
        bomb = bomb || !!b.isBombpotHand
      } else if (cmd === 'bombpot_info') {
        bomb = true
      } else if (cmd === 'dealer_cards') {
        const a = b.dealerCards ?? {}
        const other = ['dealerCardsDoubleBoard', 'dealerCardsRit'].map(k => b[k]).find(x => x && names.some(n => x[n]?.length)) ?? {}
        for (const n of names) {
          const at = { FLOP: 0, TURN: 3, RIVER: 4 }[n] // cards already out
          const runs = [a, other].map(x => (x[n] ?? []).map(card))
          runs.forEach((out, i) => {
            if (!out.length || board[i].length > at) return
            const before = i && !board[i].length && at ? board[0].slice(0, at) : board[i]
            const label = runs[1].length || board[1].length ? (i ? 'SECOND ' : 'FIRST ') : ''
            play.push(`*** ${label}${n} ***${before.length ? ` [${before.join(' ')}]` : ''} [${out.join(' ')}]`)
            board[i] = [...before, ...out]
            front = new Map()
          })
        }
      } else if (cmd === 'return_chips') {
        const n = bySeat.get(b.seatId)
        if (!n) return 'odd'
        chips.set(n, round(chips.get(n) + b.chipsToReturn))
        put -= b.chipsToReturn
        play.push(`${name(n)}: RETURN ${money(b.chipsToReturn)}`)
      } else if (cmd === 'seat') {
        const n = b.userName
        if (!chips.has(n)) continue // someone sitting down for the next hand
        const added = round(chips.get(n) - b.userChips)
        const top = Math.max(0, ...front.values())
        const total = round((front.get(n) ?? 0) + added)
        let kind = b.caption
        // Too short to pay what he owes: only said to be all-in. Nobody acts before game_start.
        if (kind === 'AllIn' && !dealt) kind = start.anteAmount && !posted.has(`${n}/Ante`) ? 'Ante' : posted.has('SB') ? 'BB' : 'SB'
        const post = { Ante: 'posts ante', SB: 'posts small blind', BB: 'posts big blind', AutoBB: 'posts auto big blind', Straddle: 'STRADDLE' }[kind]
        if (post) {
          blinds.push(`${name(n)}: ${post} ${money(kind === 'Straddle' ? total : added)}`)
          posted.add(kind).add(`${n}/${kind}`)
        }
        else if (b.caption === 'Fold') play.push(`${name(n)}: folds`)
        else if (b.caption === 'Check') play.push(`${name(n)}: checks`)
        else if (b.caption === 'Call') play.push(`${name(n)}: calls ${money(added)}`)
        else if (b.caption === 'AllIn') play.push(`${name(n)}: ALLIN ${money(added)}`)
        else if (b.caption === 'Raise') play.push(`${name(n)}: ${top ? `raises ${money(total - top)} to ${money(total)}` : `bets ${money(total)}`}`)
        else if (added > 0) return 'odd' // an action nobody has seen that moved chips
        else continue
        chips.set(n, b.userChips)
        put += added
        if (kind !== 'Ante') front.set(n, total)
      }
    }

    const shown = new Map()
    for (const [cmd, b] of list)
      if (cmd === 'reveal_cards' || cmd === 'show_cards')
        for (const c of b.userCardListMap ?? []) if (bySeat.has(c.seatId) && c.cards?.length) shown.set(bySeat.get(c.seatId), c.cards.map(card))
    const strength = new Map((first('cumulativeWinnerInfo')?.playersData ?? []).map(p => [p.playerName, p.handStrength]))
    play.push('*** SHOWDOWN ***')
    for (const [n, c] of shown) play.push(`${name(n)}: shows [${c.join(' ')}]${strength.get(n) ? ` (${strength.get(n)})` : ''}`)
    let rake = 0
    for (const w of wins)
      for (const pot of w.winnerDataList ?? []) {
        rake += pot.potAmount - pot.potAmountAfterRake
        for (const p of pot.winnerDetails?.winnerList ?? [])
          if (p.winAmountFromPot > 0) {
            play.push(`${name(p.playerName)} collected ${money(p.winAmountFromPot)} from pot`)
            chips.set(p.playerName, round((chips.get(p.playerName) ?? 0) + p.winAmountFromPot))
          }
      }

    const t = new Date(Number(start.initTimeStamp))
    const day = `${t.getUTCFullYear()}/${two(t.getUTCMonth() + 1)}/${two(t.getUTCDate())}`
    const time = `${day} ${two(t.getUTCHours())}:${two(t.getUTCMinutes())}:${two(t.getUTCSeconds())} GMT`
    const max = sizes.get(room) ?? tournament?.tableSize ?? Math.max(6, ...seats.map(s => s.seatId))
    const stakes = [start.sbAmount, start.bbAmount, ...(start.anteAmount ? [start.anteAmount] : [])].map(money).join('/')
    const lines = [
      `CoinPoker Hand #${id}: NLH${bomb ? ' BombPot' : ''} (${stakes}) ${time}`,
      tournament
        ? `Tournament '${tournament.tournamentName}' '${tournament.tournamentId}' ${max}-max Seat #${start.dealerSeatId} is the button`
        : `Table '${/\d+$/.exec(room)?.[0] ?? room}' ${max}-max Seat #${start.dealerSeatId} is the button`,
      ...seats.map(s => `Seat ${s.seatId}: ${name(s.userName)} (${money(s.userChips)} in chips)`),
      ...(splash ? [`SPLASH dropped ${money(splash)}`] : []),
      ...blinds,
      '*** HOLE CARDS ***',
      `Dealt to Hero [${cards.map(card).join(' ')}]`,
      ...play,
      '*** SUMMARY ***',
      `Total pot ${money(put + splash)} | Rake ${money(rake)}`,
      ...(board[1].length ? [`FIRST Board [ ${board[0].join(' ')} ]`, `SECOND Board [ ${board[1].join(' ')} ]`] : [`Board [ ${board[0].join(' ')} ]`]),
    ]
    return { id, day: day.replace(/\//g, ''), at: +start.initTimeStamp, tournament: number ?? null, left: chips.get(me), text: lines.join('\n') }
  }

  /** Finished hands he was dealt into, oldest first. */
  function hands() {
    skipped = 0
    const out = []
    for (const e of events.values()) {
      let h
      try {
        h = read(e)
      } catch {
        h = 'odd'
      }
      if (h === 'odd') {
        skipped++
        // Without all of its hands, how many times he bought in is not known.
        const number = tableOf.get(e.room)
        if (number) runOf(number).whole = false
      } else if (h) out.push(h)
    }
    return out.sort((a, b) => a.at - b.at)
  }

  /**
   * What parseCpSummary reads, or null when the log does not prove the result:
   *   - it must have him registering, or an earlier buy-in may be missing;
   *   - he must be out, with nothing played since;
   *   - not in a knockout, where nobody has checked how bounties are written;
   *   - the prize must be said, and be money (coin 1) and not a ticket.
   */
  function summary(number, list) {
    const t = tournaments.get(number)
    const run = runs.get(number)
    const last = run?.steps[run.steps.length - 1]
    if (!t?.tournamentName || !run.whole || run.bounty !== false || !last.out) return null
    const cost = round((t.tourneyRegistrationAmount ?? t.registerChipMap?.Cash?.amount ?? NaN) + (t.registerEntryFee ?? NaN))
    if (!(cost >= 0)) return null
    // Out of chips and then dealt in again is another buy-in.
    const buyIns = [[]]
    list.forEach((h, i) => {
      if (i && list[i - 1].left <= 0) buyIns.push([])
      buyIns[buyIns.length - 1].push(h.id)
    })
    // A hand of his that is not among these may have been a bust.
    const have = new Set(list.map(h => h.id))
    if (run.steps.some(s => s.hand && !have.has(s.hand))) return null
    const used = new Set()
    const entries = buyIns.map((ids, i) => {
      // How this one ended: what was said between its last hand and the next one's first.
      const from = run.steps.findIndex(s => s.hand === ids[ids.length - 1])
      if (from < 0) return null
      const next = buyIns[i + 1] ? run.steps.findIndex(s => s.hand === buyIns[i + 1][0]) : run.steps.length
      const end = run.steps.slice(from + 1, next).filter(s => s.out).pop()
      // Bought back in at the table: nothing is said, and nothing can be won that early.
      if (!end) return i < buyIns.length - 1 ? 'Entry : ? / 0' : null
      used.add(end)
      if (end.won === null || (end.won > 0 && end.coin !== 1)) return null
      return `Entry : ${end.place} / ${round(end.won)}`
    })
    // Out in the middle of what looks like one buy-in: a bust the hands do not show.
    if (entries.includes(null) || run.steps.some(s => s.out && !used.has(s))) return null
    const started = Number(t.tourneyStartTimestamp)
    return [
      `CoinPoker Tournament #${number}`,
      `Name : ${t.tournamentName}`,
      ...(started > 0 ? [`Started : ${new Date(started).toISOString()}`] : []),
      `Buy-in : ${cost}`,
      ...(run.players ? [`Players : ${run.players}`] : []),
      ...(run.pool ? [`Prizepool : ${round(run.pool)}`] : []),
      ...entries,
      '',
    ].join('\n')
  }

  return {
    add(text) {
      // The last whole line waits too: the next one may be the rest of it.
      const all = rest + text
      const whole = all.slice(0, all.lastIndexOf('\n') + 1).replace(PIECE, '')
      const last = whole.lastIndexOf('\n', whole.length - 2) + 1
      rest = whole.slice(last) + all.slice(all.lastIndexOf('\n') + 1)
      for (const line of whole.slice(0, last).split('\n')) keep(line)
    },
    files() {
      keep(rest.replace(PIECE, ''))
      rest = ''
      const out = {}
      const days = new Map()
      for (const h of hands()) {
        if (h.tournament && !days.has(h.tournament)) days.set(h.tournament, h.day)
        const name = `CP${h.tournament ? days.get(h.tournament) : h.day} ${h.tournament ? `T${h.tournament}` : 'cash'}`
        ;(out[name] ??= []).push(h)
      }
      const files = {}
      for (const [name, list] of Object.entries(out)) {
        files[`${name}.txt`] = list.map(h => h.text).join('\n\n') + '\n'
        let result = null
        try {
          result = list[0].tournament && summary(list[0].tournament, list)
        } catch {
          // no result, then
        }
        if (result) files[`${name}_summary.txt`] = result
      }
      return files
    },
    skipped: () => skipped,
    gap() {
      keep(rest)
      rest = ''
      for (const run of runs.values()) Object.assign(run, { fresh: false, whole: false })
    },
  }
}

/** The same mark as markOf in src/lib/historyFiles.ts, so the server knows a text it already has. */
function coinPokerMark(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return `${text.length}.${(h >>> 0).toString(36)}`
}

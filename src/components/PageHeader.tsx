// The page's title line, per the full-app design (Dec 2026):
//
//   [Snapfold] Report › [game] Tournaments ▾   [All history|Night|Tournament]   … Open in coach
//
// The game and the slice of history used to live in the rail; he decided they
// belong here, beside the page they change. The design drew them as labels and
// a three-way switch and said nothing about WHICH night or tournament — so:
//
//  - The game is a dropdown on the breadcrumb. Its three options carry their
//    hand counts, and a game with no hands is shown greyed rather than hidden.
//  - "All history" is one click. "Night" and "Tournament" each pick their
//    default on the first click — the latest night, and "Last tournament"
//    (which follows whatever he played most recently), as the old picker did —
//    and once chosen, clicking again opens that grain's list to pick another.
//    The chosen one's name is the segment's tooltip and the report's headline.
//
// GameMenu and ScopeSwitch are exported on their own so the replayer, which
// draws its own header, can carry the same two controls.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { GAME_ORDER, GAMES, type Game } from '../lib/gameFormat'
import ScopePicker, { type ScopeOption } from './ScopePicker'
import { RailIcon } from './NavRail'

export function GameMenu({
  game,
  tally,
  onChange,
}: {
  game: Game
  tally: Record<Game, number>
  onChange: (g: Game) => void
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        wrap.current?.querySelector<HTMLElement>('.gm-button')?.focus()
      }
    }
    document.addEventListener('mousedown', down)
    document.addEventListener('keydown', key)
    // Straight onto the chosen game, so arrow-free Tab/Enter works at once.
    wrap.current?.querySelector<HTMLElement>('.gm-item.on')?.focus()
    return () => {
      document.removeEventListener('mousedown', down)
      document.removeEventListener('keydown', key)
    }
  }, [open])

  return (
    <div className="gm" ref={wrap}>
      <button
        className={`gm-button${open ? ' open' : ''}`}
        onClick={() => setOpen(o => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`Which game: ${GAMES[game].label}, ${tally[game]} hands. Click to switch.`}
      >
        <RailIcon name={game} size={17} />
        {GAMES[game].label}
        <RailIcon name="caret" size={14} />
      </button>
      {open && (
        <div className="gm-pop" role="menu" aria-label="Which game">
          {GAME_ORDER.map(g => {
            const n = tally[g]
            return (
              <button
                key={g}
                role="menuitemradio"
                aria-checked={g === game}
                className={`gm-item${g === game ? ' on' : ''}`}
                disabled={!n}
                onClick={() => {
                  onChange(g)
                  setOpen(false)
                }}
                title={n ? GAMES[g].note : `No ${GAMES[g].label.toLowerCase()} hands in your history yet.`}
              >
                <RailIcon name={g} size={17} />
                <span className="gm-label">{GAMES[g].label}</span>
                <span className="gm-n">{n}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Which poker room is on screen, top right. Shown when there are hands from more than one; opens the selector. */
export function RoomTag({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button type="button" className="pg-room" onClick={onClick} title={`Showing your ${name} hands. Click to change poker room.`}>
      {name}
    </button>
  )
}

export interface ScopeSwitchProps {
  game: Game | null
  scope: string
  nights: ScopeOption[]
  events: ScopeOption[]
  latestFile: string | null
  onScope: (s: string) => void
}

/** Which of the three grains a scope string is. */
export function grainOf(scope: string): 'all' | 'night' | 'one' {
  if (scope === 'all') return 'all'
  if (scope.startsWith('night:')) return 'night'
  return 'one'
}

export function ScopeSwitch({ game, scope, nights, events, latestFile, onScope }: ScopeSwitchProps) {
  const grain = grainOf(scope)
  // Cash has tables and expressos are games: the segment says what it holds.
  const oneLabel = game === 'cash' ? 'Table' : game === 'expresso' ? 'Game' : 'Tournament'
  const oneDefault = latestFile ? 'latest' : events[0]?.value ?? null
  const nightDefault = nights[0]?.value ?? null
  return (
    <div className="ss" role="group" aria-label="How much of your history">
      <button
        className={`ss-seg${grain === 'all' ? ' on' : ''}`}
        aria-pressed={grain === 'all'}
        onClick={() => onScope('all')}
        title="Every hand of this game"
      >
        All history
      </button>
      {nightDefault ? (
        <ScopePicker
          className={`ss-pick${grain === 'night' ? ' on' : ''}`}
          grain="nights"
          one={oneLabel.toLowerCase()}
          label="Night"
          listLabel="Which night"
          inactive={grain !== 'night'}
          onActivate={() => onScope(nightDefault)}
          scope={scope}
          nights={nights}
          events={events}
          latestFile={latestFile}
          onChange={onScope}
        />
      ) : (
        <button className="ss-seg" disabled title="No nights played in this game yet">
          Night
        </button>
      )}
      {oneDefault ? (
        <ScopePicker
          className={`ss-pick${grain === 'one' ? ' on' : ''}`}
          grain="tournaments"
          one={oneLabel.toLowerCase()}
          label={oneLabel}
          listLabel={`Which ${oneLabel.toLowerCase()}`}
          inactive={grain !== 'one'}
          onActivate={() => onScope(oneDefault)}
          scope={scope}
          nights={nights}
          events={events}
          latestFile={latestFile}
          onChange={onScope}
        />
      ) : (
        <button className="ss-seg" disabled title={`No ${oneLabel.toLowerCase()}s played yet`}>
          {oneLabel}
        </button>
      )}
    </div>
  )
}

export default function PageHeader({
  title,
  game,
  gameMenu,
  scopeSwitch,
  aside,
  room,
  action,
  headRef,
}: {
  title: string
  /** The breadcrumb's game, when the page follows the game switch. */
  game?: { game: Game; tally: Record<Game, number>; onChange: (g: Game) => void } | null
  /** Kept separate so a page can show the game without the switch. */
  gameMenu?: boolean
  scopeSwitch?: ScopeSwitchProps | null
  /** Quiet text before the action: who, how many hands. */
  aside?: ReactNode
  /** The poker room on screen (RoomTag). */
  room?: ReactNode
  action?: ReactNode
  headRef?: React.Ref<HTMLElement>
}) {
  return (
    <header className="pg-head" ref={headRef}>
      {/* No "Snapfold" here: the one wordmark is fixed at the top-left of the
          app (NavRail's nr-brand) and this row starts after it. */}
      <h1 className="pg-title">{title}</h1>
      {game && gameMenu !== false && (
        <>
          <span className="pg-chev" aria-hidden="true">
            <RailIcon name="chevron" size={14} />
          </span>
          <GameMenu game={game.game} tally={game.tally} onChange={game.onChange} />
        </>
      )}
      {scopeSwitch && (
        <div className="pg-center">
          <ScopeSwitch {...scopeSwitch} />
        </div>
      )}
      <div className="pg-right">
        {aside && <span className="pg-hero">{aside}</span>}
        {room}
        {action}
      </div>
    </header>
  )
}

// One playing card. The four-colour deck, because two red suits at 11px is a
// misread waiting to happen in a hand you are trying to reason about.
//
// `tint` is the small chip style the replayer uses in lists and the action map:
// a dark card tinted by suit with the glyph in the suit's light colour, so a row
// of them reads as colour first. The white face stays for cards on the felt.
import { SUIT_SYMBOL, SUIT_COLOR } from '../lib/cards'

interface Props {
  card?: string | null // 'As' — undefined/null renders a card back
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
  dim?: boolean
  tint?: boolean
}

export default function CardGlyph({ card, size = 'md', dim = false, tint = false }: Props) {
  if (!card) {
    return <span className={`pcard back ${size}${dim ? ' dim' : ''}`} />
  }
  const suit = card[1]
  if (tint) {
    return (
      <span className={`pcard tint ts-${suit} ${size}${dim ? ' dim' : ''}`} aria-label={card}>
        <span>{card[0]}</span>
        <span className="s">{SUIT_SYMBOL[suit]}</span>
      </span>
    )
  }
  return (
    <span className={`pcard ${size}${dim ? ' dim' : ''}`} style={{ color: SUIT_COLOR[suit] }}>
      <span>{card[0]}</span>
      <span className="s">{SUIT_SYMBOL[suit]}</span>
    </span>
  )
}

// A spot on a small felt: the board, the pot, your two cards.
//
// The design suite draws this in four places — Close calls, a lesson's worked
// example, a quiz question and the colour preview in Settings — so it is one
// component. It takes cards and a pot already worked out by the caller and
// computes nothing: a spot is shown, not derived, here.
import CardGlyph from './CardGlyph'
import '../styles/minitable.css'

interface Props {
  /** Board cards as 'As', 0 to 5 of them. Empty draws "Folded to you" preflop. */
  board: string[]
  /** Your two cards, or null to leave them off (e.g. a spot about someone else). */
  hole?: [string, string] | null
  /** The pot, already formatted for the unit in use, e.g. "9.25 bb". Null hides it. */
  pot?: string | null
  /** Text in place of the board when there is none. */
  emptyText?: string
  className?: string
}

export default function MiniTable({ board, hole = null, pot = null, emptyText = 'Folded to you', className = '' }: Props) {
  return (
    <div className={`mini-table ${className}`}>
      <div className="mini-table-oval">
        {pot != null && (
          <div className="mini-table-pot">
            <span className="mini-table-chips" aria-hidden />
            Pot <b>{pot}</b>
          </div>
        )}
        <div className="mini-table-board">
          {board.length ? (
            <>
              {board.map(c => (
                <CardGlyph key={c} card={c} size="md" />
              ))}
              {Array.from({ length: 5 - board.length }, (_, i) => (
                <span key={`b${i}`} className="mini-table-blank" />
              ))}
            </>
          ) : (
            <span className="mini-table-empty">{emptyText}</span>
          )}
        </div>
        {hole && (
          <div className="mini-table-hole">
            <CardGlyph card={hole[0]} size="lg" />
            <CardGlyph card={hole[1]} size="lg" />
          </div>
        )}
      </div>
    </div>
  )
}

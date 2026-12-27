// Keep the row you are on inside the box that holds it.
//
// The replayer has two lists that follow the same thing from different angles —
// which hand you are on, and which decision inside it — and both scroll
// independently of the page. Step to hand #40 with the arrow keys, or walk the
// decisions with the seek buttons, and the row that is highlighted is off the
// top of its own list. You are looking at a scrollbar to find out where you are.
//
// Deliberately NOT `scrollIntoView`. That walks every scrollable ancestor,
// including the window, so stepping through hands would drag the whole page
// around the replayer — and this app has already had one bug where focusing an
// element scrolled the page past the numbers somebody came to read (see the
// autofocus note in views/Coach.tsx). Only `scrollTop` on the one box is touched.
import { useEffect, type RefObject } from 'react'

/** Marks the row to follow. Read from the DOM so mapped children need no refs. */
export const CURRENT = 'data-current'

interface Options {
  /**
   * Room to leave above the row. The hand list has a sticky session header that
   * sits over the top of its own scroll area, so a row scrolled to exactly the
   * top is a row hidden behind a date.
   */
  padTop?: number
  padBottom?: number
  /**
   * When the row has to move, put its top at the top of the box (plus padTop)
   * instead of the minimum scroll. For tall cards: the minimum scroll down
   * leaves the tail of the card before it showing above the one you are on.
   */
  alignTop?: boolean
}

export function useKeepInView(
  box: RefObject<HTMLElement | null>,
  /** Changes when the row to follow changes. */
  key: unknown,
  { padTop = 8, padBottom = 8, alignTop = false }: Options = {}
) {
  useEffect(() => {
    const el = box.current
    if (!el) return
    const row = el.querySelector<HTMLElement>(`[${CURRENT}]`)
    if (!row) return

    const b = el.getBoundingClientRect()
    const r = row.getBoundingClientRect()

    // Already visible: do nothing at all. Scrolling a row that can be seen to
    // somewhere prettier is the behaviour that makes a list feel like it is
    // fighting you.
    const above = b.top + padTop - r.top
    const below = r.bottom - (b.bottom - padBottom)
    let by = above > 0 ? -above : below > 0 ? below : 0
    if (by === 0) return
    if (alignTop) by = r.top - (b.top + padTop)

    /**
     * Instantly, and not smoothly.
     *
     * Smooth was the first version and it measurably failed the thing this is
     * for: holding the arrow key steps faster than a scroll animation finishes,
     * so each move begins from where the last one had got to and the list runs
     * permanently a few rows behind the selection. Six of fifteen samples caught
     * the current row outside its own box.
     *
     * The move is usually one row anyway. There is nothing to animate.
     */
    el.scrollTop += by
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, box, padTop, padBottom, alignTop])
}

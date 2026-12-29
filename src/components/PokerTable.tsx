// The felt: seats, stacks, cards and chips, as the hand stood at one moment.
//
// Driven entirely by a Snapshot from lib/replay.ts — it renders a position in the
// hand and never computes one, so what is drawn and what is graded cannot
// disagree.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import type { Hand } from '../lib/types'
import { siteOfHand } from '../lib/site'
import type { Snapshot } from '../lib/replay'
import type { VillainStat } from '../lib/villains'
import { dealtIn, positionsForHand } from '../lib/replay'
import { fmtUnits, useUnits } from '../lib/units'
import CardGlyph from './CardGlyph'
import '../styles/table.css'

interface Props {
  hand: Hand
  snap: Snapshot
  villainStats?: Map<string, VillainStat>
  allInEquities?: Record<string, number> | null
}

/** The table's drawing size. Seats, cards and bets are laid out for it. */
const DESIGN_W = 748
const DESIGN_H = 466
/** Side seats hang ~35px past the drawing on each side; the fit leaves them room. */
const FIT_W = DESIGN_W + 70

/**
 * Fit the drawn table into whatever box the replayer gives it.
 *
 * On a desktop the table is drawn at one size and scaled as a whole, so the
 * felt, the seats, the cards and the bets keep their proportions at 1280 wide
 * and at 1728 — shrinking only the felt left fixed-size seats and bets piling
 * onto each other. On a phone there is no height to fit (the page scrolls), and
 * a whole-table scale would make names unreadable, so the table goes fluid and
 * its seats shrink instead (table.css).
 */
function useFitScale() {
  const ref = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const { width, height } = el.getBoundingClientRect()
      if (width < 540 || height < 200) setScale(null)
      else setScale(Math.min(1.2, width / FIT_W, height / DESIGN_H))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, scale] as const
}

export default function PokerTable({ hand, snap, villainStats, allInEquities }: Props) {
  const [fitRef, scale] = useFitScale()
  const [units] = useUnits()
  const amt = (n: number) => fmtUnits(n, hand.bb, hand.currency, units)
  const seats = [...hand.seats].sort((a, b) => a.seat - b.seat)
  const heroIdx = Math.max(0, seats.findIndex(s => s.name === hand.heroName))
  const n = seats.length
  const positions = positionsForHand(hand)
  const dealt = dealtIn(hand)
  const totalPot = snap.pot + Object.values(snap.bets).reduce((a, b) => a + b, 0)

  // hero pinned to bottom center; other seats clockwise around an ellipse.
  // SEAT_RY stays well under SEAT_RX: a seat block is ~105px tall, so pushing
  // the top/bottom seats any further out hangs them off the felt.
  const SEAT_RX = 44
  const SEAT_RY = 38
  const angleOf = (i: number) => Math.PI / 2 + ((((i - heroIdx) % n) + n) % n) * ((2 * Math.PI) / n)
  const place = (i: number, rx: number, ry: number) => {
    const a = angleOf(i)
    return { left: `${50 + rx * Math.cos(a)}%`, top: `${50 + ry * Math.sin(a)}%` }
  }
  /** unit vector pointing from a seat toward the table centre, in px-ish units */
  const toCenter = (i: number, mag: number) => {
    const a = angleOf(i)
    return { x: -Math.cos(a) * mag, y: -Math.sin(a) * mag * 0.7 }
  }

  // Bets ring the community block (board + pot), which is a fixed pixel size:
  // half the widest board (5 cards) plus a bet pill, and half the stacked
  // board+pot height plus a pill. Walking the seat→centre ray out to *this
  // rectangle* — not an ellipse — guarantees a bet never lands on the cards or
  // the pot badge at any table size. The percentage ring still wins on roomy
  // tables so chips stay visually tied to their seat.
  const CORE_RX = 180
  const CORE_RY = 84
  const betPlace = (i: number) => {
    const a = angleOf(i)
    const c = Math.cos(a)
    const s = Math.sin(a)
    const t = Math.min(CORE_RX / Math.max(Math.abs(c), 1e-4), CORE_RY / Math.max(Math.abs(s), 1e-4))
    const axis = (pct: number, px: number) =>
      `calc(50% ${px < 0 || pct < 0 ? '-' : '+'} max(${Math.abs(pct).toFixed(2)}%, ${Math.abs(px).toFixed(1)}px))`
    return { left: axis(21 * c, t * c), top: axis(19 * s, t * s) }
  }

  // Stagger only the cards that are new in this snapshot, so stepping forward
  // from flop to turn deals one card instead of restaggering the whole board.
  const prevBoard = useRef<string[]>([])
  const fresh = snap.board.filter(c => !prevBoard.current.includes(c))
  const dealDelay = (c: string) => {
    const k = fresh.indexOf(c)
    return k < 0 ? 0 : k * 0.07
  }
  const boardKey = snap.board.join(',')

  // The table is remounted per hand (Replayer keys it by hand id), so its first
  // paint is a hand arriving, not a hand being played: draw it as it stands.
  // Animation is for stepping through one hand — on arrival it only delays it.
  const firstPaint = useRef(true)
  useEffect(() => {
    firstPaint.current = false
  }, [])
  const enter = <T,>(v: T): T | false => (firstPaint.current ? false : v)
  useEffect(() => {
    prevBoard.current = snap.board
  }, [boardKey])

  // all-in equities: accept either 0..1 or 0..100 and normalise to percent
  const eqEntries = allInEquities ? Object.entries(allInEquities) : []
  const eqMax = eqEntries.length ? Math.max(...eqEntries.map(([, v]) => v)) : 0
  const eqScale = eqMax > 0 && eqMax <= 1.5 ? 100 : 1
  const eqPct = (name: string): number | null => {
    if (!allInEquities) return null
    const v = allInEquities[name]
    return typeof v === 'number' ? v * eqScale : null
  }
  const eqLeader = eqMax * eqScale

  const winIdx = snap.winner ? seats.findIndex(s => s.name === snap.winner) : -1
  // GGPoker and CoinPoker can run a board twice, so one player may win twice: show the lot.
  const wins = snap.winner ? hand.winners.filter(w => w.player === snap.winner).map(w => w.amount) : []
  const winAmount = siteOfHand(hand) !== 'winamax' ? wins.reduce((a, b) => a + b, 0) : wins[0] ?? 0
  // the pot includes the winner's own chips — headline the true net gain
  const winNet = snap.winner ? winAmount - (snap.contrib[snap.winner] ?? 0) : 0

  return (
    <>
      <div
        ref={fitRef}
        className={'ft-fit' + (scale != null ? ' scaled' : '')}
        style={scale != null ? ({ '--ft-scale': scale.toFixed(4) } as React.CSSProperties) : undefined}
      >
      <div className="ft-wrap">
        <div className="ft-felt" />
        <div className="ft-vignette" />

        <div className="ft-center">
          <div className="ft-pot">
            <span className="ft-chips" aria-hidden="true"><i /><i /><i /></span>
            <span className="k">pot</span>
            <motion.span
              className="v"
              key={totalPot}
              initial={enter({ scale: 1.22, opacity: 0.55 })}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ duration: 0.22, ease: 'easeOut' }}
            >
              {amt(totalPot)}
            </motion.span>
          </div>
          <div className="ft-board">
            <AnimatePresence mode="popLayout" initial={false}>
              {snap.board.map(c => (
                <motion.div
                  key={c}
                  className="ft-boardcard"
                  initial={{ opacity: 0, rotateY: -95, y: -26, scale: 0.86 }}
                  animate={{ opacity: 1, rotateY: 0, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.12 } }}
                  transition={{
                    duration: 0.3,
                    delay: dealDelay(c),
                    ease: [0.22, 1, 0.36, 1],
                  }}
                >
                  <CardGlyph card={c} size="xl" />
                </motion.div>
              ))}
            </AnimatePresence>
            {Array.from({ length: Math.max(0, 5 - snap.board.length) }).map((_, i) => (
              <span key={`ghost${i}`} className="ft-ghost" />
            ))}
          </div>

        </div>

        <AnimatePresence initial={false}>
          {snap.winner && winIdx >= 0 && (
            <motion.div
              key={`fly-${snap.step}`}
              className="ft-fly-anchor"
              initial={{ left: '50%', top: '50%' }}
              animate={place(winIdx, 36, 34)}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.5, ease: [0.4, 0, 0.2, 1] }}
            >
              <motion.div
                className="ft-fly"
                initial={{ scale: 0.75, opacity: 0 }}
                animate={{ scale: [0.75, 1.08, 1], opacity: [0, 1, 1] }}
                transition={{ duration: 0.5, ease: 'easeOut' }}
              >
                <span className={winNet >= 0 ? '' : 'ft-fly-neg'}>
                  {winNet >= 0 ? '+' : '−'}{amt(Math.abs(winNet))}
                </span>
                <span className="ft-fly-pot">pot {amt(winAmount)}</span>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>

        {seats.map((s, i) => {
          // A sitting-out seat is drawn like a folded one. It never folds, so
          // otherwise it sits there holding cards for the whole hand — and the
          // analysis beside it has already stopped counting it as an opponent.
          const folded = snap.folded.includes(s.name) || !dealt.has(s.name)
          const isHero = s.name === hand.heroName
          const acting = snap.actor === s.name
          const isWinner = snap.winner === s.name
          const cards = snap.revealed[s.name]
          const bet = snap.bets[s.name] ?? 0
          const stack = snap.stacks[s.name] ?? s.stack
          const isAllIn = snap.allIn.includes(s.name)
          const vs = !isHero ? villainStats?.get(s.name) : undefined
          const eq = eqPct(s.name)
          const muck = toCenter(i, 46)
          const chipDrift = toCenter(i, 90)
          const showCards = !folded

          return (
            <div key={s.seat}>
              <div
                className={
                  'ft-seat' +
                  (isHero ? ' hero' : '') +
                  (folded ? ' folded' : '') +
                  (acting ? ' acting' : '') +
                  (isWinner ? ' win' : '') +
                  // seats above the centre stack plate-then-cards so the cards
                  // always fall toward the felt instead of off the top edge
                  (Math.sin(angleOf(i)) < -0.05 ? ' up' : '')
                }
                style={place(i, SEAT_RX, SEAT_RY)}
              >
                <div className={'ft-cards' + (isHero ? ' hero' : '')}>
                  {/* Switching hands draws the new hand as it stands; the one
                      thing that enters is your own two cards, briefly. */}
                  <AnimatePresence initial={isHero}>
                    {showCards &&
                      (cards && cards.length
                        ? cards.map((c, k) => (
                            <motion.div
                              key={`${s.seat}-${c}`}
                              initial={
                                firstPaint.current
                                  ? { opacity: 0, y: 10, scale: 0.94 }
                                  : { opacity: 0, rotateY: -80, y: -8 }
                              }
                              animate={{ opacity: 1, rotateY: 0, y: 0, scale: 1 }}
                              exit={{
                                opacity: 0,
                                x: muck.x,
                                y: muck.y,
                                rotate: k % 2 ? 16 : -16,
                                scale: 0.7,
                                transition: { duration: 0.2, ease: 'easeIn' },
                              }}
                              transition={
                                firstPaint.current
                                  ? { duration: 0.19, delay: k * 0.04, ease: [0.22, 1, 0.36, 1] }
                                  : { duration: 0.22, delay: k * 0.04 }
                              }
                            >
                              <CardGlyph card={c} size={isHero ? 'lg' : 'sm'} />
                            </motion.div>
                          ))
                        : [0, 1].map(k => (
                            <motion.div
                              key={`${s.seat}-back${k}`}
                              initial={{ opacity: 0, y: -8 }}
                              animate={{ opacity: 1, y: 0 }}
                              exit={{
                                opacity: 0,
                                x: muck.x,
                                y: muck.y,
                                rotate: k % 2 ? 16 : -16,
                                scale: 0.7,
                                transition: { duration: 0.2, ease: 'easeIn' },
                              }}
                              transition={{ duration: 0.2, delay: k * 0.04 }}
                            >
                              <CardGlyph size={isHero ? 'lg' : 'sm'} />
                            </motion.div>
                          )))}
                  </AnimatePresence>
                </div>

                <div className="ft-plate-wrap">
                  <AnimatePresence initial={false}>
                    {acting && (
                      <motion.div
                        key="ring"
                        className="ft-ring"
                        initial={{ opacity: 0, scale: 0.94 }}
                        animate={{ opacity: [0.45, 1, 0.45], scale: [1, 1.045, 1] }}
                        exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18 } }}
                        transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
                      />
                    )}
                    {isWinner && (
                      <motion.div
                        key="flash"
                        className="ft-flash"
                        initial={{ opacity: 0, scale: 0.6 }}
                        animate={{ opacity: [0, 0.95, 0.6], scale: [0.6, 1.1, 1] }}
                        exit={{ opacity: 0, transition: { duration: 0.2 } }}
                        transition={{ duration: 0.5, ease: 'easeOut' }}
                      />
                    )}
                  </AnimatePresence>

                  <div className="ft-plate">
                    <span className="ft-badge">{positions[s.name] ?? ''}</span>
                    <span className="ft-idn">
                      <span className="ft-name">{isHero ? 'You' : s.name}</span>
                      <span className="ft-stackline">
                        <motion.span
                          className="ft-stack"
                          animate={isWinner ? { scale: [1, 1.22, 1] } : { scale: 1 }}
                          transition={{ duration: 0.4, ease: 'easeOut' }}
                        >
                          {stack <= 0 && isAllIn ? 'all-in' : amt(stack)}
                        </motion.span>
                        {units === 'chips' && hand.gameType === 'tournament' && hand.bb > 0 && stack > 0 && (
                          <span className="ft-bb">{(stack / hand.bb).toFixed(1)}bb</span>
                        )}
                      </span>
                    </span>

                    <AnimatePresence initial={false}>
                      {isAllIn && (
                        <motion.span
                          key="allin"
                          className="ft-allin"
                          initial={{ opacity: 0, x: '-50%', y: -4, scaleX: 0.7 }}
                          animate={{ opacity: 1, x: '-50%', y: 0, scaleX: 1 }}
                          exit={{ opacity: 0, x: '-50%', transition: { duration: 0.15 } }}
                          transition={{ type: 'spring', stiffness: 480, damping: 26 }}
                        >
                          ALL-IN
                        </motion.span>
                      )}
                    </AnimatePresence>

                    <AnimatePresence initial={false}>
                      {eq != null && (
                        <motion.span
                          key="eq"
                          className={'ft-eq' + (eq >= eqLeader - 0.01 ? ' lead' : '')}
                          initial={{ opacity: 0, y: 7, scale: 0.7 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.15 } }}
                          transition={{ type: 'spring', stiffness: 400, damping: 24 }}
                        >
                          {Math.round(eq)}%
                        </motion.span>
                      )}
                    </AnimatePresence>
                    {s.seat === hand.buttonSeat && (
                      <motion.span
                        // anchored to the plate, on whichever side faces the
                        // middle of the table — it can't drift onto cards or a
                        // name because it moves with the plate, not the felt
                        className={'ft-dealer' + (Math.cos(angleOf(i)) > 0 ? ' left' : ' right')}
                        initial={enter({ scale: 0, rotate: -90, y: '-50%' })}
                        animate={{ scale: 1, rotate: 0, y: '-50%' }}
                        transition={{ type: 'spring', stiffness: 380, damping: 24 }}
                      >
                        D
                      </motion.span>
                    )}
                  </div>
                </div>

                {vs && vs.hands >= 10 && (
                  <span className="ft-vstat">
                    {Math.round(vs.vpip)}/{Math.round(vs.pfr)} · {vs.hands}h
                  </span>
                )}
              </div>

              <div className="ft-bet-anchor" style={betPlace(i)}>
                <AnimatePresence initial={false}>
                  {bet > 0 && (
                    <motion.div
                      key="bet"
                      className="ft-bet"
                      initial={{ opacity: 0, scale: 0.5 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{
                        opacity: 0,
                        x: chipDrift.x,
                        y: chipDrift.y,
                        scale: 0.55,
                        transition: { duration: 0.25, ease: 'easeIn' },
                      }}
                      transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                    >
                      <span className="dot" />
                      <motion.span
                        className="v"
                        key={bet}
                        initial={enter({ scale: 1.35, opacity: 0.5 })}
                        animate={{ scale: 1, opacity: 1 }}
                        transition={{ duration: 0.2, ease: 'easeOut' }}
                      >
                        {amt(bet)}
                      </motion.span>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

            </div>
          )
        })}
      </div>
      </div>
    </>
  )
}

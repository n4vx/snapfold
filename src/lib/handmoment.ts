// Shareable "hand moment" PNG — drawn directly on an offscreen canvas,
// PokerCraft-style: hero cards big, board small, result line, table context.
import { money } from './format'
import type { Hand } from './types'
import { fmtDate } from './format'

const BG = '#0b0e0c'
const GLOW = '#266048'
const GOLD = '#d3aa60'
const HEART = '#c8403b'
const INK_2 = '#a8b0a6'
const INK_3 = '#6d766e'
const POS = '#56b17c'
const NEG = '#e05a55'
const CARD_FACE = '#f4f0e4'

const SUIT_HEX: Record<string, string> = { s: '#23211c', h: '#c8403b', d: '#2e6db4', c: '#327a4e' }
const SUIT_GLYPH: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' }

const SYS_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
const MONO_FONT = 'ui-monospace, Menlo, Consolas, "Courier New", monospace'

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function drawCard(ctx: CanvasRenderingContext2D, card: string, x: number, y: number, w: number, h: number) {
  const rank = card[0]
  const suit = card[1]
  const color = SUIT_HEX[suit] ?? SUIT_HEX.s
  const glyph = SUIT_GLYPH[suit] ?? ''

  ctx.save()
  ctx.shadowColor = '#00000090'
  ctx.shadowBlur = 16
  ctx.shadowOffsetY = 7
  roundRectPath(ctx, x, y, w, h, w * 0.09)
  ctx.fillStyle = CARD_FACE
  ctx.fill()
  ctx.restore()

  ctx.save()
  roundRectPath(ctx, x, y, w, h, w * 0.09)
  ctx.clip()
  ctx.fillStyle = color
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  ctx.font = `bold ${Math.round(h * 0.22)}px ${MONO_FONT}`
  ctx.fillText(rank, x + w * 0.09, y + h * 0.06)
  ctx.font = `${Math.round(h * 0.18)}px ${SYS_FONT}`
  ctx.fillText(glyph, x + w * 0.09, y + h * 0.27)

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.globalAlpha = 0.85
  ctx.font = `${Math.round(h * 0.4)}px ${SYS_FONT}`
  ctx.fillText(glyph, x + w / 2, y + h * 0.62)
  ctx.globalAlpha = 1
  ctx.restore()
}

export function downloadHandMoment(hand: Hand, opts?: { net?: number }): void {
  const canvas = document.createElement('canvas')
  canvas.width = 1200
  canvas.height = 630
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const W = canvas.width
  const H = canvas.height

  // background + felt glow
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, W, H)
  const glow = ctx.createRadialGradient(W / 2, 200, 30, W / 2, 200, 520)
  glow.addColorStop(0, `${GLOW}55`)
  glow.addColorStop(1, `${GLOW}00`)
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)

  // wordmark
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = GOLD
  ctx.font = `bold 40px ${SYS_FONT}`
  ctx.fillText('SNAPFOLD', 56, 74)
  const markWidth = ctx.measureText('SNAPFOLD').width
  ctx.fillStyle = HEART
  ctx.font = `bold 30px ${SYS_FONT}`
  ctx.fillText('♥', 56 + markWidth + 10, 74)

  // hero + date
  ctx.fillStyle = INK_2
  ctx.font = `20px ${SYS_FONT}`
  ctx.fillText(`${hand.heroName ?? 'Hero'} · ${fmtDate(hand.timestamp)}`, 56, 108)

  // hero cards (large)
  const cards = hand.heroCards ?? []
  const cw = 160
  const ch = 224
  const cgap = 22
  const cardsW = cards.length * cw + Math.max(0, cards.length - 1) * cgap
  let cx = W / 2 - cardsW / 2
  const cy = 132
  for (const c of cards) {
    drawCard(ctx, c, cx, cy, cw, ch)
    cx += cw + cgap
  }
  if (!cards.length) {
    ctx.fillStyle = INK_3
    ctx.textAlign = 'center'
    ctx.font = `24px ${SYS_FONT}`
    ctx.fillText('— hole cards not recorded —', W / 2, cy + ch / 2)
  }

  // board (small)
  const board = hand.board ?? []
  if (board.length) {
    const bw = 70
    const bh = 98
    const bgap = 12
    const boardW = board.length * bw + (board.length - 1) * bgap
    let bx = W / 2 - boardW / 2
    const by = cy + ch + 24
    for (const c of board) {
      drawCard(ctx, c, bx, by, bw, bh)
      bx += bw + bgap
    }
  }

  // result line
  const resultY = 522
  if (opts?.net != null) {
    const isCash = hand.currency !== 'chips'
    const win = opts.net >= 0
    const sign = win ? '+' : '−'
    const abs = Math.abs(opts.net)
    const label = isCash ? `${sign}${money(abs, hand.currency)}` : `${sign}${abs.toFixed(1)} bb`
    ctx.fillStyle = win ? POS : NEG
    ctx.textAlign = 'center'
    ctx.font = `bold 46px ${MONO_FONT}`
    ctx.fillText(label, W / 2, resultY)
  }

  // tournament / table name
  ctx.fillStyle = INK_2
  ctx.textAlign = 'center'
  ctx.font = `18px ${SYS_FONT}`
  ctx.fillText(hand.tournamentName ?? hand.tableName, W / 2, resultY + 34)

  // blinds
  const isCash = hand.currency !== 'chips'
  const blindsLine = isCash
    ? `Blinds ${money(hand.sb, hand.currency)}/${money(hand.bb, hand.currency)}${hand.ante ? ` · ante ${money(hand.ante, hand.currency)}` : ''}`
    : `Blinds ${hand.sb.toLocaleString()}/${hand.bb.toLocaleString()}${hand.ante ? ` · ante ${hand.ante.toLocaleString()}` : ''}`
  ctx.fillStyle = INK_3
  ctx.font = `14px ${MONO_FONT}`
  ctx.fillText(blindsLine, W / 2, resultY + 58)

  canvas.toBlob(blob => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `snapfold-hand-${hand.handId || hand.id}.png`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }, 'image/png')
}

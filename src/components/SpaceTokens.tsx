// The tokens won in Winamax's Space KO tournaments: a strip of coins for one
// tournament or one night, and the luck page for all of them. The reading itself
// is lib/spaceTokens.ts; nothing here decides what a token was.
import { useMemo } from 'react'
import { fmtDate, fmtMoney, money } from '../lib/format'
import { navClick } from '../lib/nav'
import { MIN_TOKENS, multiplierTable, tokenLuck, type SpaceRun, type SpaceToken } from '../lib/spaceTokens'
import TrendChart from './TrendChart'
import '../styles/tokens.css'

interface Opens {
  onOpenHand: (id: string) => void
  hrefForHand: (id: string) => string
}

const times = (m: number) => `×${m}`
const s = (n: number) => (n === 1 ? '' : 's')

/** One token: the level sets its colours, as at the table, and the draw is struck on its face. */
export function Coin({ level, multiplier, small }: { level: number; multiplier: number; small?: boolean }) {
  return (
    <span className={`tk-coin l${level}${small ? ' sm' : ''}${multiplier >= 10 ? ' jackpot' : multiplier >= 2 ? ' lit' : ''}`} aria-hidden>
      <b className={String(multiplier).length > 2 ? 'long' : undefined}>{times(multiplier)}</b>
    </span>
  )
}

const explain = (t: SpaceToken) =>
  `Level ${t.level} token worth ${money(t.value)}, drawn at ${times(t.multiplier)}${t.shared > 1 ? `, split between ${t.shared} players` : ''}.\n` +
  `${money(t.cash)} to your account, and as much again onto your own token.\nAverage luck pays ${money(t.average)}.`

function CoinLink({ token, small, onOpenHand, hrefForHand }: { token: SpaceToken; small?: boolean } & Opens) {
  return (
    <a
      className="tk-item"
      href={hrefForHand(token.handId)}
      onClick={navClick(() => onOpenHand(token.handId))}
      title={`${explain(token)}\nOpen hand #${token.handNo}`}
      aria-label={`${times(token.multiplier)} on a level ${token.level} token, ${money(token.cash)}, hand ${token.handNo}`}
    >
      <Coin level={token.level} multiplier={token.multiplier} small={small} />
      <b>{money(token.cash)}</b>
      <small>Level {token.level}</small>
    </a>
  )
}

/** Above, below or on average, in the same words everywhere. */
function Against({ cash, average }: { cash: number; average: number }) {
  const gap = Math.round((cash - average) * 100) / 100
  if (gap === 0) return <span className="tk-gap">exactly average luck</span>
  return (
    <span className={`tk-gap ${gap > 0 ? 'pos' : 'neg'}`}>
      {money(Math.abs(gap))} {gap > 0 ? 'above' : 'below'} average luck
    </span>
  )
}

/**
 * The coins of one tournament, or of each in a night, with what they came to.
 * The caller draws the panel around it; null when there is nothing to show.
 */
export function TokenStrip({ runs, onOpenHand, hrefForHand }: { runs: SpaceRun[] } & Opens) {
  const shown = runs.filter(r => r.tokens.length || r.unread)
  if (!shown.length) return null
  const tokens = shown.flatMap(r => r.tokens)
  const unread = shown.reduce((n, r) => n + r.unread, 0)
  const luck = tokenLuck(tokens)
  /** A night: a compact row each, and the total under them. */
  const many = runs.length > 1
  return (
    <div className={`tk-strip${many ? ' many' : ''}`}>
      <div className="tk-runs">
        {shown.map(r => (
          <div key={r.scope} className="tk-run">
            {many && <span className="tk-name">{r.label}</span>}
            <div className="tk-coins">
              {r.tokens.map((t, i) => (
                <CoinLink key={`${t.handId}-${i}`} token={t} small={many} onOpenHand={onOpenHand} hrefForHand={hrefForHand} />
              ))}
            </div>
          </div>
        ))}
        {unread > 0 && (
          <p className="small muted">
            {unread} more knockout{s(unread)} paid you, but the hands don’t show which multiplier came up.
          </p>
        )}
      </div>
      {tokens.length > 0 && (
        <div className="tk-sum" title={`Average luck on ${tokens.length === 1 ? 'this token' : 'these tokens'}: ${money(luck.average)}`}>
          <strong>{money(luck.cash)}</strong>
          <span>in cash</span>
          <Against cash={luck.cash} average={luck.average} />
        </div>
      )}
    </div>
  )
}

/** Trends: every token ever won, against the published odds. */
export function TokenLuckPanels({ runs, onOpenHand, hrefForHand }: { runs: SpaceRun[] } & Opens) {
  const tokens = useMemo(() => runs.flatMap(r => r.tokens).sort((a, b) => a.t.localeCompare(b.t)), [runs])
  const unread = runs.reduce((n, r) => n + r.unread, 0)
  const luck = useMemo(() => tokenLuck(tokens), [tokens])
  const rows = useMemo(() => multiplierTable(tokens), [tokens])
  const names = useMemo(() => new Map(runs.map(r => [r.scope, r.label])), [runs])
  const lines = useMemo(() => {
    let cash = 0
    let average = 0
    const won = [{ x: 0, y: 0 }]
    const fair = [{ x: 0, y: 0 }]
    tokens.forEach((t, i) => {
      won.push({ x: i + 1, y: (cash += t.cash) })
      fair.push({ x: i + 1, y: (average += t.average) })
    })
    return { won, fair }
  }, [tokens])

  if (!tokens.length) return null
  const gap = luck.cash - luck.average
  const byGap = [...tokens].sort((a, b) => b.cash - b.average - (a.cash - a.average))
  const best = byGap[0].cash > byGap[0].average ? byGap[0] : null
  const last = byGap[byGap.length - 1]
  const worst = last.cash < last.average ? last : null
  const most = Math.max(1, ...rows.map(r => Math.max(r.got, r.expected)))
  const missing = rows.filter(r => r.got === 0 && r.chance != null)
  const top = missing[0]

  return (
    <>
      <section className="panel tr5-panel">
        <div className="tr5-ph">
          <h2>Token luck</h2>
          <span className="tr5-tag">
            {tokens.length} Space KO token{s(tokens.length)}
          </span>
        </div>
        <div className="tk-head">
          <p className={`tr5-net ${gap < 0 ? 'neg' : 'pos'}`}>{fmtMoney(gap)}</p>
          <p>
            against average luck. You got <b>{money(luck.cash)}</b> in cash from your tokens, and average luck pays <b>{money(luck.average)}</b>.{' '}
            {luck.luckierThan == null
              ? `After ${MIN_TOKENS} tokens this also says how lucky that is.`
              : `Out of 100 players with the same knockouts, about ${luck.luckierThan} would have won less than you.`}
          </p>
        </div>
        {tokens.length > 1 && (
          <TrendChart
            height={210}
            unit="€"
            series={[
              { key: 'won', label: 'What your tokens paid', colour: 'var(--gold)', points: lines.won },
              { key: 'fair', label: 'Average luck', colour: 'var(--ink-3)', points: lines.fair, dashed: true },
            ]}
            xLabel={i => fmtDate(tokens[Math.max(0, Math.min(tokens.length, i) - 1)].t)}
          />
        )}
        <div className="tk-picks">
          {([['Luckiest token', best], ['Unluckiest token', worst]] as const).map(
            ([label, t]) =>
              t && (
                <a key={label} className="tk-pick" href={hrefForHand(t.handId)} onClick={navClick(() => onOpenHand(t.handId))} title={explain(t)}>
                  <Coin level={t.level} multiplier={t.multiplier} small />
                  <span>
                    <small>{label}</small>
                    <b>
                      {money(t.cash)} from a {money(t.value)} token
                    </b>
                    <small>
                      {names.get(t.scope)} · {fmtDate(t.t)}
                    </small>
                  </span>
                </a>
              )
          )}
        </div>
        {unread > 0 && (
          <p className="tr5-note">
            {unread} knockout{s(unread)} could not be read from the hands, so {unread === 1 ? 'it is' : 'they are'} not in here.
          </p>
        )}
      </section>

      <section className="panel tr5-panel">
        <div className="tr5-ph">
          <h2>Your multipliers</h2>
        </div>
        <div className="tk-table" role="table" aria-label="Multipliers drawn against the odds">
          <div className="tk-row tk-th" role="row">
            <span role="columnheader">Draw</span>
            <span role="columnheader">Chance</span>
            <span role="columnheader">Average</span>
            <span role="columnheader">You got</span>
          </div>
          {rows.map(r => (
            <div
              key={r.multiplier}
              className={`tk-row${r.got ? '' : ' none'}`}
              role="row"
              title={`${r.got} drawn; ${r.expected.toFixed(1)} is average for your ${tokens.length} token${s(tokens.length)}`}
            >
              <b role="cell">{times(r.multiplier)}</b>
              <span role="cell">{r.chance == null ? 'legendary' : `${r.chance}%`}</span>
              <span role="cell">{r.expected < 1 ? r.expected.toFixed(2) : r.expected < 10 ? r.expected.toFixed(1) : Math.round(r.expected)}</span>
              <strong role="cell">{r.got}</strong>
              <span className="tk-track" aria-hidden>
                <i style={{ width: `${(r.got / most) * 100}%` }} />
                <em style={{ left: `${(r.expected / most) * 100}%` }} />
              </span>
            </div>
          ))}
        </div>
        <p className="tr5-note">
          The bar is what you got, the mark on it is average luck.
          {top && (
            <>
              {' '}
              No {times(top.multiplier)} yet: it comes once in {Math.round(100 / top.chance!).toLocaleString('en')} knockouts, and {Math.round(top.noneYet)} in 100
              players with your number of tokens have none either.
            </>
          )}
        </p>
      </section>
    </>
  )
}

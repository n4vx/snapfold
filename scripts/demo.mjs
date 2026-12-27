// The app on invented hands, with a fake read-only API: node scripts/demo.mjs, from the repo root.
// It also takes the front page's screenshots.
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { analyseHistoryFile } from '../server/analyze.mjs'

const heroName = 'Nova'
const names = [heroName, 'Rio', 'Koda', 'Atlas', 'Mika', 'Vesper', 'Lumi', 'Dune', 'Cairo']
const series = [
  ['Sunday Classic', 1000, 20, 6, [
    'QdJh miss Ad8h3c', '8c8s double 8hJc4d2s', 'AsKs win Kh9s4cQs2d KdJh',
    '6d3h fold', 'AcQc steal', 'JdJs lose Ts7c2d5h9h QsQh',
    '7s6s barrel 8cKd5sQh', 'KcTd fold', 'QhTh bluff Jh9d3c',
    'Ad4h fold', '9c9h check Kd9s5d3cAh KsQd', '5c2h fold'
  ]],
  ['Midnight Sprint', 2000, 18, 6, [
    'JcTc double Js9s7c3h', '4s8d fold', 'Ac5c steal', 'KsKc win Jd8s2h4cTh QdJh',
    '9d2c miss Qs6s3c', '7h6d fold', 'AhJc lose As9s3h4d2c AdQs', 'TsTh bluff Jc3c4s',
    'Qd8d barrel Ah9s3d6c', '6s2s fold', 'AsQs double AcTs6hKs', 'AdKd fold'
  ]],
  ['Expresso', 3000, 17, 3, ['Th9h bluff 8c7h4d', '2s7c fold', 'AdJs double Jh6d3s9h']],
  ['Expresso Heads Up', 4000, 16, 2, ['QhQs check 6c9cTdJs3h AcTs', 'Jd8s miss AhKs3s']],
  ['Riviera', 5000, 15, 6, ['QcKc barrel 9s3cAh2h', '3s6h fold', 'AdAh win Qh8d3c7s2h QdJd', 'KdQh steal']],
  ['Grand Prix', 6000, 13, 9, ['AdKd double KhTc3s7c', 'Jc7c fold', 'QcQh win Jd7c3h9s5s AcJh']],
  // The front page's hand: ahead all the way, bust on the river, every decision good.
  ['Friday Deepstack', 7000, 25, 6, ['Kd4h fold', '9c3s fold', 'Qh7d fold', 'JdJs bust Ts7c2d5h6c 9h8h']]
]
// Six months of invented tournaments, so the trend screen has something to draw.
const GOOD = ['8c8s double 8hJc4d2s','AsKs win Kh9s4cQs2d KdJh','6d3h fold','AcQc steal','KcTd fold','Ad4h fold','5c2h fold',
  'Ac5c steal','KsKc win Jd8s2h4cTh QdJh','7h6d fold','AsQs double AcTs6hKs','JcTc double Js9s7c3h']
const BAD = ['9d2c miss Qs6s3c','AdKd fold','8d3c miss Kh7s4c','AhQd fold']
const mistakesIn = [3, 4, 3, 2, 2, 1]
for (let m = 0; m < 6; m++) for (let t = 0; t < 3; t++) {
  const k = mistakesIn[m] - (t === 1 ? 1 : 0)
  series.push(['Evening ' + (m * 3 + t + 1), 10000 + (m * 3 + t) * 100, -(5 - m) * 30.4 + 4 + t * 5, 6,
    GOOD.map((l, i) => (i % 3 === t && Math.floor(i / 3) < k ? BAD[(i + m) % 4] : l))])
}
const hands = [], tournaments = [], reports = {}
for (const [name, base, day, n, lines] of series) {
  const cash = base === 5000, spin = name.startsWith('Expresso')
  const bb = cash ? .2 : spin ? 20 : 200, ante = cash || spin ? 0 : 25
  const file = name + '.txt', tableName = cash ? name : name + ' · 04'
  const chips = x => Math.round(x * bb * 100) / 100
  const stacks = [base === 7000 ? 34 : 87, 67, 109, 74, 56, 125, 86, 93, 65].slice(0, n).map((v,i) => chips(spin ? (n === 2 ? 38 - i : 25) : v))
  const batch = lines.map((line, index) => {
    const [hole, kind, runout = '', vs = ''] = line.split(' ')
    const cards = s => s.match(/../g) || []
    const all = cards(hole + runout + vs)
    if (new Set(all).size !== all.length) throw Error(line)
    const handId = String(base + index + 1)
    const btn = (index + n - 2) % n, sbSeat = n === 2 ? btn : (btn + 1) % n, bbSeat = (sbSeat + 1) % n
    const seats = stacks.map((stack,i) => ({seat:i+1, name:names[i], stack, bounty:null}))
    const opponent = bbSeat === 0 ? btn : bbSeat
    const actions = []
    let pot = 0, winner = 0
    function post(i, street, type, cost = 0, to = null) {
      actions.push({street, player:names[i], type, amount:to ? to - bb : cost, ...(to ? {to} : {})})
      stacks[i] = +(stacks[i] - cost).toFixed(2)
      if (stacks[i] < 0) throw Error('Stack too short in hand ' + handId)
      pot += cost
    }
    if (ante) seats.forEach((_,i) => post(i, 'blinds', 'ante', ante))
    post(sbSeat, 'blinds', 'sb', bb/2)
    post(bbSeat, 'blinds', 'bb', bb)
    const opener = kind === 'fold' ? (btn === 0 ? (btn+n-1)%n : btn) : (bbSeat === 0 ? opponent : 0)
    const size = chips(spin ? 2 : 2.5)
    for (let j = 1; j <= n; j++) {
      const i = (bbSeat + j) % n
      const blind = i === sbSeat ? bb/2 : i === bbSeat ? bb : 0
      if (i === opener) post(i, 'preflop', 'raise', size - blind, size)
      else if (!['fold','steal'].includes(kind) && (i === 0 || i === opponent)) post(i, 'preflop', 'call', size - blind)
      else post(i, 'preflop', 'fold')
    }
    const first = bbSeat === 0 || (sbSeat === 0 && n > 2) ? 0 : opponent
    function street(s, bettor, amount, fold = false) {
      if (first !== bettor || !amount) post(first, s, 'check')
      if (!amount) return post(first === 0 ? opponent : 0, s, 'check')
      post(bettor, s, 'bet', chips(amount))
      post(bettor === 0 ? opponent : 0, s, fold ? 'fold' : 'call', fold ? 0 : chips(amount))
    }
    if (kind === 'fold') winner = opener
    if (kind === 'miss') { street('flop', opponent, 3, true); winner = opponent }
    if (kind === 'bluff') street('flop', 0, 2.5, true)
    if (runout.length >= 8) {
      street('flop', 0, 2.25)
      if (kind === 'barrel') { street('turn', opponent, 7, true); winner = opponent }
      else street('turn', 0, kind === 'check' ? 0 : 6.5, kind === 'double')
    }
    if (kind === 'bust') {
      winner = opponent
      const rest = stacks[0] / bb
      post(opponent, 'river', 'bet', chips(rest)); post(0, 'river', 'call', chips(rest)); actions.at(-1).allIn = true
    } else if (vs) {
      if (kind === 'lose') winner = opponent
      street('river', winner, kind === 'check' ? 4 : kind === 'lose' ? Number(process.env.RIVER || 12) : 12)
    }
    const totalPot = +pot.toFixed(2)
    stacks[winner] = +(stacks[winner] + totalPot).toFixed(2)
    return {
      id:'wx:' + handId, handId, site:'winamax', file, index, gameType:cash ? 'cashgame' : 'tournament',
      tournamentName:cash ? null : name, buyIn:cash ? null : '4.50€ + 0.50€', level:cash ? null : spin ? 1 : 7,
      ante, sb:bb/2, bb, currency:cash ? '€' : 'chips', timestamp:new Date(Date.UTC(2026,11,Math.round(day),19,10 + index,15)).toISOString(),
      tableName, maxSeats:spin ? 3 : n, buttonSeat:btn+1, seats, heroName, heroCards:cards(hole), board:cards(runout),
      actions, showdown:vs ? [{player:heroName,cards:cards(hole),desc:null},{player:names[opponent],cards:cards(vs),desc:null}] : [],
      winners:[{player:names[winner],amount:totalPot}], totalPot, rake:0,
    }
  })
  hands.push(...batch)
  if (!cash) {
    const winnings = base === 1000 ? 34.5 : base === 4000 ? 10 : 0
    tournaments.push({file:name+'_summary.txt', name, tournamentId:String(base), player:heroName, buyInTotal:5,
      buyInText:'5€', registered:spin ? 3 : 628, mode:spin ? 'sng' : 'tt', type:'regular', speed:spin ? 'turbo' : 'regular',
      prizepool:spin ? 10 : 2826, started:batch[0].timestamp, finishPlace:spin ? (winnings ? 1 : 3) : (winnings ? 16 : 172),
      winnings, bounty:0, net:winnings-5})
  }
  Object.assign(reports, await analyseHistoryFile(batch, {onError:console.error}))
}
hands.sort((a,b) => a.timestamp.localeCompare(b.timestamp))
const status = {state:'idle',revision:1,source:'uploaded',filesDone:series.length,filesTotal:series.length,
  handsTotal:hands.length,handsDone:hands.length,handsRemaining:0,handsCached:Object.keys(reports).length}
const api = new Map([
  ['/data', {dirs:[], heroName, heroNames:[heroName], hands, tournaments}],
  ['/analysis/status', status], ['/analysis',{status,files:[],reports}],
  ['/account',{email:'nova@example.com',owner:true,coach:{connected:true,serverKey:false,provider:'anthropic',last4:'demo',model:null}}],
  ['/coach/verdicts',{items:[]}], ['/coach/notes',{}], ['/coach/threads',{threads:[]}], ['/coach/thread',{messages:[
    {role:'user',content:'I had jacks and still busted. Should I have folded the river?',at:'2026-12-25T21:02:00Z'},
    {role:'assistant',content:'No. You needed to win **32%** of the time to call, and against the hands that bet there you win about **64%**. Folding would have been the mistake.\n\nOn the turn, 9♥8♥ needed a six or a jack: 6 cards out of 44. One of them came.',at:'2026-12-25T21:02:20Z'},
    {role:'user',content:'So what do I change?',at:'2026-12-25T21:03:00Z'},
    {role:'assistant',content:'In this hand, nothing. You bet when you were ahead and made them pay to draw.\n\nThe hand I would look at is the ace-king you folded before the flop. You won nothing and lost nothing, so it is easy to miss, but that one was a mistake.',at:'2026-12-25T21:03:20Z'},
  ]}],
])
const solved = new Map()
async function solves(vite, req, res, url) {
  const send = (code, body) => { res.writeHead(code, {'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(body)) }
  const key = url.searchParams.get('key')
  if (req.method === 'GET') return key ? (solved.has(key) ? send(200, solved.get(key)) : send(404, {error:'no solve with that key'})) : send(200, {items:[...solved.values()].map(x => x.summary)})
  if (req.method !== 'POST' || url.searchParams.has('run')) return send(503, {error:'the demo has no solver server', unreachable:true})
  let text = ''
  for await (const chunk of req) text += chunk
  const up = JSON.parse(text)
  const lib = await vite.ssrLoadModule('/src/lib/solveRecord.ts')
  const checked = lib.checkSolveUpload(up, Buffer.byteLength(text))
  if (!checked.ok) return send(400, {error:checked.error})
  const {spot, result} = checked.upload, summary = lib.summarizeSolve(checked.upload, new Date().toISOString())
  solved.set(summary.key, {summary, spot, result})
  send(200, {summary})
}
const server = await createServer({
  configFile:false, envFile:false, server:{host:'127.0.0.1',port:5198,strictPort:true,fs:{strict:false}},
  define:{__BUILT_AT__:JSON.stringify(new Date().toISOString()),__COMMIT__:JSON.stringify('preview')},
  plugins:[react(),{name:'snapfold-demo',enforce:'pre',
  // Strict mode mounts everything twice in development, and the solve card then
  // believes it has been closed. The built site has no such double mount.
  transform:(code,id) => id.endsWith('/src/main.tsx') ? code.replaceAll('React.StrictMode','React.Fragment') : null,
  configureServer(s) {
    // The front page in a phone-sized window, for looking at it on a laptop.
    s.middlewares.use('/phone', (req, res) => {
      res.writeHead(200, {'Content-Type':'text/html'})
      res.end(`<!doctype html><title>Snapfold on a phone</title><style>
        body{margin:0;height:100vh;display:grid;place-items:center;background:#d9d7de;overflow:hidden}
        div{padding:12px;border-radius:52px;background:#111;zoom:min(1,calc((100vh - 24px)/800px))}
        iframe{display:block;width:390px;height:760px;border:0;border-radius:40px;background:#101018}
      </style><div><iframe src="/?front"></iframe></div><script>
        const fit=()=>document.querySelector('div').style.zoom=Math.min(1,(innerHeight-24)/784);fit();addEventListener('resize',fit)</script>`)
    })
    s.middlewares.use('/api',(req,res) => {
      if (/[?&]front/.test(req.headers.referer || '')) {
        if (req.method === 'POST') { setTimeout(() => { res.writeHead(200, {'Content-Type':'application/json'}); res.end('{"ok":true}') }, 900); return }
        res.writeHead(401, {'Content-Type':'application/json'}); return res.end('{"error":"Locked."}')
      }
      // Solves run in the browser here and are kept in memory: no solver server.
      const url = new URL(req.url, 'http://x')
      if (url.pathname === '/solves') return void solves(s, req, res, url)
      const body = req.method === 'GET' && api.get(req.url.split('?')[0])
      res.writeHead(body ? 200 : 404, {'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify(body || {error:'This preview uses read-only sample hands.'}))
    })
  }}]
})
await server.listen()
console.log('Showing ' + status.handsCached + ' synthetic analyses')
console.log('http://127.0.0.1:5198/#/replayer/wx%3A1003/13?scope=all&game=mtt')

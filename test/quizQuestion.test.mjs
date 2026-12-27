// The multiple-choice quiz: what the coach may ask, and who marks the answer.
//
// The coach writes the questions (quiz_question in server/coach/tools.mjs).
// It can get them wrong in ways that look fine on screen — three answers, an
// answer key pointing at nothing, a hand that does not exist, a pot it made
// up, or a break-even figure it worked out wrongly and then marked him down
// for disagreeing with. Each of those is refused or dropped here, in code.
//
// And it never marks his answer: the page sends his pick, and the app marks it
// from the stored key and scores it through recordQuizCheck — the same level
// rules as every other quiz answer.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engine } from './helpers/engine.mjs'

// Must be set before the modules are imported: COACH is resolved at load.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-quizq-'))
process.env.COACH_DIR = TMP

const eng = await engine()
const mem = await import('../server/coach/memory.mjs')
const data = await import('../server/coach/data.mjs')
data.setEngine(eng)
const { poseQuizQuestion, TOOLS } = await import('../server/coach/tools.mjs')
// Imported here, not beside their tests: a top-level await further down lets the
// runner finish the tests above it and run test.after, deleting TMP mid-file.
const { toolsForTurn, runTurn } = await import('../server/coach/agent.mjs')
const { MockLanguageModelV3, convertArrayToReadableStream } = await import('ai/test')

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }))

/**
 * Heads-up, blinds 50/100. Villain limps, both check the flop, villain bets
 * 700 on the turn into 200 and hero calls. Pot before the call 900 (9 bb),
 * 700 (7 bb) to call: break-even 7 / 16 = 43.75%.
 */
const HAND = {
  id: 'wx:9001-1-1',
  file: 'f.txt', index: 131,
  gameType: 'tournament', timestamp: '2026-11-01T20:00:00.000Z',
  bb: 100, sb: 50, ante: 0, currency: 'chips',
  tableName: 't', tournamentName: 'T', level: 1, maxSeats: 6,
  buttonSeat: 1,
  seats: [
    { seat: 1, name: 'mika', stack: 10000 },
    { seat: 2, name: 'hero', stack: 10000 },
  ],
  heroName: 'hero', heroCards: ['7s', '6s'],
  board: ['8c', 'Kd', '5s', 'Qh'],
  actions: [
    { street: 'blinds', type: 'sb', player: 'mika', amount: 50 },
    { street: 'blinds', type: 'bb', player: 'hero', amount: 100 },
    { street: 'preflop', type: 'call', player: 'mika', amount: 50 },
    { street: 'preflop', type: 'check', player: 'hero' },
    { street: 'flop', type: 'check', player: 'hero' },
    { street: 'flop', type: 'check', player: 'mika' },
    { street: 'turn', type: 'check', player: 'hero' },
    { street: 'turn', type: 'bet', player: 'mika', amount: 700 },
    { street: 'turn', type: 'call', player: 'hero', amount: 700 },
  ],
  showdown: [], winners: [], totalPot: 0, rake: 0,
}
data.setDataSource({ getData: () => ({ hands: [HAND], heroNames: ['hero'] }), getReports: () => ({}) })
const CALL_STEP = eng.buildReport(HAND, eng.buildReplay(HAND)).decisions.find(d => d.actionType === 'call').step

const { id: TOPIC } = mem.addQuizTopic({ title: 'The price of a draw', date: '2026-11-01' })
mem.planQuiz({
  topic: TOPIC,
  ideas: ['A call is priced against the pot after it', 'A draw needs its odds', 'Implied odds are not free', 'Folding is fine'],
  date: '2026-11-01',
})
const IDEA = 'a-call-is-priced-against-the-pot-after-it'

const base = over => ({
  topic: TOPIC,
  idea: IDEA,
  question: 'Should you call here?',
  answers: ['Call', 'Fold', 'Raise small', 'Shove'],
  correct: 1,
  explanation: 'A draw this thin does not get the price it needs.',
  ...over,
})
const refused = out => typeof out === 'string'

test('a question has exactly four different answers', async () => {
  assert.match(await poseQuizQuestion(base({ answers: ['Call', 'Fold', 'Raise'] })), /exactly four answers, not 3/)
  assert.match(await poseQuizQuestion(base({ answers: ['Call', 'Fold', 'Raise', 'Shove', 'Limp'] })), /not 5/)
  assert.match(await poseQuizQuestion(base({ answers: ['Call', 'Fold', 'call', 'Shove'] })), /two answers say the same thing/)
  assert.match(await poseQuizQuestion(base({ answers: ['Call', 'Fold', ' ', 'Shove'] })), /an answer is empty/)
})

test('the key is an index from 0 to 3', async () => {
  for (const correct of [-1, 4, 1.5, '1', null]) {
    assert.match(await poseQuizQuestion(base({ correct })), /0, 1, 2 or 3/, `accepted correct = ${correct}`)
  }
})

test('the topic must exist and the idea must be on its map', async () => {
  assert.match(await poseQuizQuestion(base({ topic: 'no-such-topic' })), /no topic "no-such-topic"/)
  const out = await poseQuizQuestion(base({ idea: 'something-else' }))
  assert.match(out, /not an idea on the map/)
  assert.match(out, /a-draw-needs-its-odds/, 'the refusal lists the ideas it could have used')
})

test('a hand that does not exist is dropped, and the question stands without a spot', async () => {
  const out = await poseQuizQuestion(base({ hand: 'wx:does-not-exist', step: 3 }))
  assert.ok(!refused(out), out)
  assert.equal(out.question.hand, null)
  assert.equal(out.question.spot, null)
  assert.match(out.message, /No hand matches/)
})

test('a named hand draws its spot from the hand, not from the model', async () => {
  // The model sends cards that are not in the hand; with a hand named they are ignored.
  const out = await poseQuizQuestion(base({ hand: HAND.id, step: CALL_STEP, board: ['As', 'Ah', 'Ad'], hole: ['Kc', 'Kh'] }))
  assert.ok(!refused(out), out)
  const q = out.question
  assert.deepEqual(q.spot.board, ['8c', 'Kd', '5s', 'Qh'])
  assert.deepEqual(q.spot.hole, ['7s', '6s'])
  assert.equal(q.spot.potBB, 9, 'the pot in front of him, the bet included')
  assert.equal(q.spot.toCallBB, 7)
  assert.equal(q.spot.street, 'turn')
  assert.equal(q.card.n, 132, 'the app\'s own hand number, for "Hand #132"')
  assert.equal(q.step, CALL_STEP, 'the replay link opens at that decision')

  assert.match(await poseQuizQuestion(base({ hand: HAND.id, step: 0 })), /no decision of his at step 0[\s\S]*turn call/)
})

test('without a hand the model\'s cards are shown, checked, and no pot is', async () => {
  const out = await poseQuizQuestion(base({ board: ['8c', 'Kd', '5s'], hole: ['7s', '6s'] }))
  assert.equal(out.question.spot.potBB, null)
  assert.equal(out.question.spot.street, 'flop')
  assert.match(await poseQuizQuestion(base({ board: ['8c', 'Kd'] })), /0, 3, 4 or 5 cards/)
  assert.match(await poseQuizQuestion(base({ board: ['8c', 'Kd', '8c'] })), /the same card appears twice/)
  assert.match(await poseQuizQuestion(base({ board: ['8c', 'Kd', '1x'] })), /"1x" is not a card/)
})

test('no figure gets into the prose in any spelling, with or without a hand', async () => {
  const cases = ['He has 10 big blinds left.', 'He bluffs 33 percent of the time.', 'You are getting 2 to 1.', 'The pot is €5.', 'He bets a third of the pot.', 'He bets half pot.', 'You have ten big blinds.', 'You have 9 outs.']
  for (const context of cases) {
    // No hand named: the context used to go unchecked here.
    assert.match(await poseQuizQuestion(base({ context })), /the context contains the figure/, context)
  }
  assert.ok(!refused(await poseQuizQuestion(base({ context: 'He 3-bets from the button with a K-high board to come.' }))), 'words and card names are not figures')
})

test('a made-up spot\'s price is written out by the app, not by the coach', async () => {
  const out = await poseQuizQuestion(base({ context: 'He bets the turn.', price: { call: 7, pot: 17.75 }, board: ['8c', 'Kd', '5s', 'Qh'] }))
  assert.ok(!refused(out), out)
  assert.equal(out.question.facts, '7 bb to call into a pot of 17.75 bb.')
  assert.equal(out.question.spot.potBB, null, 'still no pot on the felt without a hand')
  assert.match(await poseQuizQuestion(base({ price: { call: 0, pot: 10 } })), /`price` needs a call above zero/)
  const fromHand = await poseQuizQuestion(base({ hand: HAND.id, step: CALL_STEP }))
  assert.match(fromHand.question.facts, /SB bets 7bb/, 'with a hand, the action before him comes from the hand')
})

test('the coach writes no figures into the prose of a question', async () => {
  assert.match(await poseQuizQuestion(base({ question: 'Is 7 bb too much to call?' })), /the question contains the figure "7 bb"/)
  assert.match(await poseQuizQuestion(base({ explanation: 'You have about 17% to hit.' })), /explanation contains the figure "17%"/)
  // With a hand named, the scene is the app's to state.
  assert.match(
    await poseQuizQuestion(base({ hand: HAND.id, step: CALL_STEP, context: 'Mika bets 7 bb into 2 bb.' })),
    /the context contains the figure "7 bb"/
  )
  assert.ok(!refused(await poseQuizQuestion(base({ hand: HAND.id, step: CALL_STEP, context: 'Mika bets the turn.' }))))
})

const PRICE = { question: 'What equity do you need to call?', explanation: 'Divide the call by the pot after you call.' }

test('a price question is checked against the app\'s break-even, and a wrong key is refused', async () => {
  // 7 / (9 + 7) = 43.75%.
  const wrong = await poseQuizQuestion(base({ ...PRICE, hand: HAND.id, step: CALL_STEP, answers: ['17.4%', '28.3%', '43.8%', '50%'], correct: 1 }))
  assert.match(wrong, /works the break-even equity out as 43\.8%/)
  assert.match(wrong, /"28\.3%"/)

  const right = await poseQuizQuestion(base({ ...PRICE, hand: HAND.id, step: CALL_STEP, answers: ['17.4%', '28.3%', '43.8%', '50%'], correct: 2 }))
  assert.ok(!refused(right), right)
  assert.match(right.question.working, /7 bb to call into a pot of 9 bb[\s\S]*43\.8%/, 'the explanation carries the app\'s own working')

  const twins = await poseQuizQuestion(base({ ...PRICE, hand: HAND.id, step: CALL_STEP, answers: ['43.8%', '43.75%', '28%', '50%'], correct: 0 }))
  assert.match(twins, /two answers would be right/)
})

test('a made-up price question needs the price, so the app can check it', async () => {
  const answers = ['17.4%', '28.3%', '39.4%', '50%']
  assert.match(await poseQuizQuestion(base({ ...PRICE, answers, correct: 1 })), /give `price`/)
  // 7 into 17.75: 7 / 24.75 = 28.3%, the design's own example.
  const ok = await poseQuizQuestion(base({ ...PRICE, answers, correct: 1, price: { call: 7, pot: 17.75 } }))
  assert.ok(!refused(ok), ok)
  assert.match(await poseQuizQuestion(base({ ...PRICE, answers, correct: 2, price: { call: 7, pot: 17.75 } })), /28\.3%/)
})

test('percentage answers are refused on any question that is not the price of a call', async () => {
  // "How much equity do you have" is a simulation's answer; the coach's figure for it is a guess.
  const vsRange = await poseQuizQuestion(
    base({ question: 'How much equity do you have against his range?', answers: ['20%', '35%', '50%', '65%'], correct: 1 })
  )
  assert.match(vsRange, /only for a question asking what equity a call NEEDS/)
  const one = await poseQuizQuestion(base({ question: 'How often does the draw get there?', answers: ['About a third', 'About half', '10%', 'Most of the time'] }))
  assert.match(one, /only for a question asking what equity a call NEEDS/, 'one percentage among words is still a figure')
  const spelled = await poseQuizQuestion(base({ question: 'How often does the draw get there?', answers: ['About a third', 'About half', 'Ten percent', 'Most of the time'] }))
  assert.match(spelled, /only for a question asking what equity a call NEEDS/)
  // In words, it is the coach's judgement and stands.
  const words = await poseQuizQuestion(base({ question: 'How often does the draw get there?', answers: ['About a third', 'About half', 'Rarely', 'Most of the time'] }))
  assert.ok(!refused(words), words)
})

test('"needs", "break-even" and "to call" are what make a price question', async () => {
  const answers = ['17.4%', '28.3%', '39.4%', '50%']
  const price = { call: 7, pot: 17.75 }
  for (const question of ['What is your break-even equity?', 'How much equity does this call need?', 'What equity do you need here?', 'What share of the pot do you put in to call?']) {
    assert.ok(!refused(await poseQuizQuestion(base({ question, answers, correct: 1, price }))), question)
  }
})

test('the tool is offered to the coach, and reads nothing it could not check', () => {
  assert.ok(TOOLS.quiz_question)
})

// ————————————————————————————————————————————————————————— his answer

/** A question stored on a thread the way agent.mjs stores one. */
async function posed(scope, over = {}) {
  const out = await poseQuizQuestion(base(over))
  assert.ok(!refused(out), out)
  mem.appendThread(scope, { role: 'assistant', content: out.question.question, quiz: out.question })
  return out.question
}
// The map stores the handle cut to forty characters; the tool takes either spelling.
const ideaOf = () => mem.readQuiz().topics[TOPIC].ideas[0]

test('the app marks his pick from the stored key, through the quiz scoring', async () => {
  const scope = `quiz_${TOPIC}`
  const before = ideaOf().checks.length
  const q1 = await posed(scope)
  const wrong = mem.answerQuizQuestion({ scope, id: q1.id, choice: 0, date: '2026-11-02' })
  assert.equal(wrong.correct, false)
  assert.equal(wrong.correctIndex, 1)
  assert.equal(ideaOf().checks.length, before + 1, 'recorded once on the map')
  assert.equal(ideaOf().checks.at(-1).result, 'wrong')

  // Two rights in a row move the level — recordQuizCheck's rule, not a new one.
  const q2 = await posed(scope)
  assert.equal(mem.answerQuizQuestion({ scope, id: q2.id, choice: 1, date: '2026-11-02' }).moved, 0)
  const q3 = await posed(scope)
  const up = mem.answerQuizQuestion({ scope, id: q3.id, choice: 1, date: '2026-11-02' })
  assert.equal(up.correct, true)
  assert.equal(up.moved, 1, 'the second right in a row raises the level')
  assert.equal(ideaOf().level, 1)

  // His pick goes on the thread, in words, for the coach's next turn.
  const said = mem.readThread(scope).filter(m => m.quizAnswer)
  assert.equal(said.length, 3)
  assert.match(said[0].content, /I picked 1: "Call"\. The app marked it wrong — the answer was 2: "Fold"/)
})

test('answering twice is one answer', async () => {
  const scope = `quiz_${TOPIC}`
  const q = await posed(scope)
  const first = mem.answerQuizQuestion({ scope, id: q.id, choice: 1 })
  const checks = ideaOf().checks.length
  const again = mem.answerQuizQuestion({ scope, id: q.id, choice: 3 })
  assert.equal(again.repeat, true)
  assert.equal(again.correct, first.correct, 'the first marking stands')
  assert.equal(again.choice, 1)
  assert.equal(ideaOf().checks.length, checks, 'not recorded a second time')
})

test('a failure to record is reported as a failure, and nothing goes on the thread', async () => {
  const scope = `quiz_${TOPIC}`
  const q = await posed(scope)
  // The idea vanishes from the map (a corrupt or hand-edited file): not "the topic was removed".
  const file = path.join(TMP, 'quiz.json')
  const saved = fs.readFileSync(file, 'utf8')
  const raw = JSON.parse(saved)
  raw.topics[TOPIC].ideas = raw.topics[TOPIC].ideas.filter(i => i.id !== q.idea)
  fs.writeFileSync(file, JSON.stringify(raw))
  const before = mem.readThread(scope).length
  const out = mem.answerQuizQuestion({ scope, id: q.id, choice: 1 })
  fs.writeFileSync(file, saved)
  assert.match(out.error, /could not be recorded/)
  assert.equal(mem.readThread(scope).length, before, 'no answer on the thread, so he can answer again')
  assert.equal(mem.answerQuizQuestion({ scope, id: q.id, choice: 1 }).correct, true, 'and the retry is marked')
})

test('a topic removed under an open question still marks the answer, and says it was not recorded', async () => {
  const { id: gone } = mem.addQuizTopic({ title: 'Soon gone' })
  mem.planQuiz({ topic: gone, ideas: ['One idea here', 'Two ideas here', 'Three ideas here', 'Four ideas here'] })
  const out = await poseQuizQuestion(base({ topic: gone, idea: 'one-idea-here' }))
  mem.appendThread(`quiz_${gone}`, { role: 'assistant', content: 'q', quiz: out.question })
  mem.removeQuizTopic(gone)
  const marked = mem.answerQuizQuestion({ scope: `quiz_${gone}`, id: out.question.id, choice: 1 })
  assert.equal(marked.correct, true)
  assert.match(mem.readThread(`quiz_${gone}`).at(-1).content, /nothing was recorded/)
})

test('a pick on a question that is not there, or out of range, is refused', async () => {
  const scope = `quiz_${TOPIC}`
  assert.match(mem.answerQuizQuestion({ scope, id: 'qnope', choice: 0 }).error, /no such question/)
  const q = await posed(scope)
  assert.match(mem.answerQuizQuestion({ scope, id: q.id, choice: 4 }).error, /0, 1, 2 or 3/)
  assert.match(mem.answerQuizQuestion({ scope: 'global', id: q.id, choice: 0 }).error, /quiz thread/)
})

// ————————————————————————————————————————————————————————— one turn


test('on a quiz thread the coach cannot record an answer the app already marked', () => {
  assert.equal(toolsForTurn({ scope: `quiz_${TOPIC}` }).quiz_record, undefined)
  assert.equal(toolsForTurn({ scope: 'quiz_review' }).quiz_record, undefined)
  assert.ok(toolsForTurn({ scope: 'global' }).quiz_record, 'outside the quiz it is unchanged')
  assert.ok(toolsForTurn({ scope: `quiz_${TOPIC}` }).quiz_question)
})

test('one question per turn: a second is refused, a refused first does not use the turn up', async () => {
  const tools = toolsForTurn({ scope: `quiz_${TOPIC}` })
  const run = input => tools.quiz_question.execute(input, { toolCallId: 't', messages: [] })
  assert.match(await run(base({ answers: ['a', 'b', 'c'] })), /exactly four/, 'a refusal')
  const first = await run(base())
  assert.ok(first.question, `the refused call did not use the turn up: ${first}`)
  assert.match(await run(base()), /one question per turn/)
  // Two in the same step, started together: only one gets through.
  const fresh = toolsForTurn({ scope: `quiz_${TOPIC}` })
  const both = await Promise.all([1, 2].map(() => fresh.quiz_question.execute(base(), { toolCallId: 't', messages: [] })))
  assert.equal(both.filter(r => r?.question).length, 1)
})

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const finish = unified => ({ type: 'finish', finishReason: { unified, raw: unified }, usage })

test('a turn that tries to ask twice shows and stores the same single question', async () => {
  const scope = `quiz_${TOPIC}`
  let call = 0
  const model = new MockLanguageModelV3({
    doStream: async () => {
      call++
      const parts =
        call === 1
          ? [
              { type: 'stream-start', warnings: [] },
              { type: 'tool-call', toolCallId: 'a', toolName: 'quiz_question', input: JSON.stringify(base({ question: 'First question?' })) },
              { type: 'tool-call', toolCallId: 'b', toolName: 'quiz_question', input: JSON.stringify(base({ question: 'Second question?' })) },
              finish('tool-calls'),
            ]
          : [{ type: 'stream-start', warnings: [] }, finish('stop')]
      return { stream: convertArrayToReadableStream(parts) }
    },
  })
  const events = []
  const out = await runTurn({ scope, message: 'Next question.', model, onEvent: e => events.push(e) })
  assert.ok(!out.error, out.error)
  const shown = events.filter(e => e.type === 'quiz-question')
  assert.equal(shown.length, 1, 'the page gets one question')
  const stored = mem.readThread(scope).at(-1)
  assert.equal(stored.role, 'assistant')
  assert.equal(stored.quiz.id, shown[0].question.id, 'the question he sees is the one he can answer')
  assert.equal(mem.answerQuizQuestion({ scope, id: shown[0].question.id, choice: 1 }).correct, true)
})

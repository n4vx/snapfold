// The Quiz tab's scorekeeping.
//
// A tutor asked to be strict still promotes on one lucky answer, counts a
// nudged answer as a pass, and quietly rewrites the map it measures against.
// So the level rules live in code (recordQuizCheck in server/coach/memory.mjs)
// and the model only reports what happened. These pin those rules, the
// stability of the map, the figures gate on what gets written, and that a quiz
// thread's prompt carries the map from quiz.json and the quiz rules.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engine } from './helpers/engine.mjs'

// Must be set before the modules are imported: COACH is resolved at load.
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'snapfold-quiz-'))
process.env.COACH_DIR = TMP

const mem = await import('../server/coach/memory.mjs')
const data = await import('../server/coach/data.mjs')
// The tools and the prompt read lesson outlines through the coach's engine;
// the test bundle carries the same export, so no second build is needed.
data.setEngine(await engine())
const { TOOLS, WRITE_TOOLS } = await import('../server/coach/tools.mjs')
const { quizBlock, scopeNote } = await import('../server/coach/agent.mjs')

test.after(() => fs.rmSync(TMP, { recursive: true, force: true }))

const IDEAS = ['Position is acting last', 'The blinds are meant to lose', 'The small blind discount is a trap', 'Fold most small blinds']

/** A fresh typed topic with a four-idea map. */
function topicWithMap(title) {
  const { id } = mem.addQuizTopic({ title, date: '2026-11-01' })
  mem.planQuiz({ topic: id, ideas: IDEAS, date: '2026-11-01' })
  return id
}
const level = (topic, idea) => mem.readQuiz().topics[topic].ideas.find(i => i.id === idea).level
const check = (topic, result, date = '2026-11-02') =>
  mem.recordQuizCheck({ topic, idea: 'position-is-acting-last', result, date })

test('a level rises only after two right answers in a row, and each step needs its own pair', () => {
  const t = topicWithMap('Levels need two rights')
  assert.equal(check(t, 'right').moved, 0, 'one right answer is not evidence')
  assert.equal(check(t, 'right').moved, 1, 'the second in a row moves it')
  assert.equal(level(t, 'position-is-acting-last'), 1)
  assert.equal(check(t, 'right').moved, 0, 'the right that moved the level cannot also start the next pair')
  assert.equal(check(t, 'right').moved, 1)
  assert.equal(level(t, 'position-is-acting-last'), 2)
})

test('an answer reached after a hint never raises a level, and breaks a run of rights', () => {
  const t = topicWithMap('Hints do not count')
  check(t, 'right')
  assert.equal(check(t, 'after-hint').moved, 0)
  assert.equal(check(t, 'right').moved, 0, 'the hint broke the pair, so this right starts a new one')
  assert.equal(level(t, 'position-is-acting-last'), 0)
})

test('a wrong answer lowers the level, never below 0', () => {
  const t = topicWithMap('Wrong goes down')
  check(t, 'right')
  check(t, 'right')
  assert.equal(level(t, 'position-is-acting-last'), 1)
  assert.equal(check(t, 'wrong').moved, -1)
  assert.equal(level(t, 'position-is-acting-last'), 0)
  assert.equal(check(t, 'wrong').moved, 0)
  assert.equal(level(t, 'position-is-acting-last'), 0, 'there is no level below never having heard of it')
})

test('questions stop at 4; only teaching an edge case back reaches 5', () => {
  const t = topicWithMap('The top level is taught')
  for (let i = 0; i < 12; i++) check(t, 'right')
  assert.equal(level(t, 'position-is-acting-last'), 4, 'right answers alone cap at 4')
  assert.equal(check(t, 'taught-it').moved, 1)
  assert.equal(level(t, 'position-is-acting-last'), 5)

  const u = topicWithMap('Taught-it below the cap')
  assert.equal(check(u, 'taught-it').moved, 0, 'below 4, taught-it is an ordinary right and needs its pair')
  assert.equal(check(u, 'taught-it').moved, 1)
})

test('the next review is spaced by the level an answer leaves', () => {
  const t = topicWithMap('Due dates')
  const idea = () => mem.readQuiz().topics[t].ideas.find(i => i.id === 'position-is-acting-last')
  assert.equal(idea().due, null, 'an idea never tested is not due — it is next')
  check(t, 'wrong', '2026-11-10')
  assert.equal(idea().due, '2026-11-11', 'level 0: tomorrow')
  check(t, 'right', '2026-11-10')
  check(t, 'right', '2026-11-10')
  assert.equal(idea().due, '2026-11-11', 'level 1: a day')
  check(t, 'right', '2026-11-10')
  check(t, 'right', '2026-11-10')
  assert.equal(idea().due, '2026-11-12', 'level 2: two days')
  check(t, 'right', '2026-11-28')
  check(t, 'right', '2026-11-28')
  assert.equal(idea().due, '2026-12-02', 'level 3: four days, across a month end')

  const due = mem.quizDue('2026-12-02').filter(d => d.topic === t)
  assert.deepEqual(due.map(d => d.idea), ['position-is-acting-last'])
  assert.equal(mem.quizDue('2026-12-01').filter(d => d.topic === t).length, 0)
})

test('the map is set once: later plans add ideas, never drop or rename one', () => {
  const t = topicWithMap('A stable map')
  check(t, 'right')
  check(t, 'right')
  const out = mem.planQuiz({ topic: t, ideas: ['Something new entirely'] })
  assert.deepEqual(out.added, ['something-new-entirely'])
  const ids = mem.readQuiz().topics[t].ideas.map(i => i.id)
  assert.equal(ids.length, 5, 'the four it was not told about are still there')
  assert.equal(level(t, 'position-is-acting-last'), 1, 'and keep their levels')
  assert.equal(mem.planQuiz({ topic: t, ideas: IDEAS }).added.length, 0, 'repeating an idea adds nothing')
})

test('a first map needs four to eight ideas, and a typed topic must exist first', () => {
  const { id } = mem.addQuizTopic({ title: 'Too few ideas' })
  assert.throws(() => mem.planQuiz({ topic: id, ideas: ['one', 'two'] }), /4 to 8/)
  assert.equal(mem.readQuiz().topics[id].ideas.length, 0, 'a refused plan writes nothing')
  assert.throws(() => mem.planQuiz({ topic: 'never-added', ideas: IDEAS }), /no topic/)
})

test('a typed topic can be added and removed; a lesson topic cannot be removed', () => {
  const a = mem.addQuizTopic({ title: 'Playing the bubble' })
  assert.equal(a.id, 'playing-the-bubble')
  assert.equal(mem.addQuizTopic({ title: 'Playing the bubble' }).id, a.id, 'adding it twice is one topic')
  assert.equal(mem.removeQuizTopic(a.id), true)
  assert.equal(mem.readQuiz().topics[a.id], undefined)
  assert.equal(mem.removeQuizTopic(a.id), false, 'a failed removal must not report success')

  mem.planQuiz({ topic: 'lesson-where-you-sit', title: 'Where you sit', lesson: 'where-you-sit', ideas: IDEAS })
  assert.equal(mem.removeQuizTopic('lesson-where-you-sit'), false, 'lessons are permanent, and so is their quiz')
  assert.ok(mem.readQuiz().topics['lesson-where-you-sit'])

  // A typed title cannot take a lesson's id, or the scope of the review.
  assert.equal(mem.addQuizTopic({ title: 'Lesson where you sit' }).id, 'topic-lesson-where-you-sit')
  assert.equal(mem.addQuizTopic({ title: 'Review' }).id, 'topic-review')
})

test('the quiz tools write, so a read-only eval leaves them out', () => {
  assert.ok(TOOLS.quiz_plan && TOOLS.quiz_record)
  assert.ok(WRITE_TOOLS.has('quiz_plan') && WRITE_TOOLS.has('quiz_record'))
})

test('a figure in a quiz note is refused, and nothing is recorded', async () => {
  const t = topicWithMap('Figures refused')
  const run = input => TOOLS.quiz_record.execute(input, { toolCallId: 't', messages: [] })
  const out = await run({ topic: t, idea: 'position-is-acting-last', result: 'wrong', note: 'He thinks he wins 40% of small blinds' })
  assert.doesNotMatch(out, /Level/, 'a refusal, not a marked answer')
  assert.equal(mem.readQuiz().topics[t].ideas[0].checks.length, 0)
  const mis = await run({ topic: t, idea: 'position-is-acting-last', result: 'wrong', misconception: 'Completing costs only 0.5bb so it is free' })
  assert.equal(mem.readQuiz().topics[t].misconceptions.length, 0, mis)

  const ok = await run({
    topic: t,
    idea: 'position-is-acting-last',
    result: 'wrong',
    note: 'Thought acting first was an advantage',
    misconception: 'Acting first lets you take the initiative',
  })
  assert.match(ok, /Level stays at 0/)
  assert.match(ok, /█|░/, 'the map comes back as bars')
  assert.deepEqual(mem.readQuiz().topics[t].misconceptions, ['Acting first lets you take the initiative'])
})

test('the quiz tool resolves a coded lesson topic from its outline', async () => {
  const out = await TOOLS.quiz_plan.execute(
    { topic: 'lesson-raise-or-fold', ideas: ['Limping gives up three things', 'A limp says weak', 'VPIP and PFR', 'Raise or fold'] },
    { toolCallId: 't', messages: [] }
  )
  assert.match(out, /Raise or fold/)
  assert.equal(mem.readQuiz().topics['lesson-raise-or-fold'].lesson, 'raise-or-fold')
  const bad = await TOOLS.quiz_plan.execute({ topic: 'lesson-no-such-lesson', ideas: IDEAS }, { toolCallId: 't', messages: [] })
  assert.match(bad, /No lesson matches/)
})

test('a quiz thread gets the quiz rules, and its map from quiz.json', async () => {
  const note = scopeNote('quiz_anything')
  assert.match(note, /MULTIPLE CHOICE/)
  assert.match(note, /Each turn is one question and nothing else/)
  assert.match(note, /Do not call\s+`quiz_record`/, 'the app records a multiple-choice answer; the coach must not count it again')
  assert.doesNotMatch(scopeNote('global'), /Each turn is one question/, 'outside the quiz the coach is unchanged')

  const t = topicWithMap('Prompt carries the map')
  check(t, 'right')
  check(t, 'right')
  const block = await quizBlock(`quiz_${t}`)
  assert.match(block, new RegExp(`Topic id for \`quiz_plan\` and \`quiz_question\`: ${t}`))
  assert.match(block, /\[position-is-acting-last\] █░░░░ level 1/)
  assert.match(block, /No lesson yet[\s\S]*OFFER to write the lesson/, 'a topic without a lesson reminds it of the offer-first rule')

  const fresh = await quizBlock('quiz_lesson-counting-outs')
  assert.match(fresh, /What the lesson "Counting outs" teaches/)
  assert.match(fresh, /call `quiz_plan` first/)

  assert.match(await quizBlock('quiz_gone-topic'), /no topic "gone-topic"/)
})

test('the review carries every due idea, across topics', async () => {
  const t = topicWithMap('Review source')
  check(t, 'wrong', '2000-01-01')
  const block = await quizBlock('quiz_review')
  assert.match(block, /The review — what is due/)
  assert.match(block, new RegExp(`topic id: ${t}`))
  assert.match(block, /Due: \[position-is-acting-last\]/)
})

test('every coded lesson has an outline, without figures', async () => {
  // Read from the file, since src/lessons/index.ts imports React components.
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'lessons', 'index.ts'), 'utf8')
  const ids = [...src.matchAll(/^\s{4}id: '([^']+)'/gm)].map(m => m[1])
  assert.ok(ids.length >= 6, 'parsed suspiciously few lesson ids')
  const { LESSON_OUTLINES, findMeasurements } = await engine()
  for (const id of ids) {
    assert.ok(LESSON_OUTLINES[id], `no outline for the lesson "${id}"`)
    for (const idea of LESSON_OUTLINES[id].ideas) {
      assert.deepEqual(findMeasurements(idea), [], `a figure in the outline of "${id}": ${idea}`)
    }
  }
})

test('the hosted notes route and the local one carry the quiz the same way', () => {
  // Two copies of one endpoint (CLAUDE.md: they must stay field for field), and
  // the Quiz tab reads `quiz` from it and posts its topic changes to it.
  const root = path.join(import.meta.dirname, '..')
  const local = fs.readFileSync(path.join(root, 'server', 'coach', 'routes.mjs'), 'utf8')
  const hosted = fs.readFileSync(path.join(root, 'online', 'functions', 'coach', 'notes.ts'), 'utf8')
  for (const [name, src] of [['routes.mjs', local], ['notes.ts', hosted]]) {
    assert.match(src, /quiz: (memory\.)?readQuiz\(\)/, `${name} does not return the quiz`)
    assert.match(src, /'add-topic'/, `${name} cannot add a topic`)
    assert.match(src, /'remove-topic'/, `${name} cannot remove a topic`)
    assert.match(src, /'quiz-answer'[\s\S]*answerQuizQuestion\(/, `${name} cannot mark a multiple-choice answer`)
    assert.match(src, /deleteThread\(`quiz_\$\{id\}`\)/, `${name} leaves a removed topic's conversation behind`)
  }
})

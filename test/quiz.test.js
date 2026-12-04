import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { quizTool } from '../lib/quiz.js'
import { sessionTool } from '../lib/session.js'
import { CODES, addDays, today } from '../lib/schema.js'
import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'

const UNITS = [
  { id: 'prop', title: '命题', minutes: 25, concepts: ['命题', '真值'] },
  { id: 'arg', title: '论证', minutes: 20, dependsOn: ['prop'], concepts: ['论证'] },
  { id: 'tab', title: '真值表', minutes: 20, dependsOn: ['arg'], concepts: ['真值表'] },
]

/**
 * @param {import('node:test').TestContext} t
 * @param {object} [overrides]
 */
async function setup(t, overrides = {}) {
  const root = freshRoot('quiz')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS, ...overrides })
  const dir = path.join(root, 'subjects', 'logic')
  return {
    root,
    store,
    dir,
    subjectFile: path.join(dir, 'subject.json'),
    unitsFile: path.join(dir, 'units.json'),
    resumeFile: path.join(dir, 'resume.json'),
    cardsFile: path.join(dir, 'cards.json'),
  }
}

const ask = (store, questions, extra = {}) => quizTool(store, { action: 'ask', subject: 'logic', questions, ...extra })
const grade = (store, results, extra = {}) => quizTool(store, { action: 'grade', subject: 'logic', results, ...extra })

test('ask records the round and moves the opening unit to doing', async t => {
  const { store, unitsFile } = await setup(t)
  const result = await ask(store, [{ id: 'q1', prompt: '什么是命题？' }, { id: 'q2', prompt: '举一个例子。' }])
  assert.equal(result.data.round, 1)
  assert.equal(result.data.remainingRounds, 1)
  assert.equal(result.data.overrideApplied, false)
  assert.match(result.body, /这轮记下了：2 道题/)
  assert.match(result.body, /还剩 1 轮/)

  const units = readJsonFile(unitsFile)
  assert.equal(units.units.find(unit => unit.id === 'prop').status, 'doing')
})

test('a third round in the same day is refused and writes nothing', async t => {
  const { store, subjectFile } = await setup(t)
  await ask(store, [{ id: 'q1', prompt: '一' }])
  await ask(store, [{ id: 'q2', prompt: '二' }])
  const before = fs.readFileSync(subjectFile)
  await assert.rejects(
    () => ask(store, [{ id: 'q3', prompt: '三' }]),
    error => error.code === CODES.TWO_ROUNDS_SAME_DAY
      && error.data.rounds === 2
      && /讲讲或聊聊/.test(error.message),
  )
  assert.deepEqual(fs.readFileSync(subjectFile), before, 'the refused round left the file untouched')
})

test('override lets a third round through and leaves a journal trace', async t => {
  const { store } = await setup(t)
  await ask(store, [{ id: 'q1', prompt: '一' }])
  await ask(store, [{ id: 'q2', prompt: '二' }])
  const result = await ask(store, [{ id: 'q3', prompt: '三' }], { override: true })
  assert.equal(result.data.round, 3)
  assert.equal(result.data.overrideApplied, true)
  assert.equal(result.data.remainingRounds, 0)
  assert.match(result.body, /你说要，那就再出一轮/)

  const { entries } = store.readJournal(50)
  const last = entries.at(-1)
  assert.equal(last.event, '出题')
  assert.equal(last.payload.override, true)
})

test('questions are validated before anything is written', async t => {
  const { store, subjectFile } = await setup(t)
  const before = fs.readFileSync(subjectFile)
  await assert.rejects(() => ask(store, []), error => error.code === CODES.NOTE_INCOMPLETE)
  await assert.rejects(
    () => ask(store, [{ id: 'q1', prompt: 'a' }, { id: 'q1', prompt: 'b' }]),
    error => error.code === CODES.NOTE_INCOMPLETE,
  )
  await assert.rejects(
    () => ask(store, Array.from({ length: 6 }, (_, index) => ({ id: `q${index}`, prompt: 'x' }))),
    error => error.code === CODES.UNITS_LIMIT,
  )
  await assert.rejects(
    () => ask(store, [{ id: 'q1', prompt: 'x', unit: 'missing' }]),
    error => error.code === CODES.UNIT_NOT_FOUND,
  )
  await assert.rejects(() => ask(store, [{ id: 'q1', prompt: 'x' }], { mode: 'weird' }), error => error.code === CODES.SECTION_UNKNOWN)
  assert.deepEqual(fs.readFileSync(subjectFile), before, 'all four rejections wrote nothing')
})

test('grade turns wrong answers into cards, one per unit+concept', async t => {
  const { store, cardsFile } = await setup(t)
  const questions = [
    { id: 'q1', prompt: '什么是命题？', unit: 'prop' },
    { id: 'q2', prompt: '举一个不是命题的句子。', unit: 'prop' },
  ]
  const first = await grade(store, [{ id: 'q1', correct: true }, { id: 'q2', correct: false, note: '漏了疑问句' }], { questions })
  assert.equal(first.data.correct, 1)
  assert.equal(first.data.total, 2)
  assert.equal(first.data.cardsCreated.length, 1)

  const cards = readJsonFile(cardsFile)
  assert.equal(cards.cards.length, 1)
  const card = cards.cards[0]
  assert.equal(card.unitId, 'prop')
  assert.equal(card.source, 'quiz')
  assert.equal(card.prompt, '举一个不是命题的句子。')
  assert.equal(card.due, addDays(today(), 1))
  assert.equal(card.intervalDays, 1)
  assert.equal(card.lapses, 1)

  // 同一个知识点再错一次：加在原来那张卡上，不新建。
  const second = await grade(store, [{ id: 'q2', correct: false, note: '漏了疑问句' }], { questions })
  assert.equal(second.data.cardsCreated.length, 0)
  const again = readJsonFile(cardsFile)
  assert.equal(again.cards.length, 1)
  assert.equal(again.cards[0].id, card.id)
  assert.equal(again.cards[0].lapses, 2)
})

test('grade without the questions still lands a card for the wrong answer', async t => {
  const { store, cardsFile } = await setup(t)
  await ask(store, [{ id: 'q1', prompt: '一' }, { id: 'q2', prompt: '二' }])

  // 真实调用里，批改时通常只带 id + correct，不带题面。
  const result = await grade(store, [{ id: 'q1', correct: true }, { id: 'q2', correct: false }])
  assert.equal(result.data.cardsCreated.length, 1)
  const card = readJsonFile(cardsFile).cards[0]
  assert.equal(card.unitId, 'prop')
  assert.equal(card.concept, 'q2')
  assert.equal(card.prompt, '题 q2')
})

test('checkup picks learned units first and records the checkup on the resume', async t => {
  const { store, resumeFile } = await setup(t)
  await ask(store, [{ id: 'q1', prompt: '一' }])
  const result = await quizTool(store, { action: 'checkup', subject: 'logic' })
  assert.equal(result.data.count, result.data.units.length)
  assert.deepEqual(result.data.topics, result.data.units.map(unit => unit.title))
  assert.ok(result.data.count >= 1)
  assert.match(result.body, /先看这/)

  const resume = readJsonFile(resumeFile)
  assert.equal(resume.checkup.required, true)
  assert.equal(resume.checkup.date, today())
  assert.equal(resume.checkup.disposition, null)
  const { entries } = store.readJournal(50)
  assert.equal(entries.at(-1).event, '体检')
})

test('checkup defaults to three blocks and clamps the count', async t => {
  const root = freshRoot('quiz-many')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: ['alpha', 'beta', 'gamma', 'delta'].map(id => ({ id, title: id.toUpperCase(), minutes: 20 })),
  })
  const result = await quizTool(store, { action: 'checkup', subject: 'logic' })
  assert.equal(result.data.count, 3)

  const clamped = await quizTool(store, { action: 'checkup', subject: 'logic', count: 9 })
  assert.equal(clamped.data.count, 4, 'only four units exist')
})

test('checkup dispositions move the cursor and keep the notes', async t => {
  const { store, resumeFile } = await setup(t)
  await ask(store, [{ id: 'q1', prompt: '一' }])

  const resume = readJsonFile(resumeFile)
  store.writeResume('logic', { ...resume, unit: 'arg', step: 'read' })
  const units = readJsonFile(path.join(path.dirname(resumeFile), 'units.json'))
  units.units = units.units.map(unit => (unit.id === 'prop' ? { ...unit, status: 'done' } : unit))
  store.writeUnits('logic', units)

  // 一半对一半错 → 退一个单元
  const stepped = await grade(store, [
    { id: 'c1', correct: true }, { id: 'c2', correct: true },
    { id: 'c3', correct: false }, { id: 'c4', correct: false },
  ], { mode: 'checkup' })
  assert.equal(stepped.data.disposition, 'partial')
  assert.match(stepped.body, /回「命题」把要点重讲/)
  let after = readJsonFile(resumeFile)
  assert.equal(after.unit, 'prop')
  assert.equal(after.step, 'explain')
  assert.equal(after.checkup.disposition, 'partial')

  // 大多错 → 回到单元起点
  const restarted = await grade(store, [
    { id: 'c1', correct: true }, { id: 'c2', correct: false },
    { id: 'c3', correct: false }, { id: 'c4', correct: false },
  ], { mode: 'checkup' })
  assert.equal(restarted.data.disposition, 'fail')
  after = readJsonFile(resumeFile)
  assert.equal(after.unit, 'prop')
  assert.equal(after.checkup.disposition, 'fail')

  // 全对 → 继续
  const passed = await grade(store, [
    { id: 'c1', correct: true }, { id: 'c2', correct: true },
    { id: 'c3', correct: true }, { id: 'c4', correct: true },
  ], { mode: 'checkup' })
  assert.equal(passed.data.disposition, 'pass')
  assert.match(passed.body, /都还记得/)
})

test('a degraded quiz asks whether anything is still unclear', async t => {
  const { store, resumeFile } = await setup(t)
  await ask(store, [{ id: 'q1', prompt: '一' }], { mode: 'degrade' })
  const result = await grade(store, [{ id: 'q1', correct: false }], { mode: 'degrade' })
  assert.equal(result.data.askUnclear, true)
  assert.match(result.body, /还有没有不懂的地方/)
  const resume = readJsonFile(resumeFile)
  assert.equal(resume.explain.degraded, true)
})

test('ask warns when the explanation is still stuck', async t => {
  const { store, resumeFile } = await setup(t)
  const resume = readJsonFile(resumeFile)
  store.writeResume('logic', {
    ...resume,
    unit: 'prop',
    explain: { unit: 'prop', probeCount: 2, active: true, mustRestate: false, degraded: false, lastReaction: 'jargon', pendingUnclear: false, updatedAt: resume.updatedAt },
  })
  const result = await ask(store, [{ id: 'q1', prompt: '一' }])
  assert.equal(result.data.mustSwitchTo, 'explain')
  assert.match(result.body, /别继续出题/)
})

test('an archived subject refuses quizzes', async t => {
  const { store } = await setup(t)
  const subject = store.readSubject('logic').subject
  store.writeSubject('logic', { ...subject, status: 'archived' })
  await assert.rejects(() => ask(store, [{ id: 'q1', prompt: '一' }]), error => error.code === CODES.ARCHIVED)
})

test('the quiz tool rejects unknown actions with the section code', async t => {
  const { store } = await setup(t)
  await assert.rejects(
    () => quizTool(store, { action: 'nope', subject: 'logic' }),
    error => error.code === CODES.SECTION_UNKNOWN,
  )
})

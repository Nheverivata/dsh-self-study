import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { reviewTool } from '../lib/review.js'
import { CODES, addDays, today } from '../lib/schema.js'
import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'

const UNITS = [
  { id: 'prop', title: '命题', minutes: 25, concepts: ['命题'] },
  { id: 'arg', title: '论证', minutes: 20, dependsOn: ['prop'], concepts: ['论证'] },
]

const CARD_DEFAULTS = {
  unitId: 'prop',
  concept: '命题',
  prompt: '什么是命题？',
  answer: '能判断真假的句子',
  source: 'quiz',
  due: today(),
  intervalDays: 1,
  lapses: 0,
  createdAt: '2026-11-01T09:00:00+08:00',
  lastReviewedAt: null,
  lastResult: null,
  skippedOn: null,
  retired: false,
}

/**
 * @param {import('node:test').TestContext} t
 * @param {object[]} [cards]
 */
async function setup(t, cards = []) {
  const root = freshRoot('review')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  const dir = path.join(root, 'subjects', 'logic')
  if (cards.length > 0) {
    store.writeCards('logic', { schemaVersion: 2, rev: 0, cards, queue: null })
  }
  return { root, store, dir, cardsFile: path.join(dir, 'cards.json') }
}

/**
 * @param {number} count
 * @returns {object[]}
 */
function makeCards(count) {
  return Array.from({ length: count }, (_, index) => ({
    ...CARD_DEFAULTS,
    id: `card-${(0x100000 + index).toString(16)}`,
    concept: `概念${index + 1}`,
    prompt: `第 ${index + 1} 个问题？`,
  }))
}

const due = (store, extra = {}) => reviewTool(store, { action: 'due', subject: 'logic', ...extra })
const submit = (store, cardId, result, extra = {}) => reviewTool(store, { action: 'submit', subject: 'logic', cardId, result, ...extra })

test('due takes twelve cards when minutes is omitted', async t => {
  const { store } = await setup(t, makeCards(15))
  const result = await due(store)
  assert.equal(result.data.limit, 12)
  assert.equal(result.data.today.length, 12)
  assert.equal(result.data.minutes, null)
  assert.match(result.body, /^今天 12 张卡：\n1\. /)
  assert.match(result.body, /做完一张说一声。$/)
})

test('explicit minutes map to 4 / 12 / 12 / 12 cards', async t => {
  const { store } = await setup(t, makeCards(15))
  for (const [minutes, expected] of [[5, 4], [15, 12], [25, 12], [60, 12]]) {
    const result = await due(store, { minutes })
    assert.equal(result.data.limit, expected, `minutes=${minutes}`)
    assert.equal(result.data.minutes, minutes)
    assert.ok(result.data.today.length <= expected)
  }
})

test('due never reports how many cards are waiting overall', async t => {
  const { store } = await setup(t, makeCards(15))
  const result = await due(store, { minutes: 5 })
  assert.equal(Object.prototype.hasOwnProperty.call(result.data, 'backlog'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(result.data, 'total'), false)
  assert.doesNotMatch(result.body, /总共|到期总数|还有 \d+ 张到期/)
})

test('the same morning reuses its queue instead of rewriting cards', async t => {
  const { store, cardsFile } = await setup(t, makeCards(4))
  const first = await due(store, { minutes: 15 })
  const bytes = fs.readFileSync(cardsFile)
  const second = await due(store, { minutes: 15 })
  assert.deepEqual(second.data.today.map(card => card.cardId), first.data.today.map(card => card.cardId))
  assert.deepEqual(fs.readFileSync(cardsFile), bytes, 'a reused queue is not rewritten')
})

test('submit pass stretches the interval and shrinks the batch', async t => {
  const { store, cardsFile } = await setup(t, makeCards(2))
  await due(store, { minutes: 15 })
  const result = await submit(store, 'card-100000', 'pass')
  assert.equal(result.data.intervalDays, 3)
  assert.equal(result.data.due, addDays(today(), 3))
  assert.equal(result.data.remaining, 1)
  assert.equal(result.data.idempotent, false)
  assert.match(result.body, /这张过了，下次再见。/)
  assert.match(result.body, /还剩 1 张。/)

  const card = readJsonFile(cardsFile).cards.find(item => item.id === 'card-100000')
  assert.equal(card.lastReviewedAt, today())
  assert.equal(card.lastResult, 'pass')
  assert.equal(card.due, addDays(today(), 3))
})

test('a repeated submit of the same result writes nothing', async t => {
  const { store, cardsFile } = await setup(t, makeCards(2))
  await due(store, { minutes: 15 })
  const first = await submit(store, 'card-100000', 'pass')
  const bytes = fs.readFileSync(cardsFile)
  const again = await submit(store, 'card-100000', 'pass')
  assert.equal(again.data.idempotent, true)
  assert.equal(again.data.due, first.data.due)
  assert.deepEqual(fs.readFileSync(cardsFile), bytes, 'the replay is a no-op')
})

test('submit fail resets the interval and counts a lapse', async t => {
  const { store, cardsFile } = await setup(t, makeCards(1))
  await due(store)
  const result = await submit(store, 'card-100000', 'fail')
  assert.equal(result.data.intervalDays, 1)
  assert.equal(result.data.due, addDays(today(), 1))
  assert.match(result.body, /这张先记下，明天再来。/)
  const card = readJsonFile(cardsFile).cards[0]
  assert.equal(card.lapses, 1)
  assert.equal(card.lastResult, 'fail')
})

test('skip keeps the due date and records no verdict', async t => {
  const { store, cardsFile } = await setup(t, makeCards(2))
  await due(store, { minutes: 15 })
  const before = readJsonFile(cardsFile).cards.find(item => item.id === 'card-100000')
  const result = await reviewTool(store, { action: 'skip', subject: 'logic', cardId: 'card-100000' })
  assert.equal(result.data.skipped, true)
  assert.equal(result.data.nextDue, before.due)
  assert.match(result.body, /跳过了。/)

  const card = readJsonFile(cardsFile).cards.find(item => item.id === 'card-100000')
  assert.equal(card.skippedOn, today())
  assert.equal(card.due, before.due)
  assert.equal(card.intervalDays, before.intervalDays)
  assert.equal(card.lastResult, 'skip')

  const { entries } = store.readJournal(50)
  const last = entries.at(-1)
  assert.equal(last.event, '跳过')
  assert.equal(last.verdict, undefined, 'skip records no verdict')
})

test('an unknown card is a unit-level miss', async t => {
  const { store } = await setup(t, makeCards(1))
  await assert.rejects(
    () => submit(store, 'card-ffffffff', 'pass'),
    error => error.code === CODES.UNIT_NOT_FOUND,
  )
})

test('minutes outside the range are refused before anything is written', async t => {
  const { store, cardsFile } = await setup(t, makeCards(3))
  const bytes = fs.readFileSync(cardsFile)
  for (const minutes of [0, 4, 999, 12.5]) {
    await assert.rejects(() => due(store, { minutes }), error => error.code === CODES.MINUTES_RANGE)
  }
  assert.deepEqual(fs.readFileSync(cardsFile), bytes)
})

test('the most overdue card comes first', async t => {
  const cards = [
    { ...CARD_DEFAULTS, id: 'card-200001', concept: '今天到期', prompt: '今天？', due: today() },
    { ...CARD_DEFAULTS, id: 'card-200002', concept: '很久没见', prompt: '很久？', due: addDays(today(), -9) },
  ]
  const { store } = await setup(t, cards)
  const result = await due(store)
  assert.equal(result.data.today[0].cardId, 'card-200002')
})

test('cards that are not due yet stay out of the batch', async t => {
  const cards = [
    { ...CARD_DEFAULTS, id: 'card-300001', concept: '明天', prompt: '明天？', due: addDays(today(), 1) },
    { ...CARD_DEFAULTS, id: 'card-300002', concept: '下周', prompt: '下周？', due: addDays(today(), 7) },
  ]
  const { store } = await setup(t, cards)
  const result = await due(store)
  assert.deepEqual(result.data.today, [])
  assert.equal(result.body, '今天没有到期的卡。')
})

test('finishing the morning batch does not resurrect it later', async t => {
  const { store } = await setup(t, makeCards(2))
  await due(store, { minutes: 15 })
  await submit(store, 'card-100000', 'pass')
  await reviewTool(store, { action: 'skip', subject: 'logic', cardId: 'card-100001' })
  const again = await due(store, { minutes: 15 })
  assert.deepEqual(again.data.today, [])
  assert.equal(again.body, '今天没有到期的卡。')
})

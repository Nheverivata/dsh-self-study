import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'
import { close, note, open } from '../lib/session.js'
import { finish } from '../lib/explain.js'
import { mergeCards } from '../lib/cards.js'
import { addDays, CODES, today } from '../lib/schema.js'

/**
 * Two units, so a card can be matched in one unit and merge in another.
 * @param {import('../lib/store.js').Store} store
 */
async function seed(store) {
  return scaffoldSubject(store, {
    units: [
      { id: 'prop', title: '命题', minutes: 20, concepts: ['命题', '真值'] },
      { id: 'conn', title: '联结词', minutes: 20, concepts: ['合取'] },
    ],
  })
}

/**
 * @param {string} id
 * @param {object} extra
 */
function cardObject(id, extra = {}) {
  return {
    id,
    unitId: 'prop',
    concept: '命题',
    prompt: '什么是命题？',
    answer: '能判断真假的句子。',
    source: 'manual',
    due: today(),
    intervalDays: 2,
    lapses: 0,
    createdAt: '2026-01-01T00:00:00+08:00',
    lastReviewedAt: null,
    lastResult: null,
    skippedOn: null,
    retired: false,
    ...extra,
  }
}

/** @param {import('../lib/store.js').Store} store */
function cardsOf(store) {
  return store.readCards('logic').cards
}

/** @param {string} file */
function hash(file) {
  return fs.readFileSync(file).toString('base64')
}

/** @param {import('../lib/store.js').Store} store */
function cardsFile(store) {
  return path.join(store.root, 'subjects', 'logic', 'cards.json')
}

/** @param {import('../lib/store.js').Store} store */
function noteFile(store) {
  return path.join(store.root, 'subjects', 'logic', 'note.md')
}

/** @param {import('../lib/store.js').Store} store */
function resumeFile(store) {
  return path.join(store.root, 'subjects', 'logic', 'resume.json')
}

/** @param {import('../lib/store.js').Store} store */
function resumeOf(store) {
  return store.readResume('logic').resume
}

/** @param {import('../lib/store.js').Store} store */
async function openSession(store) {
  await open(store, { subject: 'logic', minutes: 10, unit: 'prop' })
}

test('points become cards in call order and the note keeps the snapshot', async t => {
  const root = freshRoot('cards-points')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)

  const points = ['命题就是能判断真假的句子', '真值只有真假两种']
  const result = await note(store, {
    subject: 'logic',
    positioning: '先分清命题',
    points,
    cardFromPoints: [0, 1],
  })

  const cards = cardsOf(store).cards
  assert.equal(cards.length, 2)
  assert.deepEqual(result.data.cards, cards.map(card => card.id))
  assert.equal(cards[0].prompt, `用自己的话说说：${points[0]}`)
  assert.equal(cards[0].answer, points[0])
  assert.equal(cards[0].source, 'points')
  assert.equal(cards[0].lapses, 1)
  assert.equal(cards[0].intervalDays, 1)
  assert.equal(cards[0].due, addDays(today(), 1))
  assert.equal(cards[1].prompt, `用自己的话说说：${points[1]}`)
  assert.deepEqual(resumeOf(store).notePoints, points)
})

test('writing cards bumps rev and stamps updatedAt', async t => {
  const root = freshRoot('cards-updated-at')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)
  const before = JSON.parse(fs.readFileSync(cardsFile(store), 'utf8'))

  await note(store, { subject: 'logic', positioning: '一个要点', points: ['命题'], cardFromPoints: [0] })
  const doc = JSON.parse(fs.readFileSync(cardsFile(store), 'utf8'))
  assert.equal(doc.rev, before.rev + 1)
  assert.match(doc.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
  assert.equal(store.readCards('logic').warnings.length, 0)
})

test('close turns the snapshot into cards, records lastClose.cards, and replays', async t => {
  const root = freshRoot('cards-close')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)

  const points = ['合取要求两边都真', '析取只要一边真']
  await note(store, { subject: 'logic', positioning: '联结词', points })

  // Indices address the note snapshot, not the close call's own arguments.
  const result = await close(store, { subject: 'logic', cardFromPoints: [1, 0] })
  const cards = cardsOf(store).cards
  assert.equal(cards.length, 2)
  assert.equal(cards[0].answer, points[1])
  assert.equal(cards[1].answer, points[0])
  assert.deepEqual(result.data.cards, cards.map(card => card.id))
  assert.deepEqual(resumeOf(store).lastClose.cards, result.data.cards)
  assert.deepEqual(resumeOf(store).notePoints, [])

  const replay = await close(store, { subject: 'logic', cardFromPoints: [1, 0] })
  assert.equal(replay.data.idempotent, true)
  assert.deepEqual(replay.data.cards, result.data.cards)
  assert.deepEqual(replay.data.mergedCards, [])
  assert.equal(replay.data.skippedCards, 0)
  assert.equal(cardsOf(store).cards.length, 2)
})

test('a replay matches by sorted indices, whatever order they were sent in', async t => {
  const root = freshRoot('cards-replay-order')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)
  await note(store, {
    subject: 'logic',
    positioning: '两个要点',
    points: ['合取要求两边都真', '析取只要一边真'],
  })

  const first = await close(store, { subject: 'logic', cardFromPoints: [1, 0] })
  const cardsBefore = hash(cardsFile(store))
  const replay = await close(store, { subject: 'logic', cardFromPoints: [0, 1] })
  assert.equal(replay.data.idempotent, true)
  assert.deepEqual(replay.data.cards, first.data.cards)
  assert.equal(hash(cardsFile(store)), cardsBefore, 'cards.json is not rewritten')
})

test('a close without cardFromPoints writes no cards but still clears the snapshot', async t => {
  const root = freshRoot('cards-close-empty')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)
  await note(store, { subject: 'logic', positioning: '先看一眼', points: ['命题', '真值'] })
  const before = hash(cardsFile(store))

  const result = await close(store, { subject: 'logic' })
  assert.deepEqual(result.data.cards, [])
  assert.equal(hash(cardsFile(store)), before, 'cards.json is not rewritten')
  assert.deepEqual(resumeOf(store).notePoints, [])
  assert.equal(resumeOf(store).lastClose.cards.length, 0)
})

test('bad indices are ignored one by one and duplicates count once', async t => {
  const root = freshRoot('cards-bad-index')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)
  await note(store, { subject: 'logic', positioning: '两个要点', points: ['命题', '真值'] })

  const result = await close(store, { subject: 'logic', cardFromPoints: [0, 7, -1, 0] })
  assert.equal(result.data.cards.length, 1)
  const joined = result.warnings.join(' | ')
  assert.match(joined, /不在 0–1 里/)
  assert.match(joined, /下标 0 重复/)
  assert.equal(cardsOf(store).cards.length, 1)
})

test('all indices unusable leaves cards untouched and says so', async t => {
  const root = freshRoot('cards-index-none')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)
  await note(store, { subject: 'logic', positioning: '一个要点', points: ['命题'] })
  const before = hash(cardsFile(store))

  const result = await close(store, { subject: 'logic', cardFromPoints: [5] })
  assert.equal(hash(cardsFile(store)), before)
  assert.ok(result.warnings.some(line => line.includes('这些下标都没用上')))
})

test('cardFromPoints must be an array of at most 20 integers', async t => {
  const root = freshRoot('cards-shape')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)
  const before = hash(cardsFile(store))
  const resumeBefore = hash(resumeFile(store))
  const noteBefore = hash(noteFile(store))

  await assert.rejects(
    () => note(store, { subject: 'logic', positioning: 'x', points: ['命题'], cardFromPoints: '0' }),
    error => error.code === CODES.INPUT_INVALID,
  )
  await assert.rejects(
    () => note(store, {
      subject: 'logic',
      positioning: 'x',
      points: ['命题'],
      cardFromPoints: Array.from({ length: 21 }, (_, index) => index),
    }),
    error => error.code === CODES.INPUT_INVALID,
  )
  assert.equal(hash(cardsFile(store)), before, 'cards.json is untouched')
  assert.equal(hash(resumeFile(store)), resumeBefore, 'resume.json is untouched')
  assert.equal(hash(noteFile(store)), noteBefore, 'note.md is untouched')
})

test('dedupe is subject level, NFKC normalised, and keeps the first card', async t => {
  const root = freshRoot('cards-dedupe')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  // The unit must carry the concept, otherwise the point cannot match it.
  await scaffoldSubject(store, {
    units: [{ id: 'prop', title: '命题', minutes: 20, concepts: ['Café'] }],
  })
  store.writeCards('logic', {
    schemaVersion: 2,
    rev: 0,
    cards: [cardObject('card-cafe0001', { concept: 'Café', unitId: 'prop', retired: true })],
  })
  await openSession(store)

  // The combining accent and the lowercase spelling land on the same key.
  const result = await note(store, {
    subject: 'logic',
    positioning: '同一个词',
    points: ['cafe\u0301'],
    cardFromPoints: [0],
  })

  const cards = cardsOf(store).cards
  assert.equal(cards.length, 1)
  assert.equal(cards[0].id, 'card-cafe0001')
  assert.equal(cards[0].lapses, 1)
  assert.equal(cards[0].retired, false, 'a hit un-retires the card')
  assert.equal(result.data.mergedCards.length, 1)
  assert.equal(result.data.mergedCards[0].keptId, 'card-cafe0001')
  assert.match(result.data.mergedCards[0].droppedPrompt, /用自己的话说说/)
})

test('a card with no concept is never deduped', async t => {
  const root = freshRoot('cards-null-concept')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  // No unit concepts: every point keeps concept null.
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  await openSession(store)
  const result = await note(store, {
    subject: 'logic',
    positioning: '两句话',
    points: ['同一句话', '同一句话'],
    cardFromPoints: [0, 1],
  })
  const cards = cardsOf(store).cards
  assert.equal(cards.length, 2)
  assert.equal(cards[0].concept, null)
  assert.equal(cards[1].concept, null)
  assert.equal(result.data.mergedCards.length, 0)
})

test('the per-unit cap of six only applies to points and unclear cards', async t => {
  const root = freshRoot('cards-cap')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  const existing = Array.from({ length: 6 }, (_, index) => cardObject(`card-cap0000${index}`))
  store.writeCards('logic', { schemaVersion: 2, rev: 0, cards: existing })
  await openSession(store)

  const result = await note(store, {
    subject: 'logic',
    positioning: '加两条',
    points: ['命题的否定', '真值的种类'],
    cardFromPoints: [0, 1],
  })
  assert.equal(cardsOf(store).cards.length, 6)
  assert.equal(result.data.skippedCards, 2)
  assert.deepEqual(result.data.cardCap, { unit: 'prop', active: 6, limit: 6 })
  assert.ok(result.warnings.some(line => line.includes('6 张')))

  // Quiz-sourced cards are not limited by the per-unit cap.
  const merged = mergeCards(
    cardsOf(store),
    'logic',
    [{ unitId: 'prop', concept: '七', prompt: '第七张', answer: '', source: 'quiz' }],
    today(),
    [],
    { unitLimit: Infinity, limitedSources: [] },
  )
  assert.equal(merged.created.length, 1)
  assert.equal(merged.skipped.length, 0)
})

test('a failing cards write never fails the note', async t => {
  const root = freshRoot('cards-write-fail')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await openSession(store)

  const writeCards = store.writeCards.bind(store)
  store.writeCards = async () => {
    const error = new Error('EACCES: permission denied')
    error.code = 'EACCES'
    throw error
  }
  t.after(() => { store.writeCards = writeCards })

  const result = await note(store, {
    subject: 'logic',
    positioning: '存不上也得写便签',
    points: ['命题'],
    cardFromPoints: [0],
  })
  assert.equal(result.data.cardsWriteFailed, true)
  assert.deepEqual(result.data.cards, [])
  assert.ok(result.warnings.some(line => line.includes('卡没存上')))
  assert.ok(fs.readFileSync(noteFile(store), 'utf8').includes('命题'))
})

test('finish turns an unclear answer into a card and counts it in the ledger', async t => {
  const root = freshRoot('cards-unclear')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await open(store, { subject: 'logic', minutes: 10, unit: 'prop' })

  const result = await finish(store, {
    subject: 'logic',
    unit: 'prop',
    verdict: 'passed',
    transcript: '命题就是能判断真假的句子。',
    unclearAnswer: '合取和析取还是分不清',
  })
  const cards = cardsOf(store).cards
  assert.equal(cards.length, 1)
  assert.equal(cards[0].source, 'unclear')
  assert.equal(cards[0].prompt, '还没搞懂：合取和析取还是分不清')
  assert.equal(cards[0].answer, '')
  assert.deepEqual(result.data.cards, [cards[0].id])

  const journal = store.readJournal(50).entries.filter(entry => entry.event === '讲')
  assert.equal(journal.at(-1).payload.cardsCreated, 1)
})

test('a plain "没有" answer is clear and never becomes a card', async t => {
  const root = freshRoot('cards-unclear-clear')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  await open(store, { subject: 'logic', minutes: 10, unit: 'prop' })
  const cardsFile = path.join(root, 'subjects', 'logic', 'cards.json')
  const before = fs.existsSync(cardsFile) ? fs.readFileSync(cardsFile) : null

  const result = await finish(store, {
    subject: 'logic',
    unit: 'prop',
    verdict: 'passed',
    transcript: '命题就是能判断真假的句子。',
    unclearAnswer: '没有。',
  })
  assert.deepEqual(result.data.cards, [])
  assert.equal(result.data.mergedCards.length, 0)
  assert.equal(result.data.skippedCards, 0)
  assert.equal(fs.existsSync(cardsFile), before !== null, 'cards.json absence is unchanged')
  if (before !== null) assert.deepEqual(fs.readFileSync(cardsFile), before, 'cards.json bytes are unchanged')
  const journal = store.readJournal(50).entries.filter(entry => entry.event === '讲')
  assert.equal(journal.at(-1).payload.cardsCreated, 0)
})

test('an unclear answer under the unit cap is skipped silently', async t => {
  const root = freshRoot('cards-unclear-cap')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await seed(store)
  const existing = Array.from({ length: 6 }, (_, index) => cardObject(`card-full000${index}`))
  store.writeCards('logic', { schemaVersion: 2, rev: 0, cards: existing })
  await open(store, { subject: 'logic', minutes: 10, unit: 'prop' })

  const result = await finish(store, {
    subject: 'logic',
    unit: 'prop',
    verdict: 'partial',
    transcript: '讲了一半。',
    unclearAnswer: '还没想明白',
  })
  assert.equal(cardsOf(store).cards.length, 6)
  assert.deepEqual(result.data.cards, [])
  assert.equal(result.data.skippedCards, 1)
  assert.ok(!result.warnings.some(line => line.includes('6 张')), 'silent for unclear cards')
})

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { statusTool } from '../lib/status.js'
import { addDays, nowIso, today } from '../lib/schema.js'
import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'

/** @param {Partial<import('../lib/schema.js').Card>} overrides */
function card(overrides) {
  return {
    id: overrides.id,
    unitId: 'prop',
    concept: '命题',
    prompt: '什么是命题？',
    answer: '能判断真假的话。',
    source: 'quiz',
    due: today(),
    intervalDays: 1,
    lapses: 1,
    createdAt: nowIso(),
    lastReviewedAt: null,
    lastResult: null,
    skippedOn: null,
    retired: false,
    ...overrides,
  }
}

/**
 * @param {ReturnType<typeof storeAt>} store
 * @param {Record<string, number>} sources how many cards per source
 */
function seed(store, sources) {
  const cards = []
  let n = 0
  for (const [source, count] of Object.entries(sources)) {
    for (let i = 0; i < count; i += 1) {
      n += 1
      cards.push(card({
        id: `card-${n}`,
        source,
        concept: source === 'unclear' || source === 'points' ? null : `${source}-${i}`,
        prompt: `${source} ${i}`,
      }))
    }
  }
  store.writeCards('logic', { schemaVersion: 2, rev: 0, cards, queue: null })
}

/** @param {ReturnType<typeof storeAt>} store */
async function ready(store) {
  await scaffoldSubject(store)
  return store
}

test('this batch is counted by where the card came from', async t => {
  const root = freshRoot('reviews-sources')
  t.after(() => cleanup(root))
  const store = await ready(storeAt(root))
  seed(store, { quiz: 2, explain: 1, unclear: 1, points: 1, checkup: 1, manual: 1 })

  const result = await statusTool(store, { action: 'reviews', subject: 'logic' })
  assert.equal(result.data.remaining, 7)
  assert.deepEqual(result.data.bySource, {
    quiz: 2, explain: 1, unclear: 1, points: 1, checkup: 1, manual: 1,
  })
  // Fixed order, only non-zero parts, labels from the six sources.
  assert.match(result.body, /这一批 7 张：错题 2、讲解 1、没搞懂 1、要点 1、体检 1、手动 1。/)
  assert.equal(result.body.split('\n')[0], '这一批还剩 7 张。')
  assert.doesNotMatch(result.body, /%|准确|得分|连续/)
})

test('a source with no cards this batch is left out of the sentence', async t => {
  const root = freshRoot('reviews-sources-some')
  t.after(() => cleanup(root))
  const store = await ready(storeAt(root))
  seed(store, { quiz: 1, checkup: 2 })

  const result = await statusTool(store, { action: 'reviews', subject: 'logic' })
  assert.deepEqual(result.data.bySource, {
    quiz: 1, explain: 0, unclear: 0, points: 0, checkup: 2, manual: 0,
  })
  assert.match(result.body, /这一批 3 张：错题 1、体检 2。/)
  assert.doesNotMatch(result.body, /讲解 0|没搞懂 0|要点 0|手动 0/)
})

test('no cards today says none, not a row of zeroes', async t => {
  const root = freshRoot('reviews-sources-none')
  t.after(() => cleanup(root))
  const store = await ready(storeAt(root))
  seed(store, {})
  // A card that is due tomorrow is not this batch.
  store.writeCards('logic', {
    schemaVersion: 2,
    rev: 1,
    cards: [card({ id: 'card-later', due: addDays(today(), 3), createdAt: nowIso() })],
    queue: null,
  })

  const result = await statusTool(store, { action: 'reviews', subject: 'logic' })
  assert.equal(result.data.remaining, 0)
  assert.deepEqual(result.data.bySource, {
    quiz: 0, explain: 0, unclear: 0, points: 0, checkup: 0, manual: 0,
  })
  assert.equal(result.body, '今天没有要过的卡。')
  assert.doesNotMatch(result.body, /这一批|张：/)
})

test('retired cards are not part of the batch', async t => {
  const root = freshRoot('reviews-sources-retired')
  t.after(() => cleanup(root))
  const store = await ready(storeAt(root))
  seed(store, { quiz: 1 })
  const file = path.join(root, 'subjects', 'logic', 'cards.json')
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  doc.cards[0].retired = true
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n')

  const result = await statusTool(store, { action: 'reviews', subject: 'logic' })
  assert.equal(result.data.remaining, 0)
  assert.equal(result.body, '今天没有要过的卡。')
})

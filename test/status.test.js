import assert from 'node:assert/strict'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'
import { statusTool } from '../lib/status.js'
import { materialsTool } from '../lib/materials.js'
import { curriculumTool } from '../lib/curriculum.js'
import { nowIso, today } from '../lib/schema.js'
import { CODES } from '../lib/schema.js'

const HEADINGS = ['上次停在哪', '现在可以做什么', '别处还有什么']

/** @type {RegExp[]} */
const BANNED = [
  /落后/,
  /逾期/,
  /欠账/,
  /欠了/,
  /连续/,
  /打卡/,
  /排名/,
  /排行榜/,
  /分数/,
  /错误率/,
  /正确率/,
  /\d+\s*天(?!前)/,
  /天没学/,
  /你应该/,
]

/**
 * @param {string} text
 * @param {string} [where]
 */
function assertCalm(text, where = '') {
  for (const pattern of BANNED) {
    assert.equal(pattern.test(text), false, `${where} must not contain ${pattern}`)
  }
  assert.equal(text.includes('%'), false, `${where} must not contain a percentage`)
}

test('an empty root reads as calm text, not an empty state dump', async t => {
  const root = freshRoot('status-empty')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const result = await statusTool(store, { section: 'overview' })

  for (const heading of HEADINGS) assert.ok(result.body.includes(heading), `missing ${heading}`)
  assert.ok(result.body.indexOf(HEADINGS[0]) < result.body.indexOf(HEADINGS[1]))
  assert.ok(result.body.indexOf(HEADINGS[1]) < result.body.indexOf(HEADINGS[2]))
  assert.match(result.body, /还没有学科/)
  assertCalm(result.body, 'empty overview')
  assert.equal(result.data.section, 'overview')
  assert.deepEqual(result.data.sections.resume, [])
  assert.deepEqual(result.data.sections.ready, [])
})

test('overview keeps the three sections and exposes them as data', async t => {
  const root = freshRoot('status-overview')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await (await import('../lib/curriculum.js')).curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    units: [
      { id: 'prop', title: '命题是什么', block: '地基' },
      { id: 'neg', title: '否定', dependsOn: ['prop'] },
    ],
  })

  const result = await statusTool(store, { section: 'overview' })
  for (const heading of HEADINGS) assert.ok(result.body.includes(heading))
  assert.match(result.body, /逻辑学/)
  assertCalm(result.body, 'overview')

  assert.equal(result.data.section, 'overview')
  assert.equal(result.data.sections.resume.length, 1)
  assert.equal(result.data.sections.resume[0].subject, 'logic')
  assert.equal(result.data.sections.ready.length, 1)
  assert.match(result.data.sections.ready[0].reason, /命题是什么/)
  assert.equal(result.data.subjects.length, 1)
})

test('subject view answers where we stopped, what is possible, what else', async t => {
  const root = freshRoot('status-subject')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await (await import('../lib/curriculum.js')).curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    units: [{ id: 'prop', title: '命题是什么', block: '地基', minutes: 30 }],
  })

  const result = await statusTool(store, { section: 'subject', subject: 'logic' })
  for (const heading of HEADINGS) assert.ok(result.body.includes(heading))
  assert.match(result.body, /命题是什么/)
  assertCalm(result.body, 'subject view')
  assert.equal(result.data.section, 'subject')
  assert.equal(result.data.subject.id, 'logic')
  assert.equal(result.data.progress.total, 1)
})

test('thirty days away reads exactly like yesterday: no day counts, no blame', async t => {
  const root = freshRoot('status-idle')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await (await import('../lib/curriculum.js')).curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    units: [{ id: 'prop', title: '命题是什么' }],
  })

  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  await store.withLock(async () => {
    const { subject } = store.readSubject('logic')
    subject.lastStudiedAt = thirtyDaysAgo
    store.writeSubject('logic', subject)
    const { index } = store.readIndex({ required: true })
    index.subjects[0].lastTouchedAt = thirtyDaysAgo
    store.writeIndex(index)
  })

  const result = await statusTool(store, { section: 'overview' })
  assertCalm(result.body, '30-day overview')
  assert.equal(/\d+\s*天/.test(result.body), false, 'no "N days" anywhere')
  assert.match(result.body, /上次/)
})

test('reviews and trail are both live sections now', async t => {
  const root = freshRoot('status-later')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  for (const section of ['reviews', 'trail']) {
    const result = await statusTool(store, { section })
    assert.equal(result.data.section, section)
    assert.equal('implemented' in result.data, false, 'no placeholder flags any more')
    assert.ok(result.body.length > 0)
  }
})

test('a missing subject is STUDY_E_SUBJECT_REQUIRED and a bad section is STUDY_E_SECTION_UNKNOWN', async t => {
  const root = freshRoot('status-args')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await assert.rejects(
    () => statusTool(store, { section: 'subject' }),
    error => error.code === CODES.SUBJECT_REQUIRED,
  )
  await assert.rejects(
    () => statusTool(store, { section: 'nonsense' }),
    error => error.code === CODES.SECTION_UNKNOWN,
  )
  await assert.rejects(
    () => statusTool(store, { section: 'subject', subject: '../logic' }),
    error => error.code === CODES.PATH_TRAVERSAL,
  )
})

test('F3: a subject whose units.json cannot be read is never recommended', async t => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { curriculumTool } = await import('../lib/curriculum.js')

  const root = freshRoot('status-unreadable')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'u1', title: '命题' }] })
  await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'h1',
    title: '坏学科',
    tone: 'peer',
    stance: 'build',
    confirmed: true,
    units: [{ id: 'x1', title: '第一节' }],
  })
  fs.writeFileSync(path.join(root, 'subjects', 'h1', 'units.json'), '{ broken')

  const result = await statusTool(store, { section: 'overview' })

  assert.equal(result.body.includes('开 x1'), false, 'a broken subject is not offered as something to start')
  assert.equal(result.body.includes('坏学科'), false)
  assert.match(result.body, /读不出来/)
  assert.match(result.body, /validate/)
  assert.equal(result.data.sections.ready.some(row => row.subject === 'h1'), false)
  assert.deepEqual(result.data.sections.ready.map(row => row.subject), ['logic'])
})

test('QA-2 follow-up: sentences name units by title, never by id', async t => {
  const { curriculumTool } = await import('../lib/curriculum.js')
  const { open } = await import('../lib/session.js')

  const root = freshRoot('status-no-unit-ids')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: [
      { id: 'u1', title: '命题' },
      { id: 'u2', title: '论证', dependsOn: ['u1'] },
    ],
  })

  const before = await statusTool(store, { section: 'overview' })
  assert.equal(before.body.includes('u1'), false, before.body)
  assert.match(before.body, /开「命题」/)

  await open(store, { subject: 'logic', minutes: 25, unit: 'u1' })
  const opened = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.match(opened.body, /上次停在「命题」的/)
  assert.equal(/[ 。]\s*u1\b/.test(opened.body), false, opened.body)

  const shown = await curriculumTool({ store, action: 'show', subject: 'logic' })
  assert.equal(shown.body.includes('u1 '), false, shown.body)
  assert.match(shown.body, /- 命题 · /)
  assert.match(shown.body, /需先学「命题」/)
})

test('QA-2 follow-up: duplicate titles get a （2） suffix instead of an id', async t => {
  const { curriculumTool } = await import('../lib/curriculum.js')
  const root = freshRoot('status-duplicate-titles')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: [
      { id: 'a', title: '命题' },
      { id: 'b', title: '命题' },
    ],
  })

  const shown = await curriculumTool({ store, action: 'show', subject: 'logic' })
  assert.match(shown.body, /- 命题 · 25 分钟/)
  assert.match(shown.body, /- 命题（2） · 25 分钟/)

  const status = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.match(status.body, /开「命题」/)
  assert.match(status.body, /开「命题（2）」/)
})

test('reviews reports only this batch, never a backlog (SPEC A28)', async t => {
  const root = freshRoot('status-reviews')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20, concepts: ['命题'] }] })
  const on = today()
  const card = (index, due) => ({
    id: `card-${String(index).padStart(8, '0')}`,
    unitId: 'prop',
    concept: `概念 ${index}`,
    prompt: `题 ${index}`,
    answer: '答',
    source: 'quiz',
    due,
    intervalDays: 1,
    lapses: 0,
    createdAt: nowIso(),
    lastReviewedAt: null,
    lastResult: null,
    skippedOn: null,
    retired: false,
  })
  store.writeCards('logic', {
    schemaVersion: 2,
    rev: 0,
    cards: [card(1, on), card(2, on), card(3, on), card(4, '2099-01-01')],
    queue: null,
  })

  const result = await statusTool(store, { section: 'reviews', subject: 'logic' })

  assert.equal(result.data.remaining, 3)
  assert.equal(result.data.remainingMinutes, 4, 'three cards, a bit over one minute each')
  assert.equal('backlog' in result.data, false, 'no backlog count is ever exposed')
  assert.equal('total' in result.data, false)
  assert.match(result.body, /这一批还剩 3 张/)
  for (const pattern of [/共\s*\d+\s*张/, /积压/, /逾期/, /落后/]) {
    assert.equal(pattern.test(result.body), false, `reviews must not say ${pattern}`)
  }
})

test('reviews is calm when nothing is due and works across subjects', async t => {
  const root = freshRoot('status-reviews-empty')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })

  const empty = await statusTool(store, { section: 'reviews' })
  assert.match(empty.body, /今天没有要过的卡/)
  assert.equal(empty.data.remaining, 0)
  assert.equal(empty.data.remainingMinutes, 0)
})

test('the subject view lists materials with the same wording as export', async t => {
  const root = freshRoot('status-materials')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  await materialsTool(store, { action: 'add', subject: 'logic', title: '逻辑学导论', kind: 'book' })

  const result = await statusTool(store, { section: 'subject', subject: 'logic' })

  assert.match(result.body, /材料 1 份/)
  assert.match(result.body, /你的资料：「逻辑学导论」/)
  assert.equal(result.data.materials.length, 1)
})

test('reviews: an unknown subject is an error, not a calm lie (review M2)', async t => {
  const root = freshRoot('status-reviews-bad')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  await assert.rejects(
    () => statusTool(store, { section: 'reviews', subject: 'nope' }),
    error => error.code === 'STUDY_E_SUBJECT_NOT_FOUND',
  )
  await assert.rejects(
    () => statusTool(store, { section: 'reviews', subject: '../logic' }),
    error => error.code === 'STUDY_E_PATH_TRAVERSAL',
  )
})

test('an archived subject is marked in another subject’s 别处 section (0.4.2)', async t => {
  const root = freshRoot('status-archived-elsewhere')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { subject: 'logic', title: '逻辑学' })
  await scaffoldSubject(store, { subject: 'old', title: '旧科目' })
  await curriculumTool({ store, action: 'archive', subject: 'old', confirmed: true })

  const result = await statusTool(store, { section: 'subject', subject: 'logic' })

  assert.match(result.body, /- 旧科目 · 建（已归档，只读）/, 'an archived shelf-mate says so, in one line')
})

/**
 * `study_materials` (ARCH §13.1, SPEC A20–A23).
 *
 * The sheet under test is the learner's shelf: one row per normalised title,
 * cite/touch never invent a material, and freshness is a nudge ("该核一下了"),
 * never a deadline or a count of days.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt, stripLearnerQuotes } from './_fixture.js'
import { loadMaterials, materialsTool } from '../lib/materials.js'
import { statusTool } from '../lib/status.js'
import { CODES } from '../lib/schema.js'

const UNITS = [
  { id: 'prop', title: '命题', minutes: 20, concepts: ['命题'] },
  { id: 'arg', title: '论证', minutes: 25, dependsOn: ['prop'] },
]

/**
 * @param {import('../lib/store.js').Store} store
 * @param {string} [subject]
 * @returns {Promise<object>}
 */
async function add(store, input = {}) {
  return materialsTool(store, { action: 'add', subject: 'logic', title: '逻辑学导论', kind: 'book', ...input })
}

/**
 * @param {import('../lib/store.js').Store} store
 * @returns {object[]}
 */
function journalMaterials(store) {
  return store.readJournal(5000).entries.filter(entry => entry.event === '资料')
}

test('a second add with the same title keeps one row and writes no extra ledger line', async t => {
  const root = freshRoot('materials-dedupe')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })

  const first = await add(store)
  const second = await add(store)

  assert.equal(first.data.created, true)
  assert.equal(second.data.created, false)
  assert.equal(second.data.material.id, first.data.material.id)
  assert.match(second.body, /这份之前记过/)
  assert.equal(loadMaterials(store, 'logic').file.materials.length, 1)
  assert.equal(journalMaterials(store).length, 1, 'the second add wrote nothing new')
})

test('a different kind on an existing title is a warning, not a change', async t => {
  const root = freshRoot('materials-kind')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })

  await add(store, { kind: 'book' })
  const result = await add(store, { kind: 'paper', note: '第 3 章' })

  assert.equal(result.data.material.kind, 'book')
  assert.equal(result.data.material.note, '第 3 章')
  assert.ok(result.warnings.some(item => item.includes('kind 以首次为准')), 'warned about the ignored kind')
})

test('cite and touch refuse a material that is not there, without writing', async t => {
  const root = freshRoot('materials-missing')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  await add(store)
  const before = fs.readFileSync(path.join(root, 'subjects/logic/materials.json'), 'utf8')
  const ledgerBefore = journalMaterials(store).length

  for (const action of ['cite', 'touch']) {
    await assert.rejects(
      () => materialsTool(store, { action, subject: 'logic', materialId: 'mat-deadbeef', unitId: 'prop', readTo: '第 1 章' }),
      error => error.code === CODES.TOUCH_MATERIAL_MISSING,
    )
  }

  assert.equal(fs.readFileSync(path.join(root, 'subjects/logic/materials.json'), 'utf8'), before)
  assert.equal(journalMaterials(store).length, ledgerBefore)
})

test('cite records the unit and how far it was read', async t => {
  const root = freshRoot('materials-cite')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  const created = await add(store)

  const result = await materialsTool(store, {
    action: 'cite',
    subject: 'logic',
    materialId: created.data.material.id,
    unitId: 'prop',
    readTo: '第 1 章',
  })

  assert.match(result.body, /标为读过了：命题/)
  assert.equal(result.data.material.cited.length, 1)
  assert.equal(result.data.material.cited[0].unitId, 'prop')
  assert.equal(result.data.material.cited[0].readTo, '第 1 章')
  const saved = loadMaterials(store, 'logic').file.materials[0]
  assert.equal(saved.cited[0].readTo, '第 1 章')
  assert.ok(journalMaterials(store).some(entry => entry.payload?.op === 'cite'))
})

test('cite to an unknown unit is UNIT_NOT_FOUND and changes nothing', async t => {
  const root = freshRoot('materials-cite-unit')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  const created = await add(store)
  const before = fs.readFileSync(path.join(root, 'subjects/logic/materials.json'), 'utf8')

  await assert.rejects(
    () => materialsTool(store, { action: 'cite', subject: 'logic', materialId: created.data.material.id, unitId: 'nope', readTo: '第 1 章' }),
    error => error.code === CODES.UNIT_NOT_FOUND,
  )
  assert.equal(fs.readFileSync(path.join(root, 'subjects/logic/materials.json'), 'utf8'), before)
})

test('freshness follows the kind: regulation 6m, book 5y, paper none', async t => {
  const root = freshRoot('materials-freshness')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })

  await add(store, { title: '民法典', kind: 'regulation' })
  await add(store, { title: '逻辑学导论', kind: 'book' })
  await add(store, { title: '一篇论文', kind: 'paper' })

  const byTitle = new Map(loadMaterials(store, 'logic').file.materials.map(item => [item.title, item.freshness]))
  assert.equal(byTitle.get('民法典'), '6m')
  assert.equal(byTitle.get('逻辑学导论'), '5y')
  assert.equal(byTitle.get('一篇论文'), 'none')
})

test('touch moves the check date and speaks plainly', async t => {
  const root = freshRoot('materials-touch')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  const created = await add(store, { title: '一篇论文', kind: 'paper' })
  const doc = loadMaterials(store, 'logic').file
  doc.materials[0].lastCheckedAt = '2025-01-01T09:00:00+08:00'
  store.writeMaterials('logic', doc)

  const result = await materialsTool(store, { action: 'touch', subject: 'logic', materialId: created.data.material.id })

  assert.match(result.body, /已记下这次核对/)
  assert.match(result.body, /这份不设时效/, 'paper has no freshness, said without a day count')
  assert.notEqual(loadMaterials(store, 'logic').file.materials[0].lastCheckedAt, '2025-01-01T09:00:00+08:00')
})

test('an expired material only says 该核一下了 and never blocks citing', async t => {
  const root = freshRoot('materials-expired')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  const created = await add(store, { title: '民法典', kind: 'regulation' })
  const doc = loadMaterials(store, 'logic').file
  doc.materials[0].lastCheckedAt = '2020-01-01T09:00:00+08:00'
  store.writeMaterials('logic', doc)

  const status = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.match(status.body, /该核一下了/)
  for (const pattern of [/逾期/, /过期/, /\d+\s*天/, /到期/]) {
    assert.equal(pattern.test(status.body), false, `status must not say ${pattern}`)
  }

  const cited = await materialsTool(store, { action: 'cite', subject: 'logic', materialId: created.data.material.id, unitId: 'prop', readTo: '第 2 章' })
  assert.match(cited.body, /标为读过了/)
})

test('a title with forbidden words is stored as-is and rendered as a quote', async t => {
  const root = freshRoot('materials-quote')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })

  const title = '连续三天速成的书，得分很高'
  const created = await add(store, { title })
  assert.equal(created.data.material.title, title, 'the learner\u2019s title is not censored')

  const status = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.match(status.body, /你的资料：「连续三天速成的书，得分很高」/)
  const outside = stripLearnerQuotes(status.body)
  for (const pattern of [/连续/, /得分/]) {
    assert.equal(pattern.test(outside), false, `product voice must not contain ${pattern}`)
  }
})

test('legacy subject.materials is shown in memory and persisted on the first write', async t => {
  const root = freshRoot('materials-legacy')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  const { subject } = store.readSubject('logic')
  store.writeSubject('logic', {
    ...subject,
    materials: [{
      id: 'mat-00000001',
      title: '旧书',
      kind: 'book',
      where: '书架',
      url: '',
      note: '',
      addedAt: '2025-01-01T09:00:00+08:00',
      touchedAt: '2025-02-01T09:00:00+08:00',
    }],
  })
  assert.equal(fs.existsSync(path.join(root, 'subjects/logic/materials.json')), false)

  const status = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.match(status.body, /你的资料：「旧书」/)
  assert.equal(fs.existsSync(path.join(root, 'subjects/logic/materials.json')), false, 'reading never creates the file')

  const touched = await materialsTool(store, { action: 'touch', subject: 'logic', materialId: 'mat-00000001' })
  assert.match(touched.body, /已记下这次核对/)
  const migrated = loadMaterials(store, 'logic').file.materials[0]
  assert.notEqual(migrated.lastCheckedAt, '2025-02-01T09:00:00+08:00', 'touch moved the check date')
  assert.equal(migrated.addedAt, '2025-01-01T09:00:00+08:00', 'the original added date survives the migration')
  assert.deepEqual(migrated.cited, [])
  assert.equal('locator' in migrated, false)
  assert.equal('status' in migrated, false)
})

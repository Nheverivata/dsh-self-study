/**
 * Rework tests: the five must-fix items from the code review (M1–M5) plus the
 * first six test gaps. Each test names the item it locks down.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'
import { curriculumTool } from '../lib/curriculum.js'
import { statusTool } from '../lib/status.js'
import { FILES } from '../lib/paths.js'
import { CODES, StudyError } from '../lib/schema.js'
import { assertNoForbidden, findForbidden } from '../lib/render.js'
import { isProcessAlive, lockFileFor, releaseLock, withRootLock } from '../lib/lock.js'

const rootOf = ctx => ctx.root
const subjectFile = root => path.join(root, `subjects/logic/${FILES.subject}`)
const unitsFile = root => path.join(root, `subjects/logic/${FILES.units}`)
const snapshot = file => fs.readFileSync(file)

/**
 * @param {string} label
 * @returns {{root: string, store: import('../lib/store.js').Store}}
 */
function prepared(label) {
  const root = freshRoot(label)
  const store = storeAt(root)
  return { root, store }
}

// ---------------------------------------------------------------- M1: damage

test('M1: a corrupt subject.json is reported, never overwritten by scaffold', async t => {
  const { root, store } = prepared('m1-subject')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)

  const file = subjectFile(root)
  const damaged = '{"schemaVersion": 2, "id": "logic", "title": "我的真标题"'
  fs.writeFileSync(file, damaged)
  const before = snapshot(file)

  await assert.rejects(
    () => scaffoldSubject(store),
    error => error instanceof StudyError && error.code === CODES.CORRUPT_JSON,
  )
  assert.equal(fs.readFileSync(file, 'utf8'), damaged, 'the damaged file is left exactly as it was')
  assert.deepEqual(snapshot(file), before)
})

test('M1: a corrupt units.json makes upsert refuse instead of rewriting the outline', async t => {
  const { root, store } = prepared('m1-units')
  t.after(() => cleanup(root))
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题' }] })

  const file = unitsFile(root)
  const damaged = '{"units": ['
  fs.writeFileSync(file, damaged)
  const subjectBefore = snapshot(subjectFile(root))

  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'neg', title: '否定' }] }),
    error => error instanceof StudyError && error.code === CODES.CORRUPT_JSON,
  )
  assert.equal(fs.readFileSync(file, 'utf8'), damaged)
  assert.deepEqual(snapshot(subjectFile(root)), subjectBefore, 'no sibling file changed either')
})

// ---------------------------------------------------------- M2: confirmation

test('M2: a brand-new subject still needs confirmation before anything is written', async t => {
  const root = freshRoot('m2-new')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  const result = await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'logic',
    title: '逻辑学',
    tone: 'peer',
  })
  assert.equal(result.data.confirmed, false)
  assert.equal(result.data.wrote, false)
  assert.equal(fs.existsSync(root), false, 'not even the root directory is created')
})

test('M2: changing a field on an existing subject needs confirmation, byte for byte', async t => {
  const { root, store } = prepared('m2-change')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const before = snapshot(subjectFile(root))

  const blocked = await curriculumTool({ store, action: 'scaffold', subject: 'logic', title: '改个名' })
  assert.equal(blocked.data.wrote, false)
  assert.deepEqual(blocked.data.pending, ['title'])
  assert.deepEqual(snapshot(subjectFile(root)), before, 'nothing is written without confirmed')

  const applied = await curriculumTool({ store, action: 'scaffold', subject: 'logic', title: '改个名', confirmed: true })
  assert.equal(applied.data.wrote, true)
  assert.equal(readJsonFile(subjectFile(root)).title, '改个名')
})

test('M2: the overwrite alias is gone, both in the schema and in behaviour', async t => {
  const { root, store } = prepared('m2-overwrite')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const before = snapshot(subjectFile(root))

  const { createStudyTools } = await import('../index.js')
  const curriculum = createStudyTools(store).find(tool => tool.name === 'study_curriculum')
  assert.equal(curriculum.parameters.additionalProperties, false)
  assert.equal('overwrite' in curriculum.parameters.properties, false)

  const sneaky = await curriculumTool({ store, action: 'scaffold', subject: 'logic', title: '改个名', overwrite: true })
  assert.equal(sneaky.data.wrote, false, 'overwrite no longer opens the gate')
  assert.deepEqual(snapshot(subjectFile(root)), before)
})

test('M2: a repeat scaffold with nothing to change is a silent no-op', async t => {
  const { root, store } = prepared('m2-noop')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const before = snapshot(subjectFile(root))
  const journalBefore = fs.readFileSync(path.join(root, 'journal.jsonl'), 'utf8')

  const again = await scaffoldSubject(store)
  assert.equal(again.data.wrote, false)
  assert.deepEqual(snapshot(subjectFile(root)), before)
  assert.equal(fs.readFileSync(path.join(root, 'journal.jsonl'), 'utf8'), journalBefore, 'no journal line either')
})

// ------------------------------------------------- M3: subject fields in upsert

test('M3: upsert applies subject fields only after confirmed, then journals once', async t => {
  const { root, store } = prepared('m3-fields')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const before = snapshot(subjectFile(root))

  const blocked = await curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    tone: 'mentor',
    title: '逻辑学（认真版）',
    goal: '能自己写一段论证',
    evidence: ['一篇小文'],
  })
  assert.equal(blocked.data.wrote, false)
  assert.ok(blocked.data.pending.includes('tone'))
  assert.deepEqual(snapshot(subjectFile(root)), before)

  const applied = await curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    tone: 'mentor',
    title: '逻辑学（认真版）',
    goal: '能自己写一段论证',
    evidence: ['一篇小文'],
    confirmed: true,
  })
  assert.equal(applied.data.wrote, true)
  const subject = readJsonFile(subjectFile(root))
  assert.equal(subject.tone, 'mentor')
  assert.equal(subject.title, '逻辑学（认真版）')
  assert.equal(subject.goal, '能自己写一段论证')
  assert.deepEqual(subject.evidence, ['一篇小文'])
  assert.ok(subject.rev > 0)
  const journal = store.readJournal()
  assert.equal(journal.entries.at(-1).event, '升格')
})

test('M3: freeze blocks unit edits until unfreeze, and both are recorded', async t => {
  const { root, store } = prepared('m3-freeze')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)

  await curriculumTool({ store, action: 'upsert', subject: 'logic', freeze: true, confirmed: true })
  assert.equal(readJsonFile(subjectFile(root)).frozen, true)
  const afterFreeze = store.readJournal().entries.length
  assert.equal(store.readJournal().entries.at(-1).event, '升格')

  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'neg', title: '否定' }] }),
    error => error instanceof StudyError && error.code === CODES.ARCHIVED,
  )
  assert.deepEqual(readJsonFile(unitsFile(root)).units, [], 'the frozen outline did not change')

  await curriculumTool({ store, action: 'upsert', subject: 'logic', unfreeze: true, confirmed: true })
  assert.equal(readJsonFile(subjectFile(root)).frozen, false)
  assert.equal(store.readJournal().entries.length, afterFreeze + 1, 'unfreeze is recorded too')
  const added = await curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    units: [{ id: 'neg', title: '否定' }],
  })
  assert.deepEqual(added.data.added, ['neg'])
})

test('M3: removing an unknown unit is UNIT_NOT_FOUND, not a silent success', async t => {
  const { root, store } = prepared('m3-remove')
  t.after(() => cleanup(root))
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题' }] })
  const before = snapshot(unitsFile(root))

  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', subject: 'logic', removeUnits: ['ghost'] }),
    error => error instanceof StudyError && error.code === CODES.UNIT_NOT_FOUND,
  )
  assert.deepEqual(snapshot(unitsFile(root)), before)
})

test('M3: a repeat id inside one batch counts as a modification and needs confirmation', async t => {
  const { root, store } = prepared('m3-dupe')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const file = unitsFile(root)
  const before = snapshot(file)

  const batch = [
    { id: 'prop', title: '命题' },
    { id: 'prop', title: '命题（改）' },
  ]
  const blocked = await curriculumTool({ store, action: 'upsert', subject: 'logic', units: batch })
  assert.equal(blocked.data.wrote, false, 'a rewrite inside the batch may not ride in as a new unit')
  assert.ok(blocked.data.pending.some(item => item.includes('改已有单元')))
  assert.deepEqual(snapshot(file), before)

  const done = await curriculumTool({ store, action: 'upsert', subject: 'logic', units: batch, confirmed: true })
  assert.deepEqual(done.data.added, [], 'not reported as an addition')
  assert.deepEqual(done.data.updated, ['prop'])
  const units = readJsonFile(file).units
  assert.equal(units.length, 1)
  assert.equal(units[0].title, '命题（改）')
})

test('ruling A: adding units or materials without confirmation still leaves a ledger trace', async t => {
  const { root, store } = prepared('a-trace')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const revBefore = readJsonFile(unitsFile(root)).rev

  const added = await curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    units: [{ id: 'prop', title: '命题' }],
    materials: [{ title: '逻辑学导论', kind: 'book' }],
  })
  assert.equal(added.data.confirmed, true)
  assert.deepEqual(added.data.added, ['prop'])
  assert.equal(readJsonFile(unitsFile(root)).rev, revBefore + 1, 'units.json rev advances')

  const entries = store.readJournal().entries
  const upgrade = entries.filter(entry => entry.event === '升格' && entry.payload?.op === 'upsert')
  assert.equal(upgrade.length, 1)
  assert.equal(upgrade[0].payload.added, 1)
  const material = entries.filter(entry => entry.event === '资料')
  assert.equal(material.length, 1)
  assert.equal(material[0].payload.op, 'add')
  assert.match(material[0].payload.materialId, /^mat-/)
})

// ------------------------------------------------------------- M4: the lock

test('M4: an old lock held by a live pid is respected, not stolen', async t => {
  const root = freshRoot('m4-live')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  const file = lockFileFor(root)
  const startedAt = new Date(Date.now() - 60_000).toISOString()
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token: 'live-token', startedAt }))
  assert.equal(isProcessAlive(process.pid), true)

  await assert.rejects(
    () => withRootLock(root, { timeoutMs: 150, staleMs: 50 }, () => 'stolen'),
    error => error instanceof StudyError && error.code === CODES.CONCURRENT_WRITE,
  )
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).token, 'live-token', 'the live lock survives')
})

test('M4: a stale lock whose pid is gone is taken over', async t => {
  const root = freshRoot('m4-dead')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  const file = lockFileFor(root)
  const child = spawnSync(process.execPath, ['-e', '1'], { stdio: 'ignore' })
  assert.equal(isProcessAlive(child.pid), false, 'the child is gone')

  fs.writeFileSync(file, JSON.stringify({ pid: child.pid, token: 'dead-token', startedAt: new Date(Date.now() - 60_000).toISOString() }))
  const value = await withRootLock(root, { timeoutMs: 500, staleMs: 50 }, () => 'taken')
  assert.equal(value, 'taken')
  assert.equal(fs.existsSync(file), false, 'the reaper removed the stale lock')
})

test('M4: a zero-byte lock is not stale while it is still fresh', async t => {
  const root = freshRoot('m4-empty')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  const file = lockFileFor(root)
  fs.writeFileSync(file, '')

  await assert.rejects(
    () => withRootLock(root, { timeoutMs: 100, staleMs: 1 }, () => 'no'),
    error => error instanceof StudyError && error.code === CODES.CONCURRENT_WRITE,
  )
  assert.equal(fs.existsSync(file), true)
})

test('M4: release with the wrong token leaves somebody else’s lock alone', async t => {
  const root = freshRoot('m4-token')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  const file = lockFileFor(root)
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token: 'real', startedAt: new Date().toISOString() }))

  assert.equal(releaseLock(file, 'forged'), false)
  assert.equal(fs.existsSync(file), true)
  assert.equal(releaseLock(file, 'real'), true)
  assert.equal(fs.existsSync(file), false)
})

test('M4: a compare-and-swap write refuses after another writer moved the rev', async t => {
  const { root, store } = prepared('m4-cas')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)

  const file = subjectFile(root)
  const mine = readJsonFile(file)
  // Another process wins the race between our read and our write.
  fs.writeFileSync(file, `${JSON.stringify({ ...mine, rev: mine.rev + 5, title: '别人的' }, null, 2)}\n`)

  assert.throws(
    () => store.writeSubject('logic', { ...mine, title: '我的' }, { expectedRev: mine.rev }),
    error => error instanceof StudyError && error.code === CODES.CONCURRENT_WRITE,
  )
  assert.equal(readJsonFile(file).title, '别人的', 'the winning write is untouched')
})

test('M4: the same compare-and-swap succeeds against the rev actually on disk', async t => {
  const { root, store } = prepared('m4-cas-ok')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)

  const file = subjectFile(root)
  const mine = readJsonFile(file)
  store.writeSubject('logic', { ...mine, title: '我的' }, { expectedRev: mine.rev })
  assert.equal(readJsonFile(file).title, '我的')
})

// ------------------------------------------------------ M5: the guard itself

test('M5: findForbidden reports hits as a list, and a clean text as an empty one', () => {
  assert.ok(findForbidden('连续打卡 30 天').length > 0)
  assert.deepEqual(findForbidden('分数与小数'), [], 'a maths topic is not a score (ruling B)')
  assert.deepEqual(findForbidden('小数与分数'), [], 'subject matter passes either way round')
  assert.ok(findForbidden('你这轮得分 85，正确率 72%').some(hit => hit.word === '得分'))
  assert.ok(findForbidden('8 分').length > 0)
  assert.ok(findForbidden('到期总数 12').length > 0)
  assert.deepEqual(findForbidden('上次停在哪\n\n- 逻辑学 · 论证 · 停在「如果 P 那么 Q」'), [])
  assert.deepEqual(findForbidden('连续函数'), [], 'a maths topic is not a streak')
  assert.ok(findForbidden('进度 60%').some(hit => hit.code === CODES.PERCENT_DISPLAY))
  assert.deepEqual(findForbidden('进度 60%', { stance: 'sprint' }), [], 'sprint may show percentages')
})

test('M5: assertNoForbidden throws with the SPEC code and the hits', () => {
  assert.equal(assertNoForbidden('一切正常'), '一切正常')
  assert.throws(
    () => assertNoForbidden('连续打卡 30 天'),
    error => error instanceof StudyError && error.code === CODES.SCHEDULE && error.data.hits.length > 0,
  )
  assert.throws(
    () => assertNoForbidden('你这轮得分 85，正确率 72%'),
    error => error instanceof StudyError && error.data.hits.length >= 2,
  )
  assert.throws(
    () => assertNoForbidden('完成 40%'),
    error => error instanceof StudyError && error.code === CODES.PERCENT_DISPLAY,
  )
  assert.doesNotThrow(() => assertNoForbidden('完成 40%', { stance: 'sprint' }))
})

test('M5: a learner-facing text that would turn study into a scoreboard is refused', async t => {
  const root = freshRoot('m5-body')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await assert.rejects(
    () => curriculumTool({ store, action: 'scaffold', subject: 'logic', title: '连续打卡 30 天', tone: 'peer' }),
    error => error instanceof StudyError && error.code === CODES.SCHEDULE,
  )
  assert.equal(fs.existsSync(root), false)
})

test('ruling B: a maths subject called「分数与小数」is a title, not a report card', async t => {
  const root = freshRoot('b-maths')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const created = await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'fractions',
    title: '分数与小数',
    tone: 'peer',
    confirmed: true,
  })
  assert.equal(created.data.created, true)
  assert.match(created.body, /分数与小数/)
  const shown = await curriculumTool({ store, action: 'show', subject: 'fractions' })
  assert.match(shown.body, /分数与小数/)

  // The same sentence with an actual grade in it must still be refused.
  await assert.rejects(
    () => curriculumTool({ store, action: 'scaffold', subject: 'grades', title: '这科得分 85', tone: 'peer' }),
    error => error instanceof StudyError && error.code === CODES.SCHEDULE,
  )
})

// --------------------------------------- gaps ⑤ and ⑥ from the review table

test('gap: an archived subject refuses writes but still reads', async t => {
  const { root, store } = prepared('gap-archived')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const file = subjectFile(root)
  const doc = readJsonFile(file)
  fs.writeFileSync(file, `${JSON.stringify({ ...doc, status: 'archived' }, null, 2)}\n`)

  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'neg', title: '否定' }] }),
    error => error instanceof StudyError && error.code === CODES.ARCHIVED,
  )
  const shown = await curriculumTool({ store, action: 'show', subject: 'logic' })
  assert.match(shown.body, /逻辑学/)
})

test('gap: validate without a subject checks every subject', async t => {
  const { root, store } = prepared('gap-validate')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  await scaffoldSubject(store, { subject: 'rhetoric', title: '修辞学' })

  const result = await curriculumTool({ store, action: 'validate' })
  assert.equal(result.data.counts.subjects, 2)
  assert.equal(result.data.ok, true)
})

test('gap: status, show and validate never write to disk', async t => {
  const { root, store } = prepared('gap-readonly')
  t.after(() => cleanup(root))
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题' }] })

  const files = [
    subjectFile(root),
    unitsFile(root),
    path.join(root, 'index.json'),
    path.join(root, 'journal.jsonl'),
  ]
  const before = files.map(file => ({ bytes: snapshot(file), mtime: fs.statSync(file).mtimeMs }))

  await statusTool(store, { section: 'overview' })
  await statusTool(store, { section: 'subject', subject: 'logic' })
  await curriculumTool({ store, action: 'show', subject: 'logic' })
  await curriculumTool({ store, action: 'validate', subject: 'logic' })

  files.forEach((file, index) => {
    assert.deepEqual(snapshot(file), before[index].bytes, `${path.basename(file)} unchanged`)
    assert.equal(fs.statSync(file).mtimeMs, before[index].mtime, `${path.basename(file)} mtime unchanged`)
  })
})

// ------------------------------------------------- N1: subject names, not grades

test('N1: 评级 / 等级 / 分值 are subject words, not grades', async t => {
  const { root, store } = prepared('n1-words')
  t.after(() => cleanup(root))

  assert.deepEqual(findForbidden('信用评级'), [], '信用评级 is a field of study')
  assert.deepEqual(findForbidden('等级反应模型'), [], '等级反应模型 is a measurement model')
  assert.deepEqual(findForbidden('分值分布'), [], '分值分布 is a topic')
  // A sentence that actually keeps score is still caught by the numeric rule.
  assert.ok(findForbidden('分值 5 分').length > 0, 'a bare grade still hits the points rule')

  const created = await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'credit',
    title: '信用评级',
    tone: 'peer',
    confirmed: true,
  })
  assert.equal(created.data.created, true)
  assert.match(created.body, /信用评级/)

  const again = await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'irt',
    title: '等级反应模型',
    tone: 'peer',
    confirmed: true,
  })
  assert.equal(again.data.created, true)
})

// --------------------------------------- N2: pure repair needs no confirmation

test('N2: a missing file is repaired without confirmation and the repair is journaled', async t => {
  const { root, store } = prepared('n2-repair')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)

  const cards = path.join(root, 'subjects/logic/cards.json')
  fs.rmSync(cards)
  const journalBefore = store.readJournal().entries.length
  const subjectBefore = snapshot(subjectFile(root))
  const indexBefore = readJsonFile(path.join(root, 'index.json')).rev

  const result = await curriculumTool({ store, action: 'scaffold', subject: 'logic' })
  assert.equal(result.data.confirmed, true, 'repair does not need a confirmation round')
  assert.equal(result.data.wrote, true)
  assert.deepEqual(result.data.filled, ['subjects/logic/cards.json'])
  assert.ok(fs.existsSync(cards), 'the missing file is back')
  assert.deepEqual(snapshot(subjectFile(root)), subjectBefore, 'the subject was not rewritten')
  assert.equal(readJsonFile(path.join(root, 'index.json')).rev, indexBefore, 'the index rev did not move')

  const entries = store.readJournal().entries
  assert.equal(entries.length, journalBefore + 1)
  const last = entries.at(-1)
  assert.equal(last.event, '升格')
  assert.deepEqual(last.payload.files, ['subjects/logic/cards.json'])
})

test('N2: a field change on an existing subject still needs confirmation', async t => {
  const { root, store } = prepared('n2-change')
  t.after(() => cleanup(root))
  await scaffoldSubject(store)
  const before = snapshot(subjectFile(root))

  const proposal = await curriculumTool({ store, action: 'scaffold', subject: 'logic', title: '逻辑学入门' })
  assert.equal(proposal.data.confirmed, false)
  assert.equal(proposal.data.wrote, false)
  assert.match(proposal.body, /title/)
  assert.deepEqual(snapshot(subjectFile(root)), before, 'nothing was written')

  const applied = await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'logic',
    title: '逻辑学入门',
    confirmed: true,
  })
  assert.equal(applied.data.changes.includes('title'), true)
  assert.equal(readJsonFile(subjectFile(root)).title, '逻辑学入门')
})

// ------------------------------------------- N3: the "nothing to do" check parses

test('N3: a damaged units.json is reported even when scaffold has nothing to do', async t => {
  const { root, store } = prepared('n3-early')
  t.after(() => cleanup(root))
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题' }] })

  const damaged = '{"units": ['
  fs.writeFileSync(unitsFile(root), damaged)

  await assert.rejects(
    () => curriculumTool({ store, action: 'scaffold', subject: 'logic' }),
    error => error instanceof StudyError && error.code === CODES.CORRUPT_JSON,
  )
  assert.equal(fs.readFileSync(unitsFile(root), 'utf8'), damaged)
})

// ------------------------------------------------- N4: show actually truncates

test('N4: show honours limit and reports truncation honestly', async t => {
  const { root, store } = prepared('n4-limit')
  t.after(() => cleanup(root))
  const units = Array.from({ length: 8 }, (_, index) => ({ id: `u${index + 1}`, title: `单元${index + 1}` }))
  await scaffoldSubject(store, { units })

  const short = await curriculumTool({ store, action: 'show', subject: 'logic', limit: 3 })
  assert.equal(short.data.units.length, 3)
  assert.equal(short.data.shown, 3)
  assert.equal(short.data.limit, 3)
  assert.equal(short.data.total, 8)
  assert.equal(short.data.truncated, true)
  assert.match(short.body, /还有 5 个单元没显示/)

  const full = await curriculumTool({ store, action: 'show', subject: 'logic' })
  assert.equal(full.data.units.length, 8)
  assert.equal(full.data.truncated, false)
  assert.doesNotMatch(full.body, /没显示/)

  // Out-of-range limits are clamped, not rejected: 0 -> 1, 999 -> 200.
  const one = await curriculumTool({ store, action: 'show', subject: 'logic', limit: 0 })
  assert.equal(one.data.units.length, 1)
  assert.equal(one.data.limit, 1)
  assert.equal(one.data.truncated, true)
  const high = await curriculumTool({ store, action: 'show', subject: 'logic', limit: 999 })
  assert.equal(high.data.limit, 200)
  assert.equal(high.data.truncated, false)
})

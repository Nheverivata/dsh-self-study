import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'
import { curriculumTool } from '../lib/curriculum.js'
import { loadMaterials } from '../lib/materials.js'
import { sessionTool } from '../lib/session.js'
import { FILES } from '../lib/paths.js'
import { CODES } from '../lib/schema.js'

/** @param {string} root @returns {string} */
const unitsFile = root => path.join(root, 'subjects/logic', FILES.units)
/** @param {string} root @returns {string} */
const subjectFile = root => path.join(root, 'subjects/logic', FILES.subject)

test('scaffold proposes first and writes nothing until confirmed', async t => {
  const root = freshRoot('cur-proposal')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const proposal = await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'logic',
    title: '逻辑学',
    tone: 'peer',
    stance: 'build',
  })

  assert.equal(proposal.data.confirmed, false)
  assert.equal(proposal.data.wrote, false)
  assert.match(proposal.body, /现在什么都没写/)
  assert.equal(fs.existsSync(root), false, 'the data root is not even created by a proposal')
})

test('confirmed scaffold creates the six files, the note, and a subject without study-rate defaults', async t => {
  const root = freshRoot('cur-confirm')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const result = await scaffoldSubject(store, {
    title: '逻辑学',
    goal: '看懂论证哪里断了',
    evidence: ['写一篇拆解'],
    checkupAfterDays: 14,
  })

  assert.equal(result.data.created, true)
  assert.equal(result.data.initialized.knowledge, false)
  for (const relative of ['index.json', 'journal.jsonl', `subjects/logic/${FILES.subject}`, `subjects/logic/${FILES.units}`, `subjects/logic/${FILES.resume}`, `subjects/logic/${FILES.cards}`, 'subjects/logic/note.md']) {
    assert.ok(fs.existsSync(path.join(root, relative)), `${relative} exists`)
  }
  assert.equal(fs.existsSync(path.join(root, 'subjects/logic/knowledge.json')), false)

  const subject = readJsonFile(subjectFile(root))
  assert.equal(subject.tone, 'peer')
  assert.equal(subject.stance, 'build')
  assert.equal(subject.checkupAfterDays, 14)
  for (const forbidden of ['defaultMinutes', 'minutesPerDay', 'daysPerWeek', 'dailyTarget', 'score', 'streak']) {
    assert.equal(Object.prototype.hasOwnProperty.call(subject, forbidden), false, `${forbidden} must not be stored`)
  }
  const index = readJsonFile(path.join(root, 'index.json'))
  assert.equal(index.subjects.length, 1)
  assert.equal(index.subjects[0].id, 'logic')
  const touched = index.subjects[0].lastTouchedAt
  assert.match(touched, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/, 'local ISO with an offset')
  assert.ok(Math.abs(Date.parse(touched) - Date.now()) < 120000, 'stamped now, not a fixed zone')
  assert.equal(subject.lastStudiedAt, null, 'nothing has been studied yet')
})

test('scaffold without a tone asks first: STUDY_E_TONE_UNKNOWN, nothing written', async t => {
  const root = freshRoot('cur-tone')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await assert.rejects(
    () => curriculumTool({ store, action: 'scaffold', subject: 'logic', title: '逻辑学', confirmed: true }),
    error => error.code === CODES.TONE_UNKNOWN,
  )
  assert.equal(fs.existsSync(root), false)
})

test('missing subject is STUDY_E_SUBJECT_REQUIRED, a hostile id is STUDY_E_PATH_TRAVERSAL', async t => {
  const root = freshRoot('cur-args')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', units: [{ id: 'a', title: 'A' }] }),
    error => error.code === CODES.SUBJECT_REQUIRED,
  )
  await assert.rejects(
    () => curriculumTool({ store, action: 'scaffold', subject: '../logic', title: 'x', tone: 'peer', confirmed: true }),
    error => error.code === CODES.PATH_TRAVERSAL,
  )
  await assert.rejects(
    () => curriculumTool({ store, action: 'scaffold', subject: 'Logic', title: 'x', tone: 'peer', confirmed: true }),
    error => error.code === CODES.PATH_TRAVERSAL,
  )
})

test('upsert with an unknown dependency is refused and units.json is untouched', async t => {
  const root = freshRoot('cur-depmissing')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'a', title: 'A' }] })
  const before = fs.readFileSync(unitsFile(root), 'utf8')

  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'b', title: 'B', dependsOn: ['ghost'] }] }),
    error => error.code === CODES.DEP_MISSING,
  )
  assert.equal(fs.readFileSync(unitsFile(root), 'utf8'), before)
})

test('upsert with a dependency cycle is refused and units.json is untouched', async t => {
  const root = freshRoot('cur-cycle')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const before = fs.readFileSync(unitsFile(root), 'utf8')

  await assert.rejects(
    () => curriculumTool({
      store,
      action: 'upsert',
      subject: 'logic',
      units: [
        { id: 'a', title: 'A', dependsOn: ['b'] },
        { id: 'b', title: 'B', dependsOn: ['a'] },
      ],
    }),
    error => error.code === CODES.DEP_CYCLE,
  )
  assert.equal(fs.readFileSync(unitsFile(root), 'utf8'), before, 'all-or-nothing: nothing was written')
})

test('upsert above the unit limit is refused and units.json is untouched', async t => {
  const root = freshRoot('cur-limit')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const before = fs.readFileSync(unitsFile(root), 'utf8')

  const units = Array.from({ length: 201 }, (_, index) => ({ id: `u${index + 1}`, title: `单元 ${index + 1}` }))
  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', subject: 'logic', units }),
    error => error.code === CODES.UNITS_LIMIT,
  )
  assert.equal(fs.readFileSync(unitsFile(root), 'utf8'), before)
})

test('a unit minute estimate outside 10–60 is STUDY_E_MINUTES_RANGE', async t => {
  const root = freshRoot('cur-minutes')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  for (const minutes of [5, 90]) {
    await assert.rejects(
      () => curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'a', title: 'A', minutes }] }),
      error => error.code === CODES.MINUTES_RANGE,
      `minutes=${minutes}`,
    )
  }
})

test('upsert then show lists the units with dependency arrows and a ready hint', async t => {
  const root = freshRoot('cur-show')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const upserted = await curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    units: [
      { id: 'prop', title: '命题是什么', block: '地基', concepts: ['命题', '真值'] },
      { id: 'neg', title: '否定', dependsOn: ['prop'], concepts: ['否定'] },
    ],
  })
  assert.deepEqual(upserted.data.added, ['prop', 'neg'])
  assert.equal(upserted.data.total, 2)

  const shown = await curriculumTool({ store, action: 'show', subject: 'logic' })
  assert.match(shown.body, /命题是什么/)
  assert.match(shown.body, /· 需先学「命题是什么」/)
  assert.equal(shown.data.total, 2)
  assert.match(shown.data.rendered, /命题是什么/)

  const valid = await curriculumTool({ store, action: 'validate', subject: 'logic' })
  assert.equal(valid.data.ok, true)
  assert.deepEqual(valid.data.errors, [])
  assert.equal(valid.data.total, 2)
})

test('re-running upsert never overwrites a unit sheet the learner already edited', async t => {
  const root = freshRoot('cur-sheet')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'prop', title: '命题是什么' }] })

  const sheet = path.join(root, 'subjects/logic/units/prop.md')
  assert.ok(fs.existsSync(sheet))
  fs.writeFileSync(sheet, '# 我自己写的\n')
  await curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'prop', title: '命题是什么么（改）' }] })
  assert.equal(fs.readFileSync(sheet, 'utf8'), '# 我自己写的\n')
})

test('promote needs a valid target stance, and an unconfirmed archive writes nothing', async t => {
  const root = freshRoot('cur-guards')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const snapshot = fs.readFileSync(subjectFile(root), 'utf8')

  await assert.rejects(
    () => curriculumTool({ store, action: 'promote', subject: 'logic' }),
    error => error.code === CODES.INPUT_INVALID,
  )
  // 0.4.2: a malformed stance is a bad parameter value, not an unknown section.
  await assert.rejects(
    () => curriculumTool({ store, action: 'promote', subject: 'logic', stance: 'explore' }),
    error => error.code === CODES.INPUT_INVALID,
  )
  assert.equal(fs.readFileSync(subjectFile(root), 'utf8'), snapshot, 'neither rejection wrote anything')
  const proposal = await curriculumTool({ store, action: 'archive', subject: 'logic' })
  assert.equal(proposal.data.confirmed, false)
  assert.equal(fs.readFileSync(subjectFile(root), 'utf8'), snapshot)
})

test('a material URL with percent-encoding is accepted (it is not a progress percentage)', async t => {
  const root = freshRoot('cur-url')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const result = await curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    materials: [{ title: '规范文本', kind: 'article', url: 'https://example.com/a%20b' }],
  })

  assert.equal(result.data.materials.added.length, 1)
  const { file } = loadMaterials(store, 'logic')
  assert.equal(file.materials[0].url, 'https://example.com/a%20b')
  assert.equal(fs.existsSync(path.join(root, 'subjects/logic/materials.json')), true)
})

test('promote asks for a deadline before turning a build into a sprint', async t => {
  const root = freshRoot('cur-promote-deadline')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  const subjectBefore = fs.readFileSync(subjectFile(root), 'utf8')
  const unitsBefore = fs.readFileSync(unitsFile(root), 'utf8')

  await assert.rejects(
    () => curriculumTool({ store, action: 'promote', subject: 'logic', stance: 'sprint' }),
    error => error.code === CODES.INPUT_INVALID && Array.isArray(error.data?.missing) && error.data.missing.includes('deadline'),
  )
  assert.equal(fs.readFileSync(subjectFile(root), 'utf8'), subjectBefore, 'a refused promote writes nothing')
  assert.equal(fs.readFileSync(unitsFile(root), 'utf8'), unitsBefore)

  const promoted = await curriculumTool({
    store,
    action: 'promote',
    subject: 'logic',
    stance: 'sprint',
    deadline: '2026-12-31',
    confirmed: true,
  })
  assert.equal(promoted.data.from, 'build')
  assert.equal(promoted.data.to, 'sprint')
  assert.equal(promoted.data.kept.notes, 0)
  assert.equal(store.readSubject('logic').subject.stance, 'sprint')
  assert.equal(store.readSubject('logic').subject.deadline, '2026-12-31')
  assert.equal(fs.readFileSync(unitsFile(root), 'utf8'), unitsBefore, 'the curriculum is never regenerated')
  assert.ok(store.readJournal(5000).entries.some(entry => entry.event === '升格' && entry.payload?.op === 'promote'))
})

test('promoting to the stance it already has changes nothing', async t => {
  const root = freshRoot('cur-promote-same')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const before = fs.readFileSync(subjectFile(root), 'utf8')

  const result = await curriculumTool({ store, action: 'promote', subject: 'logic', stance: 'build', confirmed: true })

  assert.equal(result.data.unchanged, true)
  assert.equal(fs.readFileSync(subjectFile(root), 'utf8'), before)
})

test('explore can only become build once goal and baseline exist', async t => {
  const root = freshRoot('cur-promote-explore')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { stance: 'explore' })

  await assert.rejects(
    () => curriculumTool({ store, action: 'promote', subject: 'logic', stance: 'build' }),
    error => error.code === CODES.INPUT_INVALID && error.data.missing.includes('goal') && error.data.missing.includes('baseline'),
  )
  const promoted = await curriculumTool({
    store,
    action: 'promote',
    subject: 'logic',
    stance: 'build',
    goal: '看懂论证',
    baseline: '学过一点',
    confirmed: true,
  })
  assert.equal(promoted.data.from, 'explore')
  assert.equal(store.readSubject('logic').subject.stance, 'build')
  assert.equal(store.readSubject('logic').subject.goal, '看懂论证')
})

test('archive is a read-only state, not a delete', async t => {
  const root = freshRoot('cur-archive')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  store.writeTextFile('logic', 'note.md', '# 逻辑学 · 便签\n\n## 命题\n\n### 要点\n\n- 命题能判断真假\n')
  const noteBefore = fs.readFileSync(path.join(root, 'subjects/logic/note.md'), 'utf8')
  const unitsBefore = fs.readFileSync(unitsFile(root), 'utf8')
  const subjectBefore = fs.readFileSync(subjectFile(root), 'utf8')

  const proposal = await curriculumTool({ store, action: 'archive', subject: 'logic' })
  assert.equal(proposal.data.confirmed, false)
  assert.equal(fs.readFileSync(subjectFile(root), 'utf8'), subjectBefore, 'the proposal writes nothing')

  const archived = await curriculumTool({ store, action: 'archive', subject: 'logic', confirmed: true })
  assert.equal(archived.data.status, 'archived')
  assert.match(archived.data.archivedAt, /^\d{4}-\d{2}-\d{2}$/)
  assert.match(archived.body, /笔记、讲解、卡片都还在/)
  assert.equal(store.readSubject('logic').subject.status, 'archived')
  assert.equal(store.readIndex().index.subjects[0].status, 'archived')
  assert.equal(fs.readFileSync(path.join(root, 'subjects/logic/note.md'), 'utf8'), noteBefore, 'notes survive')
  assert.equal(fs.readFileSync(unitsFile(root), 'utf8'), unitsBefore, 'units survive')

  const again = await curriculumTool({ store, action: 'archive', subject: 'logic', confirmed: true })
  assert.equal(again.data.unchanged, true)
  assert.equal(again.body, '已经归档了，这次什么都没改。')

  const shown = await curriculumTool({ store, action: 'show', subject: 'logic' })
  assert.match(shown.body, /命题/)

  await assert.rejects(
    () => sessionTool(store, { action: 'open', subject: 'logic', minutes: 20 }),
    error => error.code === CODES.ARCHIVED,
  )
})

test('promote never reads units.json (review S1)', async t => {
  const root = freshRoot('curr-promote-no-units')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: 'p', minutes: 20 }] })
  // A36: promote only touches subject.json; a damaged units.json must not block it.
  fs.writeFileSync(path.join(root, 'subjects/logic/units.json'), '{ broken', 'utf8')

  const result = await curriculumTool({ store, action: 'promote', subject: 'logic', stance: 'sprint', deadline: '2027-01-01', confirmed: true })

  assert.equal(result.data.kept.outputs, 0, 'promote does not count outputs, so it did not read units')
  assert.equal(store.readSubject('logic').subject.stance, 'sprint')
  assert.equal(fs.readFileSync(path.join(root, 'subjects/logic/units.json'), 'utf8'), '{ broken', 'units.json stays untouched')
})

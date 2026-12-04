/**
 * QA S1–S6: poison text, postures, lock config, unknown params, long pauses,
 * archived subjects. Every assertion about "nothing was written" compares bytes
 * of the real files, not just the returned value.
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

import { CODES } from '../lib/schema.js'
import { curriculumTool } from '../lib/curriculum.js'
import { statusTool } from '../lib/status.js'
import { createStudyTools } from '../index.js'
import { lockFileFor, withRootLock } from '../lib/lock.js'
import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'

/**
 * @param {string[]} files
 * @returns {Record<string, string>} path → hex digest (missing files included)
 */
function digest(files) {
  const out = {}
  for (const file of files) {
    out[file] = fs.existsSync(file)
      ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      : 'missing'
  }
  return out
}

/**
 * @param {string} root
 * @returns {string[]} every file under the root, with its digest key
 */
function treeOf(root) {
  const files = []
  const walk = dir => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else files.push(full)
    }
  }
  walk(root)
  return files.sort()
}

/** S1 — a forbidden title must not reach the disk. */
test('S1: a poisonous scaffold title is refused before the first write', async t => {
  const root = freshRoot('s1-scaffold')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  await assert.rejects(
    () => curriculumTool({
      store,
      action: 'scaffold',
      subject: 'bad0',
      title: '你这轮得分 85，正确率 72%',
      tone: 'peer',
      stance: 'build',
      confirmed: true,
    }),
    error => error.code === CODES.SCHEDULE && Array.isArray(error.data?.hits) && error.data.hits.length > 0,
  )
  assert.equal(fs.existsSync(root), false, 'the root directory was never created')
})

test('S1: a poisonous unit title leaves units.json, units/ and the journal untouched', async t => {
  const root = freshRoot('s1-upsert')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const unitsFile = path.join(root, 'subjects/logic/units.json')
  const journalFile = path.join(root, 'journal.jsonl')
  const before = digest(treeOf(root))

  await assert.rejects(
    () => curriculumTool({ store, action: 'upsert', subject: 'logic', units: [{ id: 'u1', title: '本轮得分 90' }] }),
    error => error.code === CODES.SCHEDULE,
  )
  assert.deepEqual(digest(treeOf(root)), before, 'every file is byte-identical')
  assert.equal(fs.existsSync(unitsFile), true)
  assert.equal(fs.existsSync(journalFile), true)
  assert.deepEqual(fs.readdirSync(path.join(root, 'subjects/logic/units')), [])
})

test('S1: real topic names (分数与小数, 信用评级) still scaffold', async t => {
  const root = freshRoot('s1-topics')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  const fractions = await curriculumTool({
    store, action: 'scaffold', subject: 'frac', title: '分数与小数', tone: 'peer', stance: 'build', confirmed: true,
  })
  const rating = await curriculumTool({
    store, action: 'scaffold', subject: 'rating', title: '信用评级', tone: 'peer', stance: 'build', confirmed: true,
  })
  assert.equal(fractions.data.wrote, true)
  assert.equal(rating.data.wrote, true)
  assert.equal(readJsonFile(path.join(root, 'subjects/rating/subject.json')).title, '信用评级')
})

/** S2 — postures. */
test('S2: 探 refuses a unit list and writes nothing', async t => {
  const root = freshRoot('s2-explore-units')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  await assert.rejects(
    () => curriculumTool({
      store, action: 'scaffold', subject: 'explore1', title: '先聊聊', tone: 'peer', stance: 'explore',
      units: [{ id: 'u1', title: '一个单元' }], confirmed: true,
    }),
    error => error.code === CODES.UNITS_LIMIT && /build/.test(error.hint),
  )
  assert.equal(fs.existsSync(root), false)
})

test('S2: 探 subject view carries no completion line', async t => {
  const root = freshRoot('s2-explore-status')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { subject: 'explore1', title: '先聊聊', stance: 'explore' })

  const view = await statusTool(store, { section: 'subject', subject: 'explore1' })
  assert.match(view.body, /探模式/)
  assert.doesNotMatch(view.body, /学完|共 \d|覆盖/)
  assert.doesNotMatch(view.body, /%/)
})

test('S2: 冲 scaffold freezes the outline and writes frozen:true', async t => {
  const root = freshRoot('s2-sprint-freeze')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  const result = await curriculumTool({
    store, action: 'scaffold', subject: 'sprint1', title: '冲刺科目', tone: 'peer', stance: 'sprint',
    deadline: '2026-12-31', units: [{ id: 'u1', title: '一' }, { id: 'u2', title: '二' }], confirmed: true,
  })
  assert.equal(result.data.frozen, true)
  const subject = readJsonFile(path.join(root, 'subjects/sprint1/subject.json'))
  assert.equal(subject.frozen, true)
  assert.equal(subject.stance, 'sprint')
})

test('S2: 冲 reports coverage with a percentage; other postures never show one', async t => {
  const root = freshRoot('s2-coverage')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await curriculumTool({
    store, action: 'scaffold', subject: 'sprint1', title: '冲刺科目', tone: 'peer', stance: 'sprint',
    deadline: '2026-12-31', units: [{ id: 'u1', title: '一' }, { id: 'u2', title: '二' }], confirmed: true,
  })
  await scaffoldSubject(store, { subject: 'build1', title: '建科目' })

  const sprint = await statusTool(store, { section: 'subject', subject: 'sprint1' })
  assert.match(sprint.body, /覆盖 0\/2 单元（0%）/)
  assert.match(sprint.body, /不是掌握度/)
  assert.equal(sprint.data.coverage.percent, 0)

  const build = await statusTool(store, { section: 'subject', subject: 'build1' })
  assert.doesNotMatch(build.body, /%/)
  assert.equal(build.data.coverage, null)
})

/** S3 — lock configuration keys. */
test('S3: withRootLock honours lockStaleMs/lockTimeoutMs and reaps a dead holder', async t => {
  const root = freshRoot('s3-lock-direct')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  const dead = spawnSync(process.execPath, ['-e', '0'])
  const stale = lockFileFor(root)
  fs.writeFileSync(stale, JSON.stringify({
    pid: dead.pid,
    token: 'dead-holder',
    startedAt: new Date(Date.now() - 6000).toISOString(),
  }))
  // The stale window is measured from the file's mtime, so backdate it too.
  const sixSecondsAgo = new Date(Date.now() - 6000)
  fs.utimesSync(stale, sixSecondsAgo, sixSecondsAgo)

  const started = Date.now()
  let ran = false
  await withRootLock(root, { lockStaleMs: 5000, lockTimeoutMs: 300 }, async () => { ran = true })
  const elapsed = Date.now() - started
  assert.equal(ran, true)
  assert.ok(elapsed < 2000, `stale lock was reaped quickly (${elapsed}ms)`)
  assert.equal(fs.existsSync(lockFileFor(root)), false)
})

test('S3: a live holder is never preempted, even when the lock looks old', async t => {
  const root = freshRoot('s3-lock-live')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(lockFileFor(root), JSON.stringify({
    pid: process.pid,
    token: 'live-holder',
    startedAt: new Date(Date.now() - 600000).toISOString(),
  }))

  const started = Date.now()
  await assert.rejects(
    () => withRootLock(root, { lockStaleMs: 5000, lockTimeoutMs: 300 }, async () => {}),
    error => error.code === CODES.CONCURRENT_WRITE,
  )
  assert.ok(Date.now() - started < 2000)
})

test('S3: a Store built with lock config uses it for its own writes', async t => {
  const root = freshRoot('s3-lock-store')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  const dead = spawnSync(process.execPath, ['-e', '0'])
  const stale = lockFileFor(root)
  fs.writeFileSync(stale, JSON.stringify({
    pid: dead.pid,
    token: 'dead-holder',
    startedAt: new Date(Date.now() - 6000).toISOString(),
  }))
  // The stale window is measured from the file's mtime, so backdate it too.
  const sixSecondsAgo = new Date(Date.now() - 6000)
  fs.utimesSync(stale, sixSecondsAgo, sixSecondsAgo)

  const store = storeAt(root, { lockStaleMs: 5000, lockTimeoutMs: 300 })
  const started = Date.now()
  const result = await scaffoldSubject(store)
  assert.equal(result.data.wrote, true)
  assert.ok(Date.now() - started < 2000, 'the configured 5s stale window applied, not the 30s default')
})

/** S4 — unknown parameters and conditional `subject`. */
test('S4: an unknown top-level parameter is refused and nothing runs', async t => {
  const root = freshRoot('s4-unknown')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const tools = createStudyTools(store)
  const status = tools.find(tool => tool.name === 'study_status')

  await assert.rejects(
    () => status.execute({ section: 'overview', overwrite: true }, {}),
    error => error.code === CODES.SECTION_UNKNOWN && /overwrite/.test(error.message),
  )
  assert.equal(fs.existsSync(root), false)
})

test('S4: validate works without a subject (whole-root check)', async t => {
  const root = freshRoot('s4-validate')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const curriculum = createStudyTools(store).find(tool => tool.name === 'study_curriculum')

  const value = await curriculum.execute({ action: 'validate' }, {})
  assert.equal(value.data.ok, true)
  assert.deepEqual(value.data.ids, ['logic'])
  assert.equal(value.data.counts.subjects, 1)
  assert.equal(typeof value.text, 'string')
})

/** S5 — a long pause is located by date, not by days. */
test('S5: a 40-day pause shows 上次 MM-DD and never counts days', async t => {
  const root = freshRoot('s5-long-pause')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const file = path.join(root, 'subjects/logic/subject.json')
  const subject = readJsonFile(file)
  const old = new Date(Date.now() - 40 * 86400000).toISOString().slice(0, 10)
  store.writeSubject('logic', {
    ...subject,
    lastStudiedAt: `${old}T09:00:00+08:00`,
    rev: subject.rev + 1,
  }, { expectedRev: subject.rev })

  const view = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.match(view.body, /上次 \d{2}-\d{2}/)
  assert.doesNotMatch(view.body, /\d{1,3}\s*天/)
  assert.doesNotMatch(view.body, /落后|欠账|逾期/)
})

/** S6 — archived subjects are not suggested. */
test('S6: an archived subject disappears from 现在可以做什么 but stays in 别处还有什么', async t => {
  const root = freshRoot('s6-archived')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await curriculumTool({
    store, action: 'scaffold', subject: 'old', title: '旧科目', tone: 'peer', stance: 'build', confirmed: true,
  })

  const file = path.join(root, 'subjects/old/subject.json')
  const subject = readJsonFile(file)
  store.writeSubject('old', { ...subject, status: 'archived', rev: subject.rev + 1 }, { expectedRev: subject.rev })

  const view = await statusTool(store, { section: 'overview' })
  const next = view.body.split('现在可以做什么')[1].split('别处还有什么')[0]
  const elsewhere = view.body.split('别处还有什么')[1]
  assert.doesNotMatch(next, /旧科目/)
  assert.match(elsewhere, /旧科目 · .*已归档/)
  assert.equal(view.data.sections.elsewhere.some(row => row.subject === 'old' && row.status === 'archived'), true)
})


/** S1 residual — a percentage is a rendering artifact, never stored. */
test('S1: a percentage in a sprint title is refused and nothing is written', async t => {
  const root = freshRoot('s1-sprint-percent')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  await assert.rejects(
    () => curriculumTool({
      store, action: 'scaffold', subject: 'sp', title: '冲刺 50%', tone: 'peer', stance: 'sprint',
      deadline: '2026-12-31', confirmed: true,
    }),
    error => error.code === CODES.PERCENT_DISPLAY,
  )
  assert.equal(fs.existsSync(root), false)
})

test('S1: nothing persisted by a sprint scaffold carries a percent sign', async t => {
  const root = freshRoot('s1-sprint-clean')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  await curriculumTool({
    store, action: 'scaffold', subject: 'sp', title: '冲刺逻辑', tone: 'mentor', stance: 'sprint',
    deadline: '2026-12-31', units: [{ id: 'u1', title: '一' }, { id: 'u2', title: '二' }], confirmed: true,
  })

  const files = ['index.json', 'journal.jsonl', 'subjects/sp/subject.json', 'subjects/sp/units.json',
    'subjects/sp/resume.json', 'subjects/sp/cards.json']
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    assert.equal(text.includes('%'), false, file + ' must not contain a percent sign')
  }
})

test('S1: the sprint view still computes coverage when rendering', async t => {
  const root = freshRoot('s1-sprint-view')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  await curriculumTool({
    store, action: 'scaffold', subject: 'sp', title: '冲刺逻辑', tone: 'mentor', stance: 'sprint',
    deadline: '2026-12-31', units: [{ id: 'u1', title: '一' }, { id: 'u2', title: '二' }], confirmed: true,
  })

  const view = await statusTool(store, { section: 'subject', subject: 'sp' })
  assert.match(view.body, /覆盖 0\/2 单元（0%）/)
  assert.deepEqual(view.data.coverage, { covered: 0, total: 2, percent: 0 })
})

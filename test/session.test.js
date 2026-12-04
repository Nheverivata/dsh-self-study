import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'
import {
  close,
  dueCards,
  fitPlan,
  note,
  open,
  parseNote,
  renderNoteDocument,
  sessionTool,
  nextStep,
} from '../lib/session.js'
import { probe } from '../lib/explain.js'
import { statusTool } from '../lib/status.js'
import { addDays, CODES, today } from '../lib/schema.js'

/**
 * @param {import('../lib/store.js').Store} store
 * @param {string} [id]
 * @returns {object}
 */
function resumeOf(store, id = 'logic') {
  return store.readResume(id).resume
}

/**
 * @param {import('../lib/store.js').Store} store
 * @param {string} [id]
 * @returns {string}
 */
function resumeBytes(store, id = 'logic') {
  return fs.readFileSync(path.join(store.root, 'subjects', id, 'resume.json'), 'utf8')
}

/**
 * @param {Promise<unknown>} promise
 * @param {string} code
 * @param {string} [message]
 */
async function rejects(promise, code, message = '') {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code, `${message} expected ${code}, got ${error.code}: ${error.message}`)
    return true
  })
}

/**
 * @param {object[]} [units]
 * @returns {Promise<{root: string, store: any}>}
 */
async function scaffolded(units = [
  { id: 'prop', title: '命题', minutes: 30, concepts: ['命题', '真值'] },
  { id: 'arg', title: '论证', minutes: 20, dependsOn: ['prop'], concepts: ['前提', '结论'] },
]) {
  const root = freshRoot('session')
  const store = storeAt(root)
  await scaffoldSubject(store, { units })
  return { root, store }
}

test('open refuses to start without an explicit minutes value', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  const before = resumeBytes(store)

  await rejects(open(store, { subject: 'logic' }), CODES.MINUTES_REQUIRED, 'missing minutes')
  assert.equal(resumeBytes(store), before, 'resume.json must not be touched')
})

test('open rejects minutes outside 5-120 instead of clamping', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  const before = resumeBytes(store)

  await rejects(open(store, { subject: 'logic', minutes: 0 }), CODES.MINUTES_RANGE, 'zero minutes')
  await rejects(open(store, { subject: 'logic', minutes: 999 }), CODES.MINUTES_RANGE, '999 minutes')
  await rejects(open(store, { subject: 'logic', minutes: 12.5 }), CODES.MINUTES_RANGE, 'fractional minutes')
  assert.equal(resumeBytes(store), before, 'failed opens must not write')
})

test('open fits the plan inside the minutes and always ends with a close block', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  const result = await open(store, { subject: 'logic', minutes: 25 })
  const plan = result.data.plan
  const total = plan.filter(item => item.kind !== 'close').reduce((sum, item) => sum + item.minutes, 0)

  assert.ok(total <= 25, `plan total ${total} must not exceed 25`)
  assert.equal(plan.at(-1).kind, 'close')
  assert.equal(plan[0].unitId, 'prop')
  assert.equal(plan[0].partial, true, '30 minute unit does not fit into 25 minutes')
  assert.match(result.body, /今天这样安排：/)
  assert.match(result.body, /先读这部分，还是你先讲一遍给我听？/)
  assert.equal(resumeOf(store).status, 'open')
  assert.equal(resumeOf(store).unit, 'prop')
})

test('open asks for a checkup instead of creating a session after a long gap', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  await open(store, { subject: 'logic', minutes: 20 })
  await close(store, { action: 'close', subject: 'logic', sessionId: resumeOf(store).sessionId })
  const closed = resumeBytes(store)

  // 把「上次学过」拨到 30 天前，模拟长期中断。
  const { subject } = store.readSubject('logic')
  store.writeSubject('logic', {
    ...subject,
    lastStudiedAt: `${addDays(today(), -30)}T09:00:00+08:00`,
    rev: subject.rev + 1,
  })

  const result = await open(store, { subject: 'logic', minutes: 20 })
  assert.equal(result.data.checkupRequired, true)
  assert.equal(result.data.sessionId, null)
  assert.match(result.body, /体检题/)
  assert.equal(resumeBytes(store), closed, 'a pending checkup must not create a session')
})

test('open derives the next cursor from the previous close', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  await open(store, { subject: 'logic', minutes: 25 })
  const sessionId = resumeOf(store).sessionId
  await close(store, { action: 'close', subject: 'logic', sessionId, unitVerdict: 'failed' })

  const result = await open(store, { subject: 'logic', minutes: 30 })
  assert.equal(result.data.unit.id, 'prop', 'a failed unit stays the anchor')
  assert.match(result.body, /从「命题」接着/)

  const fresh = await scaffolded([{ id: 'only', title: '唯一一节', minutes: 15 }])
  t.after(() => cleanup(fresh.root))
  const first = await open(fresh.store, { subject: 'logic', minutes: 15 })
  assert.match(first.body, /从「唯一一节」开始/)
})

test('open rejects unknown and unsafe units without writing', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  const before = resumeBytes(store)

  await rejects(open(store, { subject: 'logic', minutes: 20, unit: 'nope' }), CODES.UNIT_NOT_FOUND)
  await rejects(open(store, { subject: 'logic', minutes: 20, unit: '../prop' }), CODES.PATH_TRAVERSAL)
  assert.equal(resumeBytes(store), before)
})

test('a full sitting follows the rev chain and accepts a stale expectedRev', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  const opened = await open(store, { subject: 'logic', minutes: 25 })
  const sessionId = opened.data.sessionId
  const baseRev = opened.data.rev

  const noted = await note(store, {
    subject: 'logic',
    positioning: '这节先分清句子和命题',
    points: ['命题是能判断真假的句子'],
  })
  assert.equal(noted.data.rev, baseRev + 1)

  const { explainTool } = await import('../lib/explain.js')
  const probed = await explainTool(store, {
    subject: 'logic',
    unit: 'prop',
    question: '「命题」能不能换成你自己的话？',
    reaction: 'jargon',
  })
  assert.equal(probed.data.rev, baseRev + 2)

  const closed = await close(store, {
    action: 'close',
    subject: 'logic',
    sessionId,
    expectedRev: baseRev,
    unitVerdict: 'passed',
    summary: '分清了命题。',
  })
  assert.equal(closed.data.rev, baseRev + 3, 'close lands one rev after the probe')
  assert.equal(closed.data.idempotent, false)
  assert.equal(resumeOf(store).status, 'closed')
})

test('replaying the same close is idempotent and writes nothing', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  const opened = await open(store, { subject: 'logic', minutes: 25 })
  const sessionId = opened.data.sessionId
  const payload = {
    action: 'close',
    subject: 'logic',
    sessionId,
    unitVerdict: 'passed',
    summary: '分清了命题。',
  }
  const first = await close(store, payload)
  const bytes = resumeBytes(store)
  const journal = store.readJournal(50).entries.length

  const replay = await close(store, payload)
  assert.equal(replay.data.idempotent, true)
  assert.equal(replay.data.rev, first.data.rev)
  assert.equal(replay.body, first.body)
  assert.equal(resumeBytes(store), bytes, 'a replay must not rewrite resume.json')
  assert.equal(store.readJournal(50).entries.length, journal, 'a replay must not journal')

  await rejects(close(store, { ...payload, summary: '换了个说法' }), CODES.CONCURRENT_WRITE)
})

test('close refuses a rev from the future and keeps the file intact', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  const opened = await open(store, { subject: 'logic', minutes: 25 })
  const bytes = resumeBytes(store)
  await rejects(close(store, {
    action: 'close',
    subject: 'logic',
    sessionId: opened.data.sessionId,
    expectedRev: opened.data.rev + 5,
  }), CODES.CONCURRENT_WRITE)
  assert.equal(resumeBytes(store), bytes)
})

test('close marks the unit done and moves the cursor to the next ready unit', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  const opened = await open(store, { subject: 'logic', minutes: 25 })
  const result = await close(store, {
    action: 'close',
    subject: 'logic',
    sessionId: opened.data.sessionId,
    unitVerdict: 'passed',
  })

  assert.equal(result.data.next.unit, 'arg')
  assert.equal(result.data.next.step, 'read')
  assert.match(result.body, /下次从「论证」的「读」接着/)
  const units = store.readUnits('logic').units.units
  assert.equal(units.find(unit => unit.id === 'prop').status, 'done')
  const resume = resumeOf(store)
  assert.equal(resume.unit, 'arg')
  assert.equal(resume.step, 'read')
})

test('note writes into the open unit section and reports what is still missing', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))

  await open(store, { subject: 'logic', minutes: 25 })
  const result = await note(store, {
    subject: 'logic',
    positioning: '这节先分清句子和命题',
    points: ['命题是能判断真假的句子'],
    recallCue: '看到「今天下雨」就想起它',
    unclear: ['联结词'],
    quote: '我原来以为问句也是命题',
  })

  assert.equal(result.data.file, 'note.md')
  assert.deepEqual(result.data.missingConcepts, ['真值'])
  assert.deepEqual(result.data.covered, ['命题'])
  assert.match(result.body, /便签已写进 note.md（第 1 节）。/)
  assert.match(result.body, /「真值」还没写进去/)

  const markdown = store.readTextFile('logic', 'note.md')
  const doc = parseNote(markdown)
  const section = doc.sections.find(item => item.title === '命题')
  assert.ok(section, 'note.md must have a section for the unit')
  assert.equal(section.blocks['定位'].lines[0], '这节先分清句子和命题')
  assert.deepEqual(section.blocks['要点'].lines, ['- 命题是能判断真假的句子'])
  assert.deepEqual(section.blocks['什么时候想起它'].lines, ['看到「今天下雨」就想起它'])
  assert.deepEqual(section.blocks['还没搞懂'].lines, ['- 联结词'])

  assert.equal(resumeOf(store).lastLine, '我原来以为问句也是命题')
  const events = store.readJournal(50).entries.map(entry => entry.event)
  assert.ok(events.includes('记原话'))
  assert.ok(events.includes('便签'))
})

test('note requires at least one point and refuses an empty one', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  await open(store, { subject: 'logic', minutes: 25 })

  await rejects(note(store, { subject: 'logic', positioning: '定位', points: [] }), CODES.NOTE_INCOMPLETE)
  await rejects(note(store, { subject: 'logic', positioning: '定位', points: ['  '] }), CODES.NOTE_INCOMPLETE)
})

test('note bumps rev with or without a quote', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  const opened = await open(store, { subject: 'logic', minutes: 25 })

  const first = await note(store, { subject: 'logic', positioning: '定位', points: ['一句'] })
  assert.equal(first.data.rev, opened.data.rev + 1)
  const second = await note(store, { subject: 'logic', positioning: '定位', points: ['两句'] })
  assert.equal(second.data.rev, opened.data.rev + 2)
})

test('chat appends a review file whose four headings survive a second round', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  const opened = await open(store, { subject: 'logic', minutes: 25 })

  const first = await sessionTool(store, {
    action: 'chat',
    subject: 'logic',
    sectionId: 'argument',
    sectionTitle: '论证',
    thread: '从前提走到结论',
    openQuestion: '什么样的论证算强？',
  })
  assert.equal(first.data.file, 'review/argument.md')
  assert.equal(first.data.appended, false)
  const markdown = store.readTextFile('logic', 'review/argument.md')
  assert.match(markdown, /^# 论证 · 复盘/)
  for (const heading of ['脉络', '连接', '深聊', '开放问题']) {
    assert.ok(markdown.includes(`### ${heading}`), `missing ${heading}`)
  }

  const second = await sessionTool(store, {
    action: 'chat',
    subject: 'logic',
    sectionId: 'argument',
    sectionTitle: '论证',
    deepPoint: '强论证要经得起反例',
  })
  assert.equal(second.data.appended, true)
  const appended = store.readTextFile('logic', 'review/argument.md')
  assert.ok(appended.includes(`## ${today()}`), 'second round must append a dated section')
  assert.ok(appended.startsWith('# 论证 · 复盘'), 'the original heading stays on top')
  assert.equal(resumeOf(store).rev, opened.data.rev, 'chat does not touch resume')
})

test('an archived subject refuses session writes', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  const { subject } = store.readSubject('logic')
  store.writeSubject('logic', { ...subject, status: 'archived', rev: subject.rev + 1 })

  await rejects(open(store, { subject: 'logic', minutes: 20 }), CODES.ARCHIVED)
  await rejects(note(store, { subject: 'logic', positioning: '定位', points: ['一句'] }), CODES.ARCHIVED)
})

test('opening again starts a new session and resets the explain probe counter', async t => {
  const { root, store } = await scaffolded()
  t.after(() => cleanup(root))
  const { explainTool } = await import('../lib/explain.js')

  const first = await open(store, { subject: 'logic', minutes: 25 })
  await explainTool(store, { subject: 'logic', unit: 'prop', question: '换句话说说？', reaction: 'jump' })
  assert.equal(resumeOf(store).explain.probeCount, 1)

  const second = await open(store, { subject: 'logic', minutes: 25 })
  assert.notEqual(second.data.sessionId, first.data.sessionId)
  assert.equal(resumeOf(store).explain.probeCount, 0)
  assert.equal(resumeOf(store).explain.active, true)
})

test('fitPlan never spends more than the sitting and keeps review first', () => {
  const units = [
    { id: 'a', title: 'A', minutes: 10, dependsOn: [], status: 'todo' },
    { id: 'b', title: 'B', minutes: 10, dependsOn: ['a'], status: 'todo' },
  ]
  const due = [
    { id: 'card-1', due: today() },
    { id: 'card-2', due: today() },
    { id: 'card-3', due: today() },
  ]
  const plan = fitPlan(units, 25, { unit: null }, due)

  assert.equal(plan.items[0].kind, 'review')
  assert.equal(plan.reviewCount, 3)
  assert.equal(plan.totalMinutes <= 25, true)
  assert.equal(plan.items.at(-1).kind, 'close')
  assert.equal(plan.items.filter(item => item.kind === 'close')[0].minutes, plan.items.at(-1).minutes)
})

test('dueCards skips retired cards and cards skipped today', () => {
  const on = today()
  const cards = [
    { id: 'card-1', due: on, retired: false, skippedOn: null },
    { id: 'card-2', due: on, retired: true, skippedOn: null },
    { id: 'card-3', due: on, retired: false, skippedOn: on },
    { id: 'card-4', due: addDays(on, 3), retired: false, skippedOn: null },
  ]
  const due = dueCards({ cards }, on)
  assert.deepEqual(due.map(card => card.id), ['card-1'])
})

test('nextStep treats a closed sitting as a fresh read', () => {
  assert.equal(nextStep({ unit: null, step: 'locate' }), 'locate')
  assert.equal(nextStep({ unit: 'prop', step: 'closed' }), 'read')
  assert.equal(nextStep({ unit: 'prop', step: 'explain' }), 'explain')
})

test('resolve rejects legacy data before touching anything', async t => {
  const root = freshRoot('session-legacy')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'curriculum.json'), '{"subjects":[]}')
  const store = storeAt(root)

  await rejects(open(store, { subject: 'logic', minutes: 20 }), CODES.LEGACY_DATA)
  const index = readJsonFile(path.join(root, 'curriculum.json'))
  assert.deepEqual(index, { subjects: [] })
})

test('N2: a hand-written section keeps its lines and gains no empty template blocks', () => {
  const source = [
    '# 逻辑学 · 便签',
    '',
    '## 命题',
    '',
    '### 定位',
    '',
    '这节先分清句子和命题',
    '',
    '## 我自己的小节',
    '',
    '随手记一句。',
    '',
  ].join('\n')
  const rendered = renderNoteDocument(parseNote(source), '# 逻辑学 · 便签')
  assert.match(rendered, /## 我自己的小节/)
  assert.match(rendered, /随手记一句。/)
  const tail = rendered.slice(rendered.indexOf('## 我自己的小节'))
  assert.equal(tail.includes('### 要点'), false, 'no invented blocks under a learner section')
  assert.equal(tail.includes('### 还没搞懂'), false)
})

test('M3: note and explain touch the index once per day, not once per call', async t => {
  const root = freshRoot('session-touch')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: [
      { id: 'prop', title: '命题', concepts: ['命题', '真值'] },
      { id: 'arg', title: '论证', dependsOn: ['prop'] },
    ],
  })

  const indexPath = path.join(root, 'index.json')
  const subjectPath = path.join(root, 'subjects', 'logic', 'subject.json')

  await open(store, { subject: 'logic', minutes: 25 })
  const indexAfterOpen = readJsonFile(indexPath)
  const subjectAfterOpen = readJsonFile(subjectPath)

  await note(store, {
    subject: 'logic',
    positioning: '先分清句子和命题',
    points: ['命题是能判断真假的句子'],
    quote: '命题就是句子的意思',
  })
  await probe(store, { subject: 'logic', unit: 'prop', question: '「命题」这个词能换句话吗？', reaction: 'jargon' })

  const indexSameDay = readJsonFile(indexPath)
  const subjectSameDay = readJsonFile(subjectPath)
  assert.equal(indexSameDay.rev, indexAfterOpen.rev, 'same session, same day: index is touched once')
  assert.equal(subjectSameDay.rev, subjectAfterOpen.rev, 'same session, same day: subject is touched once')
  assert.equal(indexSameDay.subjects[0].lastTouchedAt, indexAfterOpen.subjects[0].lastTouchedAt)

  // Next day: a learner comes back and writes a note — now the touch lands.
  const yesterday = addDays(today(), -1)
  const indexRolled = {
    ...indexSameDay,
    rev: indexSameDay.rev + 1,
    subjects: indexSameDay.subjects.map(entry => ({ ...entry, lastTouchedAt: yesterday })),
  }
  store.writeIndex(indexRolled)
  const subjectRolled = { ...subjectSameDay, lastStudiedAt: yesterday, rev: subjectSameDay.rev + 1 }
  store.writeSubject('logic', subjectRolled)
  const indexBefore = readJsonFile(indexPath).rev
  const subjectBefore = readJsonFile(subjectPath).rev

  await note(store, { subject: 'logic', positioning: '隔了一天再补一句', points: ['第二天又记了一条'] })

  assert.equal(readJsonFile(indexPath).rev, indexBefore + 1, 'a new day touches the index')
  assert.equal(readJsonFile(subjectPath).rev, subjectBefore + 1, 'a new day touches the subject')
  assert.equal(readJsonFile(subjectPath).lastStudiedAt.slice(0, 10), today())
})

test('F1: close without a sessionId closes the session that is currently open', async t => {
  const root = freshRoot('session-close-default')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })

  await open(store, { subject: 'logic', minutes: 25 })
  const before = resumeOf(store)
  assert.equal(before.status, 'open')

  const result = await close(store, { subject: 'logic' })

  assert.equal(result.data.closed, true)
  assert.equal(result.data.idempotent, false)
  const after = resumeOf(store)
  assert.equal(after.status, 'closed')
  assert.equal(after.sessionId, null)
  assert.equal(after.lastClose.sessionId, before.sessionId, 'the closed session is recorded')
  const last = store.readJournal(50).entries.at(-1)
  assert.equal(last.event, '收尾')
})

test('F1: close with no open session refuses with INPUT_INVALID and writes nothing', async t => {
  const root = freshRoot('session-close-none')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })

  const resumeBefore = resumeBytes(store)
  const journalBefore = store.readJournal(50).total

  await assert.rejects(
    () => close(store, { subject: 'logic' }),
    error => error.code === CODES.INPUT_INVALID && /先 open 一节/.test(error.message),
  )
  assert.equal(resumeBytes(store), resumeBefore, 'nothing was closed')
  assert.equal(store.readJournal(50).total, journalBefore, 'no ledger line')
})

test('F1: close with a sessionId that is not the open one is refused', async t => {
  const root = freshRoot('session-close-wrong')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  await open(store, { subject: 'logic', minutes: 25 })

  const resumeBefore = resumeBytes(store)
  await assert.rejects(
    () => close(store, { subject: 'logic', sessionId: 's-deadbeef' }),
    error => error.code === CODES.CONCURRENT_WRITE,
  )
  assert.equal(resumeBytes(store), resumeBefore)
})

test('F1: a repeated close without a sessionId is still idempotent', async t => {
  const root = freshRoot('session-close-replay')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  await open(store, { subject: 'logic', minutes: 25 })

  const first = await close(store, { subject: 'logic' })
  const bytes = resumeBytes(store)
  const journalTotal = store.readJournal(50).total

  const again = await close(store, { subject: 'logic' })

  assert.equal(again.data.idempotent, true)
  assert.equal(again.data.rev, first.data.rev)
  assert.equal(resumeBytes(store), bytes, 'a replay writes nothing')
  assert.equal(store.readJournal(50).total, journalTotal, 'a replay adds no ledger line')
})

test('F2: a partial close never jumps ahead of what study_status recommends', async t => {
  const root = freshRoot('session-partial-next')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: [
      { id: 'u1', title: '命题' },
      { id: 'u2', title: '论证', dependsOn: ['u1'] },
      { id: 'u3', title: '真值表', dependsOn: ['u2'] },
    ],
  })
  await open(store, { subject: 'logic', minutes: 25, unit: 'u1' })

  const closed = await close(store, { subject: 'logic', unitVerdict: 'partial', nextUnit: 'u3' })

  assert.match(closed.body, /下次从「命题」的/)
  assert.equal(closed.body.includes('真值表'), false, 'a partial sitting stays put')
  assert.match(closed.warnings.join('\n'), /先不跳到「真值表」/)

  const status = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.equal(status.data.next[0].id, 'u1', 'close and status agree on the next unit')
})

test('F4: duplicate unit titles get a （2） suffix in open and close', async t => {
  const root = freshRoot('session-duplicate-labels')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: [
      { id: 'a', title: '命题' },
      { id: 'b', title: '命题' },
    ],
  })

  const opened = await open(store, { subject: 'logic', minutes: 25, unit: 'b' })
  assert.match(opened.body, /学「命题（2）」/)
  assert.match(opened.body, /1\. 命题（2）/)

  const closed = await close(store, { subject: 'logic', unitVerdict: 'passed', nextUnit: 'b' })
  assert.match(closed.body, /下次从「命题（2）」/)
})

test('F4: a unique unit title needs no suffix', async t => {
  const root = freshRoot('session-single-label')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'a', title: '命题' }] })

  const opened = await open(store, { subject: 'logic', minutes: 25, unit: 'a' })
  assert.match(opened.body, /1\. 命题（25 分钟/)
  assert.equal(opened.body.includes('（2）'), false)
})

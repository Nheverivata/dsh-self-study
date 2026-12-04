import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt, walk } from './_fixture.js'
import { FILES } from '../lib/paths.js'
import { CODES, StudyError } from '../lib/schema.js'
import { curriculumTool } from '../lib/curriculum.js'

const TMP_SUFFIX = '.study-tmp.tmp'

test('scaffold writes the six required files and leaves knowledge.json absent', async t => {
  const root = freshRoot('store-six')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const required = [
    'index.json',
    'journal.jsonl',
    `subjects/logic/${FILES.subject}`,
    `subjects/logic/${FILES.units}`,
    `subjects/logic/${FILES.resume}`,
    `subjects/logic/${FILES.cards}`,
  ]
  for (const relative of required) {
    assert.ok(fs.existsSync(path.join(root, relative)), `${relative} should exist`)
  }
  assert.equal(fs.existsSync(path.join(root, 'subjects/logic/knowledge.json')), false, 'knowledge.json is lazy')

  for (const relative of required.filter(item => item.endsWith('.json'))) {
    const value = readJsonFile(path.join(root, relative))
    assert.equal(value.schemaVersion, 2, `${relative} carries schemaVersion 2`)
  }
  assert.equal(fs.readFileSync(path.join(root, 'journal.jsonl'), 'utf8').trim().split('\n').length, 1)
})

test('atomic writes leave no temp files behind and every json parses', async t => {
  const root = freshRoot('store-atomic')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  for (let index = 0; index < 20; index += 1) {
    const { index: doc } = store.readIndex()
    store.writeIndex({ ...doc, rev: doc.rev + 1 })
  }
  assert.deepEqual(walk(root, TMP_SUFFIX), [])
  for (const file of walk(root, '.json')) {
    assert.doesNotThrow(() => readJsonFile(file), `${file} should parse`)
    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.endsWith('\n'), `${file} ends with one newline`)
    assert.equal(text.includes('\r'), false, `${file} uses LF`)
  }
})

test('a half-written temp file never touches the old copy and is cleaned up', async t => {
  const root = freshRoot('store-interrupt')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const subjectPath = path.join(root, 'subjects/logic', FILES.subject)
  const before = fs.readFileSync(subjectPath, 'utf8')

  const half = path.join(root, 'subjects/logic', `.${FILES.subject}.99999.1.deadbeef${TMP_SUFFIX}`)
  fs.writeFileSync(half, '{"schemaVersion":2,"id":"logic"')
  assert.equal(fs.readFileSync(subjectPath, 'utf8'), before, 'old file is intact')
  assert.equal(store.readSubject('logic').subject.title, '逻辑学', 'old file still parses')

  // A new process: cleanup runs on its first write.
  const restarted = storeAt(root)
  await restarted.withLock(async () => {})
  assert.equal(fs.existsSync(half), false, 'stale temp is removed on the next write')
  assert.equal(fs.readFileSync(subjectPath, 'utf8'), before, 'the old file was not rewritten')
})

test('stale temp cleanup skips the learner portfolio tree', async t => {
  const root = freshRoot('store-portfolio')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const strayRoot = path.join(root, `.index.json.1.1.deadbeef${TMP_SUFFIX}`)
  const keepPortfolio = path.join(root, 'subjects/logic/portfolio', `.essay.md.1.2.deadbeef${TMP_SUFFIX}`)
  fs.mkdirSync(path.dirname(keepPortfolio), { recursive: true })
  fs.writeFileSync(strayRoot, '{}')
  fs.writeFileSync(keepPortfolio, 'mine')

  const restarted = storeAt(root)
  await restarted.withLock(async () => {})
  assert.equal(fs.existsSync(strayRoot), false)
  assert.equal(fs.existsSync(keepPortfolio), true, 'portfolio is never cleaned')
})

test('a second writer gets STUDY_E_CONCURRENT_WRITE and changes nothing', async t => {
  const root = freshRoot('store-lock')
  t.after(() => cleanup(root))
  const first = storeAt(root)
  await scaffoldSubject(first)
  const indexBefore = fs.readFileSync(path.join(root, 'index.json'), 'utf8')

  const second = storeAt(root, { lockTimeoutMs: 60 })
  let release
  const holding = first.withLock(() => new Promise(resolve => { release = resolve }))
  await new Promise(resolve => setTimeout(resolve, 40))
  let ran = false
  await assert.rejects(
    second.withLock(async () => { ran = true }),
    error => error instanceof StudyError && error.code === CODES.CONCURRENT_WRITE,
  )
  release()
  await holding
  assert.equal(ran, false, 'the losing writer never ran its transaction')
  assert.equal(fs.readFileSync(path.join(root, 'index.json'), 'utf8'), indexBefore)
})

test('v1 directories are refused with STUDY_E_LEGACY_DATA, every time', async t => {
  const root = freshRoot('store-legacy')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'curriculum.json'), JSON.stringify({ modules: [] }))

  const store = storeAt(root)
  await assert.rejects(async () => store.readIndex(), error => error.code === CODES.LEGACY_DATA)
  await assert.rejects(async () => store.readIndex(), error => error.code === CODES.LEGACY_DATA, 'still refuses on the second call')
  assert.ok(fs.existsSync(path.join(root, 'curriculum.json')), 'nothing was renamed or deleted')
})

test('an unknown subject schemaVersion is refused with STUDY_E_SCHEMA_VERSION', async t => {
  const root = freshRoot('store-schema')
  t.after(() => cleanup(root))
  fs.mkdirSync(path.join(root, 'subjects/logic'), { recursive: true })
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({
    schemaVersion: 2,
    rev: 1,
    updatedAt: '2026-12-04T10:00:00+08:00',
    subjects: [{ id: 'logic', title: '逻辑学', createdAt: '2026-12-04T10:00:00+08:00', lastTouchedAt: '2026-12-04T10:00:00+08:00' }],
    exportHash: null,
  }))
  fs.writeFileSync(path.join(root, 'subjects/logic', FILES.subject), JSON.stringify({
    schemaVersion: 1,
    id: 'logic',
    title: '逻辑学',
  }))

  const store = storeAt(root)
  await assert.rejects(async () => store.readSubject('logic'), error => error.code === CODES.SCHEMA_VERSION)
})

test('corrupt JSON is reported, never silently reset', async t => {
  const root = freshRoot('store-corrupt')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'index.json'), '{"schemaVersion": 2, "subjects": [')

  const store = storeAt(root)
  await assert.rejects(async () => store.readIndex(), error => error.code === CODES.CORRUPT_JSON)
  assert.equal(fs.readFileSync(path.join(root, 'index.json'), 'utf8'), '{"schemaVersion": 2, "subjects": [')
})

test('ids that could escape the data root are refused with STUDY_E_PATH_TRAVERSAL', async t => {
  const root = freshRoot('store-traversal')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  for (const bad of ['../escape', '..', 'a/b', 'a\\\\b', 'C:evil', 'Logic', '']) {
    await assert.rejects(
      async () => store.readSubject(bad),
      error => error.code === CODES.PATH_TRAVERSAL,
      `id ${JSON.stringify(bad)} must be refused`,
    )
  }
  assert.equal(fs.existsSync(path.join(root, '..', 'escape')), false)
})

test('journal skips bad lines with a warning and keeps appending', async t => {
  const root = freshRoot('store-journal')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const ledger = path.join(root, 'journal.jsonl')

  fs.appendFileSync(ledger, '{"at":"2026-12-04T10:00:00+08:00"\n')
  const first = store.readJournal()
  assert.ok(first.warnings.length >= 1, 'a broken line becomes a warning')
  assert.ok(first.total >= 1, 'good lines are still counted')

  // no trailing newline after the broken line: append must repair it
  store.appendJournal({ subject: 'logic', event: '记原话', payload: { quote: '原话', source: 'note' } })
  const second = store.readJournal()
  assert.equal(second.warnings.length, 1, 'the broken line is reported on every read, the file is not rewritten')
  assert.equal(second.entries.length, 2, 'both good lines parse')
  assert.equal(second.total, 3, 'the broken line stays where it was')
  const lines = fs.readFileSync(ledger, 'utf8').trim().split('\n')
  assert.equal(lines.length, 3, 'broken line kept verbatim, no rewriting')
})

test('a repeat scaffold with nothing to change writes nothing; a confirmed change advances rev', async t => {
  const root = freshRoot('store-rev')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const firstSubject = readJsonFile(path.join(root, 'subjects/logic', FILES.subject))
  const firstIndex = readJsonFile(path.join(root, 'index.json'))

  // Same fields, all six files present: no writes, no revision bump (M2/S2).
  const repeat = await scaffoldSubject(store)
  assert.equal(repeat.data.wrote, false)
  const secondSubject = readJsonFile(path.join(root, 'subjects/logic', FILES.subject))
  const secondIndex = readJsonFile(path.join(root, 'index.json'))
  assert.equal(secondSubject.rev, firstSubject.rev, 'a no-op leaves subject.rev alone')
  assert.equal(secondIndex.rev, firstIndex.rev, 'a no-op leaves index.rev alone')

  // A real field change still applies, and moves the revision forward.
  const changed = await curriculumTool({
    store,
    action: 'scaffold',
    subject: 'logic',
    title: '逻辑学入门',
    confirmed: true,
  })
  assert.equal(changed.data.wrote, true)
  const thirdSubject = readJsonFile(path.join(root, 'subjects/logic', FILES.subject))
  const thirdIndex = readJsonFile(path.join(root, 'index.json'))
  assert.ok(thirdSubject.rev > secondSubject.rev, 'subject.rev moves forward')
  assert.ok(thirdIndex.rev > secondIndex.rev, 'index.rev moves forward')
  assert.equal(thirdIndex.subjects.length, 1, 'scaffold is idempotent, not duplicating')
  assert.equal(thirdSubject.tone, 'peer')
})

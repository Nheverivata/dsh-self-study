/**
 * Schema migration and the version guard (ARCH §15.3, SPEC A45/A46, B2/B5/B8).
 *
 * The rule under every test here: scan first, decide, and only then touch the
 * disk — a newer file anywhere means *nothing* is written, not even a backup.
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'
import { curriculumTool } from '../lib/curriculum.js'
import { backup } from '../lib/backup.js'
import { ensureSchema, MIGRATIONS, planFor } from '../lib/migrations.js'
import { mapTool } from '../lib/map.js'
import { readLines } from '../lib/journal.js'
import { open, close, note } from '../lib/session.js'
import { statusTool } from '../lib/status.js'
import { CODES, SCHEMA_VERSION } from '../lib/schema.js'
import { createStudyTools } from '../index.js'

const CARDS_ONE_STEP = {
  file: 'cards.json',
  from: 1,
  to: 2,
  migrate(doc) {
    return { ...doc, schemaVersion: 2 }
  },
}

/**
 * @param {string} root
 * @param {string} [id]
 * @returns {string} absolute path of a subject file
 */
function subjectFile(root, id = 'logic', name = 'cards.json') {
  return path.join(root, 'subjects', id, name)
}

/**
 * @param {string} file
 * @returns {string|null}
 */
function hash(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch {
    return null
  }
}

/**
 * @param {string} root
 * @returns {string[]} relative paths of every file under root
 */
function listing(root) {
  const out = []
  /** @type {string[]} */
  const stack = ['']
  while (stack.length > 0) {
    const rel = stack.pop()
    const dir = path.join(root, ...rel.split('/').filter(Boolean))
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        stack.push(child)
        out.push(`${child}/`)
      } else {
        out.push(child)
      }
    }
  }
  return out.sort()
}

/**
 * @param {import('../lib/store.js').Store} store
 * @param {string} name
 * @param {object} doc
 */
function writeSubjectJson(store, name, doc) {
  fs.writeFileSync(subjectFile(store.root, 'logic', name), JSON.stringify(doc, null, 2) + '\n')
}

/**
 * A valid cards document, one step below the current schema.
 * @param {object[]} [cards]
 */
function v1Cards(cards = []) {
  return {
    schemaVersion: 1,
    rev: 3,
    updatedAt: '2026-01-01T00:00:00+08:00',
    cards,
  }
}

test('migrates one step at a time after a backup', async t => {
  const root = freshRoot('migrate-step')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  writeSubjectJson(store, 'cards.json', v1Cards())
  MIGRATIONS.push(CARDS_ONE_STEP)
  t.after(() => {
    const index = MIGRATIONS.indexOf(CARDS_ONE_STEP)
    if (index >= 0) MIGRATIONS.splice(index, 1)
  })

  const result = await ensureSchema(store)
  assert.deepEqual(result.migrated, [{ file: 'subjects/logic/cards.json', from: 1, to: 2 }])
  assert.ok(result.backup, 'a backup was taken before the write')
  assert.ok(fs.existsSync(path.join(root, ...result.backup.split('/'))))
  const cards = JSON.parse(fs.readFileSync(subjectFile(root), 'utf8'))
  assert.equal(cards.schemaVersion, 2)
  assert.equal(cards.rev, 4, 'the writer bumps rev')
  const ledger = readLines(root, 1000)
  const migration = ledger.entries.find(entry => entry.event === '迁移')
  assert.ok(migration, 'the migration is in the journal')
  assert.equal(migration.subject, null)
  assert.deepEqual(Object.keys(migration.payload).sort(), ['backup', 'file', 'from', 'to'])
  assert.equal(migration.payload.file, 'subjects/logic/cards.json')
  assert.equal(migration.payload.from, 1)
  assert.equal(migration.payload.to, 2)
  assert.equal(migration.payload.backup, result.backup)
})

test('a failing migration step leaves the file untouched and names the backup', async t => {
  const root = freshRoot('migrate-fail')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  writeSubjectJson(store, 'cards.json', v1Cards())
  const before = fs.readFileSync(subjectFile(root))
  const step = {
    file: 'cards.json',
    from: 1,
    to: 2,
    migrate() {
      throw new Error('boom')
    },
  }
  MIGRATIONS.push(step)
  t.after(() => {
    const index = MIGRATIONS.indexOf(step)
    if (index >= 0) MIGRATIONS.splice(index, 1)
  })

  await assert.rejects(ensureSchema(store), error => {
    assert.ok(error.data, 'the error carries data')
    assert.ok(error.data.backup, 'data.backup names the snapshot')
    assert.equal(error.data.backupPath, undefined, 'the key is backup, not backupPath')
    return true
  })
  assert.deepEqual(fs.readFileSync(subjectFile(root)), before, 'the v1 bytes are untouched')
  assert.equal(readLines(root, 1000).entries.some(entry => entry.event === '迁移'), false)
})

test('refuses a newer schema and writes nothing', async t => {
  const root = freshRoot('migrate-newer')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const before = listing(root)
  fs.writeFileSync(subjectFile(root), JSON.stringify({ ...v1Cards(), schemaVersion: 3 }, null, 2) + '\n')
  const withNewer = listing(root)

  await assert.rejects(ensureSchema(store), error => {
    assert.equal(error.code, CODES.SCHEMA_NEWER)
    assert.deepEqual(error.data, { file: 'subjects/logic/cards.json', found: 3, supported: SCHEMA_VERSION })
    assert.match(error.message, /更新的版本/)
    return true
  })
  assert.deepEqual(listing(root), withNewer, 'not one file appeared')
})

test('ensureSchema reads versions raw before anything else (B2)', async t => {
  const root = freshRoot('migrate-raw')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  // A v1 file and a v3 file in the same root: the v3 one must win the scan.
  writeSubjectJson(store, 'cards.json', v1Cards())
  writeSubjectJson(store, 'resume.json', {
    ...JSON.parse(fs.readFileSync(subjectFile(root, 'logic', 'resume.json'), 'utf8')),
    schemaVersion: 3,
  })

  await assert.rejects(ensureSchema(store), error => {
    assert.equal(error.code, CODES.SCHEMA_NEWER)
    assert.equal(error.data.file, 'subjects/logic/resume.json')
    assert.equal(error.data.found, 3)
    return true
  })
  assert.equal(fs.existsSync(path.join(root, 'backups')), false, 'scan-before-act: no backup was taken')

  // Drop the newer file: now the v1 file migrates, after a backup.
  const resume = JSON.parse(fs.readFileSync(subjectFile(root, 'logic', 'resume.json'), 'utf8'))
  fs.writeFileSync(subjectFile(root, 'logic', 'resume.json'), JSON.stringify({ ...resume, schemaVersion: 2 }, null, 2) + '\n')
  MIGRATIONS.push(CARDS_ONE_STEP)
  t.after(() => {
    const index = MIGRATIONS.indexOf(CARDS_ONE_STEP)
    if (index >= 0) MIGRATIONS.splice(index, 1)
  })
  const fresh = storeAt(root)
  const result = await ensureSchema(fresh)
  assert.equal(result.migrated.length, 1)
  assert.ok(result.backup)
})

test('a v1 root still refuses reads but allows a backup (A45)', async t => {
  const root = freshRoot('migrate-legacy')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  fs.writeFileSync(path.join(root, 'subjects', 'logic', 'curriculum.json'), '{"version":1}')

  const fresh = storeAt(root)
  await assert.rejects(ensureSchema(fresh), error => error.code === CODES.LEGACY_DATA)
  assert.equal(fs.existsSync(path.join(root, 'backups')), false)

  const copied = await backup(storeAt(root))
  assert.match(copied.data.path, /^backups\//)
})

test('a broken chain is not guessed', () => {
  const step = { file: 'cards.json', from: 2, to: 3, migrate: doc => doc }
  MIGRATIONS.push(step)
  try {
    assert.equal(planFor('cards.json', 1), null, '1→2 is missing, so 1→3 is a gap')
    assert.deepEqual(planFor('cards.json', 2), [])
    assert.equal(planFor('cards.json', 9), null)
    assert.equal(planFor('index.json', 9), null)
    assert.equal(planFor('nope.json', 1), null)
  } finally {
    MIGRATIONS.splice(MIGRATIONS.indexOf(step), 1)
  }
})

test('backup round trip on an isolated copy (A45)', async t => {
  const root = freshRoot('migrate-roundtrip')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  await scaffoldSubject(store, { subject: 'math', title: '数学' })
  await open(store, { subject: 'logic', minutes: 20 })

  const result = await backup(store)
  const snapshot = path.join(root, ...result.data.path.split('/'))
  const copy = path.join(os.tmpdir(), `dsh-study-roundtrip-${process.pid}-${Date.now()}`)
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }))
  fs.cpSync(snapshot, copy, { recursive: true })

  const copyStore = storeAt(copy)
  const validate = await curriculumTool({ store: copyStore, action: 'validate', deep: true })
  assert.equal(validate.data.ok, true)
  assert.deepEqual(validate.data.errors, [])
  const source = await statusTool(store, { section: 'overview' })
  const restored = await statusTool(copyStore, { section: 'overview' })
  assert.equal(restored.body, source.body, 'the copy reports exactly like the source')
  assert.deepEqual(restored.data, source.data)

  // The old root and its snapshot are still there.
  assert.equal(fs.existsSync(path.join(root, 'subjects', 'logic', 'resume.json')), true)
  assert.equal(fs.existsSync(snapshot), true)

  // A mirror-style delete is not a backup: validate must notice the hole.
  const hollow = path.join(os.tmpdir(), `dsh-study-hollow-${process.pid}-${Date.now()}`)
  t.after(() => fs.rmSync(hollow, { recursive: true, force: true }))
  fs.cpSync(snapshot, hollow, { recursive: true })
  fs.rmSync(path.join(hollow, 'subjects', 'logic', 'units.json'))
  const broken = await curriculumTool({ store: storeAt(hollow), action: 'validate', deep: true })
  assert.equal(broken.data.ok, false)
  assert.ok(broken.data.errors.some(issue => issue.message.includes('units.json')))
})

test('old card without source reads manual and is not rewritten (A51)', async t => {
  const root = freshRoot('migrate-cards')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const file = subjectFile(root)
  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    rev: 1,
    cards: [{
      id: 'card-aaaaaaaa',
      unitId: 'prop',
      concept: '命题',
      prompt: '什么是命题？',
      answer: '能判断真假的句子。',
      due: '2026-01-02',
      intervalDays: 1,
      lapses: 0,
      createdAt: '2026-01-01T00:00:00+08:00',
      retired: false,
    }],
  }, null, 2) + '\n')
  const before = hash(file)

  const read = store.readCards('logic')
  assert.equal(read.cards.cards[0].source, 'manual')
  assert.equal(hash(file), before, 'reading never rewrites the file')

  fs.writeFileSync(file, JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    rev: 1,
    cards: [{ ...read.cards.cards[0], source: 'legacy-weird' }],
  }, null, 2) + '\n')
  const weird = store.readCards('logic')
  assert.equal(weird.cards.cards[0].source, 'manual')
  assert.ok(weird.warnings.some(line => /来源|manual/.test(line)), `warnings: ${weird.warnings.join(' | ')}`)
})

test('cardFromPoints must be an array (A53)', async t => {
  const root = freshRoot('migrate-cfp')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const cardsBefore = fs.readFileSync(subjectFile(root))
  const resumeBefore = fs.readFileSync(subjectFile(root, 'logic', 'resume.json'))

  await assert.rejects(
    note(store, { subject: 'logic', positioning: '先看命题', points: ['甲'], cardFromPoints: '0' }),
    error => error.code === CODES.INPUT_INVALID,
  )
  await assert.rejects(
    note(store, { subject: 'logic', positioning: '先看命题', points: ['甲'], cardFromPoints: null }),
    error => error.code === CODES.INPUT_INVALID,
  )
  assert.deepEqual(fs.readFileSync(subjectFile(root)), cardsBefore)
  assert.deepEqual(fs.readFileSync(subjectFile(root, 'logic', 'resume.json')), resumeBefore)

  const opened = await open(store, { subject: 'logic', minutes: 20 })
  await assert.rejects(
    close(store, { subject: 'logic', sessionId: opened.data.sessionId, cardFromPoints: '0' }),
    error => error.code === CODES.INPUT_INVALID,
  )
})

test('unknown unit status is still corrupt (B5)', async t => {
  const root = freshRoot('migrate-status')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  const units = JSON.parse(fs.readFileSync(subjectFile(root, 'logic', 'units.json'), 'utf8'))
  units.units[0].status = 'paused'
  fs.writeFileSync(subjectFile(root, 'logic', 'units.json'), JSON.stringify(units, null, 2) + '\n')

  const result = await curriculumTool({ store, action: 'validate', deep: true })
  assert.equal(result.data.ok, false)
  assert.ok(result.data.errors.some(issue => issue.code === CODES.CORRUPT_JSON), 'readEnum is not relaxed')

  // A card source is different: unknown sources degrade to manual, loudly.
  const cards = {
    schemaVersion: SCHEMA_VERSION,
    rev: 0,
    updatedAt: '2026-01-01T00:00:00+08:00',
    cards: [{
      id: 'card-aaaaaaaa',
      unitId: 'prop',
      concept: '命题',
      prompt: 'p',
      answer: 'a',
      source: 'paused',
      due: '2026-01-02',
      intervalDays: 1,
      lapses: 0,
      createdAt: '2026-01-01T00:00:00+08:00',
      retired: false,
    }],
  }
  fs.writeFileSync(subjectFile(root), JSON.stringify(cards, null, 2) + '\n')
  const read = store.readCards('logic')
  assert.equal(read.cards.cards[0].source, 'manual')
  assert.ok(read.warnings.length >= 1)
  const again = await curriculumTool({ store, action: 'validate', deep: true })
  assert.equal(again.data.errors.some(issue => issue.code === CODES.CORRUPT_JSON && /cards/.test(issue.message)), false)
})

test('show reports the offending file name (B8)', async t => {
  const root = freshRoot('migrate-show')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'))
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ ...index, schemaVersion: 3 }, null, 2) + '\n')

  const tools = createStudyTools(store)
  const show = tools.find(tool => tool.name === 'study_curriculum')
  await assert.rejects(show.execute({ action: 'show', subject: 'logic' }, {}), error => {
    assert.equal(error.code, CODES.SCHEMA_NEWER)
    assert.match(error.message, /index\.json/)
    return true
  })

  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ ...index, schemaVersion: 2 }, null, 2) + '\n')
  const ok = await show.execute({ action: 'show', subject: 'logic' }, {})
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(ok)))
  assert.ok(ok.text.includes('逻辑学'))
})

test('validate counts outdated schemas without throwing (B2)', async t => {
  const root = freshRoot('migrate-counts')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'))
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ ...index, schemaVersion: 3 }, null, 2) + '\n')

  const tools = createStudyTools(store)
  const validate = tools.find(tool => tool.name === 'study_curriculum')
  const result = await validate.execute({ action: 'validate' }, {})
  assert.equal(result.text.length > 0, true)
  assert.ok(result.data.counts.schemaOutdated >= 1)
  assert.equal(result.data.ok, true, 'a version it cannot read is counted, not an error')

  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ ...index, schemaVersion: 2 }, null, 2) + '\n')
  const clean = await validate.execute({ action: 'validate' }, {})
  assert.equal(clean.data.counts.schemaOutdated, 0)
})

test('trail renders root events (S18)', async t => {
  const root = freshRoot('migrate-trail')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await backup(store)
  writeSubjectJson(store, 'cards.json', v1Cards())
  MIGRATIONS.push(CARDS_ONE_STEP)
  t.after(() => {
    const index = MIGRATIONS.indexOf(CARDS_ONE_STEP)
    if (index >= 0) MIGRATIONS.splice(index, 1)
  })
  await ensureSchema(storeAt(root))

  const trail = await mapTool(store, { action: 'trail' })
  assert.match(trail.body, /（根）备份 → \d{8}-\d{6}/)
  assert.match(trail.body, /（根）迁移 → subjects\/logic\/cards\.json/)
  assert.match(trail.body, /个文件，[\d.]+ [KMG]?i?B?/)
  assert.equal(trail.body.includes('null'), false)

  // A plain session has no root prefix.
  const plainRoot = freshRoot('migrate-trail-plain')
  t.after(() => cleanup(plainRoot))
  const plain = storeAt(plainRoot)
  await scaffoldSubject(plain)
  await open(plain, { subject: 'logic', minutes: 20 })
  const plainTrail = await mapTool(plain, { action: 'trail' })
  assert.equal(plainTrail.body.includes('（根）'), false)
})

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  EVENTS,
  PAYLOADS,
  appendLine,
  makeEntry,
  normalizePayload,
  readLines,
} from '../lib/journal.js'
import { CODES } from '../lib/schema.js'
import { mapTool } from '../lib/map.js'
import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'

test('the ledger knows two more events than v0.6.1', () => {
  assert.equal(EVENTS.length, 17)
  assert.equal(EVENTS.at(-2), '备份')
  assert.equal(EVENTS.at(-1), '迁移')
  assert.deepEqual(PAYLOADS['备份'], ['path', 'fileCount', 'bytes', 'kept', 'dropped'])
  assert.deepEqual(PAYLOADS['迁移'], ['file', 'from', 'to', 'backup'])
  assert.ok(PAYLOADS['讲'].includes('cardsCreated'))
  assert.ok(PAYLOADS['便签'].includes('cardsCreated'))
  assert.ok(PAYLOADS['便签'].includes('skippedCards'))
})

test('a root event keeps subject null and only its whitelisted payload', async t => {
  const root = freshRoot('journal-events-root')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  appendLine(root, makeEntry({
    subject: null,
    event: '备份',
    payload: { path: 'backups/20261205-031207', fileCount: 128, bytes: 4404019, kept: 1, dropped: 0, extra: 'x' },
  }).entry)
  appendLine(root, makeEntry({
    subject: null,
    event: '迁移',
    payload: { file: 'subjects/logic/cards.json', from: 1, to: 2, backup: 'backups/20261205-031208' },
  }).entry)

  const { entries } = readLines(root, 10)
  const backup = entries.find(entry => entry.event === '备份')
  const migrate = entries.find(entry => entry.event === '迁移')
  assert.equal(backup.subject, null)
  assert.deepEqual(Object.keys(backup.payload).sort(), ['bytes', 'dropped', 'fileCount', 'kept', 'path'])
  assert.equal(migrate.subject, null)
  assert.deepEqual(Object.keys(migrate.payload).sort(), ['backup', 'file', 'from', 'to'])

  const trail = await mapTool(store, { action: 'trail' })
  assert.match(trail.body, /（根）备份 → 20261205-031207（128 个文件，4\.2 MiB）/)
  assert.match(trail.body, /（根）迁移 → subjects\/logic\/cards\.json/)
  assert.doesNotMatch(trail.body, /\bnull\b/)
})

test('a subject trail keeps the old shape without the root prefix', async t => {
  const root = freshRoot('journal-events-subject')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  appendLine(root, makeEntry({
    subject: 'logic',
    event: '备份',
    payload: { path: 'backups/20261205-031209', fileCount: 2, bytes: 2048, kept: 1, dropped: 0 },
  }).entry)

  const trail = await mapTool(store, { action: 'trail', subject: 'logic' })
  assert.match(trail.body, /备份 → 20261205-031209/)
  assert.doesNotMatch(trail.body, /（根）/)
})

test('导出 is still not an event', () => {
  assert.throws(
    () => makeEntry({ subject: null, event: '导出' }),
    error => error.code === CODES.SECTION_UNKNOWN,
  )
})

test('unknown payload keys are dropped, not stored', () => {
  const { payload, warnings } = normalizePayload('备份', { path: 'p', surprising: 1 })
  assert.deepEqual(payload, { path: 'p' })
  assert.equal(warnings.length, 1)
})

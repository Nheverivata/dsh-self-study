/**
 * `study_curriculum {action:'validate', deep:true}` (ARCH §15.2, SPEC A48).
 *
 * The shallow pass is what v0.6.1 promised: it never throws on a version it
 * cannot read and never writes. `deep` adds the cross-file findings and the
 * "counts that need a whole-root view" — still read-only, still no code 19/25.
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'
import { curriculumTool } from '../lib/curriculum.js'
import { readLines } from '../lib/journal.js'
import { CODES, SCHEMA_VERSION } from '../lib/schema.js'

/**
 * @param {string} root
 * @returns {Record<string, string>} relpath → `size:sha256`, sorted by caller
 */
function fingerprint(root) {
  const out = {}
  /** @type {string[]} */
  const stack = ['']
  while (stack.length > 0) {
    const rel = stack.pop()
    const dir = path.join(root, ...rel.split('/').filter(Boolean))
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = rel ? `${rel}/${entry.name}` : entry.name
      const abs = path.join(root, ...child.split('/'))
      if (entry.isDirectory()) {
        stack.push(child)
      } else if (entry.isFile()) {
        if (entry.name === '.lock') continue
        const bytes = fs.readFileSync(abs)
        out[child] = `${bytes.length}:${crypto.createHash('sha256').update(bytes).digest('hex')}`
      }
    }
  }
  return out
}

/**
 * @param {object} store
 * @param {object} [extra]
 * @returns {Promise<object>}
 */
async function validate(store, extra = {}) {
  return curriculumTool({ store, action: 'validate', ...extra })
}

/**
 * @param {object[]} errors
 * @param {string} code
 * @returns {object[]}
 */
function byCode(errors, code) {
  return errors.filter(issue => issue.code === code)
}

test('deep reports missing and unregistered subjects', async t => {
  const root = freshRoot('deep-subjects')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await scaffoldSubject(store, { subject: 'math', title: '数学' })

  fs.rmSync(path.join(root, 'subjects', 'math'), { recursive: true, force: true })
  fs.mkdirSync(path.join(root, 'subjects', 'ghost'), { recursive: true })

  const deep = (await validate(store, { deep: true })).data
  assert.equal(deep.deep, true)
  const missing = byCode(deep.errors, CODES.SUBJECT_NOT_FOUND).filter(issue => issue.data?.kind === 'missing')
  const unregistered = byCode(deep.errors, CODES.SUBJECT_NOT_FOUND).filter(issue => issue.data?.kind === 'unregistered')
  assert.equal(missing.length, 1)
  assert.equal(missing[0].data.id, 'math')
  assert.equal(unregistered.length, 1)
  assert.equal(unregistered[0].data.id, 'ghost')
  assert.equal(deep.counts.missingSubjects, 1)
  assert.equal(deep.counts.unregisteredSubjects, 1)

  const shallow = (await validate(store)).data
  assert.equal('deep' in shallow, false)
  assert.equal('journalBadLines' in shallow.counts, false)
  assert.equal(shallow.counts.schemaOutdated, 0)
  assert.ok(byCode(shallow.errors, CODES.SUBJECT_NOT_FOUND).length >= 2)
})

test('deep counts journal bad lines without rewriting', async t => {
  const root = freshRoot('deep-journal')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const ledger = path.join(root, 'journal.jsonl')
  fs.appendFileSync(ledger, '{{{\n{{{\n')
  const before = fs.readFileSync(ledger)
  const totalBefore = (await validate(store)).data.counts.journalLines

  const deep = (await validate(store, { deep: true })).data
  assert.equal(deep.counts.journalBadLines, 2)
  assert.equal(deep.counts.journalLines, totalBefore)
  assert.equal(deep.ok, true, 'bad lines are counted, never fatal')
  assert.equal(byCode(deep.errors, CODES.CORRUPT_JSON).length, 0)
  assert.deepEqual(fs.readFileSync(ledger), before, 'the ledger bytes are untouched')
})

test('deep is read-only', async t => {
  const root = freshRoot('deep-readonly')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const before = fingerprint(root)

  const result = await validate(store, { deep: true })
  assert.equal(result.data.ok, true)
  assert.deepEqual(fingerprint(root), before, 'no byte changed anywhere')
  assert.equal(fs.existsSync(path.join(root, '.lock')), false)
  assert.equal(fs.existsSync(path.join(root, 'backups')), false)
  assert.equal(fs.existsSync(path.join(root, 'report.html')), false)
  const ledger = fs.readFileSync(path.join(root, 'journal.jsonl'), 'utf8')
  assert.equal(ledger.includes('"event":"备份"'), false)
  assert.equal(ledger.includes('"event":"迁移"'), false)
  // The counts come from raw version numbers, not from the strict readers.
  assert.equal(result.data.counts.schemaOutdated, 0)
})

test('deep finds orphan and duplicate card ids', async t => {
  const root = freshRoot('deep-cards')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  const card = (id, unitId) => ({
    id,
    unitId,
    concept: null,
    prompt: '用自己的话说说：命题',
    answer: '',
    source: 'manual',
    due: '2026-12-05',
    intervalDays: 1,
    lapses: 0,
    createdAt: '2026-12-05T00:00:00+08:00',
    lastReviewedAt: null,
    lastResult: null,
    skippedOn: null,
    retired: false,
  })
  fs.writeFileSync(
    path.join(root, 'subjects', 'logic', 'cards.json'),
    JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      rev: 0,
      updatedAt: '2026-12-05T00:00:00+08:00',
      cards: [card('card-aaaaaaaa', 'u9'), card('card-bbbbbbbb', 'prop'), card('card-bbbbbbbb', 'prop')],
    }, null, 2) + '\n',
  )

  const deep = (await validate(store, { deep: true })).data
  const orphan = byCode(deep.errors, CODES.UNIT_NOT_FOUND)
  assert.equal(orphan.length, 1)
  assert.deepEqual(orphan[0].data, { id: 'logic', card: 'card-aaaaaaaa', unitId: 'u9' })
  const duplicated = byCode(deep.errors, CODES.CORRUPT_JSON).filter(issue => issue.data?.cardIds)
  assert.equal(duplicated.length, 1)
  assert.deepEqual(duplicated[0].data.cardIds, ['card-bbbbbbbb', 'card-bbbbbbbb'])
  assert.equal(deep.counts.orphanCards, 1)
  assert.equal(deep.counts.duplicateCardIds, 1)

  // `concept:null` is legal for stage-5 cards and never an error.
  assert.equal(byCode(deep.errors, CODES.CORRUPT_JSON).length, 1, 'only the duplicate id is corrupt')
})

test('deep explains a version gap as a warning, never an error', async t => {
  const root = freshRoot('deep-gap')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  const dir = path.join(root, 'subjects', 'logic', 'explain', 'prop')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'v3.md'), '# 第三版')

  const before = fingerprint(root)
  const result = await validate(store, { deep: true })
  assert.equal(result.data.ok, true)
  assert.ok(result.warnings.some(line => /讲解版本缺了/.test(line)), `warnings: ${result.warnings.join(' | ')}`)
  assert.deepEqual(fingerprint(root), before)
})

test('deep must be a boolean', async t => {
  const root = freshRoot('deep-type')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const before = fingerprint(root)

  await assert.rejects(validate(store, { deep: 'yes' }), error => error.code === CODES.INPUT_INVALID)
  await assert.rejects(validate(store, { deep: 1 }), error => error.code === CODES.INPUT_INVALID)
  assert.deepEqual(fingerprint(root), before)
  const ledger = fs.readFileSync(path.join(root, 'journal.jsonl'), 'utf8')
  assert.equal(ledger.includes('"event":"备份"'), false)
  assert.equal(readLines(root).entries.filter(entry => entry.event === '迁移').length, 0)
})

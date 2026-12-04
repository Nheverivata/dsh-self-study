import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { LANGUAGES, format, hasKey, localeKeys, t } from '../lib/i18n.js'

const LIB = path.join(import.meta.dirname, '..', 'lib')

/** Every new key stage 5 added, in both languages. */
const NEW_KEYS = [
  'map.backup.done', 'map.backup.done.dropped', 'map.backup.dropped_failed',
  'map.backup.journal_failed', 'map.backup.failed', 'map.backup.failed.hint',
  'map.backup.no_root', 'map.backup.no_root.hint', 'map.backup.unknown_code',
  'map.event.backup', 'map.event.backup.counts', 'map.event.migrate', 'map.event.root',
  'map.report.title', 'map.report.stance', 'map.report.overview', 'map.report.overview_line',
  'map.report.units', 'map.report.note', 'map.report.note_counts', 'map.report.explain',
  'map.report.explain_counts', 'map.report.materials', 'map.report.material_line',
  'map.report.trail', 'map.report.trail_line', 'map.report.empty', 'map.report.footer',
  'map.report.privacy', 'map.report.private',
  'map.report.event.session_opened', 'map.report.event.quote_noted', 'map.report.event.explained',
  'map.report.event.chatted', 'map.report.event.quiz', 'map.report.event.graded',
  'map.report.event.checkup', 'map.report.event.reviewed', 'map.report.event.submitted',
  'map.report.event.skipped', 'map.report.event.note', 'map.report.event.material',
  'map.report.event.promoted', 'map.report.event.archived', 'map.report.event.closed',
  'map.report.event.backup', 'map.report.event.migrated', 'map.report.cleanup_failed',
  'map.backup.count_failed',
  'map.report.time.half', 'map.report.time.hours', 'map.report.done', 'map.report.done.time',
  'map.report.overwrote', 'map.report.done.private', 'map.report.no_subject',
  'map.report.no_subject.hint', 'map.report.conflict.msg', 'map.report.conflict.hint',
  'map.report.include_time', 'map.report.include_time.hint',
  'map.report.write_failed', 'map.report.write_failed.hint', 'map.report.unknown_code',
  'cards.cap.hint', 'cards.prompt.points', 'cards.prompt.unclear',
  'cards.index.out_of_range', 'cards.index.duplicate', 'cards.index.not_integer',
  'cards.index.none', 'cards.write.failed', 'cards.note_points.dropped',
  'status.reviews.sources', 'status.reviews.sources.part', 'status.reviews.sources.join',
  'status.reviews.source.quiz', 'status.reviews.source.explain', 'status.reviews.source.unclear',
  'status.reviews.source.points', 'status.reviews.source.checkup', 'status.reviews.source.manual',
  'session.card_from_points.type', 'session.card_from_points.type.hint',
  'session.card_from_points.too_many', 'session.card_from_points.too_many.hint',
  'curriculum.validate.deep.type', 'curriculum.validate.deep.type.hint',
  'curriculum.validate.deep_counts', 'curriculum.validate.index_broken',
  'curriculum.validate.file_broken', 'curriculum.validate.file_missing',
  'curriculum.validate.subject_missing', 'curriculum.validate.duplicate_card_ids',
  'curriculum.validate.explain_gap',
  'schema.migrate.not_object', 'schema.migrate.not_object.hint', 'schema.migrate.unknown',
  'schema.migrate.unknown.hint', 'schema.migrate.step', 'schema.migrate.step.hint',
  'schema.migrate.newer', 'schema.migrate.newer.hint', 'schema.migrate.failed.hint',
  'schema.card.source_unknown', 'schema.expect.text_or_null', 'schema.list.dropped',
  'param.curriculum.deep', 'param.session.cardFromPoints', 'param.map.share',
  'param.map.includeTime',
]

test('every stage 5 key exists in both languages', () => {
  const missing = []
  for (const language of LANGUAGES) {
    for (const key of NEW_KEYS) {
      if (!hasKey(key, language)) missing.push(`${language}:${key}`)
    }
  }
  assert.deepEqual(missing, [])
})

test('every literal t() key in lib/ exists in both languages', () => {
  const missing = new Set()
  // client.js ships its own tiny string tables (keys like 'empty', 'title')
  // instead of the server catalogs, so its t() keys are a different space.
  const files = fs.readdirSync(LIB).filter(name => name.endsWith('.js') && name !== 'client.js')
  for (const name of files) {
    const text = fs.readFileSync(path.join(LIB, name), 'utf8')
    for (const match of text.matchAll(/\bt\((?:Or\()?'([a-z0-9_.]+)'/g)) {
      for (const language of LANGUAGES) {
        if (!hasKey(match[1], language)) missing.add(`${match[1]} (${name}, ${language})`)
      }
    }
  }
  assert.deepEqual([...missing].sort(), [])
})

test('zh and en carry the same key set', () => {
  const zh = localeKeys('zh')
  const en = localeKeys('en')
  assert.deepEqual(zh.filter(key => !en.includes(key)), [])
  assert.deepEqual(en.filter(key => !zh.includes(key)), [])
})

test('english renderings never fall back to Chinese', () => {
  const leftovers = localeKeys('en').filter(key => /[\u4e00-\u9fff]/.test(t(key, {}, 'en')))
  assert.deepEqual(leftovers, [])
})

test('renderings leave no placeholder behind', () => {
  assert.equal(t('status.reviews.sources', { count: 3, parts: '错题 1、讲解 2' }), '这一批 3 张：错题 1、讲解 2。')
  assert.equal(format('大约 {hours} 小时', { hours: 1.5 }), '大约 1.5 小时')
  assert.doesNotMatch(t('cards.index.out_of_range', { i: 2, n: 9, max: 4 }), /\{[a-z]+\}/)
  assert.doesNotMatch(t('map.report.done', { size: '1.2 KiB' }), /\{[a-z]+\}/)
})

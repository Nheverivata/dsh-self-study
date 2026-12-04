/**
 * Schema migrations (ARCH §15.3).
 *
 * The registry is deliberately empty in stage 5: every data set in the wild is
 * already v2, so what ships is the *mechanism* — the launcher that reads the
 * version without validating it, backs the root up, and then steps a document
 * forward one version at a time. `test/migration.test.js` proves the mechanism
 * by injecting fake `1→2` and `2→3` steps into `MIGRATIONS`.
 *
 * Three rules shape every function here:
 * - the raw probe never goes through `checkVersion` (that would turn "newer
 *   than me" into "I do not understand this") and never through `detectLegacy`
 *   (that would turn a v1 root into `LEGACY_DATA` before the newer-version case
 *   can be reported);
 * - a newer file means *nothing at all* is written, not even the backup;
 * - a lower file is backed up first, then migrated under the root lock with a
 *   re-read, so a value read outside the lock can never be written back.
 * @module dsh-self-study/migrations
 */

import fs from 'node:fs'
import path from 'node:path'

import {
  CODES,
  SCHEMA_VERSION,
  fail,
  nowIso,
  validateCards,
  validateIndex,
  validateMaterials,
  validateResume,
  validateSubject,
  validateUnits,
} from './schema.js'
import { FILES, ROOT_FILES, indexFile, listSubjectIds, subjectDir } from './paths.js'
import { readJson } from './atomic.js'
import { appendLine, makeEntry } from './journal.js'
import { normalizeSettings } from './settings.js'
import { backup } from './backup.js'
import { t } from './i18n.js'

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * @typedef {{file: string, from: number, to: number,
 *            migrate: (raw: object, ctx: {root: string|null, file: string}) => object}} Migration
 */

/**
 * Empty on purpose (§15.3.1). Tests push fake steps into this array, run, and
 * pop them again; `planFor` always reads the live array.
 * @type {Migration[]}
 */
export const MIGRATIONS = []

/**
 * The version each file must end up at. `settings.json` has its own v1 line.
 * @type {Readonly<Record<string, number>>}
 */
export const TARGETS = Object.freeze({
  'index.json': 2,
  'subject.json': 2,
  'units.json': 2,
  'cards.json': 2,
  'resume.json': 2,
  'materials.json': 2,
  'knowledge.json': 2,
  'settings.json': 1,
})

/** The five per-subject files that are migrated; `knowledge.json` is a cache. */
const SUBJECT_FILES = [FILES.subject, FILES.units, FILES.resume, FILES.cards, FILES.materials]

/**
 * The chain for one file, or `null` when a step is missing.
 * @param {string} file
 * @param {number} from
 * @returns {Migration[]|null} `[]` when the file is already current
 */
export function planFor(file, from) {
  const target = TARGETS[file]
  if (!Number.isInteger(target) || !Number.isInteger(from) || from < 0) return null
  if (from === target) return []
  if (from > target) return null
  /** @type {Migration[]} */
  const plan = []
  let cursor = from
  while (cursor < target) {
    const step = MIGRATIONS.find(item => item && item.file === file && item.from === cursor)
    // One step moves exactly one version: a jumping step would leave a gap no
    // other step can fill, and guessing the middle is how data gets mangled.
    if (!step || !Number.isInteger(step.to) || step.to !== cursor + 1) return null
    plan.push(step)
    cursor = step.to
  }
  return plan
}

/**
 * Run one file's plan in memory. Never touches disk.
 * @param {string} file
 * @param {object} raw
 * @param {{root?: string|null}} [ctx]
 * @returns {{doc: object, applied: {from: number, to: number}[], warnings: string[]}}
 */
export function migrateDocument(file, raw, ctx = {}) {
  if (!isPlainObject(raw)) {
    fail(
      CODES.CORRUPT_JSON,
      t('schema.migrate.not_object', { file }),
      t('schema.migrate.not_object.hint'),
    )
  }
  const from = raw.schemaVersion
  if (!Number.isInteger(from)) {
    fail(
      CODES.CORRUPT_JSON,
      t('schema.version.missing', { label: file }),
      t('schema.version.missing.hint'),
    )
  }
  const plan = planFor(file, from)
  if (plan === null) {
    fail(
      CODES.SCHEMA_VERSION,
      t('schema.migrate.unknown', { file, from, supported: TARGETS[file] ?? SCHEMA_VERSION }),
      t('schema.migrate.unknown.hint'),
    )
  }
  let doc = raw
  /** @type {{from: number, to: number}[]} */
  const applied = []
  for (const step of plan) {
    const next = step.migrate(doc, { root: ctx.root ?? null, file })
    if (!isPlainObject(next)) {
      fail(
        CODES.CORRUPT_JSON,
        t('schema.migrate.step', { file, from: step.from, to: step.to }),
        t('schema.migrate.step.hint'),
      )
    }
    if (next.schemaVersion !== step.to) {
      fail(
        CODES.CORRUPT_JSON,
        t('schema.migrate.step', { file, from: step.from, to: step.to }),
        t('schema.migrate.step.hint'),
      )
    }
    doc = next
    applied.push({ from: step.from, to: step.to })
  }
  return { doc, applied, warnings: [] }
}

/**
 * Migrate a root up to the current schema. Idempotent per process.
 * @param {import('./store.js').Store} store
 * @returns {Promise<{migrated: {file: string, from: number, to: number}[], backup: string|null}>}
 */
export async function ensureSchema(store) {
  /** @type {{migrated: {file: string, from: number, to: number}[], backup: string|null}} */
  const result = { migrated: [], backup: null }
  if (store.schemaChecked) return result

  const root = store.root
  // No index = an empty root: there is no version to read and nothing to do.
  if (!fs.existsSync(indexFile(root))) {
    store.schemaChecked = true
    return result
  }

  // 1. Raw probe: read `schemaVersion` and nothing else. Nothing is decided
  // here — a v1 root has files without a version, and those must surface as
  // LEGACY_DATA (step 2), not as a corrupt file (step 3).
  const files = scanFiles(root)
  /** @type {{file: string, abs: string, name: string}[]} */
  const invalid = []
  /** @type {{file: string, abs: string, name: string, from: number}[]} */
  const pending = []
  let tooNew = null
  for (const item of files) {
    const raw = readJson(item.abs, item.file)
    if (!isPlainObject(raw) || !Number.isInteger(raw.schemaVersion)) {
      invalid.push({ file: item.file, abs: item.abs, name: item.name })
      continue
    }
    const found = raw.schemaVersion
    const supported = TARGETS[item.name] ?? SCHEMA_VERSION
    if (found > supported) {
      if (tooNew === null) tooNew = { file: item.file, found, supported }
    } else if (found < supported) {
      pending.push({ file: item.file, abs: item.abs, name: item.name, from: found })
    }
  }

  // 2. Recognise a v1 root. Only the old single-file curriculum counts (§15.1.10).
  store.checkLegacy()

  // 3a. A file without a usable version, now that v1 roots have been ruled out.
  if (invalid.length > 0) {
    fail(
      CODES.CORRUPT_JSON,
      t('schema.version.missing', { label: invalid[0].file }),
      t('schema.version.missing.hint'),
    )
  }

  // 3b. Two directions. A newer file wins over any pending migration: the whole
  // root is left untouched, backup included, so an older plugin cannot quietly
  // step a newer data set backward.
  if (tooNew !== null) {
    fail(
      CODES.SCHEMA_NEWER,
      t('schema.migrate.newer', tooNew),
      t('schema.migrate.newer.hint'),
      { file: tooNew.file, found: tooNew.found, supported: tooNew.supported },
    )
  }
  if (pending.length === 0) {
    store.schemaChecked = true
    return result
  }

  // Back up before the first write. `backup()` takes its own root lock, so this
  // call finishes before the migration lock is taken: never nest `withLock`.
  const snapshot = await backup(store)
  result.backup = snapshot.data.path

  try {
    await store.withLock(async () => {
      for (const item of pending) {
        // Re-read under the lock: a value read outside it is already stale.
        const raw = readJson(item.abs, item.file)
        const from = isPlainObject(raw) ? raw.schemaVersion : undefined
        const plan = planFor(item.name, from)
        if (plan === null) {
          fail(
            CODES.SCHEMA_VERSION,
            t('schema.migrate.unknown', {
              file: item.file,
              from: String(from),
              supported: TARGETS[item.name] ?? SCHEMA_VERSION,
            }),
            t('schema.migrate.unknown.hint'),
          )
        }
        if (plan.length === 0) continue
        const migrated = migrateDocument(item.name, raw, { root })
        const checked = validateDocument(item.name, migrated.doc)
        const bumped = bumpRevision(item.name, checked, raw)
        store.writeJson(item.abs, bumped, item.file)
        result.migrated.push({ file: item.file, from, to: TARGETS[item.name] })
        // One ledger line per file, sharing the batch's backup. A ledger that
        // cannot be written never un-writes a migration that already validated.
        try {
          appendLine(root, makeEntry({
            subject: null,
            event: '迁移',
            payload: {
              file: item.file,
              from,
              to: TARGETS[item.name],
              backup: result.backup,
            },
          }).entry)
        } catch {
          // The migration itself already succeeded; losing the note is acceptable.
        }
      }
    }, { skipLegacyCheck: true })
  } catch (error) {
    if (error && typeof error === 'object') {
      const data = isPlainObject(error.data) ? { ...error.data } : {}
      error.data = { ...data, migrated: result.migrated, backup: result.backup }
      // The actionable next step after a half-finished migration is always the
      // same: the backup taken a moment ago still holds the old version.
      if (result.backup !== null) error.hint = t('schema.migrate.failed.hint', { backup: result.backup })
    }
    throw error
  }

  store.schemaChecked = true
  return result
}

/**
 * Every file that carries a version, in a stable order: index first, settings
 * second (when it exists), then each subject's five files.
 * @param {string} root
 * @returns {{file: string, abs: string, name: string}[]}
 */
function scanFiles(root) {
  const files = [{ file: 'index.json', abs: indexFile(root), name: 'index.json' }]
  const settings = path.join(root, ROOT_FILES.settings)
  if (fs.existsSync(settings)) files.push({ file: 'settings.json', abs: settings, name: 'settings.json' })
  for (const id of listSubjectIds(root)) {
    for (const name of SUBJECT_FILES) {
      const abs = path.join(subjectDir(root, id), name)
      if (fs.existsSync(abs)) files.push({ file: `subjects/${id}/${name}`, abs, name })
    }
  }
  return files
}

/**
 * Run the current validator for a migrated document. A migration that produces
 * something the readers would reject is a bug in the migration, not in the data.
 * @param {string} file
 * @param {object} doc
 * @returns {object} the normalised document to write
 */
function validateDocument(file, doc) {
  const name = path.basename(file)
  if (name === FILES.subject) return validateSubject(doc).subject
  if (name === FILES.units) return validateUnits(doc).units
  if (name === FILES.resume) return validateResume(doc).resume
  if (name === FILES.cards) return validateCards(doc).cards
  if (name === FILES.materials) return validateMaterials(doc).materials
  if (file === 'index.json') return validateIndex(doc).index
  if (file === 'settings.json') return normalizeSettings(doc)
  return doc
}

/**
 * The writer owns `rev` and `updatedAt` (§5.1): every migrated file moves one
 * revision forward so a stale reader notices it changed.
 * @param {string} file
 * @param {object} doc
 * @param {object} raw
 * @returns {object}
 */
function bumpRevision(file, doc, raw) {
  const previous = isPlainObject(raw) && Number.isInteger(raw.rev) ? raw.rev : 0
  if (file === 'settings.json') {
    const bumped = normalizeSettings({ ...doc, rev: previous + 1 })
    return bumped
  }
  return { ...doc, rev: previous + 1, updatedAt: nowIso() }
}

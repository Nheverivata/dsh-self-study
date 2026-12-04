/**
 * The data layer. One root, one lock, one write path.
 *
 * Reads are snapshots: they never take the lock and never repair anything.
 * Writes go through {@link Store#withLock}, which serializes in-process callers
 * and takes the root lock across processes, then cleans stale temp files once
 * per process, then lets the caller write. Every read and write first checks
 * that the directory is not a v1 install: this plugin refuses old data instead
 * of migrating it, because a migration that guesses would destroy the only copy.
 * @module dsh-self-study/store
 */

import fs from 'node:fs'
import path from 'node:path'

import {
  CODES,
  FORBIDDEN_FIELDS,
  SESSION_MINUTES,
  StudyError,
  assertNoForbiddenFields,
  emptyCards,
  emptyResume,
  emptyUnits,
  fail,
  nowIso,
  validateCards,
  validateIndex,
  validateKnowledge,
  validateMaterials,
  validateResume,
  validateSubject,
  validateUnits,
} from './schema.js'
import { isLanguage, t } from './i18n.js'
import { readSettings } from './settings.js'
import {
  FILES,
  ROOT_FILES,
  detectLegacy,
  fileFor,
  indexFile,
  journalPath,
  listSubjectIds as listDirs,
  looksLikeV1,
  resolveRoot,
  subjectDir,
  subjectsDir,
  tmpDir,
  initDirs,
} from './paths.js'
import {
  cleanupStaleTmp,
  exists,
  readJson,
  toJson,
  writeAtomic,
} from './atomic.js'
import { appendLine, ensureLedger, makeEntry, readLines } from './journal.js'
import {
  DEFAULT_LOCK_STALE_MS,
  DEFAULT_LOCK_TIMEOUT_MS,
  createLockGate,
  debugLog,
  withRootLock,
} from './lock.js'

export { detectLegacy }

/**
 * Write-order dependency: which unit ids must come before this one.
 * @param {object} unit
 * @returns {string[]}
 */
export function dependencyIds(unit) {
  return Array.isArray(unit?.dependsOn) ? unit.dependsOn.filter(dep => typeof dep === 'string') : []
}

/**
 * Topological read order, stable against file order. Units caught in a cycle
 * are reported instead of being silently ordered arbitrarily.
 * @param {object[]} units
 * @returns {{order: string[], cyclic: string[]}}
 */
export function sortUnits(units) {
  const list = Array.isArray(units) ? units : []
  const indexOf = new Map()
  const byId = new Map()
  list.forEach((unit, position) => {
    byId.set(unit.id, unit)
    indexOf.set(unit.id, position)
  })
  const emitted = new Set()
  const order = []

  for (;;) {
    let pick = null
    for (const unit of list) {
      if (emitted.has(unit.id)) continue
      const deps = dependencyIds(unit).filter(dep => byId.has(dep) && dep !== unit.id)
      if (deps.every(dep => emitted.has(dep))) {
        pick = unit
        break
      }
    }
    if (!pick) break
    emitted.add(pick.id)
    order.push(pick.id)
  }

  const cyclic = list.filter(unit => !emitted.has(unit.id)).map(unit => unit.id)
  return { order, cyclic }
}

/**
 * Find one concrete cycle, so the refusal can name it instead of saying
 * "there is a cycle somewhere".
 * @param {object[]} units
 * @returns {string[]} e.g. `['a', 'b', 'a']`
 */
export function findCycle(units) {
  const byId = new Map((units ?? []).map(unit => [unit.id, unit]))
  const state = new Map()
  const stack = []

  const visit = (id) => {
    const unit = byId.get(id)
    if (!unit) return null
    state.set(id, 'visiting')
    stack.push(id)
    for (const dep of dependencyIds(unit)) {
      if (dep === id) return [...stack.slice(stack.indexOf(id)), id]
      if (!byId.has(dep)) continue
      if (state.get(dep) === 'visiting') return [...stack.slice(stack.indexOf(dep)), dep]
      if (state.get(dep) !== 'done') {
        const found = visit(dep)
        if (found) return found
      }
    }
    stack.pop()
    state.set(id, 'done')
    return null
  }

  for (const unit of units ?? []) {
    if (state.get(unit.id) === 'done') continue
    const found = visit(unit.id)
    if (found) return found
  }
  return []
}

/**
 * Layer-3 dependency check. Missing, foreign, cross-subject, or self links are
 * refused before anything is written.
 * @param {object[]} units
 * @param {string} [subjectId]
 */
export function assertDependencies(units, subjectId = '') {
  const ids = new Set((units ?? []).map(unit => unit.id))
  for (const unit of units ?? []) {
    for (const dep of dependencyIds(unit)) {
      if (dep === unit.id) {
        fail(
          CODES.DEP_CYCLE,
          t('store.dep.self', { unit: unit.id }),
          t('store.dep.self.hint'),
          { cycle: [unit.id, unit.id] },
        )
      }
      if (!ids.has(dep)) {
        fail(
          CODES.DEP_MISSING,
          t('store.dep.missing', { unit: unit.id, missing: dep }),
          t('store.dep.missing.hint'),
          { unit: unit.id, missing: dep },
        )
      }
    }
  }
  const { cyclic } = sortUnits(units ?? [])
  if (cyclic.length > 0) {
    const cycle = findCycle(units ?? [])
    fail(
      CODES.DEP_CYCLE,
      t('store.dep.cycle', { cycle: cycle.length > 0 ? cycle.join(' → ') : cyclic.join(', ') }),
      t('store.dep.cycle.hint'),
      { cycle: cycle.length > 0 ? cycle : cyclic },
    )
  }
}

/**
 * @param {object[]} units
 * @returns {Map<string, {state: 'ready'|'blocked'|'done', blockedBy: string[]}>}
 */
export function unitReadiness(units) {
  const out = new Map()
  for (const unit of units ?? []) {
    if (unit.status === 'done') {
      out.set(unit.id, { state: 'done', blockedBy: [] })
      continue
    }
    const blockedBy = dependencyIds(unit).filter((dep) => {
      const found = (units ?? []).find(candidate => candidate.id === dep)
      return !found || found.status !== 'done'
    })
    out.set(unit.id, { state: blockedBy.length === 0 ? 'ready' : 'blocked', blockedBy })
  }
  return out
}

/**
 * @param {object[]} units
 * @returns {object[]} units whose dependencies are all done and which are not done
 */
export function readyUnits(units) {
  const readiness = unitReadiness(units)
  return (units ?? []).filter(unit => readiness.get(unit.id)?.state === 'ready')
}

/**
 * The store. Constructing it must not touch the disk: `apply()` may run before
 * the learner has ever created a subject.
 */
export class Store {
  /**
   * @param {{root?: string, checkupAfterDays?: number, maxGraphNodes?: number, lockTimeoutMs?: number, lockStaleMs?: number}} [options]
   */
  constructor(options = {}) {
    this.root = resolveRoot(options)
    this.config = {
      checkupAfterDays: Number.isInteger(options.checkupAfterDays) ? options.checkupAfterDays : 7,
      maxGraphNodes: Number.isInteger(options.maxGraphNodes) ? options.maxGraphNodes : 80,
      lockTimeoutMs: Number.isFinite(options.lockTimeoutMs) ? options.lockTimeoutMs : DEFAULT_LOCK_TIMEOUT_MS,
      lockStaleMs: Number.isFinite(options.lockStaleMs) ? options.lockStaleMs : DEFAULT_LOCK_STALE_MS,
      // `config.language` is the fallback below `settings.json` (DESIGN §17.3).
      // An unusable value never reaches here: index.js warns and passes null.
      language: isLanguage(options.configLanguage) ? options.configLanguage : null,
    }
    this.gate = createLockGate()
    this.cleaned = false
    this.cleanupWarnings = []
    this.legacyChecked = false
    this.legacyReport = null
  }

  /** @returns {string} */
  get dataRoot() {
    return this.root
  }

  /**
   * Refuse to touch a v1 directory. Cached: the first read decides.
   */
  checkLegacy() {
    if (this.legacyChecked) {
      if (this.legacyReport) throw this.legacyError()
      return
    }
    this.legacyChecked = true
    // Only the old single-file curriculum blocks reads (ARCH §15.1.10). Other
    // v1 leftovers are reported by `detectLegacy` when the learner asks for it;
    // they must not stand between a v1 root and its own backup.
    if (!looksLikeV1(this.root)) return
    // `detectLegacy`'s marker list is informational; the per-subject
    // `curriculum.json` is the one marker this guard is built on, so a root
    // that has it is refused even when the report itself is sparse.
    const report = detectLegacy(this.root)
    this.legacyReport = report.detected ? report : { ...report, detected: true }
    throw this.legacyError()
  }

  /**
   * The same refusal every time: a v1 directory must stay untouched.
   * @returns {StudyError}
   */
  legacyError() {
    const report = this.legacyReport
    return new StudyError(
      CODES.LEGACY_DATA,
      t('store.legacy.message', { version: report?.version ?? t('store.legacy.version_unknown') }),
      {
        hint: t('store.legacy.hint', { archive: report?.suggestedArchive }),
        data: report,
      },
    )
  }

  /** @returns {boolean} */
  hasIndex() {
    return exists(indexFile(this.root))
  }

  /**
   * Re-read `settings.json`. Deliberately uncached: the language picker and
   * `study_status` both promise that a change is live on the next call.
   * @returns {{exists: boolean, language: string|null, rev: number, corrupt: boolean, warning?: string}}
   */
  readSettings() {
    return readSettings(this.root)
  }

  /** @returns {string[]} */
  subjectIds() {
    return listDirs(this.root)
  }

  /**
   * @param {string} id
   * @returns {boolean}
   */
  hasSubject(id) {
    return exists(path.join(subjectDir(this.root, id), FILES.subject))
  }

  /**
   * @param {string} id
   */
  requireSubject(id) {
    this.checkLegacy()
    if (!this.hasSubject(id)) {
      fail(
        CODES.SUBJECT_NOT_FOUND,
        t('store.subject.missing'),
        t('store.subject.missing.hint'),
      )
    }
  }

  /**
   * @param {{required?: boolean}} [options]
   * @returns {{index: object|null, warnings: string[]}}
   */
  readIndex(options = {}) {
    this.checkLegacy()
    const { required = false } = options
    const raw = readJson(indexFile(this.root), 'index.json')
    if (raw === undefined) {
      if (!required) return { index: null, warnings: [] }
      fail(
        CODES.SUBJECT_NOT_FOUND,
        t('store.index.missing'),
        t('store.index.missing.hint'),
      )
    }
    const { index, warnings } = validateIndex(raw)
    return { index, warnings }
  }

  /**
   * @param {string} id
   * @returns {{subject: object, warnings: string[]}}
   */
  readSubject(id) {
    this.requireSubject(id)
    const file = fileFor(this.root, id, FILES.subject)
    const raw = readJson(file, `subjects/${id}/${FILES.subject}`)
    if (raw === undefined) {
      fail(
        CODES.SUBJECT_NOT_FOUND,
        t('store.subject_file.missing', { file: FILES.subject }),
        t('store.subject_file.missing.hint'),
      )
    }
    return validateSubject(raw)
  }

  /**
   * @param {string} id
   * @returns {{units: object, warnings: string[]}}
   */
  readUnits(id) {
    this.requireSubject(id)
    const file = fileFor(this.root, id, FILES.units)
    const raw = readJson(file, `subjects/${id}/${FILES.units}`)
    if (raw === undefined) {
      return { units: emptyUnits(), warnings: [t('store.file.absent.units', { file: FILES.units })] }
    }
    return validateUnits(raw)
  }

  /**
   * @param {string} id
   * @returns {{resume: object, warnings: string[]}}
   */
  readResume(id) {
    this.requireSubject(id)
    const file = fileFor(this.root, id, FILES.resume)
    const raw = readJson(file, `subjects/${id}/${FILES.resume}`)
    if (raw === undefined) {
      return { resume: emptyResume(), warnings: [t('store.file.absent.resume', { file: FILES.resume })] }
    }
    return validateResume(raw)
  }

  /**
   * @param {string} id
   * @returns {{cards: object, warnings: string[]}}
   */
  readCards(id) {
    this.requireSubject(id)
    const file = fileFor(this.root, id, FILES.cards)
    const raw = readJson(file, `subjects/${id}/${FILES.cards}`)
    if (raw === undefined) {
      return { cards: emptyCards(), warnings: [t('store.file.absent.cards', { file: FILES.cards })] }
    }
    return validateCards(raw)
  }

  /**
   * The knowledge cache is derived: unreadable means "rebuild", never an error.
   * @param {string} id
   * @returns {object|null}
   */
  readKnowledge(id) {
    this.checkLegacy()
    const file = fileFor(this.root, id, FILES.knowledge)
    if (!exists(file)) return null
    try {
      const raw = readJson(file, `subjects/${id}/${FILES.knowledge}`)
      if (raw === undefined) return null
      return validateKnowledge(raw).knowledge
    } catch {
      return null
    }
  }

  /**
   * @param {number} [limit]
   * @returns {{entries: object[], warnings: string[], total: number}}
   */
  readJournal(limit) {
    this.checkLegacy()
    return readLines(this.root, limit)
  }

  /**
   * @param {object} entry
   * @returns {{warnings: string[]}}
   */
  appendJournal(entry) {
    const { entry: normalized, warnings } = makeEntry(entry)
    const result = appendLine(this.root, normalized)
    return { warnings: [...warnings, ...result.warnings] }
  }

  /**
   * @param {string} id
   * @param {string} relative
   * @param {string} content
   */
  writeTextFile(id, relative, content) {
    const file = fileFor(this.root, id, relative)
    try {
      writeAtomic(file, content)
    } catch (error) {
      throw writeFailure(relative, error)
    }
  }

  /**
   * @param {string} id
   * @param {string} relative
   * @returns {string|undefined}
   */
  readTextFile(id, relative) {
    const file = fileFor(this.root, id, relative)
    try {
      return fs.readFileSync(file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return undefined
      throw error
    }
  }

  /**
   * @param {string} id
   * @param {string} relative
   * @returns {string|null}
   */
  textFileMtime(id, relative) {
    try {
      // Nanoseconds, not milliseconds: two fast writes can land inside the
      // same millisecond (CI did), and the knowledge cache then looks fresh
      // when it is not.
      const stat = fs.statSync(fileFor(this.root, id, relative), { bigint: true })
      return stat.mtimeNs.toString()
    } catch {
      return null
    }
  }

  /**
   * @param {object} index
   * @param {{expectedRev?: number}} [options]
   */
  writeIndex(index, options = {}) {
    const value = { ...index, updatedAt: nowIso() }
    this.writeJson(indexFile(this.root), value, 'index.json', options)
  }

  /**
   * @param {string} id
   * @param {object} subject
   * @param {{expectedRev?: number}} [options]
   */
  writeSubject(id, subject, options = {}) {
    const value = { ...subject, updatedAt: nowIso() }
    this.writeJson(fileFor(this.root, id, FILES.subject), value, `subjects/${id}/${FILES.subject}`, options)
    return value
  }

  /**
   * @param {string} id
   * @param {object} unitsDoc
   * @param {{expectedRev?: number}} [options]
   */
  writeUnits(id, unitsDoc, options = {}) {
    const value = { ...unitsDoc, updatedAt: nowIso() }
    this.writeJson(fileFor(this.root, id, FILES.units), value, `subjects/${id}/${FILES.units}`, options)
    return value
  }

  /**
   * @param {string} id
   * @param {object} resume
   */
  writeResume(id, resume) {
    this.writeJson(fileFor(this.root, id, FILES.resume), resume, `subjects/${id}/${FILES.resume}`)
    return resume
  }

  /**
   * @param {string} id
   * @param {object} cardsDoc
   */
  writeCards(id, cardsDoc, options = {}) {
    const value = { ...cardsDoc, updatedAt: nowIso() }
    this.writeJson(fileFor(this.root, id, FILES.cards), value, `subjects/${id}/${FILES.cards}`, options)
    return value
  }

  /**
   * @param {string} id
   * @param {object} knowledge
   */
  writeKnowledge(id, knowledge) {
    this.writeJson(fileFor(this.root, id, FILES.knowledge), knowledge, `subjects/${id}/${FILES.knowledge}`)
  }

  /**
   * `materials.json` (ARCH §13.1). `null` means the file does not exist yet —
   * the caller migrates `subject.materials` and then writes it. A damaged file
   * raises `STUDY_E_CORRUPT_JSON` instead of looking empty.
   * @param {string} id
   * @returns {{materials: object, warnings: string[]}|null}
   */
  readMaterials(id) {
    this.requireSubject(id)
    const file = fileFor(this.root, id, FILES.materials)
    if (!exists(file)) return null
    const raw = readJson(file, `subjects/${id}/${FILES.materials}`)
    if (raw === undefined) return null
    return validateMaterials(raw)
  }

  /**
   * @param {string} id
   * @param {object} materialsFile
   * @returns {object}
   */
  writeMaterials(id, materialsFile) {
    this.writeJson(
      fileFor(this.root, id, FILES.materials),
      materialsFile,
      `subjects/${id}/${FILES.materials}`,
    )
    return materialsFile
  }

  /**
   * Compare-and-swap write: when `expectedRev` is given, the file on disk must
   * still carry that `rev`. A mismatch means another writer won the race after
   * we read, so this write is refused instead of silently clobbering theirs.
   * @param {string} file
   * @param {unknown} value
   * @param {string} label
   * @param {{expectedRev?: number}} [options]
   */
  writeJson(file, value, label, options = {}) {
    const { expectedRev } = options
    if (Number.isInteger(expectedRev)) {
      const current = this.readRev(file, label)
      if (current !== expectedRev) {
        fail(
          CODES.CONCURRENT_WRITE,
          t('store.write.stale', {
            label,
            disk: current === null ? t('store.write.stale.no_rev') : current,
            expected: expectedRev,
          }),
          t('store.write.stale.hint'),
        )
      }
    }
    try {
      assertNoForbiddenFields(value, label)
    } catch (error) {
      throw error
    }
    try {
      writeAtomic(file, toJson(value))
    } catch (error) {
      throw writeFailure(label, error)
    }
  }

  /**
   * @param {string} file
   * @param {string} label
   * @returns {number|null} the documented `rev`, or null when the file is absent
   */
  readRev(file, label) {
    const raw = readJson(file, label)
    if (raw === undefined) return null
    return Number.isInteger(raw.rev) ? raw.rev : 0
  }

  /**
   * Create the directory skeleton and the six scaffold files' directories.
   * @param {string} id
   */
  ensureDirectories(id) {
    return initDirs(this.root, id)
  }

  /**
   * @param {string} id
   */
  ensureJournal() {
    ensureLedger(this.root)
  }

  /**
   * Run a write transaction: in-process gate, then the root lock, then the
   * once-per-process stale-temp cleanup, then the v1 check, then the caller.
   *
   * Stage 5 (ARCH §15.1.10) adds three escape hatches so `backup()` can copy a
   * v1 root without touching it: `skipLegacyCheck`, `skipCleanupTmp`, and
   * `timeoutMs` (a long copy must not inherit the short write timeout).
   * @template T
   * @param {() => T|Promise<T>} fn
   * @param {{skipLegacyCheck?: boolean, skipCleanupTmp?: boolean, timeoutMs?: number}} [options]
   * @returns {Promise<T>}
   */
  async withLock(fn, options = {}) {
    const { skipLegacyCheck = false, skipCleanupTmp = false, timeoutMs } = options
    const lockOptions = Number.isFinite(timeoutMs)
      ? { ...this.config, lockTimeoutMs: timeoutMs }
      : this.config
    return this.gate.run(() => withRootLock(this.root, lockOptions, async () => {
      if (!skipCleanupTmp && !this.cleaned) {
        this.cleaned = true
        this.cleanupWarnings = cleanupStaleTmp(this.root)
        debugLog('store.cleaned', { warnings: this.cleanupWarnings.length })
      }
      if (!skipLegacyCheck) this.checkLegacy()
      return fn()
    }))
  }

  /**
   * Latest local timestamp.
   * @returns {string}
   */
  stamp() {
    return nowIso()
  }

  /**
   * The learner-facing paths, relative to the root, never absolute.
   * @param {string} id
   * @param {string} relative
   * @returns {string}
   */
  relPath(id, relative) {
    return `subjects/${id}/${relative}`
  }
}

/**
 * @param {string} label
 * @param {unknown} error
 * @returns {StudyError}
 */
function writeFailure(label, error) {
  const code = error && error.code ? String(error.code) : t('storage.error.unknown')
  const wrapped = new StudyError(
    CODES.CONCURRENT_WRITE,
    t('store.write.failed', { label, code }),
    { hint: t('store.write.failed.hint') },
  )
  wrapped.cause = error
  return wrapped
}

/**
 * @param {{root?: string}} [options]
 * @returns {Store}
 */
export function createStore(options = {}) {
  return new Store(options)
}

export { FILES, ROOT_FILES, journalPath, subjectDir, subjectsDir, tmpDir }
export const SESSION_BOUNDS = SESSION_MINUTES
export const FORBIDDEN = FORBIDDEN_FIELDS

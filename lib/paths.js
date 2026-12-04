/**
 * Every path this plugin touches is derived here, so one review of this file
 * says where data can land. Nothing outside `root` is ever read or written,
 * and every id passes {@link assertId} before it becomes a directory name.
 * @module dsh-self-study/paths
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { CODES, SCHEMA_VERSION, assertId, fail, today } from './schema.js'
import { t } from './i18n.js'

// The path guard lives in schema.js so that schema.js can validate persisted
// materials without importing this module; re-exported here as ARCHITECTURE
// §1.2 requires `paths.assertId`.
export { assertId }

/** The flat files of a subject directory (ARCHITECTURE §1.1). */
export const FILES = {
  index: 'index.json',
  subject: 'subject.json',
  units: 'units.json',
  resume: 'resume.json',
  cards: 'cards.json',
  materials: 'materials.json',
  note: 'note.md',
  knowledge: 'knowledge.json',
}

/** Files at the data root. */
export const ROOT_FILES = {
  journal: 'journal.jsonl',
  export: 'export.md',
  report: 'report.html',
  settings: 'settings.json',
  lock: '.lock',
  tmp: '.tmp',
  backups: 'backups',
}

/**
 * `DSH_STUDY_ROOT` wins over `config.root`, which wins over `~/.dsh/study`.
 * @param {{root?: string}} [config]
 * @returns {string} absolute data root
 */
export function resolveRoot(config = {}) {
  const fromEnv = typeof process.env.DSH_STUDY_ROOT === 'string' ? process.env.DSH_STUDY_ROOT.trim() : ''
  const fromConfig = typeof config === 'object' && config !== null && typeof config.root === 'string'
    ? config.root.trim()
    : ''
  const chosen = fromEnv || fromConfig || path.join(os.homedir(), '.dsh', 'study')
  return path.resolve(chosen)
}

/**
 * @param {string} root
 * @returns {string}
 */
export function rootDir(root) {
  return path.resolve(root)
}

/**
 * @param {string} root
 * @returns {string}
 */
export function subjectsDir(root) {
  return path.join(rootDir(root), 'subjects')
}

/**
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function subjectDir(root, id) {
  return path.join(subjectsDir(root), assertId(id, t('core.label.subject_id')))
}

/**
 * @param {string} root
 * @param {string} id
 * @returns {string} the existing subject directory
 */
export function requireSubjectDir(root, id) {
  const dir = subjectDir(root, id)
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    fail(
      CODES.SUBJECT_NOT_FOUND,
      t('paths.subject.missing'),
      t('paths.subject.missing.hint'),
    )
  }
  return dir
}

/**
 * @param {string} root
 * @returns {string}
 */
export function indexFile(root) {
  return path.join(rootDir(root), FILES.index)
}

/**
 * @param {string} root
 * @returns {string}
 */
export function journalPath(root) {
  return path.join(rootDir(root), ROOT_FILES.journal)
}

/**
 * @param {string} root
 * @returns {string}
 */
export function exportPath(root) {
  return path.join(rootDir(root), ROOT_FILES.export)
}

/**
 * @param {string} root
 * @returns {string}
 */
export function lockPath(root) {
  return path.join(rootDir(root), ROOT_FILES.lock)
}

/**
 * @param {string} root
 * @returns {string}
 */
export function tmpDir(root) {
  return path.join(rootDir(root), ROOT_FILES.tmp)
}

/**
 * Stage 5 (ARCH §15.1.2): snapshots live under `<root>/backups/<stamp>/`.
 * @param {string} root
 * @returns {string}
 */
export function backupsDir(root) {
  return path.join(rootDir(root), ROOT_FILES.backups)
}

/**
 * Stage 5 (ARCH §15.6.2): the one shareable file, always at the root.
 * @param {string} root
 * @returns {string}
 */
export function reportPath(root) {
  return path.join(rootDir(root), ROOT_FILES.report)
}

/**
 * The kept copy of a report that belonged to another subject
 * (`report.<id>.html`, ARCH §15.6.2).
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function keptReportPath(root, id) {
  return path.join(rootDir(root), `report.${assertId(id, t('core.label.subject_id'))}.html`)
}

const SAFE_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/
const DRIVE_RE = /^[a-zA-Z]:/

/**
 * A relative path inside a subject directory: no absolute path, no drive
 * letter, no `.`/`..`, no empty segment, no separator smuggling.
 * @param {string} relative
 * @returns {string[]}
 */
export function assertRelPath(relative) {
  if (typeof relative !== 'string' || relative.length === 0) {
    fail(CODES.PATH_TRAVERSAL, t('paths.relpath.missing'), t('paths.relpath.missing.hint'))
  }
  if (path.isAbsolute(relative) || DRIVE_RE.test(relative)) {
    fail(
      CODES.PATH_TRAVERSAL,
      t('paths.absolute', { path: relative.slice(0, 80) }),
      t('paths.absolute.hint'),
    )
  }
  const parts = relative.split(/[\\/]/)
  for (const part of parts) {
    if (part.length === 0 || part === '.' || part === '..' || !SAFE_SEGMENT.test(part)) {
      fail(
        CODES.PATH_TRAVERSAL,
        t('paths.segment.invalid', { path: relative.slice(0, 80) }),
        t('paths.segment.invalid.hint'),
      )
    }
  }
  return parts
}

/**
 * @param {string} parent
 * @param {string} child
 * @returns {boolean}
 */
export function isInside(parent, child) {
  const normalParent = path.resolve(parent)
  const normalChild = path.resolve(child)
  if (normalChild === normalParent) return true
  return normalChild.startsWith(normalParent.endsWith(path.sep) ? normalParent : normalParent + path.sep)
}

/**
 * Resolve a per-subject file, refusing anything that leaves the subject dir.
 * @param {string} root
 * @param {string} id
 * @param {string} relative
 * @returns {string}
 */
export function fileFor(root, id, relative) {
  const dir = subjectDir(root, id)
  const resolved = path.resolve(dir, ...assertRelPath(relative))
  if (!isInside(dir, resolved)) {
    fail(
      CODES.PATH_TRAVERSAL,
      t('paths.escape', { path: relative.slice(0, 80) }),
      t('paths.escape.hint'),
    )
  }
  return resolved
}

/**
 * Create the directory skeleton of a subject. Idempotent.
 * @param {string} root
 * @param {string} id
 * @returns {string} the subject directory
 */
export function initDirs(root, id) {
  const base = rootDir(root)
  const dir = subjectDir(base, id)
  fs.mkdirSync(base, { recursive: true })
  fs.mkdirSync(subjectsDir(base), { recursive: true })
  fs.mkdirSync(dir, { recursive: true })
  for (const name of ['units', 'explain', 'review', 'portfolio']) {
    fs.mkdirSync(path.join(dir, name), { recursive: true })
  }
  fs.mkdirSync(tmpDir(base), { recursive: true })
  return dir
}

/**
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function notePath(root, id) {
  return fileFor(root, id, FILES.note)
}

/**
 * `subjects/<id>/materials.json` — the one truth for materials since stage 3.
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function materialsPath(root, id) {
  return fileFor(root, id, FILES.materials)
}

/**
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function unitsDir(root, id) {
  return path.join(subjectDir(root, id), 'units')
}

/**
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function explainDir(root, id) {
  return path.join(subjectDir(root, id), 'explain')
}

/**
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function reviewDir(root, id) {
  return path.join(subjectDir(root, id), 'review')
}

/**
 * The learner's own files. Temp cleanup and any future cleanup skip this tree.
 * @param {string} root
 * @param {string} id
 * @returns {string}
 */
export function portfolioDir(root, id) {
  return path.join(subjectDir(root, id), 'portfolio')
}

/**
 * Existing subject ids, sorted. A directory that is not a plain id is not a
 * subject and is ignored, so stray folders cannot crash a listing.
 * @param {string} root
 * @returns {string[]}
 */
export function listSubjectIds(root) {
  const dir = subjectsDir(root)
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  return entries
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.') && /^[a-z0-9][a-z0-9-]{0,39}$/.test(entry.name))
    .map(entry => entry.name)
    .sort()
}

/**
 * Where an old v1 install would suggest putting its data.
 * @param {string} root
 * @param {string} [stamp] local `YYYY-MM-DD`
 * @returns {string}
 */
export function suggestedArchive(root, stamp = today()) {
  return `${rootDir(root)}.v1-backup-${stamp.replace(/-/g, '')}`
}

/**
 * Detect data written by the uninstalled v1 plugin. Detection is read-only:
 * this plugin never migrates, renames, or deletes anything it did not write.
 * @param {string} root
 * @returns {{detected: boolean, version: number|undefined, direction: 'older'|'newer'|null, markers: string[], suggestedArchive: string, steps: string[]}}
 */
export function detectLegacy(root) {
  const base = rootDir(root)
  const markers = []
  const exists = relative => fs.existsSync(path.join(base, relative))

  let version
  let parsed = null
  if (exists('index.json')) {
    try {
      const text = fs.readFileSync(path.join(base, 'index.json'), 'utf8')
      parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && Number.isInteger(parsed.schemaVersion)) {
        version = parsed.schemaVersion
      }
    } catch {
      // An unreadable index is reported by the store on first read; legacy
      // detection only classifies what it can see.
    }
  }

  // v1 files that no longer exist in this layout.
  for (const relative of ['curriculum.json', 'units.json', 'study.json', 'progress.json']) {
    if (exists(relative)) markers.push(relative)
  }
  if (exists('subjects')) {
    try {
      if (!fs.statSync(path.join(base, 'subjects')).isDirectory()) markers.push('subjects')
    } catch {
      // ignore
    }
  }
  for (const relative of ['.gitignore', '.study']) {
    if (exists(relative)) markers.push(relative)
  }
  try {
    for (const name of fs.readdirSync(base)) {
      if (/^subject-.*\.json$/.test(name)) markers.push(name)
    }
  } catch {
    // a missing root has nothing to detect
  }

  if (parsed && Array.isArray(parsed.subjects)) {
    const first = parsed.subjects[0]
    if (first && typeof first === 'object') {
      for (const key of ['modules', 'topics', 'defaultMinutes', 'minutesPerDay']) {
        if (Object.prototype.hasOwnProperty.call(first, key)) markers.push(`index.json:subjects[].${key}`)
      }
    }
  }

  const uniqueMarkers = [...new Set(markers)].sort()
  const detected = uniqueMarkers.length > 0 || (version !== undefined && version !== SCHEMA_VERSION)
  let direction = null
  if (version !== undefined && version !== SCHEMA_VERSION) {
    direction = version < SCHEMA_VERSION ? 'older' : 'newer'
  } else if (uniqueMarkers.length > 0) {
    direction = 'older'
  }

  return {
    detected,
    version,
    direction,
    markers: uniqueMarkers,
    suggestedArchive: suggestedArchive(base),
    steps: [
      t('paths.legacy.step.archive', { archive: suggestedArchive(base) }),
      t('paths.legacy.step.root'),
      t('paths.legacy.step.cleanup'),
    ],
  }
}

/**
 * The narrow v1 shape that refuses every read: the old single-file curriculum
 * at the root, or one inside a subject directory (ARCH §15.1.10). The other
 * markers `detectLegacy` reports are informational — they never block a
 * migration attempt, because a v1 root is exactly what stage 5 must be able to
 * back up before it is migrated by hand.
 * @param {string} root
 * @returns {boolean}
 */
export function looksLikeV1(root) {
  const base = rootDir(root)
  if (fs.existsSync(path.join(base, 'curriculum.json'))) return true
  const subjects = path.join(base, 'subjects')
  let names
  try {
    names = fs.readdirSync(subjects)
  } catch {
    return false
  }
  for (const name of names) {
    if (fs.existsSync(path.join(subjects, name, 'curriculum.json'))) return true
  }
  return false
}

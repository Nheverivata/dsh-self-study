/**
 * `study_map {action:'backup'}` — one stamped copy of the whole data root
 * (ARCH §15.1).
 *
 * A backup is a *copy*, never a repair: the source root is read and nothing
 * else. Building happens in `backups/.tmp-…` and is renamed into place, so a
 * failed or interrupted run can never leave a half snapshot under a real name.
 * The root lock is held for the whole copy with a 30s floor: a large root must
 * not be mistaken for a stuck writer by the next call.
 * @module dsh-self-study/backup
 */

import fs from 'node:fs'
import path from 'node:path'

import { CODES, StudyError, fail } from './schema.js'
import { ROOT_FILES, backupsDir, indexFile } from './paths.js'
import { ensureDir, isOwnTmp, readJson } from './atomic.js'
import { appendLine, makeEntry } from './journal.js'
import { t } from './i18n.js'

/** The 5 snapshots kept, counting the new one (ARCH §15.1.5). */
export const BACKUP_KEEP = 5

/** `YYYYMMDD-HHmmss`, local time — the same clock `today()` uses. */
const NAMED_RE = /^(\d{8}-\d{6})(-\d+)?$/
const MAX_SUFFIX = 99

const pad = value => String(value).padStart(2, '0')

/**
 * @param {Date} [date]
 * @returns {string} local `YYYYMMDD-HHmmss`
 */
export function backupStamp(date = new Date()) {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * Human byte size for the body and the trail: `128 B`, `4.2 KiB`, `4.2 MiB`.
 * One decimal is enough to tell two snapshots apart at a glance.
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (value < 1024) return `${value} B`
  const kib = value / 1024
  if (kib < 1024) return `${trimZero(kib)} KiB`
  return `${trimZero(kib / 1024)} MiB`
}

/**
 * @param {number} value
 * @returns {string}
 */
function trimZero(value) {
  const text = value.toFixed(1)
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

/**
 * Every file a snapshot contains, as `{rel, abs}` pairs (ARCH §15.1.3).
 *
 * The walk is whitelist-driven, not "copy the root": `backups/` (itself),
 * `.lock`, `.tmp/`, our own `.tmp` files and symlinks are all skipped, so a
 * snapshot stays a finite copy of the data. User files dropped at the root are
 * kept as-is; other root directories are not our data and are left out.
 * @param {string} root
 * @returns {{rel: string, abs: string}[]}
 */
export function snapshotFiles(root) {
  /** @type {{rel: string, abs: string}[]} */
  const files = []
  let entries
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return files
  }
  for (const entry of entries) {
    if (entry.name === ROOT_FILES.backups || entry.name === ROOT_FILES.lock || entry.name === ROOT_FILES.tmp) continue
    if (isOwnTmp(entry.name)) continue
    if (entry.isSymbolicLink()) continue
    const abs = path.join(root, entry.name)
    if (entry.isFile()) {
      files.push({ rel: entry.name, abs })
    } else if (entry.isDirectory() && entry.name === 'subjects') {
      collect(abs, 'subjects', files)
    }
  }
  return files
}

/**
 * @param {string} dir
 * @param {string} rel
 * @param {{rel: string, abs: string}[]} out
 */
function collect(dir, rel, out) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (isOwnTmp(entry.name)) continue
    if (entry.isSymbolicLink()) continue
    const abs = path.join(dir, entry.name)
    const childRel = `${rel}/${entry.name}`
    if (entry.isFile()) out.push({ rel: childRel, abs })
    else if (entry.isDirectory()) collect(abs, childRel, out)
  }
}

/**
 * Copy one snapshot into a still-hidden `.tmp-…` directory.
 * @param {string} root
 * @param {string} tmp
 * @returns {{fileCount: number, bytes: number}}
 */
function copySnapshot(root, tmp) {
  let fileCount = 0
  let bytes = 0
  for (const file of snapshotFiles(root)) {
    const dest = path.join(tmp, ...file.rel.split('/'))
    ensureDir(path.dirname(dest))
    fs.copyFileSync(file.abs, dest, fs.constants.COPYFILE_EXCL)
    fileCount += 1
    bytes += fs.statSync(file.abs).size
  }
  return { fileCount, bytes }
}

/**
 * Pick the hidden build directory; `seq` only matters for two backups in the
 * same process and the same second.
 * @param {string} backups
 * @param {string} stamp
 * @returns {string}
 */
function buildTmpDir(backups, stamp) {
  for (let seq = 1; seq < 1000; seq += 1) {
    const dir = path.join(backups, `.tmp-${stamp}-${process.pid}-${seq}`)
    if (!fs.existsSync(dir)) return dir
  }
  return path.join(backups, `.tmp-${stamp}-${process.pid}-${Date.now()}`)
}

/**
 * Rename the build directory to its final name, adding `-2`, `-3`… when two
 * backups land in the same second (ARCH §15.1.2).
 * @param {string} tmp
 * @param {string} backups
 * @param {string} stamp
 * @returns {string} the final absolute directory
 */
function publish(tmp, backups, stamp) {
  for (let suffix = 1; suffix <= MAX_SUFFIX; suffix += 1) {
    const name = suffix === 1 ? stamp : `${stamp}-${suffix}`
    const target = path.join(backups, name)
    if (fs.existsSync(target)) continue
    try {
      fs.renameSync(tmp, target)
      return target
    } catch (error) {
      if (error && (error.code === 'EEXIST' || error.code === 'ENOTEMPTY')) continue
      throw error
    }
  }
  throw new Error(`ENOTEMPTY: no suffix left for ${stamp}`)
}

/**
 * Newest first; within one second compare the numeric suffix so `-10` sorts
 * after `-9` (a plain string sort would put `-1x` before `-9`).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareSnapshots(a, b) {
  const left = NAMED_RE.exec(a)
  const right = NAMED_RE.exec(b)
  const leftSuffix = left[2] ? Number(left[2].slice(1)) : 1
  const rightSuffix = right[2] ? Number(right[2].slice(1)) : 1
  if (left[1] !== right[1]) return left[1] < right[1] ? 1 : -1
  return rightSuffix - leftSuffix
}

/**
 * Keep the newest {@link BACKUP_KEEP} named snapshots; anything else that
 * merely lives in `backups/` is not ours to delete (ARCH §15.1.5).
 * Failures are warnings, never a failed backup.
 * @param {string} backups
 * @param {string[]} warnings
 * @returns {Promise<string[]>} names actually removed
 */
async function applyRetention(backups, warnings) {
  let entries
  try {
    entries = fs.readdirSync(backups, { withFileTypes: true })
  } catch {
    return []
  }
  const names = entries
    .filter(entry => entry.isDirectory() && NAMED_RE.test(entry.name))
    .map(entry => entry.name)
    .sort(compareSnapshots)
  const dropped = []
  let failed = 0
  for (const name of names.slice(BACKUP_KEEP)) {
    try {
      await fs.promises.rm(path.join(backups, name), { recursive: true, force: true })
      dropped.push(name)
    } catch {
      failed += 1
    }
  }
  if (failed > 0) warnings.push(t('map.backup.dropped_failed', { n: failed }))
  return dropped.sort()
}

/**
 * @param {string} backups
 * @returns {number|null} how many named snapshots remain, or null when the
 *   directory cannot be read (a disk error must not read as one snapshot)
 */
function countSnapshots(backups) {
  try {
    return fs.readdirSync(backups, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && NAMED_RE.test(entry.name))
      .length
  } catch {
    return null
  }
}

/**
 * Undo the root directory `withRootLock` re-created in the check-to-lock
 * window. Only an empty root is removed: if someone has started writing, it is
 * no longer ours.
 * @param {string} root
 */
function removeEmptyRoot(root) {
  try {
    if (fs.readdirSync(root).length === 0) fs.rmdirSync(root)
  } catch {
    // Not empty, or already gone: leave it alone.
  }
}

/**
 * @param {unknown} error
 * @returns {StudyError}
 */
function backupFailure(error) {
  const code = error && error.code ? String(error.code) : t('storage.error.unknown')
  const wrapped = new StudyError(
    CODES.CONCURRENT_WRITE,
    t('map.backup.failed', { code }),
    { hint: t('map.backup.failed.hint') },
  )
  wrapped.cause = error
  return wrapped
}

/**
 * Enough identity to notice that the root was deleted and re-created between
 * the pre-lock check and the lock (`withRootLock` does `mkdir -p`).
 * @param {string} root
 * @returns {string|null}
 */
function rootIdentity(root) {
  try {
    const stat = fs.statSync(root, { bigint: true })
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`
  } catch {
    return null
  }
}

/**
 * One backup call: check the root, copy under the lock, keep the last five.
 * @param {import('./store.js').Store} store
 * @returns {Promise<{data: object, body: string, warnings: string[]}>}
 */
export async function backup(store) {
  const root = store.root
  // Before the lock: acquiring a lock would `mkdir -p` the root, turning "you
  // have no data yet" into a filesystem error (ARCH §15.1.4 step 1).
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    fail(CODES.INPUT_INVALID, t('map.backup.no_root'), t('map.backup.no_root.hint'))
  }
  const identityBeforeLock = rootIdentity(root)
  let rootRecreated = false

  /** @type {string[]} */
  const warnings = []
  const timeoutMs = Math.max(
    Number.isFinite(store.config?.lockTimeoutMs) ? store.config.lockTimeoutMs : 0,
    30000,
  )

  try {
    return await store.withLock(async () => {
      // `withRootLock` runs `mkdir -p` on the root; if the root vanished since
      // the check above, that mkdir quietly resurrects an empty data root.
      // Compare identity and refuse — still ARCH §15.1.4 step 1.
      if (rootIdentity(root) !== identityBeforeLock) {
        rootRecreated = true
        fail(CODES.INPUT_INVALID, t('map.backup.no_root'), t('map.backup.no_root.hint'))
      }
      // A corrupt index must stop before anything is written, backups included.
      readJson(indexFile(root), 'index.json')

    const backups = backupsDir(root)
    ensureDir(backups)
    const stamp = backupStamp()
    const tmp = buildTmpDir(backups, stamp)
    let published = null
    try {
      // Create the build directory even when the root has nothing to copy: an
      // empty snapshot is still a snapshot (`fileCount: 0`).
      ensureDir(tmp)
      const copied = copySnapshot(root, tmp)
      published = publish(tmp, backups, stamp)
      const droppedNames = await applyRetention(backups, warnings)
      const counted = countSnapshots(backups)
      const kept = counted === null ? 0 : counted
      if (counted === null) warnings.push(t('map.backup.count_failed'))
      const relative = `${ROOT_FILES.backups}/${path.basename(published)}`
      const entry = makeEntry({
        subject: null,
        event: '备份',
        payload: {
          path: relative,
          fileCount: copied.fileCount,
          bytes: copied.bytes,
          kept,
          dropped: droppedNames.length,
        },
      })
      let journalWriteFailed = false
      try {
        appendLine(root, entry.entry)
      } catch {
        journalWriteFailed = true
        warnings.push(t('map.backup.journal_failed'))
      }
      const base = t('map.backup.done', {
        path: relative,
        files: copied.fileCount,
        size: formatBytes(copied.bytes),
        kept,
      })
      const droppedNote = droppedNames.length > 0
        ? ` ${t('map.backup.done.dropped', { n: droppedNames.length })}`
        : ''
      return {
        data: {
          action: 'backup',
          path: relative,
          fileCount: copied.fileCount,
          bytes: copied.bytes,
          kept,
          dropped: droppedNames,
          ...(journalWriteFailed ? { journalWriteFailed: true } : {}),
        },
        body: `${base}${droppedNote}`,
        warnings,
      }
    } catch (error) {
      if (published === null) {
        try {
          fs.rmSync(tmp, { recursive: true, force: true })
        } catch {
          // Nothing else to do: the snapshot never got a real name.
        }
      }
      if (error instanceof StudyError) throw error
      throw backupFailure(error)
    }
    }, { skipLegacyCheck: true, skipCleanupTmp: true, timeoutMs })
  } finally {
    if (rootRecreated) removeEmptyRoot(root)
  }
}

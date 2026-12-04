/**
 * Two locks that solve two different problems.
 *
 * In-process, a promise chain serializes writes: concurrent tool calls queue
 * instead of refusing each other, because the learner rarely means to race
 * themselves. Across processes (two harness windows on one data root), a
 * `.lock` file with `wx` wins or refuses.
 *
 * A lock is only ever removed by the process that owns it: the file carries
 * `{pid, token, startedAt}` and `release` compares the token before unlinking.
 * A lock is only ever *taken over* when its owner is provably gone — the pid is
 * not visible **and** the file is older than the stale window — and the take is
 * an atomic rename to a private name, never a read-then-unlink (that race lets
 * two writers delete each other's fresh lock and both proceed).
 * @module dsh-self-study/lock
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { CODES, StudyError } from './schema.js'
import { lockPath } from './paths.js'

export const DEFAULT_LOCK_TIMEOUT_MS = 800
export const DEFAULT_LOCK_STALE_MS = 30_000

/**
 * A lock file can be zero bytes for a few milliseconds between `wx` and the
 * first write. Never treat one that young as debris, even if the stale window
 * is configured tiny (tests do that).
 */
export const EMPTY_LOCK_GRACE_MS = 2000

/**
 * Debug logging that never changes behaviour: off unless DSH_STUDY_DEBUG=1,
 * and it writes only to stderr.
 * @param {string} kind
 * @param {Record<string, unknown>} [payload]
 */
export function debugLog(kind, payload = {}) {
  if (process.env.DSH_STUDY_DEBUG !== '1') return
  try {
    process.stderr.write(`[study] ${kind} ${JSON.stringify(payload)}\n`)
  } catch {
    // Logging must never be able to fail a write.
  }
}

/**
 * Serializes in-process callers. `run` queues; it never rejects for being busy.
 */
export class LockGate {
  constructor() {
    /** @type {Promise<unknown>} */
    this.tail = Promise.resolve()
    /** @type {number} */
    this.active = 0
    /** @type {number} */
    this.waiting = 0
  }

  /**
   * @template T
   * @param {() => T|Promise<T>} fn
   * @returns {Promise<T>}
   */
  run(fn) {
    this.active += 1
    this.waiting += 1
    const start = this.tail
    const result = start.then(() => {
      this.waiting -= 1
      return fn()
    })
    this.tail = result.then(() => undefined, () => undefined)
    const done = () => {
      this.active -= 1
    }
    result.then(done, done)
    return result
  }
}

/** @returns {LockGate} */
export function createLockGate() {
  return new LockGate()
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * @returns {string} a fresh ownership token
 */
function newToken() {
  return crypto.randomBytes(8).toString('hex')
}

/**
 * @param {string} file
 * @returns {boolean} true when this process created the file
 */
function createLockFile(file) {
  try {
    fs.openSync(file, 'wx', 0o600)
    return true
  } catch (error) {
    if (error && error.code === 'EEXIST') return false
    if (error && error.code === 'ENOENT') {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      try {
        fs.openSync(file, 'wx', 0o600)
        return true
      } catch (retryError) {
        if (retryError && retryError.code === 'EEXIST') return false
        throw retryError
      }
    }
    throw error
  }
}

/**
 * Take the lock, or report that someone else holds it.
 * @param {string} file
 * @returns {string|null} the token we own, or null
 */
function acquire(file) {
  if (!createLockFile(file)) return null
  const token = newToken()
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() }), 'utf8')
  } catch (error) {
    // Do not leave a zero-byte lock behind if the write itself failed.
    try {
      fs.unlinkSync(file)
    } catch {
      // Someone else may have reaped it already.
    }
    throw error
  }
  return token
}

/**
 * @param {string} file
 * @returns {{raw: string, info: object|null, ageMs: number, empty: boolean}|null}
 */
function readState(file) {
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return null
  }
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    raw = ''
  }
  let info = null
  try {
    info = JSON.parse(raw)
  } catch {
    info = null
  }
  return { raw, info, ageMs: Date.now() - stat.mtimeMs, empty: raw.trim().length === 0 }
}

/**
 * @param {number} pid
 * @returns {boolean} whether that process is still visible to us
 */
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return Boolean(error && error.code === 'EPERM')
  }
}

/**
 * Stale means two things at once: the owner is gone, and the file is old. Age
 * alone is not enough — a slow-but-alive writer must keep its lock.
 * @param {{info: object|null, ageMs: number, empty: boolean}} state
 * @param {number} staleMs
 * @returns {boolean}
 */
export function isStaleLock(state, staleMs) {
  if (!state) return false
  if (state.ageMs < staleMs) return false
  if (state.empty) return state.ageMs >= Math.max(staleMs, EMPTY_LOCK_GRACE_MS)
  const pid = Number(state.info?.pid)
  if (!Number.isInteger(pid) || pid <= 0) return true
  return !isProcessAlive(pid)
}

/**
 * Take a stale lock away atomically: rename it to a private name, then check
 * that what we moved is the exact content we judged stale. If it is not (the
 * lock was replaced between our read and the rename), put it back — never
 * unlink a live writer's lock.
 * @param {string} file
 * @param {{raw: string}} state
 * @param {string} token
 * @returns {boolean} true when the slot is now free for us to retry
 */
function reapStale(file, state, token) {
  const reap = `${file}.${process.pid}.${token}.reap`
  try {
    fs.renameSync(file, reap)
  } catch {
    return false
  }
  let moved = ''
  try {
    moved = fs.readFileSync(reap, 'utf8')
  } catch {
    moved = ''
  }
  if (moved !== state.raw) {
    // Not the lock we judged stale. Restore it if nobody took the slot, else
    // drop our copy: the slot now belongs to the newer writer.
    try {
      fs.renameSync(reap, file)
    } catch {
      try {
        fs.unlinkSync(reap)
      } catch {
        // Nothing left to clean.
      }
    }
    return false
  }
  try {
    fs.unlinkSync(reap)
  } catch {
    // Already gone; the slot is free either way.
  }
  return true
}

/**
 * Remove the lock only if we still own it.
 * @param {string} file
 * @param {string} token
 * @returns {boolean}
 */
/**
 * Delete the lock only if it is still the one this holder created. Exported so
 * a test can prove a stale token cannot free somebody else's lock.
 * @param {string} file
 * @param {string} token
 * @returns {boolean}
 */
export function releaseLock(file, token) {
  let info
  try {
    info = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return false
  }
  if (!info || info.token !== token) return false
  try {
    fs.unlinkSync(file)
    return true
  } catch {
    return false
  }
}

/**
 * The first finite value, with the last argument as the fallback.
 * @param {...(number|undefined)} values
 * @returns {number}
 */
function firstFinite(...values) {
  const fallback = values[values.length - 1]
  for (const value of values.slice(0, -1)) {
    if (Number.isFinite(value)) return value
  }
  return fallback
}

/**
 * @param {string} root
 * @returns {string}
 */
export function lockFileFor(root) {
  return lockPath(root)
}

/**
 * Run `fn` while holding the root lock.
 *
 * Both spellings are accepted: `Store` passes its config straight through
 * (`lockTimeoutMs`/`lockStaleMs`), while a direct caller may use the shorter
 * `timeoutMs`/`staleMs`. QA S3 caught the mismatch that silently ignored the
 * configured values.
 * @template T
 * @param {string} root
 * @param {{timeoutMs?: number, staleMs?: number, lockTimeoutMs?: number, lockStaleMs?: number}} options
 * @param {() => T|Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withRootLock(root, options, fn) {
  const timeoutMs = firstFinite(options?.lockTimeoutMs, options?.timeoutMs, DEFAULT_LOCK_TIMEOUT_MS)
  const staleMs = firstFinite(options?.lockStaleMs, options?.staleMs, DEFAULT_LOCK_STALE_MS)
  const file = lockPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const started = Date.now()
  let notified = false
  /** @type {string|null} */
  let held = null

  for (;;) {
    held = acquire(file)
    if (held !== null) break

    const state = readState(file)
    if (state && isStaleLock(state, staleMs)) {
      debugLog('lock.stale', { ageMs: state.ageMs, holder: state.info?.pid ?? null })
      if (reapStale(file, state, newToken())) continue
    }

    if (Date.now() - started >= timeoutMs) {
      const current = readState(file)
      throw new StudyError(
        CODES.CONCURRENT_WRITE,
        '另一个窗口正在写这科，这次没抢到，什么都没写。',
        {
          hint: '等几秒再试一次。数据没坏，只是被占用。',
          data: { holderPid: current?.info?.pid ?? null, waitedMs: Date.now() - started },
        },
      )
    }
    if (!notified) {
      notified = true
      debugLog('lock.wait', { waitedMs: Date.now() - started })
    }
    await sleep(20 + Math.floor(Math.random() * 30))
  }

  debugLog('lock.acquired', { waitedMs: Date.now() - started })
  try {
    return await fn()
  } finally {
    releaseLock(file, held)
    debugLog('lock.released', { heldMs: Date.now() - started })
  }
}

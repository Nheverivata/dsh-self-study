/**
 * Crash-safe file writes and the one honest reader.
 *
 * Every write goes to a temporary sibling and then renames over the target:
 * a power cut leaves either the old file or the new one, never half of each.
 * The temporary name carries a fixed marker so a later run can tell this
 * plugin's leftovers from anything else and clean only those.
 * @module dsh-self-study/atomic
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { CODES, fail } from './schema.js'

/** Every temporary file this plugin creates ends with this suffix. */
export const TMP_SUFFIX = '.study-tmp.tmp'
const TMP_RE = /^\..+\.[0-9]+\.[0-9]+\.[0-9a-f]{8}\.study-tmp\.tmp$/
const RETRY_DELAYS = [20, 40, 80]

let sequence = 0

/**
 * @param {string} file
 * @returns {string} a fresh temporary sibling path
 */
export function tmpNameFor(file) {
  sequence = (sequence + 1) % 1_000_000
  const base = path.basename(file)
  const nonce = crypto.randomBytes(4).toString('hex')
  return path.join(path.dirname(file), `.${base}.${process.pid}.${sequence}.${nonce}${TMP_SUFFIX}`)
}

/**
 * True when the file name is one of ours. Used by stale-temp cleanup; a file
 * that merely looks similar is left alone.
 * @param {string} name
 * @returns {boolean}
 */
export function isOwnTmp(name) {
  return typeof name === 'string' && TMP_RE.test(name)
}

/**
 * Synchronous pause. `Atomics.wait` is the only sleep available without
 * turning the whole write path async just to survive a Windows EPERM.
 * @param {number} ms
 */
function sleep(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    // SharedArrayBuffer is always available in Node/Main; if it is not, skip.
  }
}

/**
 * @param {() => void} action
 * @returns {void}
 */
function withRetry(action) {
  let lastError = null
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt += 1) {
    try {
      action()
      return
    } catch (error) {
      lastError = error
      const retriable = error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES')
      if (!retriable || attempt === RETRY_DELAYS.length) break
      sleep(RETRY_DELAYS[attempt])
    }
  }
  throw lastError
}

/**
 * @param {string} file
 * @returns {boolean}
 */
export function exists(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/**
 * @param {string} dir
 */
export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

/**
 * Write complete text atomically.
 * @param {string} file
 * @param {string} content
 * @returns {string} the file written
 */
export function writeAtomic(file, content) {
  ensureDir(path.dirname(file))
  const tmp = tmpNameFor(file)
  try {
    withRetry(() => fs.writeFileSync(tmp, content, { encoding: 'utf8' }))
    withRetry(() => fs.renameSync(tmp, file))
  } catch (error) {
    removeQuietly(tmp)
    throw error
  }
  return file
}

/**
 * @param {string} file
 */
export function removeQuietly(file) {
  try {
    fs.unlinkSync(file)
  } catch {
    // Missing is the normal case on success paths.
  }
}

/**
 * @param {string} file
 * @param {{allowMissing?: boolean}} [options]
 * @returns {string|undefined}
 */
export function readText(file, options = {}) {
  const { allowMissing = true } = options
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT' && allowMissing) return undefined
    fail(
      CODES.CORRUPT_JSON,
      `${path.basename(file)} 读不出来（${error && error.code ? error.code : '未知错误'}）。`,
      '先确认文件权限和编码；插件不会自动重建源数据。',
    )
  }
}

/**
 * Read a JSON document. A missing file returns `undefined` when allowed; any
 * unreadable or unparsable file is a corrupt-data refusal, never an empty
 * fallback (that would let the next write erase real notes).
 * @param {string} file
 * @param {string} label relative label used in the message
 * @param {{allowMissing?: boolean}} [options]
 * @returns {any}
 */
export function readJson(file, label, options = {}) {
  const text = readText(file, options)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(
      CODES.CORRUPT_JSON,
      `${label} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}。`,
      '先备份这个文件，再手工修好；插件不会自动重建源数据。',
    )
  }
}

/**
 * Serialize with the store's formatting rule: two spaces, LF, one trailing
 * newline (so `git diff` and human reading both behave).
 * @param {unknown} value
 * @returns {string}
 */
export function toJson(value) {
  return JSON.stringify(value, null, 2) + '\n'
}

/**
 * Remove temporary files left behind by a killed process. Paths containing a
 * `portfolio` segment are skipped entirely: those are the learner's own files.
 * @param {string} root
 * @returns {string[]} warnings, non-fatal
 */
export function cleanupStaleTmp(root) {
  const warnings = []
  const base = path.resolve(root)
  if (!fs.existsSync(base)) return warnings
  const stack = [base]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      // Stage 5 (ARCH §15.1.11): never walk into `backups/` — a snapshot being
      // written has its own `.tmp-…` inside, and cleanup must not race it.
      if (entry.name === 'portfolio' || entry.name === 'backups') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile() && isOwnTmp(entry.name)) {
        try {
          fs.unlinkSync(full)
        } catch {
          warnings.push(`没能清掉残留的临时文件 ${entry.name}，不影响数据。`)
        }
      }
    }
  }
  return warnings
}

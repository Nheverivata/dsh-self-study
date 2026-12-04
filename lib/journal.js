/**
 * The append-only ledger.
 *
 * One line per event, never rewritten and never reordered: the ledger is the
 * only place that records *when* something happened, and a reader can always
 * stop early without losing the older half. Bad lines are skipped with a
 * warning rather than repaired — repairing would mean rewriting history.
 * @module dsh-self-study/journal
 */

import fs from 'node:fs'
import path from 'node:path'

import { CODES, LIMITS, StudyError, nowIso, today } from './schema.js'
import { t } from './i18n.js'
import { journalPath } from './paths.js'

/**
 * The 17 event words. This list *is* the vocabulary: nothing else may be
 * written into `event`, and the order is the table order in ARCHITECTURE §3.8.
 * Stage 5 appends the two root-level events after 收尾.
 * @type {readonly string[]}
 */
export const EVENTS = Object.freeze([
  '开节', '记原话', '讲', '聊', '出题', '批改', '体检', '复习', '提交', '跳过',
  '便签', '资料', '升格', '归档', '收尾', '备份', '迁移',
])

/**
 * Allowed payload keys per event. Unknown keys are dropped on append so the
 * ledger cannot quietly accumulate a second, undocumented schema.
 * @type {Record<string, readonly string[]>}
 */
export const PAYLOADS = Object.freeze({
  开节: ['minutes', 'plan'],
  记原话: ['quote', 'source'],
  讲: ['op', 'probeCount', 'reaction', 'audience', 'degraded', 'unclearAnswer', 'cardsCreated'],
  聊: ['sectionId', 'points', 'hasOpenQuestion'],
  出题: ['round', 'mode', 'questionIds', 'override'],
  批改: ['correct', 'total', 'mode', 'disposition', 'wrongIds', 'cardsCreated'],
  体检: ['count', 'units'],
  复习: ['limit', 'minutes', 'number', 'today'],
  提交: ['cardId', 'result', 'due', 'intervalDays'],
  跳过: ['cardId'],
  便签: ['points', 'missingConcepts', 'skippedConcepts', 'covered', 'cardsCreated', 'skippedCards'],
  资料: ['op', 'materialId', 'created', 'unitId', 'kind', 'freshness'],
  升格: ['op', 'from', 'to', 'added', 'updated', 'total', 'files', 'kept'],
  归档: ['reason'],
  收尾: ['verdict', 'nextUnit', 'minutes', 'summary', 'idempotent'],
  备份: ['path', 'fileCount', 'bytes', 'kept', 'dropped'],
  迁移: ['file', 'from', 'to', 'backup'],
})

/**
 * @param {unknown} event
 * @returns {string}
 */
export function assertJournalEvent(event) {
  if (typeof event !== 'string' || !EVENTS.includes(event)) {
    throw new StudyError(
      CODES.SECTION_UNKNOWN,
      t('journal.event.invalid', { event: JSON.stringify(event) }),
      { hint: t('journal.event.invalid.hint', { events: EVENTS.join(' / ') }) },
    )
  }
  return event
}

/**
 * @param {unknown} file
 */
export function assertJournalFile(file) {
  if (typeof file !== 'string' || file.length === 0) {
    throw new StudyError(CODES.NOTE_INCOMPLETE, t('journal.file.missing'), {
      hint: t('journal.file.missing.hint'),
    })
  }
  return file
}

/**
 * Keep only documented payload keys.
 * @param {string} event
 * @param {unknown} payload
 * @returns {{payload: Record<string, unknown>, warnings: string[]}}
 */
export function normalizePayload(event, payload) {
  const warnings = []
  if (payload === undefined || payload === null) return { payload: {}, warnings }
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new StudyError(CODES.NOTE_INCOMPLETE, t('journal.payload.not_object'), {
      hint: t('journal.payload.not_object.hint'),
    })
  }
  const allowed = PAYLOADS[event] ?? []
  const out = {}
  for (const [key, value] of Object.entries(payload)) {
    if (allowed.includes(key)) out[key] = value
    else warnings.push(t('journal.payload.unknown_field', { event, key }))
  }
  return { payload: out, warnings }
}

/**
 * @param {Record<string, any>} input
 * @returns {{entry: object, warnings: string[]}}
 */
export function makeEntry(input) {
  const event = assertJournalEvent(input.event)
  const { payload, warnings } = normalizePayload(event, input.payload)
  const entry = {
    at: typeof input.at === 'string' ? input.at : nowIso(),
    subject: input.subject,
    event,
  }
  if (typeof input.unit === 'string' && input.unit.length > 0) entry.unit = input.unit
  if (Number.isInteger(input.version)) entry.version = input.version
  if (typeof input.verdict === 'string' && input.verdict.length > 0) entry.verdict = input.verdict
  if (typeof input.file === 'string' && input.file.length > 0) entry.file = input.file
  entry.payload = payload
  return { entry, warnings }
}

/**
 * @param {unknown} value
 * @returns {number}
 */
const byteLength = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8')

/**
 * Keep one ledger line inside its 4 KiB budget: first summarize the payload,
 * then clamp strings. The line is always valid JSON.
 * @param {object} entry
 * @returns {{text: string, warnings: string[]}}
 */
export function encodeLine(entry) {
  const warnings = []
  let text = JSON.stringify(entry)
  if (byteLength(text) <= LIMITS.journalLine) return { text, warnings }

  const payloadKeys = Object.keys(entry.payload ?? {})
  const shrunk = {
    ...entry,
    payload: { truncated: true, bytes: byteLength(entry.payload ?? {}), keys: payloadKeys },
  }
  text = JSON.stringify(shrunk)
  warnings.push(t('journal.line.too_long'))
  if (byteLength(text) <= LIMITS.journalLine) return { text, warnings }

  const minimal = {
    ...shrunk,
    subject: String(shrunk.subject ?? '').slice(0, 40),
    payload: { truncated: true },
  }
  delete minimal.unit
  delete minimal.file
  text = JSON.stringify(minimal)
  return { text, warnings }
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function endsWithNewline(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
  } catch {
    return true
  }
  try {
    const size = fs.fstatSync(fd).size
    if (size === 0) return true
    const buffer = Buffer.alloc(1)
    fs.readSync(fd, buffer, 0, 1, size - 1)
    return buffer[0] === 0x0a
  } catch {
    return true
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Append one event. A missing ledger is created; a half-written last line is
 * closed with a newline first so the new event stays parseable.
 * @param {string} root
 * @param {object} entry
 * @returns {{warnings: string[], bytes: number}}
 */
export function appendLine(root, entry) {
  const file = journalPath(root)
  const { text, warnings } = encodeLine(entry)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const prefix = endsWithNewline(file) ? '' : '\n'
  if (prefix.length > 0) warnings.push(t('journal.line.unterminated'))
  try {
    fs.appendFileSync(file, prefix + text + '\n', 'utf8')
  } catch (error) {
    const wrapped = new StudyError(
      CODES.CORRUPT_JSON,
      t('journal.write.failed', {
        code: error && error.code ? error.code : t('storage.error.unknown'),
      }),
      { hint: t('journal.write.failed.hint') },
    )
    wrapped.cause = error
    throw wrapped
  }
  return { warnings, bytes: byteLength(text) + 1 }
}

/**
 * Create an empty ledger if it does not exist yet.
 * @param {string} root
 */
export function ensureLedger(root) {
  const file = journalPath(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (!fs.existsSync(file)) fs.writeFileSync(file, '', 'utf8')
}

/**
 * @param {string} root
 * @returns {Iterable<string>}
 */
export function* iterLines(root) {
  const file = journalPath(root)
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return
    throw error
  }
  for (const line of text.split('\n')) {
    if (line.trim().length > 0) yield line
  }
}

/**
 * Read the ledger, newest last. Bad lines are skipped with a warning and the
 * file is never rewritten: a ledger that rewrites itself cannot be trusted.
 * @param {string} root
 * @param {number} [limit]
 * @returns {{entries: object[], warnings: string[], total: number}}
 */
export function readLines(root, limit = LIMITS.journalKeep) {
  const warnings = []
  const entries = []
  let total = 0
  let skipped = 0
  for (const line of iterLines(root)) {
    total += 1
    try {
      const parsed = JSON.parse(line)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        skipped += 1
        continue
      }
      entries.push(parsed)
    } catch {
      skipped += 1
    }
  }
  if (skipped > 0) warnings.push(t('journal.lines.skipped', { count: skipped }))
  const tail = Number.isInteger(limit) && limit > 0 ? entries.slice(-limit) : entries
  return { entries: tail, warnings, total }
}

/**
 * The last `limit` entries, oldest first.
 * @param {string} root
 * @param {number} [limit]
 * @returns {{entries: object[], warnings: string[], total: number}}
 */
export function readTail(root, limit = 30) {
  return readLines(root, limit)
}

/**
 * @param {object} entry
 * @returns {string} a one-line human summary of a ledger entry
 */
export function summarizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return ''
  const at = typeof entry.at === 'string' ? entry.at.slice(0, 10) : ''
  const when = at === today() ? '' : `${at} `
  const unit = typeof entry.unit === 'string' && entry.unit.length > 0 ? ` · ${entry.unit}` : ''
  return `${when}${entry.event ?? ''}${unit}`
}

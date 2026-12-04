/**
 * The data vocabulary: refusal codes, limits, local-time helpers, and strict
 * readers for every file this plugin stores.
 *
 * Readers are deliberately strict. A file that does not match the schema fails
 * with `STUDY_E_CORRUPT_JSON` instead of falling back to an empty object: a
 * silent fallback would let the next write overwrite real notes with nothing.
 * Fields that are merely unknown are dropped with a warning and never written
 * back, so a hand-edited file cannot smuggle extra state into the store.
 * @module dsh-self-study/schema
 */

import { t } from './i18n.js'
import { POSTURES, TONES, isDateString, isPosture, isTone } from './stance.js'

/** Only `2` is understood. Version 1 belongs to the archived v1 plugin. */
export const SCHEMA_VERSION = 2

/**
 * The 22 refusal codes, frozen by SPEC.md. Nothing else may be thrown.
 *
 * Two additions, both ruled by the lead (2026-12-04) and tracked as SPEC deltas:
 * `INPUT_INVALID` for `close` without a sessionId and no open session, and
 * `TOUCH_MATERIAL_MISSING` for citing/touching a material that is not there
 * (ARCH §13.1: a missing `materialId` must not silently create one).
 */
export const CODES = {
  LEGACY_DATA: 'STUDY_E_LEGACY_DATA',
  MINUTES_REQUIRED: 'STUDY_E_MINUTES_REQUIRED',
  MINUTES_RANGE: 'STUDY_E_MINUTES_RANGE',
  TONE_UNKNOWN: 'STUDY_E_TONE_UNKNOWN',
  DEP_MISSING: 'STUDY_E_DEP_MISSING',
  DEP_CYCLE: 'STUDY_E_DEP_CYCLE',
  UNIT_NOT_FOUND: 'STUDY_E_UNIT_NOT_FOUND',
  SUBJECT_NOT_FOUND: 'STUDY_E_SUBJECT_NOT_FOUND',
  ARCHIVED: 'STUDY_E_ARCHIVED',
  TWO_ROUNDS_SAME_DAY: 'STUDY_E_TWO_ROUNDS_SAME_DAY',
  EXPLAIN_MAX_PROBES: 'STUDY_E_EXPLAIN_MAX_PROBES',
  PATH_TRAVERSAL: 'STUDY_E_PATH_TRAVERSAL',
  CONCURRENT_WRITE: 'STUDY_E_CONCURRENT_WRITE',
  SCHEDULE: 'STUDY_E_SCHEDULE',
  PERCENT_DISPLAY: 'STUDY_E_PERCENT_DISPLAY',
  UNITS_LIMIT: 'STUDY_E_UNITS_LIMIT',
  EXPORT_CONFLICT: 'STUDY_E_EXPORT_CONFLICT',
  CORRUPT_JSON: 'STUDY_E_CORRUPT_JSON',
  SCHEMA_VERSION: 'STUDY_E_SCHEMA_VERSION',
  NOTE_INCOMPLETE: 'STUDY_E_NOTE_INCOMPLETE',
  SUBJECT_REQUIRED: 'STUDY_E_SUBJECT_REQUIRED',
  SECTION_UNKNOWN: 'STUDY_E_SECTION_UNKNOWN',
  INPUT_INVALID: 'STUDY_E_INPUT_INVALID',
  TOUCH_MATERIAL_MISSING: 'STUDY_E_TOUCH_MATERIAL_MISSING',
  SCHEMA_NEWER: 'STUDY_E_SCHEMA_NEWER',
}

/**
 * One refusal: a stable code from {@link CODES}, a short sentence in the learner's
 * language, and an optional next step. Never carries an absolute path.
 */
export class StudyError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{hint?: string, data?: object}} [options]
   */
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'StudyError'
    this.code = code
    if (typeof options.hint === 'string' && options.hint.length > 0) this.hint = options.hint
    if (options.data !== undefined) this.data = options.data
  }
}

/**
 * @param {string} code
 * @param {string} message
 * @param {string} [hint]
 * @param {object} [data]
 */
export function fail(code, message, hint, data) {
  throw new StudyError(code, message, hint === undefined ? {} : { hint, data })
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isStudyError(error) {
  return error instanceof StudyError
}

/** Hard ceilings from ARCHITECTURE §3.12. */
export const LIMITS = {
  subjects: 50,
  units: 200,
  conceptsPerUnit: 12,
  dependsPerUnit: 20,
  materialsPerUnit: 50,
  evidenceItems: 8,
  cardsPerSubject: 500,
  explainVersions: 200,
  graphNodes: 80,
  journalKeep: 5000,
  journalLine: 4096,
  journalPayload: 2048,
}

/** Unit estimates, not session length. */
export const UNIT_MINUTES = { min: 10, max: 60, default: 25 }

/** Session length, always given by the learner. */
export const SESSION_MINUTES = { min: 5, max: 120 }

/** Field widths. */
export const TEXT_LIMITS = {
  title: 120,
  goal: 500,
  baseline: 500,
  evidenceItem: 200,
  block: 60,
  kind: 20,
  criteria: 200,
  concept: 80,
  prompt: 300,
  answer: 500,
  note: 500,
  where: 200,
  url: 500,
  locator: 200,
  reason: 200,
  lastLine: 500,
}

/** Fields that must never be persisted: they encode a school, not a learner. */
export const FORBIDDEN_FIELDS = [
  'user_id', 'userId', 'owner', 'role', 'roles', 'permission', 'permissions',
  'score', 'scores', 'streak', 'streakDays', 'rank', 'leaderboard',
  'defaultMinutes', 'minutesPerDay', 'daysPerWeek', 'dailyTarget',
]

export const UNIT_STATUSES = ['todo', 'doing', 'done', 'skipped']
export const SUBJECT_STATUSES = ['active', 'archived']
export const RESUME_STEPS = ['locate', 'read', 'explain', 'quiz', 'note', 'chat', 'close', 'closed']
export const CARD_SOURCES = ['quiz', 'explain', 'checkup', 'manual', 'unclear', 'points']
// Stage 5 (ARCH §15.4.1): only these four sources are born from a unit's
// `concepts`, so their `concept` must be a non-empty string on write.
export const CARD_CONCEPT_SOURCES = ['quiz', 'explain', 'checkup', 'manual']
export const CARD_RESULTS = ['pass', 'fail', 'skip']
export const MATERIAL_KINDS = ['regulation', 'book', 'paper', 'course', 'article', 'other']
export const MATERIAL_STATUSES = ['unread', 'read', 'used']
export const FRESHNESS = ['none', '6m', '5y']
export const NODE_STATES = ['solid', 'shaky', 'met', 'unseen']

// ---------------------------------------------------------------------------
// Time: local calendar, never UTC day boundaries
// ---------------------------------------------------------------------------

const pad2 = value => String(Math.abs(value)).padStart(2, '0')

/**
 * Local ISO-8601 timestamp with offset, e.g. `2026-12-04T21:10:00+08:00`.
 * Local time is deliberate: a study log is read by a human in their own zone.
 * @param {Date} [date]
 * @returns {string}
 */
export function nowIso(date = new Date()) {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const hours = pad2(Math.floor(Math.abs(offset) / 60))
  const minutes = pad2(Math.abs(offset) % 60)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
    + `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    + `${sign}${hours}:${minutes}`
}

/**
 * Local `YYYY-MM-DD`; the unit review scheduling counts in local days.
 * @param {Date} [date]
 * @returns {string}
 */
export function today(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/**
 * True for a real `YYYY-MM-DD` calendar date.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDate(value) {
  return isDateString(value)
}

/**
 * @param {string} date local `YYYY-MM-DD`
 * @param {number} days
 * @returns {string}
 */
export function addDays(date, days) {
  const [year, month, day] = String(date).split('-').map(Number)
  const probe = new Date(year, month - 1, day + days)
  return today(probe)
}

/**
 * Whole local days from `from` to `to` (negative when `to` is earlier).
 * @param {string} from
 * @param {string} to
 * @returns {number}
 */
export function daysBetween(from, to) {
  const [ay, am, ad] = String(from).split('-').map(Number)
  const [by, bm, bd] = String(to).split('-').map(Number)
  const left = Date.UTC(ay, am - 1, ad)
  const right = Date.UTC(by, bm - 1, bd)
  return Math.round((right - left) / 86_400_000)
}

/**
 * `今天 / 昨天 / 11-28` in the current language: a date as a person says it,
 * with no day count.
 * @param {string|null} date
 * @param {string} [on]
 * @returns {string}
 */
export function humanDate(date, on = today()) {
  if (typeof date !== 'string' || date.length < 10) return ''
  const day = date.slice(0, 10)
  if (day === on) return t('schema.human.today')
  if (day === addDays(on, -1)) return t('schema.human.yesterday')
  return `${day.slice(5, 7)}-${day.slice(8, 10)}`
}

// ---------------------------------------------------------------------------
// Ids and paths
// ---------------------------------------------------------------------------

export const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidId(value) {
  return typeof value === 'string' && ID_RE.test(value)
}

/**
 * Ids become directory names, so anything that could escape the root is
 * refused before it is joined into a path.
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
export function assertId(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    fail(CODES.PATH_TRAVERSAL, t('schema.id.missing', { label }), t('schema.id.missing.hint'))
  }
  if (!ID_RE.test(value)) {
    fail(
      CODES.PATH_TRAVERSAL,
      t('schema.id.invalid', { label, value: JSON.stringify(value.slice(0, 60)) }),
      t('schema.id.invalid.hint'),
    )
  }
  return value
}

/**
 * @param {string} value
 * @returns {string} a stable slug usable as one path segment
 */
export function slug(value) {
  const text = typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : ''
  const cleaned = text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  if (cleaned.length > 0) return cleaned.slice(0, 40)
  let hash = 0
  for (const char of text) hash = (hash * 31 + char.codePointAt(0)) % 0xffffffff
  return `c${hash.toString(16).padStart(6, '0')}`
}

// ---------------------------------------------------------------------------
// Forbidden fields
// ---------------------------------------------------------------------------

/**
 * Refuse a persisted object that carries a field this product bans.
 * @param {unknown} value
 * @param {string} label
 * @param {string[]} [path]
 */
export function assertNoForbiddenFields(value, label, path = []) {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) assertNoForbiddenFields(item, label, path)
    return
  }
  for (const [key, inner] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.includes(key)) {
      const at = [...path, key].join('.')
      fail(
        CODES.CORRUPT_JSON,
        t('schema.field.forbidden', { label, field: at }),
        t('schema.field.forbidden.hint'),
      )
    }
    assertNoForbiddenFields(inner, label, [...path, key])
  }
}

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * @param {string} label relative file name, e.g. `subjects/logic/units.json`
 * @param {string} field
 * @param {string} expected
 */
function corrupt(label, field, expected) {
  fail(
    CODES.CORRUPT_JSON,
    t('schema.corrupt', { label, field, expected }),
    t('schema.corrupt.hint'),
  )
}

/**
 * @param {unknown} raw
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
function asObject(raw, label) {
  if (!isPlainObject(raw)) {
    fail(CODES.CORRUPT_JSON, t('schema.not_object', { label }), t('schema.not_object.hint'))
  }
  return raw
}

/**
 * @param {unknown} raw
 * @param {string} label
 * @param {string} fallbackVersion
 */
function checkVersion(raw, label, fallbackVersion = SCHEMA_VERSION) {
  const version = raw.schemaVersion
  if (version === undefined) {
    fail(CODES.CORRUPT_JSON, t('schema.version.missing', { label }), t('schema.version.missing.hint'))
  }
  if (version !== fallbackVersion) {
    fail(
      CODES.SCHEMA_VERSION,
      t('schema.version.mismatch', {
        label,
        version: JSON.stringify(version),
        expected: fallbackVersion,
      }),
      t('schema.version.mismatch.hint'),
    )
  }
}

/**
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {{fallback?: any, max?: number, allowEmpty?: boolean, required?: boolean}} [options]
 * @returns {string}
 */
function readString(source, key, label, options = {}) {
  const { fallback, max, allowEmpty = true, required = false } = options
  const value = source[key]
  if (value === undefined || value === null) {
    if (required) corrupt(label, key, t('schema.expect.text'))
    return fallback
  }
  if (typeof value !== 'string') corrupt(label, key, t('schema.expect.text'))
  if (!allowEmpty && value.trim().length === 0) corrupt(label, key, t('schema.expect.non_empty'))
  if (typeof max === 'number' && value.length > max) {
    corrupt(label, key, t('schema.expect.max_chars', { max }))
  }
  return value
}

/**
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {{fallback?: number|null, min?: number, max?: number, nullable?: boolean}} [options]
 * @returns {number|null}
 */
function readInt(source, key, label, options = {}) {
  const { fallback, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY, nullable = false } = options
  const value = source[key]
  if (value === undefined || value === null) {
    if (nullable) return null
    return fallback
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) corrupt(label, key, t('schema.expect.int'))
  if (value < min || value > max) corrupt(label, key, t('schema.expect.int_range', { min, max }))
  return value
}

/**
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {boolean} fallback
 * @returns {boolean}
 */
function readBool(source, key, label, fallback) {
  const value = source[key]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'boolean') corrupt(label, key, t('schema.expect.bool'))
  return value
}

/**
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {{nullable?: boolean, fallback?: string|null}} [options]
 * @returns {string|null}
 */
function readDate(source, key, label, options = {}) {
  const { nullable = false, fallback = null } = options
  const value = source[key]
  if (value === undefined || value === null) {
    if (nullable) return null
    return fallback
  }
  if (!isDateString(value)) corrupt(label, key, t('schema.expect.date'))
  return value
}

/**
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {{maxItems?: number, itemMax?: number, dedupe?: boolean}} [options]
 * @returns {string[]}
 */
function readStringArray(source, key, label, options = {}) {
  const { maxItems, itemMax, dedupe = false } = options
  const value = source[key]
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) corrupt(label, key, t('schema.expect.string_array'))
  if (typeof maxItems === 'number' && value.length > maxItems) {
    corrupt(label, key, t('schema.expect.max_items', { max: maxItems }))
  }
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') corrupt(label, key, t('schema.expect.string_array'))
    if (typeof itemMax === 'number' && item.length > itemMax) {
      corrupt(label, t('schema.field.item_of', { key }), t('schema.expect.max_chars', { max: itemMax }))
    }
    if (dedupe && out.includes(item)) continue
    out.push(item)
  }
  return out
}

/**
 * Stage 5 (ARCH §15.4.5): resume snapshots (`notePoints`, `lastClose.cards`)
 * read tolerantly — a hand-edited file loses the odd item, never the session.
 * @param {unknown} value
 * @param {number} maxItems
 * @returns {{list: string[], dropped: number}}
 */
function readTolerantStringList(value, maxItems) {
  if (value === undefined || value === null) return { list: [], dropped: 0 }
  if (!Array.isArray(value)) return { list: [], dropped: 1 }
  /** @type {string[]} */
  const list = []
  let dropped = 0
  for (const item of value) {
    if (typeof item !== 'string' || list.length >= maxItems) {
      dropped += 1
      continue
    }
    list.push(item)
  }
  return { list, dropped }
}

/**
 * Warn (never throw) about keys this plugin does not store.
 * @param {Record<string, unknown>} source
 * @param {readonly string[]} allowed
 * @param {string} label
 * @param {string[]} warnings
 */
function dropUnknown(source, allowed, label, warnings) {
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) warnings.push(t('schema.unknown_field', { label, key }))
  }
}

/**
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {readonly string[]} allowed
 * @param {string} fallback
 * @returns {string}
 */
function readEnum(source, key, label, allowed, fallback) {
  const value = source[key]
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string' || !allowed.includes(value)) {
    corrupt(label, key, t('schema.expect.one_of', { options: allowed.join(' / ') }))
  }
  return value
}

/**
 * Stage 5 (ARCH §15.4.1): `cards.source` reads permissively. A missing or
 * unknown value degrades to `manual` with a warning, never a corrupt file —
 * a card is still a card even if a newer build invented a source.
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {string[]} warnings
 * @returns {string}
 */
function readCardSource(source, key, label, warnings) {
  const value = source[key]
  if (value === undefined || value === null) return 'manual'
  if (typeof value !== 'string') corrupt(label, key, t('schema.expect.one_of', { options: CARD_SOURCES.join(' / ') }))
  if (!CARD_SOURCES.includes(value)) {
    warnings.push(t('schema.card.source_unknown', { value }))
    return 'manual'
  }
  return value
}

/**
 * Stage 5 (ARCH §15.4.1): `cards.concept` may be `null` for cards born from a
 * note point or an unclear answer. Any other field keeps `readString`'s strict
 * "text or absent" rule.
 * @param {Record<string, unknown>} source
 * @param {string} key
 * @param {string} label
 * @param {{max?: number}} [options]
 * @returns {string|null}
 */
function readNullableString(source, key, label, options = {}) {
  const { max } = options
  const value = source[key]
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') corrupt(label, key, t('schema.expect.text_or_null'))
  if (typeof max === 'number' && value.length > max) {
    corrupt(label, key, t('schema.expect.max_chars', { max }))
  }
  return value
}

// ---------------------------------------------------------------------------
// Fresh values
// ---------------------------------------------------------------------------

/** @returns {object} */
export function emptyIndex() {
  return {
    schemaVersion: SCHEMA_VERSION,
    rev: 0,
    updatedAt: nowIso(),
    subjects: [],
    exportHash: null,
    reportHash: null,
    reportSubject: null,
  }
}

/** @param {object} unit @returns {object} */
export function emptyUnits() {
  return { schemaVersion: SCHEMA_VERSION, rev: 0, updatedAt: nowIso(), units: [] }
}

/** @returns {object} */
export function emptyResume() {
  return {
    schemaVersion: SCHEMA_VERSION,
    rev: 0,
    sessionId: null,
    unit: null,
    step: 'locate',
    lastLine: '',
    minutes: 0,
    status: 'closed',
    plan: [],
    openedAt: null,
    closedAt: null,
    lastClose: null,
    explain: null,
    checkup: null,
    notePoints: [],
  }
}

/** @returns {object} */
export function emptyCards() {
  return { schemaVersion: SCHEMA_VERSION, rev: 0, updatedAt: nowIso(), cards: [], queue: null }
}

/**
 * The one knowledge-cache shape (ARCHITECTURE §3.7). Scaffold never writes it.
 * @param {string} subject
 * @returns {object}
 */
export function emptyKnowledge(subject) {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: null,
    subject,
    sourceRev: { units: 0, noteMtime: null, explainCount: 0, journalLines: 0 },
    nodes: [],
    edges: [],
    truncated: false,
    dropped: 0,
  }
}

/**
 * @param {object} input
 * @returns {object}
 */
export function makeSubject(input) {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: input.id,
    title: input.title,
    stance: input.stance ?? 'build',
    status: input.status ?? 'active',
    goal: input.goal ?? '',
    baseline: input.baseline ?? '',
    evidence: Array.isArray(input.evidence) ? [...input.evidence] : [],
    deadline: input.deadline ?? null,
    frozen: input.frozen === true,
    tone: input.tone,
    checkupAfterDays: input.checkupAfterDays ?? 7,
    materials: [],
    quiz: { date: '', rounds: 0 },
    lastStudiedAt: null,
    createdAt: input.createdAt ?? nowIso(),
    updatedAt: input.updatedAt ?? nowIso(),
    rev: input.rev ?? 0,
  }
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

/**
 * @param {string} kind
 * @returns {'none'|'6m'|'5y'}
 */
export function materialFreshness(kind) {
  if (kind === 'regulation') return '6m'
  if (kind === 'book') return '5y'
  return 'none'
}

/**
 * When a source goes stale. `null` for material that does not expire.
 * @param {string} kind
 * @param {string} touchedAt local `YYYY-MM-DD` or timestamp
 * @returns {string|null}
 */
export function materialExpiry(kind, touchedAt) {
  const freshness = materialFreshness(kind)
  if (freshness === 'none') return null
  const [year, month, day] = String(touchedAt).slice(0, 10).split('-').map(Number)
  const months = freshness === '6m' ? 6 : 60
  const probe = new Date(year, month - 1 + months, day)
  return today(probe)
}

/**
 * Stage 3 (ARCH §13.1.4): expiry is derived from `freshness` + `lastCheckedAt`.
 *
 * `6m`/`5y` are six and sixty calendar months; `none` never expires. The date
 * is derived on every read, never stored — that keeps `materials.json` the one
 * truth and lets a touch reset the clock without a migration.
 * @param {'none'|'6m'|'5y'} freshness
 * @param {string} lastCheckedAt ISO timestamp (or date)
 * @returns {string|null} local `YYYY-MM-DD`, or null
 */
export function materialExpiryFor(freshness, lastCheckedAt) {
  if (freshness === 'none') return null
  const [year, month, day] = String(lastCheckedAt).slice(0, 10).split('-').map(Number)
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  const months = freshness === '6m' ? 6 : 60
  return today(new Date(year, month - 1 + months, day))
}

/**
 * @param {'none'|'6m'|'5y'} freshness
 * @param {string} lastCheckedAt
 * @param {string} [on] local `YYYY-MM-DD`
 * @returns {boolean}
 */
export function materialExpired(freshness, lastCheckedAt, on = today()) {
  const expiresAt = materialExpiryFor(freshness, lastCheckedAt)
  return expiresAt !== null && on >= expiresAt
}

/**
 * The display shape of one material (`study_status.subject` / export).
 *
 * `citedUnits` keeps unit ids because data consumers need them; the text
 * renderer never prints them (ARCH §13.1.4).
 * @param {object} material
 * @param {string} [on] local `YYYY-MM-DD`
 * @returns {{id: string, title: string, kind: string, freshness: string, lastCheckedAt: string, expiresAt: string|null, expired: boolean, citedUnits: string[]}}
 */
export function materialLine(material, on = today()) {
  const freshness = FRESHNESS.includes(material.freshness) ? material.freshness : materialFreshness(material.kind)
  const lastCheckedAt = typeof material.lastCheckedAt === 'string' ? material.lastCheckedAt : nowIso()
  const expiresAt = materialExpiryFor(freshness, lastCheckedAt)
  return {
    id: material.id,
    title: material.title,
    kind: material.kind,
    freshness,
    lastCheckedAt,
    expiresAt,
    expired: expiresAt !== null && on >= expiresAt,
    citedUnits: Array.isArray(material.cited) ? [...new Set(material.cited.map(cite => cite.unitId))] : [],
  }
}

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

/** @type {readonly string[]} */
const INDEX_KEYS = ['schemaVersion', 'rev', 'updatedAt', 'subjects', 'exportHash', 'reportHash', 'reportSubject']
// Stage 3 (ARCH §13.4.3): an archived subject is flagged in the index too, so
// the overview can skip it without parsing every subject directory.
const SUBJECT_REF_KEYS = ['id', 'title', 'createdAt', 'lastTouchedAt', 'status', 'archivedAt']
const SUBJECT_KEYS = [
  'schemaVersion', 'id', 'title', 'stance', 'status', 'goal', 'baseline', 'evidence',
  'deadline', 'frozen', 'tone', 'checkupAfterDays', 'materials', 'quiz',
  'lastStudiedAt', 'createdAt', 'updatedAt', 'rev', 'archivedAt',
]
// Stage 1–2 shape of a material (kept for migration reads only).
const MATERIAL_KEYS = [
  'id', 'title', 'kind', 'where', 'url', 'note', 'addedAt', 'touchedAt',
  'status', 'freshness', 'locator', 'expiresAt',
]
// Stage 3 shape (ARCH §13.1.1) — `materials.json` is the one truth.
const MATERIAL_V3_KEYS = ['id', 'title', 'kind', 'where', 'url', 'note', 'freshness', 'addedAt', 'lastCheckedAt', 'cited']
const CITE_KEYS = ['unitId', 'readTo', 'at']
const UNITS_KEYS = ['schemaVersion', 'rev', 'updatedAt', 'units']
const UNIT_KEYS = [
  'id', 'title', 'kind', 'block', 'minutes', 'dependsOn', 'concepts', 'criteria',
  'hasOutput', 'materials', 'status', 'createdAt', 'updatedAt',
]
const RESUME_KEYS = [
  'schemaVersion', 'rev', 'sessionId', 'unit', 'step', 'lastLine', 'minutes',
  'status', 'plan', 'openedAt', 'closedAt', 'lastClose', 'explain', 'checkup',
  'notePoints',
]
const PLAN_ITEM_KEYS = ['unitId', 'title', 'minutes', 'partial', 'kind']
const CLOSE_KEYS = [
  'sessionId', 'key', 'at', 'resultRev', 'summary', 'unitVerdict', 'nextUnit',
  'next', 'journalLine', 'cards',
]
const EXPLAIN_KEYS = [
  'unit', 'probeCount', 'active', 'mustRestate', 'degraded', 'lastReaction',
  'pendingUnclear', 'updatedAt',
]
const CHECKUP_KEYS = ['date', 'required', 'disposition']
const CARDS_KEYS = ['schemaVersion', 'rev', 'updatedAt', 'cards', 'queue']
const CARD_KEYS = [
  'id', 'unitId', 'concept', 'prompt', 'answer', 'source', 'due', 'intervalDays',
  'lapses', 'createdAt', 'lastReviewedAt', 'lastResult', 'skippedOn', 'retired',
]
const QUEUE_KEYS = ['date', 'minutes', 'today', 'backlog']
const KNOWLEDGE_KEYS = ['schemaVersion', 'generatedAt', 'subject', 'sourceRev', 'nodes', 'edges', 'truncated', 'dropped']
const SOURCE_REV_KEYS = ['units', 'noteMtime', 'explainCount', 'journalLines']
const NODE_KEYS = ['id', 'label', 'unit', 'unitTitle', 'kind', 'state', 'weight', 'subject']
const EDGE_KEYS = ['from', 'to', 'kind']

/**
 * @param {unknown} raw
 * @returns {{index: object, warnings: string[]}}
 */
export function validateIndex(raw) {
  const label = 'index.json'
  const source = asObject(raw, label)
  assertNoForbiddenFields(source, label)
  checkVersion(source, label)
  /** @type {string[]} */
  const warnings = []
  dropUnknown(source, INDEX_KEYS, label, warnings)
  const subjects = source.subjects
  if (!Array.isArray(subjects)) corrupt(label, 'subjects', t('schema.expect.array'))
  if (subjects.length > LIMITS.subjects) {
    corrupt(label, 'subjects', t('schema.expect.max_subjects', { max: LIMITS.subjects }))
  }
  const list = []
  for (const entry of subjects) {
    if (!isPlainObject(entry)) corrupt(label, 'subjects[]', t('schema.expect.object'))
    dropUnknown(entry, SUBJECT_REF_KEYS, label, warnings)
    const id = assertId(entry.id, t('schema.label.subject_id_in', { label }))
    const title = readString(entry, 'title', label, { required: true, max: TEXT_LIMITS.title })
    const createdAt = readString(entry, 'createdAt', label, { fallback: nowIso() })
    let lastTouchedAt = readString(entry, 'lastTouchedAt', label, { fallback: null })
    if (lastTouchedAt === null) {
      lastTouchedAt = createdAt
      warnings.push(t('schema.index.defaulted', { id }))
    }
    list.push({
      id,
      title,
      createdAt,
      lastTouchedAt,
      status: readEnum(entry, 'status', label, SUBJECT_STATUSES, 'active'),
      archivedAt: readDate(entry, 'archivedAt', label, { nullable: true }),
    })
  }
  return {
    index: {
      schemaVersion: SCHEMA_VERSION,
      rev: readInt(source, 'rev', label, { fallback: 0, min: 0 }),
      updatedAt: readString(source, 'updatedAt', label, { fallback: nowIso() }),
      subjects: list,
      exportHash: readString(source, 'exportHash', label, { fallback: null }),
      reportHash: readString(source, 'reportHash', label, { fallback: null }),
      reportSubject: readString(source, 'reportSubject', label, { fallback: null }),
    },
    warnings,
  }
}

/**
 * @param {Record<string, unknown>} entry
 * @param {string} label
 * @param {string[]} warnings
 * @returns {object}
 */
function readMaterial(entry, label, warnings) {
  dropUnknown(entry, MATERIAL_KEYS, label, warnings)
  const kind = readEnum(entry, 'kind', label, MATERIAL_KINDS, 'other')
  return {
    id: readString(entry, 'id', label, { required: true, max: 40 }),
    title: readString(entry, 'title', label, { required: true, max: 200 }),
    kind,
    where: readString(entry, 'where', label, { fallback: '', max: TEXT_LIMITS.where }),
    url: readString(entry, 'url', label, { fallback: '', max: TEXT_LIMITS.url }),
    note: readString(entry, 'note', label, { fallback: '', max: TEXT_LIMITS.note }),
    addedAt: readString(entry, 'addedAt', label, { fallback: nowIso() }),
    touchedAt: readString(entry, 'touchedAt', label, { fallback: nowIso() }),
    status: readEnum(entry, 'status', label, MATERIAL_STATUSES, 'unread'),
    freshness: readEnum(entry, 'freshness', label, FRESHNESS, materialFreshness(kind)),
    locator: readString(entry, 'locator', label, { fallback: '', max: TEXT_LIMITS.locator }),
    expiresAt: readDate(entry, 'expiresAt', label, { nullable: true }),
  }
}

/**
 * @param {unknown} raw
 * @returns {{subject: object, warnings: string[]}}
 */
export function validateSubject(raw) {
  const source = asObject(raw, 'subject.json')
  assertNoForbiddenFields(source, 'subject.json')
  checkVersion(source, 'subject.json')
  const label = 'subject.json'
  /** @type {string[]} */
  const warnings = []
  dropUnknown(source, SUBJECT_KEYS, label, warnings)
  const id = assertId(source.id, t('schema.label.subject_id_in', { label }))
  const tone = source.tone
  if (typeof tone !== 'string' || !isTone(tone)) {
    fail(
      CODES.TONE_UNKNOWN,
      t('schema.tone.unknown', { label, tones: TONES.join(' / ') }),
      t('schema.tone.unknown.hint'),
    )
  }
  const materials = Array.isArray(source.materials) ? source.materials : []
  if (!Array.isArray(source.materials) && source.materials !== undefined && source.materials !== null) {
    corrupt(label, 'materials', t('schema.expect.array'))
  }
  const quiz = isPlainObject(source.quiz) ? source.quiz : {}
  if (source.quiz !== undefined && source.quiz !== null && !isPlainObject(source.quiz)) {
    corrupt(label, 'quiz', t('schema.expect.object'))
  }
  return {
    subject: {
      schemaVersion: SCHEMA_VERSION,
      id,
      title: readString(source, 'title', label, { required: true, max: TEXT_LIMITS.title }),
      stance: readEnum(source, 'stance', label, POSTURES, 'build'),
      status: readEnum(source, 'status', label, SUBJECT_STATUSES, 'active'),
      goal: readString(source, 'goal', label, { fallback: '', max: TEXT_LIMITS.goal }),
      baseline: readString(source, 'baseline', label, { fallback: '', max: TEXT_LIMITS.baseline }),
      evidence: readStringArray(source, 'evidence', label, { maxItems: LIMITS.evidenceItems, itemMax: TEXT_LIMITS.evidenceItem }),
      deadline: readDate(source, 'deadline', label, { nullable: true }),
      frozen: readBool(source, 'frozen', label, false),
      tone,
      checkupAfterDays: readInt(source, 'checkupAfterDays', label, { fallback: 7, min: 1, max: 365 }),
      materials: materials.map(entry => (isPlainObject(entry)
        ? readMaterial(entry, label, warnings)
        : corrupt(label, 'materials[]', t('schema.expect.object')))),
      quiz: {
        date: typeof quiz.date === 'string' ? quiz.date : '',
        rounds: Number.isInteger(quiz.rounds) && quiz.rounds >= 0 ? quiz.rounds : 0,
      },
      lastStudiedAt: readString(source, 'lastStudiedAt', label, { fallback: null }),
      createdAt: readString(source, 'createdAt', label, { fallback: nowIso() }),
      updatedAt: readString(source, 'updatedAt', label, { fallback: nowIso() }),
      rev: readInt(source, 'rev', label, { fallback: 0, min: 0 }),
      archivedAt: readDate(source, 'archivedAt', label, { nullable: true }),
    },
    warnings,
  }
}

/**
 * One stage-3 material (ARCH §13.1.1). Older `status`/`locator`/`expiresAt`
 * fields are dropped on read: the file is the truth and they are derived now.
 * @param {Record<string, unknown>} entry
 * @param {string} label
 * @param {string[]} warnings
 * @returns {object}
 */
function readMaterialV3(entry, label, warnings) {
  dropUnknown(entry, MATERIAL_V3_KEYS, label, warnings)
  const id = readString(entry, 'id', label, { required: true, max: 40 })
  if (!/^mat-[0-9a-f]{8}$/.test(id)) {
    corrupt(label, 'materials[].id', t('schema.expect.material_id'))
  }
  const kind = readEnum(entry, 'kind', label, MATERIAL_KINDS, 'other')
  const cited = []
  if (entry.cited !== undefined && entry.cited !== null) {
    if (!Array.isArray(entry.cited)) corrupt(label, 'materials[].cited', t('schema.expect.array'))
    for (const cite of entry.cited) {
      if (!isPlainObject(cite)) corrupt(label, 'materials[].cited[]', t('schema.expect.object'))
      dropUnknown(cite, CITE_KEYS, label, warnings)
      cited.push({
        unitId: assertId(cite.unitId, t('schema.label.cited_unit_id_in', { label })),
        readTo: readString(cite, 'readTo', label, { fallback: '', max: TEXT_LIMITS.where }),
        at: readString(cite, 'at', label, { fallback: nowIso() }),
      })
    }
  }
  const freshness = readEnum(entry, 'freshness', label, FRESHNESS, materialFreshness(kind))
  const addedAt = readString(entry, 'addedAt', label, { fallback: nowIso() })
  return {
    id,
    title: readString(entry, 'title', label, { required: true, max: 200 }),
    kind,
    where: readString(entry, 'where', label, { fallback: '', max: TEXT_LIMITS.where }),
    url: readString(entry, 'url', label, { fallback: '', max: TEXT_LIMITS.url }),
    note: readString(entry, 'note', label, { fallback: '', max: TEXT_LIMITS.note }),
    freshness,
    addedAt,
    lastCheckedAt: readString(entry, 'lastCheckedAt', label, { fallback: addedAt }),
    cited,
  }
}

/**
 * `materials.json` (ARCH §13.1.1). A missing file is not an error; the caller
 * decides whether to migrate `subject.materials` first.
 * @param {unknown} raw
 * @returns {{materials: {schemaVersion: 2, materials: object[]}, warnings: string[]}}
 */
export function validateMaterials(raw) {
  const label = 'materials.json'
  const source = asObject(raw, label)
  assertNoForbiddenFields(source, label)
  checkVersion(source, label)
  /** @type {string[]} */
  const warnings = []
  dropUnknown(source, ['schemaVersion', 'materials'], label, warnings)
  if (!Array.isArray(source.materials)) corrupt(label, 'materials', t('schema.expect.array'))
  const list = []
  const ids = new Set()
  const titles = new Set()
  for (const entry of source.materials) {
    if (!isPlainObject(entry)) corrupt(label, 'materials[]', t('schema.expect.object'))
    const material = readMaterialV3(entry, label, warnings)
    if (ids.has(material.id)) {
      corrupt(label, 'materials[].id', t('schema.expect.unique', { id: material.id }))
    }
    ids.add(material.id)
    const titleKey = material.title.trim().replace(/\s+/g, ' ')
    if (titles.has(titleKey)) {
      warnings.push(t('schema.material.duplicate_title', { title: material.title }))
    }
    titles.add(titleKey)
    list.push(material)
  }
  if (list.length > 500) corrupt(label, 'materials', t('schema.expect.max_materials'))
  return { materials: { schemaVersion: SCHEMA_VERSION, materials: list }, warnings }
}

/**
 * @param {unknown} raw
 * @returns {{units: object, warnings: string[]}}
 */
export function validateUnits(raw) {
  const source = asObject(raw, 'units.json')
  assertNoForbiddenFields(source, 'units.json')
  checkVersion(source, 'units.json')
  const label = 'units.json'
  /** @type {string[]} */
  const warnings = []
  dropUnknown(source, UNITS_KEYS, label, warnings)
  const list = source.units
  if (!Array.isArray(list)) corrupt(label, 'units', t('schema.expect.array'))
  if (list.length > LIMITS.units) {
    corrupt(label, 'units', t('schema.expect.max_units', { max: LIMITS.units }))
  }
  const units = []
  const seen = new Set()
  for (const entry of list) {
    if (!isPlainObject(entry)) corrupt(label, 'units[]', t('schema.expect.object'))
    dropUnknown(entry, UNIT_KEYS, label, warnings)
    const id = assertId(entry.id, t('schema.label.unit_id_in', { label }))
    if (seen.has(id)) corrupt(label, 'units[].id', t('schema.expect.unique_id', { id }))
    seen.add(id)
    units.push({
      id,
      title: readString(entry, 'title', label, { required: true, max: TEXT_LIMITS.title }),
      kind: readString(entry, 'kind', label, { fallback: 'learn', max: TEXT_LIMITS.kind, allowEmpty: false }),
      block: readString(entry, 'block', label, { fallback: '', max: TEXT_LIMITS.block }),
      minutes: readInt(entry, 'minutes', label, { fallback: UNIT_MINUTES.default, min: UNIT_MINUTES.min, max: UNIT_MINUTES.max }),
      dependsOn: readStringArray(entry, 'dependsOn', label, { maxItems: LIMITS.dependsPerUnit, itemMax: 40 }),
      concepts: readStringArray(entry, 'concepts', label, { maxItems: LIMITS.conceptsPerUnit, itemMax: TEXT_LIMITS.concept, dedupe: true }),
      criteria: readString(entry, 'criteria', label, { fallback: '', max: TEXT_LIMITS.criteria }),
      hasOutput: readBool(entry, 'hasOutput', label, false),
      materials: readStringArray(entry, 'materials', label, { maxItems: LIMITS.materialsPerUnit, itemMax: 40 }),
      status: readEnum(entry, 'status', label, UNIT_STATUSES, 'todo'),
      createdAt: readString(entry, 'createdAt', label, { fallback: nowIso() }),
      updatedAt: readString(entry, 'updatedAt', label, { fallback: nowIso() }),
    })
  }
  return {
    units: {
      schemaVersion: SCHEMA_VERSION,
      rev: readInt(source, 'rev', label, { fallback: 0, min: 0 }),
      updatedAt: readString(source, 'updatedAt', label, { fallback: nowIso() }),
      units,
    },
    warnings,
  }
}

/**
 * @param {unknown} raw
 * @returns {{resume: object, warnings: string[]}}
 */
export function validateResume(raw) {
  const source = asObject(raw, 'resume.json')
  assertNoForbiddenFields(source, 'resume.json')
  checkVersion(source, 'resume.json')
  const label = 'resume.json'
  /** @type {string[]} */
  const warnings = []
  dropUnknown(source, RESUME_KEYS, label, warnings)

  const plan = Array.isArray(source.plan) ? source.plan : []
  const planItems = plan.map((item) => {
    if (!isPlainObject(item)) corrupt(label, 'plan[]', t('schema.expect.object'))
    dropUnknown(item, PLAN_ITEM_KEYS, label, warnings)
    return {
      unitId: typeof item.unitId === 'string' ? assertId(item.unitId, t('schema.label.plan_unit_id_in', { label })) : null,
      title: readString(item, 'title', label, { fallback: '', max: TEXT_LIMITS.title }),
      minutes: readInt(item, 'minutes', label, { fallback: 0, min: 0, max: SESSION_MINUTES.max }),
      partial: readBool(item, 'partial', label, false),
      kind: readEnum(item, 'kind', label, ['review', 'unit', 'close'], 'unit'),
    }
  })

  let lastClose = null
  if (isPlainObject(source.lastClose)) {
    dropUnknown(source.lastClose, CLOSE_KEYS, label, warnings)
    const close = source.lastClose
    const next = isPlainObject(close.next) ? close.next : {}
    const closeCards = readTolerantStringList(close.cards, 20)
    lastClose = {
      sessionId: readString(close, 'sessionId', label, { fallback: '', max: 80 }),
      key: readString(close, 'key', label, { fallback: '', max: 200 }),
      at: readString(close, 'at', label, { fallback: nowIso() }),
      resultRev: readInt(close, 'resultRev', label, { fallback: 0, min: 0 }),
      summary: readString(close, 'summary', label, { fallback: '', max: TEXT_LIMITS.lastLine }),
      unitVerdict: readString(close, 'unitVerdict', label, { fallback: '', max: 40 }),
      nextUnit: typeof close.nextUnit === 'string' ? close.nextUnit : null,
      next: {
        unit: typeof next.unit === 'string' ? next.unit : null,
        step: readEnum(next, 'step', label, RESUME_STEPS, 'locate'),
      },
      journalLine: readString(close, 'journalLine', label, { fallback: null }),
      cards: closeCards.list,
    }
    if (closeCards.dropped > 0) {
      warnings.push(t('schema.list.dropped', { field: 'lastClose.cards', n: closeCards.dropped }))
    }
  } else if (source.lastClose !== undefined && source.lastClose !== null) {
    corrupt(label, 'lastClose', t('schema.expect.object_or_null'))
  }

  const notePointsRead = readTolerantStringList(source.notePoints, 20)
  if (notePointsRead.dropped > 0) {
    warnings.push(t('cards.note_points.dropped', { n: notePointsRead.dropped }))
  }

  let explain = null
  if (isPlainObject(source.explain)) {
    dropUnknown(source.explain, EXPLAIN_KEYS, label, warnings)
    explain = {
      // `''` is the legacy way of saying "no unit"; the writer no longer produces
      // it (an empty curriculum never opens a session), but old files still load.
      unit: typeof source.explain.unit === 'string' && source.explain.unit.length > 0
        ? assertId(source.explain.unit, t('schema.label.explain_unit_in', { label }))
        : '',
      probeCount: readInt(source.explain, 'probeCount', label, { fallback: 0, min: 0, max: 3 }),
      active: readBool(source.explain, 'active', label, false),
      mustRestate: readBool(source.explain, 'mustRestate', label, false),
      degraded: readBool(source.explain, 'degraded', label, false),
      lastReaction: readString(source.explain, 'lastReaction', label, { fallback: null }),
      pendingUnclear: readBool(source.explain, 'pendingUnclear', label, false),
      updatedAt: readString(source.explain, 'updatedAt', label, { fallback: nowIso() }),
    }
  } else if (source.explain !== undefined && source.explain !== null) {
    corrupt(label, 'explain', t('schema.expect.object_or_null'))
  }

  let checkup = null
  if (isPlainObject(source.checkup)) {
    dropUnknown(source.checkup, CHECKUP_KEYS, label, warnings)
    checkup = {
      date: readString(source.checkup, 'date', label, { fallback: '' }),
      required: readBool(source.checkup, 'required', label, false),
      disposition: readEnum(source.checkup, 'disposition', label, ['', 'pass', 'partial', 'fail'], ''),
    }
  } else if (source.checkup !== undefined && source.checkup !== null) {
    corrupt(label, 'checkup', t('schema.expect.object_or_null'))
  }

  return {
    resume: {
      schemaVersion: SCHEMA_VERSION,
      rev: readInt(source, 'rev', label, { fallback: 0, min: 0 }),
      sessionId: readString(source, 'sessionId', label, { fallback: null }),
      unit: source.unit === null || source.unit === undefined
        ? null
        : assertId(source.unit, t('schema.label.resume_unit_in', { label })),
      step: readEnum(source, 'step', label, RESUME_STEPS, 'locate'),
      lastLine: readString(source, 'lastLine', label, { fallback: '', max: TEXT_LIMITS.lastLine }),
      minutes: readInt(source, 'minutes', label, { fallback: 0, min: 0, max: SESSION_MINUTES.max }),
      status: readEnum(source, 'status', label, ['open', 'closed'], 'closed'),
      plan: planItems,
      openedAt: readString(source, 'openedAt', label, { fallback: null }),
      closedAt: readString(source, 'closedAt', label, { fallback: null }),
      lastClose,
      explain,
      checkup,
      notePoints: notePointsRead.list,
    },
    warnings,
  }
}

/**
 * @param {unknown} raw
 * @returns {{cards: object, warnings: string[]}}
 */
export function validateCards(raw) {
  const source = asObject(raw, 'cards.json')
  assertNoForbiddenFields(source, 'cards.json')
  checkVersion(source, 'cards.json')
  const label = 'cards.json'
  /** @type {string[]} */
  const warnings = []
  dropUnknown(source, CARDS_KEYS, label, warnings)
  const list = source.cards
  if (!Array.isArray(list)) corrupt(label, 'cards', t('schema.expect.array'))
  if (list.length > LIMITS.cardsPerSubject) {
    corrupt(label, 'cards', t('schema.expect.max_cards', { max: LIMITS.cardsPerSubject }))
  }
  const cards = list.map((entry) => {
    if (!isPlainObject(entry)) corrupt(label, 'cards[]', t('schema.expect.object'))
    dropUnknown(entry, CARD_KEYS, label, warnings)
    return {
      id: readString(entry, 'id', label, { required: true, max: 40 }),
      unitId: assertId(entry.unitId, t('schema.label.card_unit_id_in', { label })),
      concept: readNullableString(entry, 'concept', label, { max: TEXT_LIMITS.concept }),
      prompt: readString(entry, 'prompt', label, { required: true, max: TEXT_LIMITS.prompt }),
      answer: readString(entry, 'answer', label, { required: true, max: TEXT_LIMITS.answer }),
      source: readCardSource(entry, 'source', label, warnings),
      due: readDate(entry, 'due', label, { fallback: today() }),
      intervalDays: readInt(entry, 'intervalDays', label, { fallback: 1, min: 1, max: 180 }),
      lapses: readInt(entry, 'lapses', label, { fallback: 0, min: 0 }),
      createdAt: readString(entry, 'createdAt', label, { fallback: nowIso() }),
      lastReviewedAt: readString(entry, 'lastReviewedAt', label, { fallback: null }),
      lastResult: readEnum(entry, 'lastResult', label, [...CARD_RESULTS, ''], '') || null,
      skippedOn: readDate(entry, 'skippedOn', label, { nullable: true }),
      retired: readBool(entry, 'retired', label, false),
    }
  })

  let queue = null
  if (isPlainObject(source.queue)) {
    dropUnknown(source.queue, QUEUE_KEYS, label, warnings)
    queue = {
      date: readDate(source.queue, 'date', label, { fallback: today() }),
      minutes: readInt(source.queue, 'minutes', label, { nullable: true, min: SESSION_MINUTES.min, max: SESSION_MINUTES.max }),
      today: readStringArray(source.queue, 'today', label, { maxItems: LIMITS.cardsPerSubject }),
      backlog: readStringArray(source.queue, 'backlog', label, { maxItems: LIMITS.cardsPerSubject }),
    }
  } else if (source.queue !== undefined && source.queue !== null) {
    corrupt(label, 'queue', t('schema.expect.object_or_null'))
  }

  return {
    cards: {
      schemaVersion: SCHEMA_VERSION,
      rev: readInt(source, 'rev', label, { fallback: 0, min: 0 }),
      updatedAt: readString(source, 'updatedAt', label, { fallback: null }),
      cards,
      queue,
    },
    warnings,
  }
}

/**
 * The knowledge cache is pure derivation, so a broken one is rebuilt rather than
 * reported: callers treat a throw here as "no usable cache".
 * @param {unknown} raw
 * @returns {{knowledge: object, warnings: string[]}}
 */
export function validateKnowledge(raw) {
  const source = asObject(raw, 'knowledge.json')
  checkVersion(source, 'knowledge.json')
  const label = 'knowledge.json'
  /** @type {string[]} */
  const warnings = []
  dropUnknown(source, KNOWLEDGE_KEYS, label, warnings)
  const subject = assertId(source.subject, t('schema.label.knowledge_subject'))
  const rev = isPlainObject(source.sourceRev) ? source.sourceRev : {}
  const nodes = Array.isArray(source.nodes)
    ? source.nodes.map((node) => {
      if (!isPlainObject(node)) corrupt(label, 'nodes[]', t('schema.expect.object'))
      return {
        id: readString(node, 'id', label, { required: true, max: 120 }),
        label: readString(node, 'label', label, { required: true, max: TEXT_LIMITS.title }),
        unit: readString(node, 'unit', label, { fallback: '', max: 40 }),
        unitTitle: readString(node, 'unitTitle', label, { fallback: '', max: TEXT_LIMITS.title }),
        kind: readEnum(node, 'kind', label, ['concept', 'note', 'unclear'], 'concept'),
        state: readEnum(node, 'state', label, NODE_STATES, 'unseen'),
        weight: readInt(node, 'weight', label, { fallback: 1, min: 1, max: 3 }),
      }
    })
    : []
  const edges = Array.isArray(source.edges)
    ? source.edges.map((edge) => {
      if (!isPlainObject(edge)) corrupt(label, 'edges[]', t('schema.expect.object'))
      return {
        from: readString(edge, 'from', label, { required: true, max: 120 }),
        to: readString(edge, 'to', label, { required: true, max: 120 }),
        kind: readEnum(edge, 'kind', label, ['within', 'cross'], 'within'),
      }
    })
    : []
  return {
    knowledge: {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: readString(source, 'generatedAt', label, { fallback: null }),
      subject,
      sourceRev: {
        units: Number.isInteger(rev.units) ? rev.units : 0,
        noteMtime: typeof rev.noteMtime === 'string' ? rev.noteMtime : null,
        explainCount: Number.isInteger(rev.explainCount) ? rev.explainCount : 0,
        journalLines: Number.isInteger(rev.journalLines) ? rev.journalLines : 0,
      },
      nodes,
      edges,
      truncated: readBool(source, 'truncated', label, false),
      dropped: readInt(source, 'dropped', label, { fallback: 0, min: 0 }),
    },
    warnings,
  }
}

// ---------------------------------------------------------------------------
// Tool-argument checks (layer 3 of validation; the host only checks shape)
// ---------------------------------------------------------------------------

/**
 * Tone is the one field with no default: ask, never guess.
 * @param {unknown} value
 * @returns {string}
 */
export function validateTone(value) {
  if (!isTone(value)) {
    fail(
      CODES.TONE_UNKNOWN,
      t('schema.tone.missing', { tones: TONES.join(' / ') }),
      t('schema.tone.missing.hint'),
    )
  }
  return value
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function validateStance(value) {
  if (!isPosture(value)) {
    fail(
      CODES.SECTION_UNKNOWN,
      t('schema.stance.unknown', { stances: POSTURES.join(' / ') }),
      t('schema.stance.unknown.hint'),
    )
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} field
 * @param {number} max
 * @returns {string|undefined}
 */
function optionalText(value, field, max) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    fail(CODES.NOTE_INCOMPLETE, t('schema.field.text', { field }), t('schema.field.text.hint'))
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, t('schema.field.empty', { field }), t('schema.field.empty.hint'))
  }
  if (trimmed.length > max) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('schema.field.too_long', { field, max }),
      t('schema.field.too_long.hint', { max }),
    )
  }
  return trimmed
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string[]|undefined}
 */
function optionalTextList(value, field, maxItems, itemMax) {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) {
    fail(CODES.NOTE_INCOMPLETE, t('schema.field.list', { field }), t('schema.field.list.hint'))
  }
  if (value.length > maxItems) {
    fail(
      CODES.UNITS_LIMIT,
      t('schema.field.too_many', { field, max: maxItems, count: value.length }),
      t('schema.field.too_many.hint', { max: maxItems }),
    )
  }
  return value.map((item) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      fail(CODES.NOTE_INCOMPLETE, t('schema.field.empty_item', { field }), t('schema.field.empty_item.hint'))
    }
    if (item.length > itemMax) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('schema.field.item_too_long', { field, max: itemMax }),
        t('schema.field.item_too_long.hint', { max: itemMax }),
      )
    }
    return item.trim()
  })
}

/**
 * Subject-level optional arguments shared by scaffold and upsert.
 * @param {Record<string, any>} args
 * @returns {object} only the fields that were actually given
 */
export function assertSubjectFields(args) {
  const out = {}
  const title = optionalText(args.title, 'title', TEXT_LIMITS.title)
  if (title !== undefined) out.title = title
  const goal = optionalText(args.goal, 'goal', TEXT_LIMITS.goal)
  if (goal !== undefined) out.goal = goal
  if (args.baseline !== undefined && args.baseline !== null) {
    if (typeof args.baseline !== 'string' || args.baseline.length > TEXT_LIMITS.baseline) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('schema.subject.baseline', { max: TEXT_LIMITS.baseline }),
        t('schema.subject.baseline.hint'),
      )
    }
    out.baseline = args.baseline
  }
  const evidence = optionalTextList(args.evidence, 'evidence', LIMITS.evidenceItems, TEXT_LIMITS.evidenceItem)
  if (evidence !== undefined) out.evidence = evidence
  if (args.deadline !== undefined && args.deadline !== null) {
    if (!isDateString(args.deadline)) {
      fail(CODES.NOTE_INCOMPLETE, t('schema.subject.deadline'), t('schema.subject.deadline.hint'))
    }
    out.deadline = args.deadline
  }
  if (args.checkupAfterDays !== undefined && args.checkupAfterDays !== null) {
    const days = args.checkupAfterDays
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 365) {
      fail(CODES.UNITS_LIMIT, t('schema.subject.checkup'), t('schema.subject.checkup.hint'))
    }
    out.checkupAfterDays = days
  }
  if (args.reason !== undefined && args.reason !== null) {
    if (typeof args.reason !== 'string' || args.reason.length > TEXT_LIMITS.reason) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('schema.subject.reason', { max: TEXT_LIMITS.reason }),
        t('schema.subject.reason.hint'),
      )
    }
    out.reason = args.reason.trim()
  }
  return out
}

/**
 * Validate and normalize one unit patch. Existing fields not supplied keep the
 * previous value; ids are checked as path segments before anything is written.
 * @param {Record<string, any>} raw
 * @param {object} [previous]
 * @param {string} [stamp] local timestamp used for createdAt when new
 * @returns {object}
 */
export function normalizeUnitPatch(raw, previous, stamp = nowIso()) {
  if (!isPlainObject(raw)) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('schema.units.not_object'),
      t('schema.units.not_object.hint'),
    )
  }
  const id = assertId(raw.id, t('core.label.unit_id'))
  if (raw.title === undefined || raw.title === null || String(raw.title).trim().length === 0) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('schema.unit.title_missing', { id }),
      t('schema.unit.title_missing.hint'),
    )
  }
  if (String(raw.title).length > TEXT_LIMITS.title) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('schema.unit.title_too_long', { id, max: TEXT_LIMITS.title }),
      t('schema.unit.title_too_long.hint'),
    )
  }

  let minutes = previous?.minutes ?? UNIT_MINUTES.default
  if (raw.minutes !== undefined && raw.minutes !== null) {
    if (typeof raw.minutes !== 'number' || !Number.isInteger(raw.minutes)
      || raw.minutes < UNIT_MINUTES.min || raw.minutes > UNIT_MINUTES.max) {
      fail(
        CODES.MINUTES_RANGE,
        t('schema.unit.minutes_range', { id, min: UNIT_MINUTES.min, max: UNIT_MINUTES.max }),
        t('schema.unit.minutes_range.hint'),
      )
    }
    minutes = raw.minutes
  }

  if (raw.kind !== undefined && raw.kind !== null) {
    if (typeof raw.kind !== 'string' || raw.kind.trim().length === 0 || raw.kind.length > TEXT_LIMITS.kind) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('schema.unit.kind', { id, max: TEXT_LIMITS.kind }),
        t('schema.unit.kind.hint'),
      )
    }
  }

  let dependsOn = previous?.dependsOn ?? []
  if (raw.dependsOn !== undefined && raw.dependsOn !== null) {
    if (!Array.isArray(raw.dependsOn)) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('schema.unit.depends_array', { id }),
        t('schema.unit.depends_array.hint'),
      )
    }
    if (raw.dependsOn.length > LIMITS.dependsPerUnit) {
      fail(
        CODES.UNITS_LIMIT,
        t('schema.unit.depends_limit', { id, max: LIMITS.dependsPerUnit }),
        t('schema.unit.depends_limit.hint'),
      )
    }
    dependsOn = raw.dependsOn.map(item => assertId(item, t('schema.label.unit_dep_id', { id })))
  }

  let concepts = previous?.concepts ?? []
  if (raw.concepts !== undefined && raw.concepts !== null) {
    if (!Array.isArray(raw.concepts)) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('schema.unit.concepts_array', { id }),
        t('schema.unit.concepts_array.hint'),
      )
    }
    if (raw.concepts.length > LIMITS.conceptsPerUnit) {
      fail(
        CODES.UNITS_LIMIT,
        t('schema.unit.concepts_limit', { id, max: LIMITS.conceptsPerUnit }),
        t('schema.unit.concepts_limit.hint'),
      )
    }
    concepts = []
    for (const concept of raw.concepts) {
      if (typeof concept !== 'string' || concept.trim().length === 0) {
        fail(
          CODES.NOTE_INCOMPLETE,
          t('schema.unit.concept_empty', { id }),
          t('schema.unit.concept_empty.hint'),
        )
      }
      if (concept.length > TEXT_LIMITS.concept) {
        fail(
          CODES.NOTE_INCOMPLETE,
          t('schema.unit.concept_too_long', { id, max: TEXT_LIMITS.concept }),
          t('schema.unit.concept_too_long.hint'),
        )
      }
      if (!concepts.includes(concept.trim())) concepts.push(concept.trim())
    }
  }

  if (raw.block !== undefined && raw.block !== null && typeof raw.block !== 'string') {
    fail(CODES.NOTE_INCOMPLETE, t('schema.unit.block', { id }), t('schema.unit.block.hint'))
  }
  if (typeof raw.block === 'string' && raw.block.length > TEXT_LIMITS.block) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('schema.unit.block_too_long', { id, max: TEXT_LIMITS.block }),
      t('schema.unit.block_too_long.hint'),
    )
  }
  if (raw.criteria !== undefined && raw.criteria !== null) {
    if (typeof raw.criteria !== 'string' || raw.criteria.length > TEXT_LIMITS.criteria) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('schema.unit.criteria_too_long', { id, max: TEXT_LIMITS.criteria }),
        t('schema.unit.criteria_too_long.hint'),
      )
    }
  }
  if (raw.status !== undefined && raw.status !== null && !UNIT_STATUSES.includes(raw.status)) {
    fail(
      CODES.SECTION_UNKNOWN,
      t('schema.unit.status', { id, statuses: UNIT_STATUSES.join(' / ') }),
      t('schema.unit.status.hint'),
    )
  }
  if (raw.hasOutput !== undefined && raw.hasOutput !== null && typeof raw.hasOutput !== 'boolean') {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('schema.unit.has_output', { id }),
      t('schema.unit.has_output.hint'),
    )
  }
  let materials = previous?.materials ?? []
  if (raw.materials !== undefined && raw.materials !== null) {
    const list = optionalTextList(
      raw.materials,
      t('schema.label.unit_materials', { id }),
      LIMITS.materialsPerUnit,
      40,
    )
    materials = list ?? materials
  }

  return {
    id,
    title: String(raw.title).trim(),
    kind: raw.kind === undefined || raw.kind === null ? (previous?.kind ?? 'learn') : raw.kind.trim(),
    block: raw.block === undefined || raw.block === null ? (previous?.block ?? '') : raw.block,
    minutes,
    dependsOn,
    concepts,
    criteria: raw.criteria === undefined || raw.criteria === null ? (previous?.criteria ?? '') : raw.criteria,
    hasOutput: raw.hasOutput === undefined || raw.hasOutput === null ? (previous?.hasOutput ?? false) : raw.hasOutput,
    materials,
    status: raw.status === undefined || raw.status === null ? (previous?.status ?? 'todo') : raw.status,
    createdAt: previous?.createdAt ?? stamp,
    updatedAt: stamp,
  }
}

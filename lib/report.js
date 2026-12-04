/**
 * The shared study report (`study_map {action:'export', share:true}`, ARCH §15.6).
 *
 * One self-contained HTML file at the data root: no scripts, no stylesheets, no
 * images, no external requests. It is written to be safe to open on a machine
 * with no network, and safe to hand to someone else: the learner's own words —
 * goals, note bullets, the unclear list, explain transcripts, journal payloads —
 * never enter the file. Everything rendered here comes from an explicit
 * whitelist of structural fields, and every value is escaped.
 *
 * `renderReport()` is pure so tests can assert the document without a store;
 * `exportReport()` owns the file, the conflict check and the index hash.
 * @module dsh-self-study/report
 */

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

import { CODES, assertId, fail, isDate } from './schema.js'
import { FILES, keptReportPath, reportPath } from './paths.js'
import { writeAtomic } from './atomic.js'
import { LIMITS } from './schema.js'
import { currentLanguage, t } from './i18n.js'
import { formatBytes } from './backup.js'
import { loadMaterials, kindLabel } from './materials.js'

/** The report shows a short trail, never the whole ledger. */
const TRAIL_LIMIT = 20

const STANCE_KEYS = Object.freeze({
  explore: 'map.posture.explore',
  build: 'map.posture.build',
  sprint: 'map.posture.sprint',
})

const STATE_KEYS = Object.freeze({
  solid: 'map.state.solid',
  met: 'map.state.met',
  unseen: 'map.state.unseen',
  shaky: 'map.state.shaky',
})

/**
 * The report trail is dates + event names only. It never reads a journal
 * payload: no session length, no round count, no note text (ARCH §15.6.3/15.6.4).
 * `describeEntry` stays for `study_map trail` / `study_status trail`, where the
 * learner is the only reader.
 */
const REPORT_EVENT_KEYS = Object.freeze({
  开节: 'map.report.event.session_opened',
  记原话: 'map.report.event.quote_noted',
  讲: 'map.report.event.explained',
  聊: 'map.report.event.chatted',
  出题: 'map.report.event.quiz',
  批改: 'map.report.event.graded',
  体检: 'map.report.event.checkup',
  复习: 'map.report.event.reviewed',
  提交: 'map.report.event.submitted',
  跳过: 'map.report.event.skipped',
  便签: 'map.report.event.note',
  资料: 'map.report.event.material',
  升格: 'map.report.event.promoted',
  归档: 'map.report.event.archived',
  收尾: 'map.report.event.closed',
  备份: 'map.report.event.backup',
  迁移: 'map.report.event.migrated',
})

/**
 * @param {object} entry
 * @returns {string|null} the event name alone, never a payload value
 */
export function reportTrailLabel(entry) {
  if (!entry || typeof entry !== 'object') return null
  const key = REPORT_EVENT_KEYS[entry.event]
  if (!key) return null
  const word = t(key)
  return entry.subject === null || entry.subject === undefined
    ? `${t('map.event.root')}${word}`
    : word
}

/** Old cross-subject reports: `report.<subjectId>.html` (ARCH §15.6.2). */
const OLD_REPORT_RE = /^report\.[a-z0-9][a-z0-9-]{0,39}\.html$/

/** One page of CSS, inline; no `url(`, no `@import`, no external font. */
const STYLE = [
  ':root { color-scheme: light; }',
  'body { margin: 0; background: #f7f6f3; color: #24211d;',
  '  font: 16px/1.65 system-ui, -apple-system, "Segoe UI", "Noto Sans SC", sans-serif; }',
  'main { max-width: 46rem; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }',
  'section { background: #fffdf9; border: 1px solid #e4dfd6; border-radius: 10px;',
  '  padding: 1.1rem 1.25rem; margin: 0 0 1rem; }',
  'h1 { font-size: 1.5rem; margin: 0 0 .35rem; }',
  'h2 { font-size: 1.05rem; margin: 0 0 .6rem; letter-spacing: .02em; }',
  'p { margin: .35rem 0; }',
  'ul, ol { margin: .35rem 0; padding-left: 1.4rem; }',
  'li { margin: .2rem 0; }',
  '.stance, .meta, .footer { color: #5c554b; font-size: .95rem; }',
  '.badge { display: inline-block; border: 1px solid #cfc7b8; border-radius: 999px;',
  '  padding: 0 .45rem; font-size: .85rem; }',
  'footer { text-align: left; }',
].join('\n')

/**
 * Escape text for HTML. Titles and kind words are the only free text that
 * reaches the page, and they are escaped even though they are learner-owned
 * labels rather than prose.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })
}

/**
 * @param {string} stance
 * @returns {string} the product word for one stance
 */
function stanceWord(stance) {
  const key = STANCE_KEYS[stance]
  return key ? t(key) : String(stance ?? '')
}

/**
 * @param {string} state
 * @returns {string} the product word for one unit state
 */
function stateWord(state) {
  const key = STATE_KEYS[state]
  return key ? t(key) : t('map.state.unseen')
}

/**
 * Round the studied minutes to half hours (ARCH §15.6.5). Zero stays null: a
 * report that never got a duration out of the learner says nothing about time.
 * @param {number} totalMinutes
 * @returns {string|null}
 */
export function timeTextFor(totalMinutes) {
  if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) return null
  const halfHours = Math.round(totalMinutes / 30)
  if (halfHours <= 0) return null
  if (halfHours === 1) return t('map.report.time.half')
  const hours = halfHours % 2 === 0 ? String(halfHours / 2) : `${Math.floor(halfHours / 2)}.5`
  return t('map.report.time.hours', { hours })
}

/**
 * Render the whole report. Pure: no store, no disk, no clock beyond the date
 * the caller passes in `opts.date`.
 *
 * `opts.unitStates` is a map of unit id → `solid|met|shaky|unseen`, computed by
 * the caller from the journal; without it each unit's own status is used.
 * @param {object} subjectDoc
 * @param {object} unitsDoc
 * @param {object} materialsDoc
 * @param {{points: number, unclear: number}} noteCounts
 * @param {{units: number, versions: number}} explainCounts
 * @param {object[]} trail journal entries, oldest first
 * @param {{includeTime?: boolean, totalMinutes?: number, date?: string,
 *          unitStates?: Record<string, string>,
 *          describe?: (entry: object) => string|null}} [opts]
 * @returns {string}
 */
export function renderReport(subjectDoc, unitsDoc, materialsDoc, noteCounts, explainCounts, trail, opts = {}) {
  const date = typeof opts.date === 'string' ? opts.date : ''
  const describe = typeof opts.describe === 'function' ? opts.describe : reportTrailLabel
  const unitStates = opts.unitStates && typeof opts.unitStates === 'object' ? opts.unitStates : {}
  const units = Array.isArray(unitsDoc?.units) ? unitsDoc.units : []
  const materials = Array.isArray(materialsDoc?.materials) ? materialsDoc.materials : []
  const points = Number.isFinite(noteCounts?.points) ? noteCounts.points : 0
  const unclear = Number.isFinite(noteCounts?.unclear) ? noteCounts.unclear : 0
  const explainUnits = Number.isFinite(explainCounts?.units) ? explainCounts.units : 0
  const explainVersions = Number.isFinite(explainCounts?.versions) ? explainCounts.versions : 0

  const timeText = opts.includeTime === true ? timeTextFor(opts.totalMinutes ?? 0) : null
  const sections = []

  sections.push([
    '<section>',
    `<h1>${escapeHtml(t('map.report.title', { subject: subjectDoc?.title ?? '' }))}</h1>`,
    `<p class="stance">${escapeHtml(t('map.report.stance', { stance: stanceWord(subjectDoc?.stance) }))}</p>`,
    '</section>',
  ].join('\n'))

  const done = units.filter(unit => unit.status === 'done').length
  sections.push([
    '<section>',
    `<h2>${escapeHtml(t('map.report.overview'))}</h2>`,
    `<p>${escapeHtml(t('map.report.overview_line', { units: units.length, done, materials: materials.length }))}</p>`,
    timeText ? `<p class="meta">${escapeHtml(timeText)}</p>` : '',
    '</section>',
  ].filter(Boolean).join('\n'))

  const unitLines = units.map((unit) => {
    const state = unitStates[unit.id] ?? (unit.status === 'done' ? 'solid' : unit.status === 'doing' ? 'met' : 'unseen')
    return `<li><span class="badge">${escapeHtml(stateWord(state))}</span> `
      + `${escapeHtml(unit.title ?? '')}</li>`
  })
  sections.push([
    '<section>',
    `<h2>${escapeHtml(t('map.report.units'))}</h2>`,
    unitLines.length === 0
      ? `<p>${escapeHtml(t('map.report.empty'))}</p>`
      : `<ul>\n${unitLines.join('\n')}\n</ul>`,
    '</section>',
  ].join('\n'))

  sections.push([
    '<section>',
    `<h2>${escapeHtml(t('map.report.note'))}</h2>`,
    `<p>${escapeHtml(t('map.report.note_counts', { points, unclear }))}</p>`,
    '</section>',
  ].join('\n'))

  sections.push([
    '<section>',
    `<h2>${escapeHtml(t('map.report.explain'))}</h2>`,
    `<p>${escapeHtml(t('map.report.explain_counts', { units: explainUnits, versions: explainVersions }))}</p>`,
    '</section>',
  ].join('\n'))

  const materialLines = materials.map(material =>
    `<li>${escapeHtml(t('map.report.material_line', {
      title: material.title ?? '',
      kind: kindLabel(material.kind),
    }))}</li>`)
  sections.push([
    '<section>',
    `<h2>${escapeHtml(t('map.report.materials'))}</h2>`,
    materialLines.length === 0
      ? `<p>${escapeHtml(t('map.report.empty'))}</p>`
      : `<ul>\n${materialLines.join('\n')}\n</ul>`,
    '</section>',
  ].join('\n'))

  const trailLines = []
  const recent = Array.isArray(trail) ? trail.slice(-TRAIL_LIMIT) : []
  for (const entry of recent) {
    if (!entry || typeof entry !== 'object') continue
    const at = typeof entry.at === 'string' ? entry.at.slice(0, 10) : ''
    if (!isDate(at)) continue
    const text = describe(entry)
    if (!text) continue
    trailLines.push(`<li>${escapeHtml(t('map.report.trail_line', { at, event: text }))}</li>`)
  }
  sections.push([
    '<section>',
    `<h2>${escapeHtml(t('map.report.trail'))}</h2>`,
    trailLines.length === 0
      ? `<p>${escapeHtml(t('map.report.empty'))}</p>`
      : `<ol>\n${trailLines.join('\n')}\n</ol>`,
    '</section>',
  ].join('\n'))

  sections.push([
    '<section>',
    '<footer>',
    `<p class="footer">${escapeHtml(t('map.report.footer', { date }))}</p>`,
    `<p class="footer">${escapeHtml(t('map.report.privacy'))}</p>`,
    `<p class="footer">${escapeHtml(t('map.report.private'))}</p>`,
    '</footer>',
    '</section>',
  ].join('\n'))

  return [
    '<!DOCTYPE html>',
    `<html lang="${currentLanguage()}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'none\'">',
    `<title>${escapeHtml(t('map.report.title', { subject: subjectDoc?.title ?? '' }))}</title>`,
    '<style>',
    STYLE,
    '</style>',
    '</head>',
    '<body>',
    '<main>',
    ...sections,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/**
 * @param {string} file
 * @returns {string|null} sha256 of the current bytes, or null when absent
 */
function fileHash(file) {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

/**
 * @param {unknown} error
 * @param {string} key
 * @param {string} hintKey
 * @returns {never}
 */
function writeFailure(error, key, hintKey) {
  fail(
    CODES.CONCURRENT_WRITE,
    t(key, { code: error?.code ?? t('map.report.unknown_code') }),
    t(hintKey),
  )
}

/**
 * Render and write `report.html` at the data root (ARCH §15.6).
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function exportReport(store, args) {
  if (args.includeTime !== undefined && typeof args.includeTime !== 'boolean') {
    fail(
      CODES.INPUT_INVALID,
      t('map.report.include_time'),
      t('map.report.include_time.hint'),
    )
  }
  const subject = typeof args.subject === 'string' && args.subject.trim() !== '' ? args.subject.trim() : null
  if (subject === null) {
    fail(CODES.SUBJECT_REQUIRED, t('map.report.no_subject'), t('map.report.no_subject.hint'))
  }
  const id = assertId(subject, 'subject')
  const includeTime = args.includeTime === true
  const force = args.force === true

  return store.withLock(async () => {
    const { index, warnings } = store.readIndex({ required: true })
    const { subject: subjectDoc } = store.readSubject(id)
    const { units } = store.readUnits(id)
    const loaded = loadMaterials(store, id)
    warnings.push(...loaded.warnings)
    const materialsDoc = loaded.file

    // The note counts and the unit states come from the same functions the map
    // uses; imported lazily so `map.js` can import this module without a cycle.
    const [{ parseNoteByUnit }, { countExplainVersions, stateOf }] = await Promise.all([
      import('./map.js'),
      import('./knowledge.js'),
    ])
    const note = parseNoteByUnit(store.readTextFile(id, FILES.note), units.units)
    let points = 0
    let unclear = 0
    for (const box of note.values()) {
      points += box.points.length
      unclear += box.unclear.length
    }
    const journal = store.readJournal(LIMITS.journalKeep)
    const entries = journal.entries.filter(entry => entry.subject === id)
    const unitStates = {}
    for (const unit of units.units) {
      unitStates[unit.id] = stateOf(unit, entries, { unclear: (note.get(unit.id)?.unclear ?? []).length > 0 })
    }
    const explainVersions = countExplainVersions(store.root, id)
    const explainUnits = new Set(entries
      .filter(entry => entry.event === '讲')
      .map(entry => entry.unit)
      .filter(unitId => typeof unitId === 'string' && unitId !== '')).size
    const totalMinutes = entries
      .filter(entry => entry.event === '收尾' && Number.isFinite(entry.payload?.minutes))
      .reduce((sum, entry) => sum + entry.payload.minutes, 0)

    const file = reportPath(store.root)
    const existingHash = fileHash(file)
    const known = typeof index.reportHash === 'string' ? index.reportHash : null
    if (existingHash !== null && existingHash !== known && !force) {
      fail(
        CODES.EXPORT_CONFLICT,
        t('map.report.conflict.msg'),
        t('map.report.conflict.hint'),
      )
    }

    // Cross-subject: keep the previous report aside before overwriting it, so a
    // shared file does not silently lose the other subject's snapshot.
    const previousSubject = typeof index.reportSubject === 'string' ? index.reportSubject : null
    let replacedSubject = null
    let keptAs = null
    if (existingHash !== null && known !== null && previousSubject !== null && previousSubject !== id) {
      const kept = keptReportPath(store.root, previousSubject)
      try {
        fs.copyFileSync(file, kept)
      } catch (error) {
        writeFailure(error, 'map.report.write_failed', 'map.report.write_failed.hint')
      }
      const previousTitle = index.subjects.find(ref => ref.id === previousSubject)?.title ?? previousSubject
      warnings.push(t('map.report.overwrote', { title: previousTitle }))
      replacedSubject = previousSubject
      keptAs = `report.${previousSubject}.html`
    }

    const content = renderReport(
      subjectDoc,
      units,
      materialsDoc,
      { points, unclear },
      { units: explainUnits, versions: explainVersions },
      entries,
      {
        includeTime,
        totalMinutes,
        date: todayLocal(),
        unitStates,
      },
    )
    const bytes = Buffer.byteLength(content, 'utf8')
    try {
      writeAtomic(file, content)
    } catch (error) {
      writeFailure(error, 'map.report.write_failed', 'map.report.write_failed.hint')
    }
    const hash = createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex')
    // Only the newest cross-subject copy survives (ARCH §15.6.2: 只留最近一份).
    removeStaleReports(store.root, keptAs, warnings)
    const timeText = includeTime ? timeTextFor(totalMinutes) : null

    const nextIndex = { ...index, reportHash: hash, reportSubject: id, rev: (index.rev ?? 0) + 1 }
    store.writeIndex(nextIndex)

    const base = t('map.report.done', { size: formatBytes(bytes) })
    const lines = [base]
    if (timeText) lines.push(t('map.report.done.time', { time: timeText }))
    lines.push(t('map.report.done.private'))
    const data = {
      action: 'export',
      written: true,
      path: 'report.html',
      subjects: 1,
      bytes,
      hash,
      share: true,
      includeTime,
      timeText,
    }
    if (replacedSubject !== null) {
      data.replacedSubject = replacedSubject
      data.keptAs = keptAs
    }
    return {
      data,
      body: lines.join('\n'),
      warnings,
    }
  })
}

/**
 * Keep at most one `report.<id>.html`. The file kept by this call is named
 * `keepName`; everything else in that namespace is a leftover from an older
 * subject switch.
 * @param {string} root
 * @param {string|null} keepName
 * @param {string[]} warnings
 */
function removeStaleReports(root, keepName, warnings) {
  let names
  try {
    names = fs.readdirSync(root)
  } catch {
    return
  }
  for (const name of names) {
    if (!OLD_REPORT_RE.test(name) || name === keepName) continue
    try {
      fs.rmSync(path.join(root, name), { force: true })
    } catch {
      warnings.push(t('map.report.cleanup_failed', { file: name }))
    }
  }
}

/**
 * The report date is a local calendar day, never a UTC one.
 * @returns {string}
 */
function todayLocal() {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

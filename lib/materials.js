/**
 * `study_materials` — the learner's sources (ARCH §13.1).
 *
 * Since stage 3 the truth is `subjects/<id>/materials.json`; the old
 * `subject.json.materials` array is read only, once, to build an in-memory
 * migration view. Nothing here stores `expiresAt`: staleness is derived from
 * `freshness` + `lastCheckedAt` on every read, and the only wording allowed
 * near a stale source is "该核一下了".
 *
 * The tool is add / cite / touch. Listing is not an action — it lives in
 * `study_status.subject` and in the export.
 * @module materials
 */

import { randomBytes } from 'node:crypto'

import { CODES, fail, nowIso, today } from './schema.js'
import {
  FRESHNESS,
  MATERIAL_KINDS,
  materialExpiryFor,
  materialExpired,
  materialFreshness,
  materialLine,
  validateMaterials,
} from './schema.js'
import { renderMaterialQuote, unitLabels } from './render.js'

export { materialExpiryFor, materialExpired, materialLine, renderMaterialQuote }

/** How each kind is named in product prose (never the raw enum). */
export const KIND_LABELS = Object.freeze({
  book: '书',
  paper: '论文',
  course: '课程',
  article: '文章',
  regulation: '法规',
  other: '资料',
})

/** A single subject may hold this many sources before we stop adding more. */
const MAX_MATERIALS = 500

/**
 * Normalised dedupe key: trim, collapse whitespace, ignore case (SPEC A20).
 * @param {string} title
 * @returns {string}
 */
export function titleKey(title) {
  return String(title).trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * @param {object} material
 * @returns {boolean}
 */
function validMaterialId(material) {
  return typeof material?.id === 'string' && /^mat-[0-9a-f]{8}$/.test(material.id)
}

/**
 * @returns {string} a fresh `mat-<8hex>` id
 */
function newMaterialId() {
  return `mat-${randomBytes(4).toString('hex')}`
}

/**
 * The stage-1/2 array seen through stage-3 eyes. Pure: never writes, never
 * mutates the subject it was given.
 * @param {object} subject
 * @returns {{schemaVersion: 2, materials: object[]}}
 */
export function migrateMaterials(subject) {
  const legacy = Array.isArray(subject?.materials) ? subject.materials : []
  const seen = new Set()
  const materials = []
  for (const entry of legacy) {
    if (!entry || typeof entry !== 'object') continue
    const kind = MATERIAL_KINDS.includes(entry.kind) ? entry.kind : 'other'
    const title = typeof entry.title === 'string' ? entry.title : ''
    if (title.trim() === '') continue
    let id = validMaterialId(entry) ? entry.id : newMaterialId()
    while (seen.has(id)) id = newMaterialId()
    seen.add(id)
    const addedAt = typeof entry.addedAt === 'string' ? entry.addedAt : nowIso()
    materials.push({
      id,
      title,
      kind,
      where: typeof entry.where === 'string' ? entry.where : '',
      url: typeof entry.url === 'string' ? entry.url : '',
      note: typeof entry.note === 'string' ? entry.note : '',
      freshness: FRESHNESS.includes(entry.freshness) ? entry.freshness : materialFreshness(kind),
      addedAt,
      // `touchedAt` was the stage-1/2 "when did I last look at this" field.
      lastCheckedAt: typeof entry.touchedAt === 'string' ? entry.touchedAt : addedAt,
      cited: [],
    })
  }
  return { schemaVersion: 2, materials }
}

/**
 * Read the materials of one subject.
 *
 * Missing file + non-empty legacy array → an in-memory migrated view (no
 * write). A damaged file raises `STUDY_E_CORRUPT_JSON`; it never looks empty.
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @returns {{file: object, migrated: boolean, warnings: string[]}}
 */
export function loadMaterials(store, id) {
  const read = store.readMaterials(id)
  if (read) return { file: read.materials, migrated: false, warnings: read.warnings }
  const { subject, warnings } = store.readSubject(id)
  const legacy = Array.isArray(subject.materials) ? subject.materials : []
  if (legacy.length === 0) {
    return { file: { schemaVersion: 2, materials: [] }, migrated: false, warnings }
  }
  return { file: migrateMaterials(subject), migrated: true, warnings }
}

/**
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @param {object} file
 */
export function saveMaterials(store, id, file) {
  const checked = validateMaterials(file)
  store.writeMaterials(id, checked.materials)
  return { file: checked.materials, warnings: checked.warnings }
}

/**
 * @param {import('./store.js').Store} store
 * @param {string} subjectId
 * @returns {object} the subject, guaranteed to exist
 */
function requireWritableSubject(store, subjectId) {
  const { subject } = store.readSubject(subjectId)
  if (subject.status === 'archived') {
    fail(CODES.ARCHIVED, '学科已归档，只读。', '归档后不能加材料；要看旧材料用 study_status subject。')
  }
  return subject
}

/**
 * @param {unknown} value
 * @param {string} label
 * @param {number} max
 * @returns {string}
 */
function readTextArg(value, label, max) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    fail(CODES.INPUT_INVALID, `${label} 得是文字。`, '把要记的内容写成一段话再试。')
  }
  if (value.length > max) {
    fail(CODES.INPUT_INVALID, `${label} 太长了（${value.length} 字，上限 ${max}）。`, '删短一点再试。')
  }
  return value
}

/**
 * @param {unknown} value
 * @returns {string} a validated kind
 */
function readKind(value) {
  if (typeof value !== 'string' || !MATERIAL_KINDS.includes(value)) {
    fail(
      CODES.SECTION_UNKNOWN,
      `kind=${JSON.stringify(value)} 不认识。`,
      `可用的：${MATERIAL_KINDS.join(' / ')}。`,
    )
  }
  return value
}

/**
 * @param {unknown} value
 * @returns {'none'|'6m'|'5y'}
 */
function readFreshness(value) {
  if (value === undefined || value === null || value === '') return 'none'
  if (typeof value !== 'string' || !FRESHNESS.includes(value)) {
    fail(
      CODES.SECTION_UNKNOWN,
      `freshness=${JSON.stringify(value)} 不认识。`,
      `可用的：${FRESHNESS.join(' / ')}。`,
    )
  }
  return value
}

/**
 * @param {object} material
 * @param {string} [on]
 * @returns {object} the public data half of every materials response
 */
function materialData(material, on = today()) {
  const line = materialLine(material, on)
  return line
}

/**
 * Merge materials coming from `study_curriculum` into `materials.json`.
 *
 * `commit:false` is a dry run used to decide whether the learner has to confirm
 * (rewriting an existing source counts as a change; adding one does not).
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @param {unknown} incoming
 * @param {string} stamp
 * @param {{commit?: boolean}} [options]
 * @returns {{created: string[], updated: string[], warnings: string[]}}
 */
export function mergeForCurriculum(store, id, incoming, stamp, options = {}) {
  const commit = options.commit !== false
  const loaded = loadMaterials(store, id)
  const list = loaded.file.materials
  const warnings = [...loaded.warnings]
  const created = []
  const updated = []
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    if (!raw || typeof raw !== 'object') continue
    const title = String(raw.title ?? '').trim()
    if (title === '') continue
    if (title.length > 200) {
      fail(CODES.INPUT_INVALID, '材料标题最多 200 字。', '写个能认出来的名字。')
    }
    const key = titleKey(title)
    const existing = list.find(material => titleKey(material.title) === key)
    if (existing) {
      if (raw.where !== undefined) existing.where = String(raw.where).slice(0, 200)
      if (raw.url !== undefined) existing.url = String(raw.url).slice(0, 500)
      if (raw.note !== undefined) existing.note = String(raw.note).slice(0, 500)
      updated.push(existing.id)
      continue
    }
    const kind = MATERIAL_KINDS.includes(raw.kind) ? raw.kind : 'other'
    const material = {
      id: newMaterialId(),
      title,
      kind,
      where: String(raw.where ?? '').slice(0, 200),
      url: String(raw.url ?? '').slice(0, 500),
      note: String(raw.note ?? '').slice(0, 500),
      freshness: FRESHNESS.includes(raw.freshness) ? raw.freshness : materialFreshness(kind),
      addedAt: stamp,
      lastCheckedAt: stamp,
      cited: [],
    }
    list.push(material)
    created.push(material.id)
  }
  if (!commit) return { created, updated, warnings }
  if (created.length === 0 && updated.length === 0) return { created, updated, warnings }
  saveMaterials(store, id, { schemaVersion: 2, materials: list })
  for (const materialId of created) {
    const material = list.find(item => item.id === materialId)
    store.appendJournal({
      subject: id,
      event: '资料',
      file: `subjects/${id}/materials.json`,
      payload: { op: 'add', materialId, kind: material.kind, freshness: material.freshness },
    })
  }
  return { created, updated, warnings }
}

/**
 * add: same normalised title never creates a second row (SPEC A20).
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function add(store, args) {
  const subjectId = args.subject
  const rawTitle = typeof args.title === 'string' ? args.title.trim() : ''
  if (rawTitle === '' || rawTitle.length > 200) {
    fail(CODES.INPUT_INVALID, '材料标题得是 1–200 字。', '写个能认出来的名字，比如书名或文件名。')
  }
  const key = titleKey(rawTitle)
  const where = readTextArg(args.where, 'where（在哪能找到）', 200)
  const url = readTextArg(args.url, 'url', 500)
  const note = readTextArg(args.note, 'note（备注）', 500)
  const givenFreshness = args.freshness === undefined ? null : readFreshness(args.freshness)

  return store.withLock(async () => {
    const subject = requireWritableSubject(store, subjectId)
    const loaded = loadMaterials(store, subjectId)
    const warnings = [...loaded.warnings]
    const list = loaded.file.materials
    const existing = list.find(material => titleKey(material.title) === key)

    if (existing) {
      if (args.kind !== undefined) {
        const kind = readKind(args.kind)
        if (kind !== existing.kind) warnings.push('kind 以首次为准，没有改。')
      }
      let changed = false
      if (args.where !== undefined && where !== existing.where) { existing.where = where; changed = true }
      if (args.url !== undefined && url !== existing.url) { existing.url = url; changed = true }
      if (args.note !== undefined && note !== existing.note) { existing.note = note; changed = true }
      // SPEC A20: a second add with the same title is one row and at most one
      // ledger line. Nothing changed means nothing is written — not even the
      // file, so two identical adds leave the data byte-for-byte untouched.
      if (changed) {
        saveMaterials(store, subjectId, { schemaVersion: 2, materials: list })
        store.appendJournal({
          subject: subjectId,
          event: '资料',
          file: `subjects/${subjectId}/materials.json`,
          payload: { op: 'add', materialId: existing.id, created: false },
        })
      }
      const line = materialData(existing)
      return {
        data: { material: existing, created: false, expired: line.expired },
        body: changed ? '这份之前记过，更新了出处。' : '这份之前记过，内容没变。',
        materialLine: line,
        subject: subject.title,
        warnings,
      }
    }

    if (list.length >= MAX_MATERIALS) {
      fail(
        CODES.UNITS_LIMIT,
        `一个学科最多记 ${MAX_MATERIALS} 份材料，现在满了。`,
        '先删掉不再用的，或者另开一个学科。',
      )
    }
    const kind = readKind(args.kind)
    const freshness = givenFreshness ?? materialFreshness(kind)
    const material = {
      id: newMaterialId(),
      title: rawTitle,
      kind,
      where,
      url,
      note,
      freshness,
      addedAt: nowIso(),
      lastCheckedAt: nowIso(),
      cited: [],
    }
    list.push(material)
    saveMaterials(store, subjectId, { schemaVersion: 2, materials: list })
    store.appendJournal({
      subject: subjectId,
      event: '资料',
      file: `subjects/${subjectId}/materials.json`,
      payload: { op: 'add', materialId: material.id, created: true },
    })
    const line = materialData(material)
    return {
      data: { material, created: true, expired: line.expired },
      body: `记下了，${renderMaterialQuote(material.title)}（${KIND_LABELS[kind] ?? '资料'}）。`,
      materialLine: line,
      subject: subject.title,
      warnings,
    }
  })
}

/**
 * cite: mark how far into one source a unit has read. Same unit keeps the last
 * `readTo`; `lastCheckedAt` does not move (only touch does that).
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function cite(store, args) {
  const subjectId = args.subject
  const materialId = args.materialId
  if (typeof materialId !== 'string' || materialId === '') {
    fail(CODES.INPUT_INVALID, 'materialId 没给：要标哪一份材料？', '先 study_status subject 看材料列表。')
  }
  // `locator` is the stage-1/2 name for the same idea; accept it as an alias.
  const readToRaw = args.readTo ?? args.locator
  if (typeof readToRaw !== 'string' || readToRaw.trim() === '' || readToRaw.length > 200) {
    fail(CODES.INPUT_INVALID, 'readTo 得是 1–200 字（读到哪：页码/章节/条文）。', '写个能回头找到的位置。')
  }
  const unitId = args.unitId
  if (typeof unitId !== 'string' || unitId === '') {
    fail(CODES.INPUT_INVALID, 'unitId 没给：这份材料读给哪一单元？', '先 study_status subject 看单元。')
  }

  return store.withLock(async () => {
    const subject = requireWritableSubject(store, subjectId)
    const { units } = store.readUnits(subjectId)
    const unit = units.units.find(item => item.id === unitId)
    if (!unit) {
      fail(CODES.UNIT_NOT_FOUND, `「${subject.title}」里没有单元 ${unitId}。`, '先 study_curriculum show 看单元 id。')
    }
    const loaded = loadMaterials(store, subjectId)
    const warnings = [...loaded.warnings]
    const list = loaded.file.materials
    const material = list.find(item => item.id === materialId)
    if (!material) {
      fail(
        CODES.TOUCH_MATERIAL_MISSING,
        `没有 ${materialId} 这份材料（可能记在别的学科，或者已经删了）。`,
        '先 study_status subject 看这个学科的材料列表。',
      )
    }
    const at = nowIso()
    const entry = material.cited.find(item => item.unitId === unitId)
    if (entry) {
      entry.readTo = readToRaw
      entry.at = at
    } else {
      material.cited.push({ unitId, readTo: readToRaw, at })
    }
    saveMaterials(store, subjectId, { schemaVersion: 2, materials: list })
    store.appendJournal({
      subject: subjectId,
      event: '资料',
      file: `subjects/${subjectId}/materials.json`,
      payload: { op: 'cite', materialId, unitId },
    })
    const labels = unitLabels(units.units)
    const line = materialData(material)
    return {
      data: { material, created: false, expired: line.expired },
      body: `标为读过了：${labels.get(unitId) ?? '这一单元'}，读到「${readToRaw}」。`,
      materialLine: line,
      subject: subject.title,
      warnings,
    }
  })
}

/**
 * touch: "I checked this again" — moves `lastCheckedAt`, nothing else.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function touch(store, args) {
  const subjectId = args.subject
  const materialId = args.materialId
  if (typeof materialId !== 'string' || materialId === '') {
    fail(CODES.INPUT_INVALID, 'materialId 没给：要核对哪一份材料？', '先 study_status subject 看材料列表。')
  }

  return store.withLock(async () => {
    const subject = requireWritableSubject(store, subjectId)
    const loaded = loadMaterials(store, subjectId)
    const warnings = [...loaded.warnings]
    const list = loaded.file.materials
    const material = list.find(item => item.id === materialId)
    if (!material) {
      fail(
        CODES.TOUCH_MATERIAL_MISSING,
        `没有 ${materialId} 这份材料（可能记在别的学科，或者已经删了）。`,
        '先 study_status subject 看这个学科的材料列表。',
      )
    }
    material.lastCheckedAt = nowIso()
    saveMaterials(store, subjectId, { schemaVersion: 2, materials: list })
    store.appendJournal({
      subject: subjectId,
      event: '资料',
      file: `subjects/${subjectId}/materials.json`,
      payload: { op: 'touch', materialId },
    })
    const line = materialData(material)
    return {
      data: { material, created: false, expired: line.expired },
      body: line.freshness === 'none' ? '已记下这次核对。\n这份不设时效。' : '已记下这次核对。',
      materialLine: line,
      subject: subject.title,
      warnings,
    }
  })
}

/**
 * Dispatch for `study_materials`.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} input
 * @returns {Promise<object>}
 */
export async function materialsTool(store, input) {
  const action = input.action
  if (action === 'add') return add(store, input)
  if (action === 'cite') return cite(store, input)
  if (action === 'touch') return touch(store, input)
  fail(
    CODES.SECTION_UNKNOWN,
    `study_materials 没有 action=${JSON.stringify(action)}。`,
    '可用的：add / cite / touch。',
  )
  return { data: {}, body: '' }
}

/**
 * `study_curriculum` — the outline, which is a skeleton and not a syllabus.
 *
 * 探 drafts nothing until the learner says yes; 建 writes six files and grows
 * by one session at a time; 冲 lists everything up front. Nothing here ever
 * asks for a daily or per-session default: a session's length is decided when
 * the session opens, and `subject.json` must not contain a minutes budget.
 * @module dsh-self-study/curriculum
 */

import crypto from 'node:crypto'

import {
  CODES,
  LIMITS,
  MATERIAL_KINDS,
  MATERIAL_STATUSES,
  SCHEMA_VERSION,
  StudyError,
  TEXT_LIMITS,
  assertId,
  assertNoForbiddenFields,
  assertSubjectFields,
  emptyCards,
  emptyResume,
  emptyUnits,
  fail,
  isDate,
  makeSubject,
  materialExpiry,
  materialFreshness,
  normalizeUnitPatch,
  nowIso,
  today,
  validateTone,
} from './schema.js'
import { FILES, fileFor, indexFile, journalPath } from './paths.js'
import { exists } from './atomic.js'
import { countExplainVersions } from './knowledge.js'
import { findForbidden, unitLabels } from './render.js'
import { assertDependencies, sortUnits, unitReadiness } from './store.js'
import { loadMaterials, mergeForCurriculum } from './materials.js'
import {
  POSTURES,
  POSTURE_LABELS,
  TONE_LABELS,
  inferStance,
  stanceRules,
} from './stance.js'

export { materialExpiry, materialFreshness }

/** The six files SPEC A1 requires after the first scaffold. */
export const SCAFFOLD_FILES = [
  'index.json',
  'subjects/<id>/subject.json',
  'subjects/<id>/units.json',
  'subjects/<id>/resume.json',
  'subjects/<id>/cards.json',
  'journal.jsonl',
]

/** @type {Record<string, string>} */
const OUTLINE_TEXT = {
  none: '不列课纲，先聊清楚',
  grow: '先搭骨架，边学边加',
  frozen: '一次列全，列完冻结',
}

/** @type {Record<string, string>} */
const PROGRESS_TEXT = {
  none: '不显示进度',
  stock: '只列学完的单元',
  coverage: '冲刺期间可以显示覆盖率',
}

/**
 * @param {string} title
 * @param {object[]} units
 * @returns {string} the empty note document
 */
export function renderNote(title, units) {
  const lines = [`# ${title} · 便签`, '']
  for (const unit of units) {
    lines.push(`## ${unit.title}`, '')
    lines.push('### 定位', '', '（待补）', '')
    lines.push('### 要点', '', '', '')
    lines.push('### 什么时候想起它', '', '（待补）', '')
    lines.push('### 还没搞懂', '', '（待补）', '')
  }
  if (units.length === 0) lines.push('（还没有单元；学一节加一节。）', '')
  return lines.join('\n')
}

/**
 * @param {object} subject
 * @param {object} unit
 * @returns {string} the unit's working sheet
 */
export function renderUnitDoc(subject, unit) {
  const depends = unit.dependsOn && unit.dependsOn.length > 0 ? unit.dependsOn.join('、') : '—'
  const concepts = unit.concepts && unit.concepts.length > 0 ? unit.concepts.join('；') : '—'
  return [
    `# ${unit.title}`,
    '',
    `- 学科：${subject.title}`,
    `- 类型：${unit.kind}`,
    `- 估算：${unit.minutes} 分钟`,
    `- 算过：${unit.hasOutput ? '是' : '否'}`,
    `- 概念：${concepts}`,
    `- 依赖：${depends}`,
    '',
    '## 讲解稿',
    '',
    '（待补）',
    '',
    '## 我的原话',
    '',
    '（待补）',
    '',
    '## 练习',
    '',
    '（待补）',
    '',
    '## 产出说明',
    '',
    '（待补）',
    '',
  ].join('\n')
}

/**
 * @returns {string}
 */
function newMaterialId() {
  return `mat-${crypto.randomBytes(4).toString('hex')}`
}

/**
 * Merge incoming materials into the stored list. Same id (or same title) means
 * update, so re-running scaffold from the same conversation is idempotent.
 * @param {object[]} existing
 * @param {object[]} incoming
 * @param {string} stamp
 * @returns {{materials: object[], added: string[], updated: string[], warnings: string[]}}
 */
export function mergeMaterials(existing, incoming, stamp) {
  const list = (existing ?? []).map(item => ({ ...item }))
  const added = []
  const updated = []
  const warnings = []
  for (const raw of incoming ?? []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      fail(CODES.NOTE_INCOMPLETE, 'materials 里有一项不是对象。', '每份材料至少要有 title。')
    }
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (title.length === 0) {
      fail(CODES.NOTE_INCOMPLETE, '材料缺 title。', '至少给个标题，其他可以以后补。')
    }
    if (title.length > 200) {
      fail(CODES.NOTE_INCOMPLETE, '材料标题超过 200 字。', '压短一点。')
    }
    if (raw.kind !== undefined && raw.kind !== null && !MATERIAL_KINDS.includes(raw.kind)) {
      fail(CODES.SECTION_UNKNOWN, `材料 kind 不在集合里（${MATERIAL_KINDS.join(' / ')}）。`, '换一个类型。')
    }
    const kind = typeof raw.kind === 'string' ? raw.kind : 'other'
    const id = typeof raw.id === 'string' && raw.id.length > 0 ? assertId(raw.id, '材料 id') : null
    const position = list.findIndex(item => (id !== null && item.id === id)
      || String(item.title).toLowerCase() === title.toLowerCase())
    const base = {
      title,
      kind,
      where: typeof raw.where === 'string' ? raw.where.slice(0, TEXT_LIMITS.where) : '',
      url: typeof raw.url === 'string' ? raw.url.slice(0, TEXT_LIMITS.url) : '',
      note: typeof raw.note === 'string' ? raw.note.slice(0, TEXT_LIMITS.note) : '',
      locator: typeof raw.locator === 'string' ? raw.locator.slice(0, TEXT_LIMITS.locator) : '',
      freshness: materialFreshness(kind),
      expiresAt: materialExpiry(kind, stamp),
    }
    if (position >= 0) {
      const previous = list[position]
      list[position] = {
        ...previous,
        ...base,
        touchedAt: stamp,
        status: MATERIAL_STATUSES.includes(raw.status) ? raw.status : previous.status,
      }
      updated.push(list[position].id)
    } else {
      const material = {
        id: id ?? newMaterialId(),
        ...base,
        addedAt: stamp,
        touchedAt: stamp,
        status: MATERIAL_STATUSES.includes(raw.status) ? raw.status : 'unread',
      }
      list.push(material)
      added.push(material.id)
    }
  }
  return { materials: list, added, updated, warnings }
}

/**
 * Leave a ledger line for every newly added material.
 *
 * Adding a material is allowed without a confirmation round (ruling A), so the
 * ledger is the only place the change becomes visible after the fact. One
 * `资料` line per material, using only the payload keys the journal whitelists.
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @param {object[]} addedMaterials
 * @returns {number} how many lines were written
 */
function appendMaterialLines(store, id, addedMaterials) {
  let written = 0
  for (const material of addedMaterials) {
    store.appendJournal({
      subject: id,
      event: '资料',
      file: `subjects/${id}/subject.json`,
      payload: {
        op: 'add',
        materialId: material.id,
        kind: material.kind,
        freshness: material.freshness,
      },
    })
    written += 1
  }
  return written
}

/**
 * Read the subject, or `null` when it genuinely does not exist yet.
 *
 * A damaged `subject.json` must never look like "no subject": that would let
 * the next scaffold overwrite the learner's data with a fresh default (the
 * review's M1). `hasSubject` only checks for the file, so a corrupt one
 * reaches `readSubject` and its `STUDY_E_CORRUPT_JSON` propagates.
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @returns {object|null}
 */
function readSubjectOrNull(store, id) {
  return store.hasSubject(id) ? store.readSubject(id).subject : null
}

/**
 * Which of the six required files are missing (pure repair, no new content).
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @returns {string[]}
 */
function missingRequiredFiles(store, id) {
  const missing = []
  if (!exists(indexFile(store.root))) missing.push('index.json')
  for (const name of [FILES.subject, FILES.units, FILES.resume, FILES.cards]) {
    if (!exists(fileFor(store.root, id, name))) missing.push(`subjects/${id}/${name}`)
  }
  if (!exists(journalPath(store.root))) missing.push('journal.jsonl')
  return missing
}

/**
 * Parse every stored file once, so a corrupt one cannot be reported as healthy.
 *
 * `readSubject`/`readUnits`/`readResume`/`readCards` all go through the same
 * `readJson` that raises `STUDY_E_CORRUPT_JSON`; a missing file is allowed to
 * fall back to its empty shape here because the caller only asks when nothing
 * is missing.
 * @param {import('./store.js').Store} store
 * @param {string} id
 */
function assertStoredReadable(store, id) {
  store.readSubject(id)
  store.readUnits(id)
  if (store.readTextFile(id, FILES.resume) !== undefined) store.readResume(id)
  if (store.readTextFile(id, FILES.cards) !== undefined) store.readCards(id)
}

/**
 * Every piece of learner-written text that this tool stores and later echoes.
 *
 * The output guard is a backstop, not the first line of defence: a title that
 * says `得分 85` would be written to disk and then make every later `status`
 * throw (QA S1). Text is therefore checked before the lock is taken.
 * @param {Record<string, any>} args
 * @returns {Array<{field: string, text: string}>}
 */
export function collectDisplayTexts(args) {
  const items = []
  const push = (field, value, options = {}) => {
    if (typeof value === 'string' && value.trim() !== '') {
      items.push({ field, text: value, allowPercent: options.allowPercent === true })
    }
  }
  push('title', args.title)
  push('goal', args.goal)
  push('baseline', args.baseline)
  for (const [index, value] of (Array.isArray(args.evidence) ? args.evidence : []).entries()) {
    push(`evidence[${index}]`, value)
  }
  for (const [index, unit] of (Array.isArray(args.units) ? args.units : []).entries()) {
    if (!unit || typeof unit !== 'object') continue
    push(`units[${index}].title`, unit.title)
    push(`units[${index}].kind`, unit.kind)
    push(`units[${index}].block`, unit.block)
    push(`units[${index}].criteria`, unit.criteria)
    for (const [n, concept] of (Array.isArray(unit.concepts) ? unit.concepts : []).entries()) {
      push(`units[${index}].concepts[${n}]`, concept)
    }
  }
  for (const [index, material] of (Array.isArray(args.materials) ? args.materials : []).entries()) {
    if (!material || typeof material !== 'object') continue
    push(`materials[${index}].title`, material.title)
    // A URL may contain percent-encoding (`%20`), and a "where" is usually a
    // path or link too — those are not completion percentages (review: 误伤).
    push(`materials[${index}].where`, material.where, { allowPercent: true })
    push(`materials[${index}].note`, material.note)
    push(`materials[${index}].url`, material.url, { allowPercent: true })
  }
  push('reason', args.reason)
  return items
}

/**
 * Refuse forbidden wording *before* anything is written (QA S1).
 *
 * A rejection must leave the disk exactly as it was, so this runs ahead of
 * `withLock` in both `scaffold` and `upsert`. The rule is strict regardless of
 * stance: user text is persisted, and persisted text is later rendered in the
 * global overview, which is not a sprint view. A percentage may only be
 * *computed* at render time (`lib/status.js`), never stored.
 * @param {Record<string, any>} args
 */
export function assertInputTextClean(args) {
  const hits = []
  const allowed = new Set(['天数', '连续天数'])
  for (const item of collectDisplayTexts(args)) {
    for (const hit of findForbidden(item.text, { allowPercent: item.allowPercent === true })) {
      // A subject may legitimately be called "30 天速成" or "连续学习"; only the
      // measured/graded wording is refused up front. This is an input filter, not
      // a render-time guard (review M2).
      if (allowed.has(hit.why)) continue
      hits.push({ ...hit, field: item.field })
    }
  }
  if (hits.length === 0) return
  const first = hits[0]
  fail(
    first.code,
    `「${first.field}」里有「${first.word}」——这类${first.why}不适合写进学习记录，所以这次什么都没写。`,
    '把这类字眼去掉再调一次。',
    { hits },
  )
}

/**
 * 探 (explore) does not keep an outline: a unit list there is a contradiction,
 * not an overflow. The 22-code vocabulary has no dedicated code for it, so this
 * reuses `UNITS_LIMIT` with the real reason in the message and hint.
 * @param {string} stance
 * @param {number} count
 */
export function assertStanceAllowsUnits(stance, count) {
  if (stance !== 'explore' || count === 0) return
  fail(
    CODES.UNITS_LIMIT,
    `探模式不列单元：这次给了 ${count} 个。探是先把要学什么聊清楚，课纲先不搭。`,
    '要系统学就把 stance 设成 build（或 sprint），再列单元。',
  )
}

/**
 * Fields a confirmed scaffold would change on an existing subject. Empty means
 * the request only repairs missing files, which needs no confirmation.
 * @param {object|null} current
 * @param {Record<string, any>} extra
 * @param {string} tone
 * @param {string} stance
 * @returns {string[]}
 */
function subjectChanges(current, extra, tone, stance) {
  if (!current) return []
  const changes = []
  if (extra.title !== undefined && extra.title !== current.title) changes.push('title')
  if (extra.goal !== undefined && extra.goal !== current.goal) changes.push('goal')
  if (extra.baseline !== undefined && extra.baseline !== current.baseline) changes.push('baseline')
  if (extra.evidence !== undefined && JSON.stringify(extra.evidence) !== JSON.stringify(current.evidence ?? [])) {
    changes.push('evidence')
  }
  if (extra.deadline !== undefined && (extra.deadline ?? null) !== (current.deadline ?? null)) changes.push('deadline')
  if (extra.checkupAfterDays !== undefined && extra.checkupAfterDays !== current.checkupAfterDays) {
    changes.push('checkupAfterDays')
  }
  if (tone !== current.tone) changes.push('tone')
  if (stance !== current.stance) changes.push('stance')
  if (extra.frozen !== undefined && extra.frozen !== (current.frozen === true)) changes.push('frozen')
  return changes
}

/**
 * @param {object} previous
 * @param {Record<string, any>} extra
 * @param {string} tone
 * @param {string} stance
 * @param {string} stamp
 * @returns {{subject: object, changed: string[]}}
 */
function applySubjectFields(previous, extra, tone, stance, stamp) {
  const subject = { ...previous }
  const changed = []
  const set = (key, value) => {
    if (value === undefined || subject[key] === value) return
    subject[key] = value
    changed.push(key)
  }
  set('title', extra.title)
  set('goal', extra.goal)
  set('baseline', extra.baseline)
  set('evidence', extra.evidence)
  set('deadline', extra.deadline)
  set('checkupAfterDays', extra.checkupAfterDays)
  set('tone', tone)
  set('stance', stance)
  set('frozen', extra.frozen)
  if (changed.length > 0) {
    subject.updatedAt = stamp
    subject.rev = (Number.isInteger(subject.rev) ? subject.rev : 0) + 1
  }
  return { subject, changed }
}

/**
 * Scaffold, in two phases. Phase one never writes: it decides whether the
 * learner has to confirm a posture, and what the confirmation question says.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function scaffold(store, args) {
  const warnings = []
  const id = assertId(args.subject ?? args.id, '学科 id')
  const extra = assertSubjectFields(args)
  store.checkLegacy()

  const existing = readSubjectOrNull(store, id)
  const tone = args.tone === undefined || args.tone === null
    ? (existing?.tone ?? validateTone(args.tone))
    : validateTone(args.tone)
  const title = extra.title ?? existing?.title
  const stanceArg = args.stance === undefined || args.stance === null ? null : args.stance
  if (stanceArg !== null && !POSTURES.includes(stanceArg)) {
    fail(CODES.SECTION_UNKNOWN, `stance 不在集合里（${POSTURES.join(' / ')}）。`, '探 / 建 / 冲 三选一。')
  }
  const inferred = stanceArg === null
    ? inferStance({ title: title ?? id, goal: extra.goal, evidence: extra.evidence, deadline: extra.deadline })
    : null
  // An existing subject keeps its posture unless the caller names a new one:
  // renaming a subject must not silently re-infer how it is studied.
  const stance = stanceArg ?? (existing ? existing.stance : (inferred?.stance ?? 'build'))

  if (!existing && title === undefined) {
    fail(CODES.NOTE_INCOMPLETE, '新学科要有 title。', '告诉我这个学科叫什么，例如「逻辑」或「概率论」。')
  }
  if (title !== undefined && title.length > TEXT_LIMITS.title) {
    fail(CODES.NOTE_INCOMPLETE, `title 超过 ${TEXT_LIMITS.title} 字。`, '压短一点。')
  }

  // S1: refuse poison text before anything is written — or proposed.
  assertInputTextClean(args)

  const confirmed = args.confirmed === true
  const unitsInput = Array.isArray(args.units) ? args.units : null
  const materialsInput = Array.isArray(args.materials) ? args.materials : []
  // S2: 冲 lists everything up front and then stays frozen; 探 may not list.
  const effectiveExtra = stance === 'sprint' ? { ...extra, frozen: true } : extra
  assertStanceAllowsUnits(stance, unitsInput === null ? 0 : unitsInput.length)

  const missing = missingRequiredFiles(store, id)
  const changes = subjectChanges(existing, effectiveExtra, tone, stance)
  const replacesUnits = unitsInput !== null
  const addsMaterials = materialsInput.length > 0
  const willWrite = missing.length > 0 || changes.length > 0 || replacesUnits || addsMaterials
  // N2: filling in a file that is simply gone changes nothing the learner
  // wrote, so it needs no confirmation round. Anything that would rewrite
  // existing content still does.
  const onlyRepair = existing !== null && missing.length > 0
    && changes.length === 0 && !replacesUnits && !addsMaterials

  if (existing && existing.status === 'archived' && willWrite) {
    fail(
      CODES.ARCHIVED,
      `学科已归档，只读。`,
      '要接着学就先把它从归档里拿回来，或者另开一个学科。',
    )
  }

  if (existing && !willWrite) {
    // N3: "nothing to do" is only true if the files also parse. A damaged
    // units.json must surface here instead of being reported as healthy.
    assertStoredReadable(store, id)
    return {
      data: {
        action: 'scaffold',
        subject: id,
        confirmed: false,
        created: false,
        wrote: false,
        pending: [],
      },
      body: `${existing.title} 的六个文件都在，字段也没变；这次什么都没写。`,
      stance: existing.stance,
      subject: existing.title,
      warnings,
    }
  }

  // ---- phase 1: confirmation, no writes -----------------------------------
  if (!confirmed && !onlyRepair) {
    const rules = stanceRules(stance)
    // P2: the outline wording already appears on the 姿态 line; a second
    // "我理解成…" paragraph said the same thing twice. One confirm question ends it.
    const question = '就按这个来？对的话带 confirmed: true 再调一次；要改姿态就带 stance。'
    const pending = [...missing, ...changes]
    if (replacesUnits) pending.push('units 里的单元')
    if (addsMaterials) pending.push('materials 里的材料')
    const body = [
      existing
        ? '这次会改到已有的内容，确认了我再落盘（现在什么都没写）：'
        : '先把口径对一下，确认了我再落盘（现在什么都没写）：',
      '',
      `题目：${title}`,
      `姿态：${POSTURE_LABELS[stance]}（${OUTLINE_TEXT[rules.outline] ?? rules.outline}）`,
      `理由：${inferred ? inferred.why : `你指定了${POSTURE_LABELS[stance]}`}`,
      '',
      `语气：${TONE_LABELS[tone]}`,
      extra.goal ? `目标：${extra.goal}` : '目标：还没填（可以以后再说）',
      extra.deadline ? `截止：${extra.deadline}` : '截止：没有',
      unitsInput ? `单元：一次列了 ${unitsInput.length} 个` : '单元：先不列，边学边加',
      stance === 'explore' ? '探模式只建个壳，不列单元；学通了想系统学，随时能升成建。' : '',
      materialsInput.length > 0 ? `材料：${materialsInput.length} 份` : '',
      '',
      existing ? `会动到：${pending.join('、')}` : '',
      question,
    ].filter(line => line !== '').join('\n')
    return {
      data: { action: 'scaffold', subject: id, confirmed: false, stance, question, wrote: false, pending },
      body,
      warnings,
    }
  }

  // ---- phase 2: write under the lock --------------------------------------
  /** @type {object} */
  let result = {}
  let journalFailed = false
  let journalLine = null

  await store.withLock(async () => {
    const stamp = nowIso()
    store.ensureDirectories(id)
    store.ensureJournal()

    const previous = readSubjectOrNull(store, id)
    const isNew = previous === null
    /** @type {object} */
    let subject
    /** @type {string[]} */
    let changedFields = []
    if (previous) {
      const applied = applySubjectFields(previous, effectiveExtra, tone, stance, stamp)
      subject = applied.subject
      changedFields = applied.changed
    } else {
      subject = makeSubject({ id, title, tone, stance, createdAt: stamp, updatedAt: stamp })
      if (effectiveExtra.goal !== undefined) subject.goal = effectiveExtra.goal
      if (effectiveExtra.baseline !== undefined) subject.baseline = effectiveExtra.baseline
      if (effectiveExtra.evidence !== undefined) subject.evidence = effectiveExtra.evidence
      if (effectiveExtra.deadline !== undefined) subject.deadline = effectiveExtra.deadline
      if (effectiveExtra.checkupAfterDays !== undefined) subject.checkupAfterDays = effectiveExtra.checkupAfterDays
      if (effectiveExtra.frozen === true) subject.frozen = true
      subject.updatedAt = stamp
    }

    let scaffoldMaterialsAdded = []
    assertNoForbiddenFields(subject, 'subject.json')

    /** @type {object} */
    const unitsPath = fileFor(store.root, id, FILES.units)
    const unitsExisted = exists(unitsPath)
    let unitsDoc = previous ? store.readUnits(id).units : emptyUnits()
    const unitsRevBefore = unitsDoc.rev
    const subjectRevBefore = previous ? previous.rev : null
    const before = unitsDoc.units.length
    if (unitsInput) {
      const merged = new Map(unitsDoc.units.map(unit => [unit.id, unit]))
      for (const raw of unitsInput) {
        const patch = normalizeUnitPatch(raw, merged.get(raw?.id), stamp)
        merged.set(patch.id, patch)
      }
      const list = [...merged.values()]
      if (list.length > LIMITS.units) {
        fail(
          CODES.UNITS_LIMIT,
          `一个学科最多 ${LIMITS.units} 个单元，这次会到 ${list.length} 个。`,
          '先拆学科，或者只列一部分。',
        )
      }
      assertDependencies(list, id)
      unitsDoc = { ...unitsDoc, units: list, rev: unitsDoc.rev + 1 }
    }

    const hasResume = store.readTextFile(id, FILES.resume) !== undefined
    const hasCards = store.readTextFile(id, FILES.cards) !== undefined
    const hasNote = store.readTextFile(id, FILES.note) !== undefined
    const resumeDoc = hasResume ? store.readResume(id).resume : emptyResume()
    const cardsDoc = hasCards ? store.readCards(id).cards : emptyCards()

    // What is still missing at the moment we actually hold the lock.
    const repaired = missingRequiredFiles(store, id)

    // Only write a file when its content actually changed (or it is new /
    // missing). A pure repair must not bump revs or rewrite what the learner
    // already has.
    const subjectDirty = isNew || changedFields.length > 0
    const unitsDirty = isNew || unitsInput !== null || !unitsExisted
    if (subjectDirty) {
      store.writeSubject(
        id,
        subject,
        previous ? { expectedRev: subjectRevBefore } : {},
      )
    }
    // Materials live in materials.json since stage 3; a *pure addition* stays
    // confirmation-free (ruling A) but still gets its own ledger line.
    if (materialsInput.length > 0) {
      const mergedMaterials = mergeForCurriculum(store, id, materialsInput, stamp)
      scaffoldMaterialsAdded = mergedMaterials.created
      warnings.push(...mergedMaterials.warnings)
    }
    if (unitsDirty) store.writeUnits(id, unitsDoc, unitsExisted ? { expectedRev: unitsRevBefore } : {})
    if (!hasResume) store.writeResume(id, resumeDoc)
    if (!hasCards) store.writeCards(id, cardsDoc)
    if (!hasNote) store.writeTextFile(id, FILES.note, renderNote(subject.title, unitsDoc.units))
    for (const unit of unitsDoc.units) {
      const relative = `units/${unit.id}.md`
      if (store.readTextFile(id, relative) === undefined) {
        store.writeTextFile(id, relative, renderUnitDoc(subject, unit))
      }
    }

    // Index last: a crash before this leaves files a re-run can register.
    const { index, warnings: indexWarnings } = store.readIndex({ required: false })
    warnings.push(...indexWarnings)
    const nextIndex = index ?? {
      schemaVersion: SCHEMA_VERSION,
      rev: 0,
      updatedAt: stamp,
      subjects: [],
      exportHash: null,
    }
    const ref = nextIndex.subjects.find(entry => entry.id === id)
    const indexDirty = !index || !ref || ref.title !== subject.title
    if (indexDirty) {
      if (ref) ref.title = subject.title
      else nextIndex.subjects.push({ id, title: subject.title, createdAt: stamp, lastTouchedAt: stamp })
      const indexRevBefore = index ? index.rev : null
      nextIndex.rev += 1
      nextIndex.updatedAt = stamp
      store.writeIndex(nextIndex, index ? { expectedRev: indexRevBefore } : {})
    }

    if (isNew || unitsInput !== null || addsMaterials || changedFields.length > 0 || repaired.length > 0) {
      try {
        store.appendJournal({
          subject: id,
          event: '升格',
          payload: {
            op: 'scaffold',
            from: null,
            to: stance,
            added: unitsDoc.units.length - before,
            updated: 0,
            total: unitsDoc.units.length,
            ...(repaired.length > 0 ? { files: repaired } : {}),
          },
        })
        journalLine = '升格'
      } catch {
        journalFailed = true
      }
    }

    result = {
      action: 'scaffold',
      subject: id,
      confirmed: true,
      created: isNew,
      wrote: true,
      stance,
      frozen: subject.frozen === true,
      units: unitsDoc.units.length,
      changes: changedFields,
      filled: repaired,
      initialized: {
        index: true,
        subject: isNew,
        units: true,
        resume: !hasResume,
        cards: !hasCards,
        note: !hasNote,
        knowledge: false,
        journal: true,
      },
      files: [
        'index.json',
        `subjects/${id}/subject.json`,
        `subjects/${id}/units.json`,
        `subjects/${id}/resume.json`,
        `subjects/${id}/cards.json`,
        'journal.jsonl',
      ],
      journalLine,
    }
  })

  if (journalFailed) {
    warnings.push('台账没写成，数据已经保存。')
    result.journalWriteFailed = true
  }

  const subject = readSubjectOrNull(store, id)
  const rules = stanceRules(stance)
  const headline = result.created
    ? `${subject?.title ?? title} 建好了。`
    : result.changes.length > 0
      ? `${subject?.title ?? title} 改好了（${result.changes.join('、')}）。`
      : `${subject?.title ?? title} 的文件补齐了（${result.filled.join('、') || '没有缺的'}；已有的没动）。`
  const body = [
    headline,
    '',
    `- 六个文件都在 subjects/${id}/ 下；knowledge.json 先不建（等 study_map 真要画图时再生）。`,
    `- 姿态：${POSTURE_LABELS[stance]}（${PROGRESS_TEXT[rules.progress] ?? rules.progress}）`,
    result.units > 0 ? `- 单元：${result.units} 个，骨架已就位。` : '- 单元：还没列；学一节加一节。',
    '',
    '没有写默认单次时长：每节多少分钟，开节时你说了算。',
    '',
    '下一步：接着用 upsert 加单元；开一节课（study_session）在阶段 2。',
  ].join('\n')

  return { data: result, body, stance, subject: subject?.title, warnings }
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function upsert(store, args) {
  const warnings = []
  const id = assertId(args.subject ?? args.id, '学科 id')
  const hasUnits = Array.isArray(args.units)
  const hasMaterials = Array.isArray(args.materials)
  const hasRemovals = Array.isArray(args.removeUnits)
  const extra = assertSubjectFields(args)
  const hasSubjectWork = Object.keys(extra).length > 0 || args.freeze === true || args.unfreeze === true
  if (!hasUnits && !hasMaterials && !hasRemovals && !hasSubjectWork) {
    fail(
      CODES.NOTE_INCOMPLETE,
      'upsert 要给 units、materials、removeUnits，或者学科字段（title/goal/tone…），至少一样。',
      '列一个单元，或者加一份材料。',
    )
  }
  if (args.freeze === true && args.unfreeze === true) {
    fail(CODES.NOTE_INCOMPLETE, 'freeze 和 unfreeze 不能同时给。', '二选一。')
  }

  /** @type {object} */
  let result = {}
  let journalFailed = false
  let journalLine = null

  // S1/S2 guards, resolved against the stored posture when the caller does not
  // restate it. Both run before the lock: a refusal here leaves the disk alone.
  const guardStance = (() => {
    if (args.stance !== undefined && args.stance !== null) return args.stance
    try {
      return store.readSubject(id).subject.stance
    } catch {
      return 'build'
    }
  })()
  assertInputTextClean(args)
  assertStanceAllowsUnits(guardStance, hasUnits ? args.units.length : 0)

  await store.withLock(async () => {
    const { subject: currentSubject } = store.readSubject(id)
    if (currentSubject.status === 'archived') {
      fail(CODES.ARCHIVED, '学科已归档，只读。', '归档没有反向操作；要接着学就另开一科，旧内容随时能看。')
    }
    const subjectRevBefore = currentSubject.rev
    const stamp = nowIso()
    const { units: doc } = store.readUnits(id)
    const merged = new Map(doc.units.map(unit => [unit.id, unit]))
    const added = []
    const updated = []
    const removed = []
    const touchedDocs = []

    for (const raw of hasUnits ? args.units : []) {
      const previous = merged.get(raw?.id)
      const patch = normalizeUnitPatch(raw, previous, stamp)
      if (previous) {
        // A second mention of an id inside one batch rewrites what the batch
        // itself just put there. That is a modification, not an addition:
        // it must not ride in on "new units need no confirmation" (ruling A2).
        const asNew = added.indexOf(patch.id)
        if (asNew >= 0) added.splice(asNew, 1)
        if (!updated.includes(patch.id)) updated.push(patch.id)
      } else {
        added.push(patch.id)
      }
      merged.set(patch.id, patch)
      touchedDocs.push(patch)
    }

    for (const unitId of hasRemovals ? args.removeUnits : []) {
      const target = assertId(unitId, '要删的单元 id')
      if (removed.includes(target)) continue
      if (!merged.has(target)) {
        fail(
          CODES.UNIT_NOT_FOUND,
          `删不掉 ${target}：这个学科里没有这个单元。`,
          '先 study_curriculum show 看看有哪些单元。',
        )
      }
      const dependents = [...merged.values()].filter(unit => unit.id !== target && (unit.dependsOn ?? []).includes(target))
      if (dependents.length > 0) {
        fail(
          CODES.DEP_MISSING,
          `删不掉 ${target}：${dependents.map(unit => unit.id).join('、')} 还依赖它。`,
          '先把依赖改掉，或者把那些单元一起删。',
        )
      }
      merged.delete(target)
      removed.push(target)
    }
    for (const gone of removed) {
      const index = added.indexOf(gone)
      if (index >= 0) added.splice(index, 1)
      const other = updated.indexOf(gone)
      if (other >= 0) updated.splice(other, 1)
    }

    const list = [...merged.values()]
    if (list.length > LIMITS.units) {
      fail(
        CODES.UNITS_LIMIT,
        `一个学科最多 ${LIMITS.units} 个单元，这次会到 ${list.length} 个。`,
        '先拆学科，或者删掉一些。',
      )
    }
    assertDependencies(list, id)

    let subject = currentSubject
    const toneArg = args.tone === undefined || args.tone === null ? subject.tone : validateTone(args.tone)
    const applied = applySubjectFields(subject, extra, toneArg, subject.stance, stamp)
    subject = applied.subject
    const changedFields = applied.changed

    let frozenChange = null
    if (args.freeze === true && subject.frozen !== true) {
      subject.frozen = true
      frozenChange = 'freeze'
    } else if (args.unfreeze === true && subject.frozen === true) {
      subject.frozen = false
      frozenChange = 'unfreeze'
    }

    if (subject.frozen === true && (hasUnits || hasRemovals)) {
      fail(
        CODES.ARCHIVED,
        `课纲已冻结，先解冻。`,
        '带 unfreeze: true 再调一次，或者先取消冻结。',
      )
    }

    const materials = { added: [], updated: [] }
    let addedMaterials = []
    if (hasMaterials) {
      // Dry run first: a rewrite of an existing source needs confirmation, a
      // pure addition does not, and nothing is written before that gate.
      const planned = mergeForCurriculum(store, id, args.materials, stamp, { commit: false })
      materials.added = planned.created
      materials.updated = planned.updated
      warnings.push(...planned.warnings)
    }
    const materialsChanged = materials.added.length > 0 || materials.updated.length > 0
    const subjectDirty = changedFields.length > 0 || frozenChange !== null
    if (subjectDirty) {
      subject.updatedAt = stamp
      if (changedFields.length === 0) {
        subject.rev = (Number.isInteger(subject.rev) ? subject.rev : 0) + 1
      }
    }

    // Adding a unit is the normal "one session, one unit" flow and cannot lose
    // anything, so it needs no confirmation. Rewriting an existing unit, or
    // changing subject-level fields, does — those can overwrite the learner's
    // own wording (review M1/M2).
    const pending = [...changedFields]
    if (frozenChange !== null) pending.push(frozenChange)
    if (updated.length > 0) pending.push(`改已有单元（${updated.length} 个）`)
    if (removed.length > 0) pending.push(`删单元（${removed.length} 个）`)
    if (materials.updated.length > 0) pending.push(`改已有材料（${materials.updated.length} 份）`)

    const unitsDirty = added.length > 0 || updated.length > 0 || removed.length > 0
    const writesSomething = unitsDirty || subjectDirty || materialsChanged
    const done = list.filter(unit => unit.status === 'done').length
    if (!writesSomething) {
      result = {
        action: 'upsert',
        subject: id,
        subjectTitle: subject.title,
        stance: subject.stance,
        confirmed: false,
        wrote: false,
        changed: false,
        pending: [],
        added: [],
        updated: [],
        removed: [],
        total: doc.units.length,
        done,
        frozen: subject.frozen === true,
        materials: { added: [], updated: [] },
      }
      return
    }

    if (pending.length > 0 && args.confirmed !== true) {
      result = {
        action: 'upsert',
        subject: id,
        subjectTitle: subject.title,
        stance: subject.stance,
        confirmed: false,
        wrote: false,
        changed: false,
        pending,
        added,
        updated,
        removed,
        total: list.length,
        done,
        frozen: subject.frozen === true,
        materials,
      }
      return
    }

    if (hasUnits || hasRemovals) {
      store.writeUnits(
        id,
        { ...doc, units: list, rev: doc.rev + 1, updatedAt: stamp },
        { expectedRev: doc.rev },
      )
    }
    if (subjectDirty) {
      store.writeSubject(id, subject, { expectedRev: subjectRevBefore })
    }
    if (materialsChanged) {
      const mergedMaterials = mergeForCurriculum(store, id, args.materials, stamp)
      addedMaterials = mergedMaterials.created
      warnings.push(...mergedMaterials.warnings)
    }

    // Working sheets are created once and then owned by the learner: an
    // update never rewrites a sheet that already holds their own words.
    for (const unit of touchedDocs) {
      if (removed.includes(unit.id)) continue
      const relative = `units/${unit.id}.md`
      if (store.readTextFile(id, relative) === undefined) {
        store.writeTextFile(id, relative, renderUnitDoc(subject, unit))
      }
    }

    try {
      // Any change worth confirming is worth a ledger line, including a pure
      // field update (freeze/unfreeze, tone, goal). `升格` is the only event
      // the contract gives curriculum changes, so added/updated stay 0 there.
      if (unitsDirty || subjectDirty) {
        store.appendJournal({
          subject: id,
          event: '升格',
          file: `subjects/${id}/units.json`,
          payload: { op: 'upsert', from: null, to: null, added: added.length, updated: updated.length, total: list.length },
        })
        journalLine = '升格'
      }
      if (materialsChanged) journalLine ??= '资料'
    } catch {
      journalFailed = true
    }

    result = {
      action: 'upsert',
      subject: id,
      subjectTitle: subject.title,
      stance: subject.stance,
      confirmed: true,
      wrote: true,
      changed: true,
      added,
      updated,
      removed,
      total: list.length,
      done,
      frozen: subject.frozen === true,
      materials,
      changes: changedFields,
      frozenChange,
      journalLine,
    }
  })

  if (journalFailed) {
    warnings.push('台账没写成，数据已经保存。')
    result.journalWriteFailed = true
  }

  const stance = result.stance
  const subjectTitle = result.subjectTitle ?? id
  if (result.wrote !== true) {
    if (result.confirmed === false && Array.isArray(result.pending) && result.pending.length > 0) {
      const body = [
        `${subjectTitle} 这次会动到：${result.pending.join('、')}。`,
        '',
        '改已有的字段和课纲之前先确认一下（现在什么都没写）。',
        '',
        '对的话，带 confirmed: true 再调一次。',
      ].join('\n')
      return { data: result, body, stance, subject: subjectTitle, warnings }
    }
    return { data: result, body: '这次没有可写的改动（没有新增、修改或删除）。', stance, subject: subjectTitle, warnings }
  }

  const titleOf = new Map(store.readUnits(id).units.units.map(unit => [unit.id, unit.title]))
  const names = ids => ids.map(unitId => titleOf.get(unitId) ?? unitId).join('、')
  const lines = []
  if (result.added.length > 0) lines.push(`- 新加 ${result.added.length} 个：${names(result.added)}`)
  if (result.updated.length > 0) lines.push(`- 改了 ${result.updated.length} 个：${names(result.updated)}`)
  if (result.removed.length > 0) lines.push(`- 删了 ${result.removed.length} 个：${result.removed.join('、')}`)
  if (result.materials.added.length > 0) lines.push(`- 材料新增 ${result.materials.added.length} 份`)
  if (result.materials.updated.length > 0) lines.push(`- 材料更新 ${result.materials.updated.length} 份`)
  if (result.changes.length > 0) lines.push(`- 学科字段：${result.changes.join('、')}`)
  if (result.frozenChange === 'freeze') lines.push('- 课纲冻住了：改单元前要先 unfreeze。')
  if (result.frozenChange === 'unfreeze') lines.push('- 课纲解冻了。')
  lines.push(`- 现在一共 ${result.total} 个单元`)

  const body = [`${subjectTitle} 的课纲更新了。`, '', ...lines].join('\n')
  return { data: result, body, stance, subject: subjectTitle, warnings }
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function validate(store, args) {
  const warnings = []
  const only = args.subject ?? args.id
  const ids = only === undefined || only === null ? store.subjectIds() : [assertId(only, '学科 id')]
  const issues = []
  const counts = { subjects: 0, units: 0, cards: 0, journalLines: 0, materials: 0 }

  const { index } = store.readIndex({ required: false })
  const indexIds = new Set((index?.subjects ?? []).map(entry => entry.id))
  if (index && indexIds.size !== index.subjects.length) {
    issues.push({ code: CODES.CORRUPT_JSON, message: 'index.json 里有重复的学科 id。' })
  }
  for (const ref of index?.subjects ?? []) {
    if (!store.hasSubject(ref.id)) {
      issues.push({ code: CODES.SUBJECT_NOT_FOUND, message: `index.json 登记了 ${ref.id}，但目录下没有 subject.json。` })
    }
  }
  for (const directoryId of store.subjectIds()) {
    if (index && !indexIds.has(directoryId)) {
      issues.push({ code: CODES.SUBJECT_NOT_FOUND, message: `subjects/${directoryId} 存在，但 index.json 里没登记。` })
    }
  }

  for (const id of ids) {
    try {
      const { subject } = store.readSubject(id)
      counts.subjects += 1
      counts.materials += subject.materials.length
      const { units } = store.readUnits(id)
      counts.units += units.units.length
      const { cards } = store.readCards(id)
      counts.cards += cards.cards.length

      const missingConcepts = units.units.filter(unit => (unit.concepts ?? []).length === 0).length
      if (missingConcepts > 0) warnings.push(`${id}：有 ${missingConcepts} 个单元没写 concepts（不算错，但图会稀一点）。`)
      const missingCriteria = units.units.filter(unit => (unit.criteria ?? '').length === 0).length
      if (missingCriteria > 0) warnings.push(`${id}：有 ${missingCriteria} 个单元没写完成判据（不算错）。`)

      try {
        assertDependencies(units.units, id)
      } catch (error) {
        issues.push({ code: error.code ?? CODES.DEP_MISSING, message: error.message })
      }

      const unitIds = new Set(units.units.map(unit => unit.id))
      for (const orphan of cards.cards.filter(card => !unitIds.has(card.unitId))) {
        issues.push({ code: CODES.UNIT_NOT_FOUND, message: `${id}：卡片 ${orphan.id} 指向不存在的单元 ${orphan.unitId}。` })
      }

      const { resume } = store.readResume(id)
      if (resume.status === 'open' && typeof resume.unit === 'string' && !unitIds.has(resume.unit)) {
        issues.push({ code: CODES.UNIT_NOT_FOUND, message: `${id}：resume.json 还停在已不存在的单元 ${resume.unit}。` })
      }
      if (subject.stance === 'sprint' && !subject.deadline) {
        warnings.push(`${id}：冲刺姿态但没有截止日期。`)
      }
    } catch (error) {
      issues.push({ code: error.code ?? CODES.CORRUPT_JSON, message: error.message })
    }
  }

  const journal = store.readJournal(LIMITS.journalKeep)
  counts.journalLines = journal.total
  warnings.push(...journal.warnings)

  const ok = issues.length === 0
  const body = [
    ok ? '没有硬问题。' : `有 ${issues.length} 个问题，数据没动：`,
    '',
    ...(ok ? [] : issues.map(issue => `- [${issue.code}] ${issue.message}`)),
    `- 学科 ${counts.subjects} 个，单元 ${counts.units} 个，卡片 ${counts.cards} 张，材料 ${counts.materials} 份，台账 ${counts.journalLines} 行`,
    warnings.length > 0 ? `- 软提醒 ${warnings.length} 条（不影响使用）` : '',
  ].filter(line => line !== '').join('\n')

  return { data: { ok, errors: issues, counts, ids, total: counts.units }, body, warnings }
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function show(store, args) {
  const warnings = []
  const id = assertId(args.subject ?? args.id, '学科 id')
  const { subject, warnings: subjectWarnings } = store.readSubject(id)
  warnings.push(...subjectWarnings)
  const { units, warnings: unitWarnings } = store.readUnits(id)
  warnings.push(...unitWarnings)
  const { cards } = store.readCards(id)

  const { order } = sortUnits(units.units)
  const byId = new Map(units.units.map(unit => [unit.id, unit]))
  const readiness = unitReadiness(units.units)
  const ordered = order.map(unitId => byId.get(unitId)).filter(Boolean)
  const totalMinutes = ordered.reduce((sum, unit) => sum + (unit.minutes ?? 0), 0)

  // N4: `limit` is accepted (default 30) and clamped into 1..200 rather than
  // rejected; `truncated` says whether it actually bit.
  const hasLimit = args.limit !== undefined && args.limit !== null && args.limit !== ''
  const requestedLimit = Number(args.limit)
  const limit = hasLimit && Number.isFinite(requestedLimit)
    ? Math.min(200, Math.max(1, Math.trunc(requestedLimit)))
    : 30
  const shown = ordered.slice(0, limit)
  const truncated = shown.length < ordered.length

  const blocks = new Map()
  for (const unit of shown) {
    const key = unit.block || '未分组'
    if (!blocks.has(key)) blocks.set(key, [])
    blocks.get(key).push(unit)
  }

  const lines = [`${subject.title} · ${POSTURE_LABELS[subject.stance] ?? subject.stance} · ${ordered.length} 个单元`, '']
  // QA-2 ruling: rows name units by title; ids stay in `data` for upsert.
  const labels = unitLabels(ordered)
  if (ordered.length === 0) {
    lines.push('还没有单元。先学一节，边学边加；或者用 upsert 一次列出来。', '')
  }
  for (const [block, list] of blocks) {
    lines.push(block, '')
    for (const unit of list) {
      // P3: one space after the bullet; meta joined with `·` instead of stacked
      // parentheses, so a line reads `- 论证 · 30 分钟 · 可以先开`.
      const mark = unit.status === 'done' ? '✓ ' : unit.status === 'doing' ? '→ ' : unit.status === 'skipped' ? '· ' : ''
      const depends = unit.dependsOn.length > 0
        ? ` · 需先学${unit.dependsOn.map(id => `「${labels.get(id) ?? '已移除的单元'}」`).join('、')}`
        : ''
      const state = readiness.get(unit.id)?.state
      const hint = state === 'ready' && unit.status === 'todo' ? ' · 可以先开' : ''
      lines.push(`- ${mark}${labels.get(unit.id)} · ${unit.minutes} 分钟${depends}${hint}`)
    }
    lines.push('')
  }
  const done = ordered.filter(unit => unit.status === 'done').length
  if (truncated) {
    lines.push(`- 还有 ${ordered.length - shown.length} 个单元没显示（limit=${limit}；要看全就调大 limit）`)
  }
  lines.push(`- 学完 ${done} / ${ordered.length}；估算总共 ${totalMinutes} 分钟（是单元的估算，不是要你一次学完）`)
  if (subject.materials.length > 0) {
    lines.push(`- 材料 ${subject.materials.length} 份：${subject.materials.slice(0, 5).map(material => material.title).join('、')}`)
  }
  if (cards.cards.length > 0) lines.push(`- 卡片 ${cards.cards.length} 张（study_review due 看今天到期的）`)

  return {
    data: {
      subject: {
        id: subject.id,
        title: subject.title,
        stance: subject.stance,
        tone: subject.tone,
        goal: subject.goal,
        status: subject.status,
        deadline: subject.deadline,
      },
      units: shown.map(unit => ({
        id: unit.id,
        title: unit.title,
        kind: unit.kind,
        block: unit.block,
        minutes: unit.minutes,
        dependsOn: unit.dependsOn,
        concepts: unit.concepts,
        criteria: unit.criteria,
        status: unit.status,
        ready: readiness.get(unit.id)?.state === 'ready',
      })),
      counts: {
        total: ordered.length,
        done,
        todo: ordered.filter(unit => unit.status === 'todo').length,
        doing: ordered.filter(unit => unit.status === 'doing').length,
        skipped: ordered.filter(unit => unit.status === 'skipped').length,
      },
      materials: subject.materials,
      cards: cards.cards.length,
      rendered: lines.join('\n'),
      total: ordered.length,
      shown: shown.length,
      limit,
      truncated,
    },
    body: lines.join('\n'),
    stance: subject.stance,
    subject: subject.title,
    warnings,
  }
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @param {string} action
 * @returns {Promise<object>}
 */
/**
 * Count the note sections that actually say something. Used by `promote` to
 * report what was kept ("keep" is the whole point of a posture change).
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @returns {number}
 */
function countNoteBlocks(store, id) {
  const text = store.readTextFile(id, FILES.note)
  if (typeof text !== 'string' || text.trim() === '') return 0
  let count = 0
  for (const chunk of text.split(/\n(?=## )/)) {
    if (/- /.test(chunk)) count += 1
  }
  return count
}

/**
 * Change posture without touching the outline: 探 → 建 → 冲. All the learner's
 * work (units, notes, explains, cards, materials) is kept as-is — promotion is
 * a stance change, never a regeneration (SPEC A31/A32, ARCH §13.4.2).
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function promote(store, args) {
  const warnings = []
  const only = args.subject ?? args.id
  if (only === undefined || only === null || only === '') {
    fail(CODES.SUBJECT_REQUIRED, 'promote 没给 subject：升格哪个学科？', '先 study_status overview 看学科 id。')
  }
  const id = assertId(only, '学科 id')
  if (args.units !== undefined) {
    fail(CODES.INPUT_INVALID, '升格不接受 units：课纲原样保留，不会被重新生成。', '要改单元用 upsert。')
  }
  store.checkLegacy()
  const { subject, warnings: subjectWarnings } = store.readSubject(id)
  warnings.push(...subjectWarnings)
  if (subject.status === 'archived') {
    fail(CODES.ARCHIVED, '学科已归档，只读。', '归档没有反向操作；要接着学就另开一科，旧内容随时能看。')
  }
  if (subject.frozen === true) {
    fail(CODES.ARCHIVED, '课纲已冻结，先解冻。', '带 unfreeze:true 调一次 upsert，再升格。')
  }
  const target = args.stance
  if (target !== 'build' && target !== 'sprint') {
    // A bad stance is a bad *value*, not an unknown section (review QA-1 / 0.4.2).
    fail(
      CODES.INPUT_INVALID,
      `promote 的 stance=${JSON.stringify(target)} 不认识。`,
      '可用的：build / sprint。',
    )
  }
  const from = subject.stance
  if (target === from) {
    return {
      data: { action: 'promote', from, to: target, confirmed: true, unchanged: true, kept: null, added: [] },
      body: `已经是「${POSTURE_LABELS[target]}」了，这次什么都没改。`,
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  }
  const goal = args.goal !== undefined ? args.goal : subject.goal
  const baseline = args.baseline !== undefined ? args.baseline : subject.baseline
  const deadline = args.deadline !== undefined ? args.deadline : subject.deadline
  const missing = []
  if (target === 'build' && String(goal ?? '').trim() === '') missing.push('goal')
  if (target === 'build' && String(baseline ?? '').trim() === '') missing.push('baseline')
  if (target === 'sprint' && !isDate(deadline)) missing.push('deadline')
  if (missing.length > 0) {
    fail(
      CODES.INPUT_INVALID,
      `升到「${POSTURE_LABELS[target]}」还差${missing.map(key => ` ${key}`).join('、')}。`,
      target === 'build'
        ? '先说说想达到什么、现在会什么，再调一次 promote。'
        : '先给一个截止日期（YYYY-MM-DD），再调一次 promote。',
      { missing },
    )
  }
  if (args.confirmed !== true) {
    return {
      data: { action: 'promote', from, to: target, confirmed: false, wrote: false, missing: [] },
      body: [
        `升格提案：${POSTURE_LABELS[from]} → ${POSTURE_LABELS[target]}。`,
        '',
        '升格只改姿态：单元、便签、讲解、卡片、材料都原样保留，不会重新生成课纲。',
        '确认的话带 confirmed: true 再调一次。',
      ].join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  }
  return store.withLock(async () => {
    const { subject: stored } = store.readSubject(id)
    if (stored.stance !== from) {
      fail(CODES.CONCURRENT_WRITE, '这科在升格之前被别人改过了，这次没有落盘。', '重看一次，再决定要不要升。')
    }
    const stamp = nowIso()
    const kept = {
      notes: countNoteBlocks(store, id),
      explains: countExplainVersions(store.root, id),
      cards: store.readCards(id).cards.cards.length,
      outputs: 0, // promote never reads units.json (review S1)
    }
    const next = {
      ...stored,
      stance: target,
      goal: String(goal ?? '').trim(),
      baseline: String(baseline ?? '').trim(),
      deadline: target === 'sprint' ? deadline : (stored.deadline ?? null),
      updatedAt: stamp,
      rev: (Number.isInteger(stored.rev) ? stored.rev : 0) + 1,
    }
    store.writeSubject(id, next, { expectedRev: stored.rev ?? 0 })
    let journalFailed = false
    try {
      store.appendJournal({
        subject: id,
        event: '升格',
        payload: { op: 'promote', from, to: target, added: 0, updated: 0, total: kept.cards + kept.notes, kept },
      })
    } catch {
      journalFailed = true
      warnings.push('台账没写成，数据已经保存。')
    }
    const body = journalFailed
      ? [
        `升格了：${POSTURE_LABELS[from]} → ${POSTURE_LABELS[target]}。`,
        '',
        '单元、便签、讲解、卡片都留着；台账没写成，数据已经保存。',
      ].join('\n')
      : [
        `升格了：${POSTURE_LABELS[from]} → ${POSTURE_LABELS[target]}。`,
        '',
        '单元、便签、讲解、卡片都留着，什么都没删。',
      ].join('\n')
    return {
      data: {
        action: 'promote',
        from,
        to: target,
        confirmed: true,
        unchanged: false,
        kept,
        added: [],
        journalWriteFailed: journalFailed,
      },
      body,
      stance: target,
      subject: next.title,
      warnings,
    }
  })
}

/**
 * Put a subject on the shelf: readable, not writable, not recommended.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function archive(store, args) {
  const warnings = []
  const only = args.subject ?? args.id
  if (only === undefined || only === null || only === '') {
    fail(CODES.SUBJECT_REQUIRED, 'archive 没给 subject：归档哪个学科？', '先 study_status overview 看学科 id。')
  }
  const id = assertId(only, '学科 id')
  store.checkLegacy()
  const { subject, warnings: subjectWarnings } = store.readSubject(id)
  warnings.push(...subjectWarnings)
  if (subject.status === 'archived') {
    return {
      data: { action: 'archive', status: 'archived', archivedAt: subject.archivedAt ?? null, unchanged: true },
      body: '已经归档了，这次什么都没改。',
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  }
  if (subject.frozen === true) {
    fail(CODES.ARCHIVED, '课纲已冻结，先解冻。', '带 unfreeze:true 调一次 upsert，再归档。')
  }
  if (args.confirmed !== true) {
    return {
      data: { action: 'archive', status: subject.status, confirmed: false, wrote: false },
      body: [
        `归档提案：把「${subject.title}」收起来。`,
        '',
        '归档之后只能看（show / status / export），写操作会被拒绝；笔记、讲解、卡片都还在，不是删除。',
        '确认的话带 confirmed: true 再调一次。',
      ].join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  }
  return store.withLock(async () => {
    const { subject: stored } = store.readSubject(id)
    if (stored.status === 'archived') {
      return {
        data: { action: 'archive', status: 'archived', archivedAt: stored.archivedAt ?? null, unchanged: true },
        body: '已经归档了，这次什么都没改。',
        stance: stored.stance,
        subject: stored.title,
        warnings,
      }
    }
    // A day marker, not a clock: `archivedAt` sits next to dates everywhere it
    // is shown (`status`, `export`), and the validator keeps fields day-shaped.
    const stamp = today()
    const next = {
      ...stored,
      status: 'archived',
      archivedAt: stamp,
      updatedAt: stamp,
      rev: (Number.isInteger(stored.rev) ? stored.rev : 0) + 1,
    }
    store.writeSubject(id, next, { expectedRev: stored.rev ?? 0 })
    const { index } = store.readIndex({ required: false })
    if (index) {
      const ref = index.subjects.find(item => item.id === id)
      const nextIndex = {
        ...index,
        rev: (Number.isInteger(index.rev) ? index.rev : 0) + 1,
        updatedAt: stamp,
        subjects: index.subjects.map(item => (item.id === id ? { ...item, status: 'archived', archivedAt: stamp } : item)),
      }
      try {
        store.writeIndex(nextIndex, ref ? { expectedRev: index.rev ?? 0 } : {})
      } catch (error) {
        warnings.push(`索引没写成（${error?.code ?? '未知'}），下次打开看板会重新登记。`)
      }
    }
    let journalFailed = false
    try {
      store.appendJournal({ subject: id, event: '归档', payload: { reason: String(args.reason ?? '').slice(0, 200) } })
    } catch {
      journalFailed = true
      warnings.push('台账没写成，数据已经保存。')
    }
    return {
      data: {
        action: 'archive',
        status: 'archived',
        archivedAt: stamp,
        unchanged: false,
        journalWriteFailed: journalFailed,
      },
      body: `归档了：「${next.title}」不再出现在「现在可以做什么」；笔记、讲解、卡片都还在，随时能看。`,
      stance: next.stance,
      subject: next.title,
      warnings,
    }
  })
}

/**
 * @param {{store: import('./store.js').Store, action: string}} input
 * @returns {Promise<{data: object, body: string, stance?: string, subject?: string, warnings: string[]}>}
 */
export async function curriculumTool(input) {
  const { store, action } = input
  if (typeof action !== 'string' || action.length === 0) {
    fail(
      CODES.SECTION_UNKNOWN,
      'study_curriculum 缺 action。',
      '可用的：scaffold / upsert / validate / show / promote / archive。',
    )
  }
  const subjectArg = input.subject ?? input.id
  if (action !== 'validate' && (subjectArg === undefined || subjectArg === null || subjectArg === '')) {
    fail(
      CODES.SUBJECT_REQUIRED,
      `study_curriculum ${action} 没给 subject：改哪个学科？`,
      '先 study_status overview 看学科 id；要开新的就直接给 id。',
    )
  }
  let result
  if (action === 'scaffold') result = await scaffold(store, input)
  else if (action === 'upsert') result = await upsert(store, input)
  else if (action === 'validate') result = await validate(store, input)
  else if (action === 'show') result = await show(store, input)
  else if (action === 'promote') result = await promote(store, input)
  else if (action === 'archive') result = await archive(store, input)
  else {
    fail(
      CODES.SECTION_UNKNOWN,
      `study_curriculum 没有 action=${JSON.stringify(action)}。`,
      '可用的：scaffold / upsert / validate / show / promote / archive。',
    )
  }
  return result
}

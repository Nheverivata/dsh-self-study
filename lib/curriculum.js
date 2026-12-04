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
import fs from 'node:fs'
import path from 'node:path'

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
  validateCards,
  validateResume,
  validateSubject,
  validateTone,
  validateUnits,
} from './schema.js'
import { t } from './i18n.js'
import { FILES, explainDir, fileFor, indexFile, journalPath } from './paths.js'
import { exists } from './atomic.js'
import { countExplainVersions } from './knowledge.js'
import { findForbidden, unitLabels } from './render.js'
import { assertDependencies, sortUnits, unitReadiness } from './store.js'
import { loadMaterials, mergeForCurriculum } from './materials.js'
import { TARGETS } from './migrations.js'
import {
  POSTURES,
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

/**
 * Outline and progress wording, keyed by the posture rule that allows it. The
 * sentence is built when it is shown: a module-level string would freeze the
 * language that happened to be active when this file was imported.
 * @type {Record<string, string>}
 */
const OUTLINE_KEYS = {
  none: 'curriculum.outline.none',
  grow: 'curriculum.outline.grow',
  frozen: 'curriculum.outline.frozen',
}

/** @type {Record<string, string>} */
const PROGRESS_KEYS = {
  none: 'curriculum.progress.none',
  stock: 'curriculum.progress.stock',
  coverage: 'curriculum.progress.coverage',
}

/**
 * Posture and tone names for a rendered sentence. `stance.js` exports them only
 * in Chinese, so each name goes through the message table here.
 * @type {Record<string, string>}
 */
const POSTURE_KEYS = {
  explore: 'curriculum.posture.explore',
  build: 'curriculum.posture.build',
  sprint: 'curriculum.posture.sprint',
}

/** @type {Record<string, string>} */
const TONE_KEYS = {
  peer: 'curriculum.tone.peer',
  mentor: 'curriculum.tone.mentor',
  neutral: 'curriculum.tone.neutral',
}

/**
 * Why `inferStance()` picked a posture, by branch: that function explains
 * itself with one Chinese sentence, which would otherwise leak into English
 * output. The branch is the part that gets localized.
 * @type {Record<string, string>}
 */
const REASON_KEYS = {
  sprint: 'curriculum.reason.deadline',
  build: 'curriculum.reason.evidence',
  explore: 'curriculum.reason.explore',
}

/**
 * @param {Record<string, string>} keys
 * @param {string} value
 * @returns {string} the translated label, or the raw value for an unknown one
 */
function label(keys, value) {
  const key = keys[value]
  return key ? t(key) : String(value)
}

/**
 * Unit counts read "1 unit" / "2 units" in English; zh keeps one form.
 * @param {number} count
 * @returns {string}
 */
function unitCount(count) {
  return t(count === 1 ? 'curriculum.show.unit_one' : 'curriculum.show.unit_many', { count })
}

/**
 * The note document a new subject starts with.
 *
 * Every line here is a *file format*, not a sentence: `session.js`'s
 * `NOTE_BLOCKS` appends to these four `###` headings and `map.js` reads them
 * (and skips the `（待补）` placeholder) to find points and open questions. So
 * the headings stay literal Chinese until that protocol moves to one shared
 * keyed constant — translating them here would split a note into two sets of
 * sections the other two modules cannot see.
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
  const none = t('curriculum.unitdoc.empty')
  const depends = unit.dependsOn && unit.dependsOn.length > 0
    ? unit.dependsOn.join(t('curriculum.list.comma'))
    : none
  const concepts = unit.concepts && unit.concepts.length > 0
    ? unit.concepts.join(t('curriculum.list.semicolon'))
    : none
  const todo = t('curriculum.unitdoc.todo')
  return [
    `# ${unit.title}`,
    '',
    t('curriculum.unitdoc.field.subject', { title: subject.title }),
    t('curriculum.unitdoc.field.kind', { kind: unit.kind }),
    t('curriculum.unitdoc.field.minutes', { minutes: t('core.minutes', { minutes: unit.minutes }) }),
    t('curriculum.unitdoc.field.output', {
      value: unit.hasOutput ? t('curriculum.unitdoc.yes') : t('curriculum.unitdoc.no'),
    }),
    t('curriculum.unitdoc.field.concepts', { concepts }),
    t('curriculum.unitdoc.field.depends', { depends }),
    '',
    t('curriculum.unitdoc.section.explain'),
    '',
    todo,
    '',
    t('curriculum.unitdoc.section.quote'),
    '',
    todo,
    '',
    t('curriculum.unitdoc.section.exercise'),
    '',
    todo,
    '',
    t('curriculum.unitdoc.section.output'),
    '',
    todo,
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
      fail(
        CODES.NOTE_INCOMPLETE,
        t('curriculum.material.not_object'),
        t('curriculum.material.not_object.hint'),
      )
    }
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (title.length === 0) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('curriculum.material.title_missing'),
        t('curriculum.material.title_missing.hint'),
      )
    }
    if (title.length > 200) {
      fail(
        CODES.NOTE_INCOMPLETE,
        t('curriculum.material.title_too_long', { limit: 200 }),
        t('curriculum.hint.shorten'),
      )
    }
    if (raw.kind !== undefined && raw.kind !== null && !MATERIAL_KINDS.includes(raw.kind)) {
      fail(
        CODES.SECTION_UNKNOWN,
        t('curriculum.material.kind_unknown', { kinds: MATERIAL_KINDS.join(' / ') }),
        t('curriculum.material.kind_unknown.hint'),
      )
    }
    const kind = typeof raw.kind === 'string' ? raw.kind : 'other'
    const id = typeof raw.id === 'string' && raw.id.length > 0
      ? assertId(raw.id, t('core.label.material_id'))
      : null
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
  // A title may legitimately name a duration (`30 天速成`); only the measured
  // families are refused up front. Comparing against the localized `why` keeps
  // that allowance true in every language, not only in Chinese.
  const allowed = new Set([t('render.why.day_count'), t('render.why.streak_run')])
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
    t('curriculum.error.forbidden', { field: first.field, word: first.word, why: first.why }),
    t('curriculum.error.forbidden.hint'),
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
    t('curriculum.error.explore_units', { count }),
    t('curriculum.error.explore_units.hint'),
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
  const id = assertId(args.subject ?? args.id, t('core.label.subject_id'))
  const extra = assertSubjectFields(args)
  store.checkLegacy()

  const existing = readSubjectOrNull(store, id)
  const tone = args.tone === undefined || args.tone === null
    ? (existing?.tone ?? validateTone(args.tone))
    : validateTone(args.tone)
  const title = extra.title ?? existing?.title
  const stanceArg = args.stance === undefined || args.stance === null ? null : args.stance
  if (stanceArg !== null && !POSTURES.includes(stanceArg)) {
    fail(
      CODES.SECTION_UNKNOWN,
      t('curriculum.error.stance_unknown', { postures: POSTURES.join(' / ') }),
      t('curriculum.error.stance_unknown.hint'),
    )
  }
  const inferred = stanceArg === null
    ? inferStance({ title: title ?? id, goal: extra.goal, evidence: extra.evidence, deadline: extra.deadline })
    : null
  // An existing subject keeps its posture unless the caller names a new one:
  // renaming a subject must not silently re-infer how it is studied.
  const stance = stanceArg ?? (existing ? existing.stance : (inferred?.stance ?? 'build'))

  if (!existing && title === undefined) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('curriculum.error.title_required'),
      t('curriculum.error.title_required.hint'),
    )
  }
  if (title !== undefined && title.length > TEXT_LIMITS.title) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('curriculum.error.title_too_long', { limit: TEXT_LIMITS.title }),
      t('curriculum.hint.shorten'),
    )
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
      t('curriculum.error.archived'),
      t('curriculum.error.archived.scaffold_hint'),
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
      body: t('curriculum.scaffold.noop', { title: existing.title }),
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
    const question = t('curriculum.confirm.question')
    const pending = [...missing, ...changes]
    if (replacesUnits) pending.push(t('curriculum.pending.units'))
    if (addsMaterials) pending.push(t('curriculum.pending.materials'))
    const body = [
      existing
        ? t('curriculum.confirm.intro_existing')
        : t('curriculum.confirm.intro_new'),
      '',
      t('curriculum.confirm.title', { title }),
      t('curriculum.confirm.posture', {
        posture: label(POSTURE_KEYS, stance),
        outline: label(OUTLINE_KEYS, rules.outline),
      }),
      t('curriculum.confirm.reason', {
        reason: inferred
          ? t(REASON_KEYS[inferred.stance] ?? 'curriculum.reason.explore')
          : t('curriculum.confirm.reason.inferred', { posture: label(POSTURE_KEYS, stance) }),
      }),
      '',
      t('curriculum.confirm.tone', { tone: label(TONE_KEYS, tone) }),
      extra.goal ? t('curriculum.confirm.goal', { goal: extra.goal }) : t('curriculum.confirm.goal_missing'),
      extra.deadline
        ? t('curriculum.confirm.deadline', { deadline: extra.deadline })
        : t('curriculum.confirm.deadline_none'),
      unitsInput
        ? t('curriculum.confirm.units_count', { count: unitsInput.length })
        : t('curriculum.confirm.units_later'),
      stance === 'explore' ? t('curriculum.confirm.explore_note') : '',
      materialsInput.length > 0 ? t('curriculum.confirm.materials', { count: materialsInput.length }) : '',
      '',
      existing
        ? t('curriculum.confirm.will_touch', { list: pending.join(t('curriculum.list.comma')) })
        : '',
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
          t('curriculum.error.units_limit', { limit: LIMITS.units, count: list.length }),
          t('curriculum.error.units_limit.scaffold_hint'),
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
    warnings.push(t('curriculum.journal.failed'))
    result.journalWriteFailed = true
  }

  const subject = readSubjectOrNull(store, id)
  const rules = stanceRules(stance)
  const subjectTitle = subject?.title ?? title
  const headline = result.created
    ? t('curriculum.scaffold.done.created', { title: subjectTitle })
    : result.changes.length > 0
      ? t('curriculum.scaffold.done.changed', {
        title: subjectTitle,
        changes: result.changes.join(t('curriculum.list.comma')),
      })
      : t('curriculum.scaffold.done.repaired', {
        title: subjectTitle,
        filled: result.filled.join(t('curriculum.list.comma')) || t('curriculum.scaffold.done.none_missing'),
      })
  const body = [
    headline,
    '',
    t('curriculum.scaffold.done.files', { id }),
    t('curriculum.scaffold.done.posture', {
      posture: label(POSTURE_KEYS, stance),
      progress: label(PROGRESS_KEYS, rules.progress),
    }),
    result.units > 0
      ? t('curriculum.scaffold.done.units', { count: result.units })
      : t('curriculum.scaffold.done.units_none'),
    '',
    t('curriculum.scaffold.done.no_default'),
    '',
    t('curriculum.scaffold.done.next'),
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
  const id = assertId(args.subject ?? args.id, t('core.label.subject_id'))
  const hasUnits = Array.isArray(args.units)
  const hasMaterials = Array.isArray(args.materials)
  const hasRemovals = Array.isArray(args.removeUnits)
  const extra = assertSubjectFields(args)
  const hasSubjectWork = Object.keys(extra).length > 0 || args.freeze === true || args.unfreeze === true
  if (!hasUnits && !hasMaterials && !hasRemovals && !hasSubjectWork) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('curriculum.error.upsert_nothing'),
      t('curriculum.error.upsert_nothing.hint'),
    )
  }
  if (args.freeze === true && args.unfreeze === true) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('curriculum.error.freeze_conflict'),
      t('curriculum.error.freeze_conflict.hint'),
    )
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
      fail(
        CODES.ARCHIVED,
        t('curriculum.error.archived'),
        t('curriculum.error.archived.hint'),
      )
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
      const target = assertId(unitId, t('curriculum.label.unit_to_delete'))
      if (removed.includes(target)) continue
      if (!merged.has(target)) {
        fail(
          CODES.UNIT_NOT_FOUND,
          t('curriculum.error.unit_missing', { target }),
          t('curriculum.error.unit_missing.hint'),
        )
      }
      const dependents = [...merged.values()].filter(unit => unit.id !== target && (unit.dependsOn ?? []).includes(target))
      if (dependents.length > 0) {
        fail(
          CODES.DEP_MISSING,
          t('curriculum.error.unit_dependents', {
            target,
            dependents: dependents.map(unit => unit.id).join(t('curriculum.list.comma')),
          }),
          t('curriculum.error.unit_dependents.hint'),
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
        t('curriculum.error.units_limit', { limit: LIMITS.units, count: list.length }),
        t('curriculum.error.units_limit.upsert_hint'),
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
        t('curriculum.error.frozen'),
        t('curriculum.error.frozen.upsert_hint'),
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
    if (updated.length > 0) pending.push(t('curriculum.pending.updated_units', { count: updated.length }))
    if (removed.length > 0) pending.push(t('curriculum.pending.removed_units', { count: removed.length }))
    if (materials.updated.length > 0) {
      pending.push(t('curriculum.pending.updated_materials', { count: materials.updated.length }))
    }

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
    warnings.push(t('curriculum.journal.failed'))
    result.journalWriteFailed = true
  }

  const stance = result.stance
  const subjectTitle = result.subjectTitle ?? id
  if (result.wrote !== true) {
    if (result.confirmed === false && Array.isArray(result.pending) && result.pending.length > 0) {
      const body = [
        t('curriculum.upsert.confirm.list', {
          title: subjectTitle,
          pending: result.pending.join(t('curriculum.list.comma')),
        }),
        '',
        t('curriculum.upsert.confirm.body'),
        '',
        t('curriculum.upsert.confirm.question'),
      ].join('\n')
      return { data: result, body, stance, subject: subjectTitle, warnings }
    }
    return {
      data: result,
      body: t('curriculum.upsert.noop'),
      stance,
      subject: subjectTitle,
      warnings,
    }
  }

  const titleOf = new Map(store.readUnits(id).units.units.map(unit => [unit.id, unit.title]))
  const names = ids => ids.map(unitId => titleOf.get(unitId) ?? unitId).join(t('curriculum.list.comma'))
  const lines = []
  if (result.added.length > 0) {
    lines.push(t('curriculum.upsert.done.added', { count: result.added.length, names: names(result.added) }))
  }
  if (result.updated.length > 0) {
    lines.push(t('curriculum.upsert.done.updated', { count: result.updated.length, names: names(result.updated) }))
  }
  if (result.removed.length > 0) {
    lines.push(t('curriculum.upsert.done.removed', {
      count: result.removed.length,
      names: result.removed.join(t('curriculum.list.comma')),
    }))
  }
  if (result.materials.added.length > 0) {
    lines.push(t('curriculum.upsert.done.materials_added', { count: result.materials.added.length }))
  }
  if (result.materials.updated.length > 0) {
    lines.push(t('curriculum.upsert.done.materials_updated', { count: result.materials.updated.length }))
  }
  if (result.changes.length > 0) {
    lines.push(t('curriculum.upsert.done.fields', {
      fields: result.changes.join(t('curriculum.list.comma')),
    }))
  }
  if (result.frozenChange === 'freeze') lines.push(t('curriculum.upsert.done.frozen'))
  if (result.frozenChange === 'unfreeze') lines.push(t('curriculum.upsert.done.unfrozen'))
  lines.push(t('curriculum.upsert.done.total', { count: result.total }))

  const body = [t('curriculum.upsert.done.title', { title: subjectTitle }), '', ...lines].join('\n')
  return { data: result, body, stance, subject: subjectTitle, warnings }
}

/**
 * `validate` is the one action that must return normally on a root whose files
 * are older *or newer* than this plugin (ARCH §15.2.4): it reads versions raw,
 * reports them in `counts.schemaOutdated`, and never raises
 * STUDY_E_SCHEMA_VERSION or STUDY_E_SCHEMA_NEWER. That is why nothing below
 * goes through `store.readSubject()` and friends — those readers call
 * `checkVersion`, which would turn a diagnostic into a hard failure.
 *
 * `deep` adds the three cross-file checks of §15.2.2 (index ↔ directories with
 * a `kind`, card ownership with duplicate ids, journal bad lines) plus the two
 * soft counts (over-cap units, explain version gaps). Shallow output stays
 * field-for-field what v0.6.1 returned, with one extra `counts.schemaOutdated`.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function validate(store, args) {
  const deep = args.deep === true
  if (args.deep !== undefined && args.deep !== null && typeof args.deep !== 'boolean') {
    fail(
      CODES.INPUT_INVALID,
      t('curriculum.validate.deep.type'),
      t('curriculum.validate.deep.type.hint'),
    )
  }
  const warnings = []
  const issues = []
  const root = store.root
  const only = args.subject ?? args.id
  const counts = { subjects: 0, units: 0, cards: 0, journalLines: 0, materials: 0, schemaOutdated: 0 }
  if (deep) {
    Object.assign(counts, {
      journalBadLines: 0,
      missingSubjects: 0,
      unregisteredSubjects: 0,
      orphanCards: 0,
      duplicateCardIds: 0,
      overCapUnits: 0,
    })
  }

  const indexRead = readRawJson(root, 'index.json')
  let index = null
  if (indexRead.exists) {
    if (!isPlainObject(indexRead.value)) {
      issues.push({ code: CODES.CORRUPT_JSON, message: t('curriculum.validate.index_broken') })
    } else {
      index = indexRead.value
    }
  }
  const refs = index && Array.isArray(index.subjects) ? index.subjects.filter(isPlainObject) : []
  const indexIds = new Set(refs.map(ref => ref.id).filter(id => typeof id === 'string'))
  if (refs.length !== indexIds.size) {
    issues.push({ code: CODES.CORRUPT_JSON, message: t('curriculum.validate.duplicate_ids') })
  }
  // Mutual missing is a global fact: check the whole index even when one
  // subject was asked for, otherwise an unregistered directory would hide.
  for (const id of indexIds) {
    if (!store.hasSubject(id)) {
      const issue = {
        code: CODES.SUBJECT_NOT_FOUND,
        message: t('curriculum.validate.registered_missing', { id }),
      }
      if (deep) issue.data = { id, kind: 'missing' }
      issues.push(issue)
      if (deep) counts.missingSubjects += 1
    }
  }
  for (const directoryId of store.subjectIds()) {
    if (index && !indexIds.has(directoryId)) {
      const issue = {
        code: CODES.SUBJECT_NOT_FOUND,
        message: t('curriculum.validate.unregistered', { id: directoryId }),
      }
      if (deep) issue.data = { id: directoryId, kind: 'unregistered' }
      issues.push(issue)
      if (deep) counts.unregisteredSubjects += 1
    }
  }

  let ids = only === undefined || only === null ? store.subjectIds() : [assertId(only, t('core.label.subject_id'))]
  // "All active subjects": an archived one is not expected to be complete.
  if (deep && (only === undefined || only === null)) {
    ids = ids.filter((id) => {
      const read = readRawJson(root, path.join('subjects', id, FILES.subject))
      return !(isPlainObject(read.value) && read.value.status === 'archived')
    })
  }

  // A bare version read: never `checkVersion`, so a v1 or v3 file is counted
  // here instead of aborting the whole check.
  counts.schemaOutdated = countOutdatedVersions(root, store.subjectIds())

  for (const id of ids) {
    const subjectRead = readRawJson(root, path.join('subjects', id, FILES.subject))
    if (!subjectRead.exists) {
      issues.push({
        code: CODES.SUBJECT_NOT_FOUND,
        message: t('curriculum.validate.subject_missing', { id }),
      })
      continue
    }
    const subjectChecked = validateFile(validateSubject, subjectRead, issues, `subjects/${id}/${FILES.subject}`)
    if (!subjectChecked) continue
    const subject = subjectChecked.subject
    counts.subjects += 1
    counts.materials += subject.materials.length

    const unitsRead = readRawJson(root, path.join('subjects', id, FILES.units))
    const unitsChecked = validateFile(validateUnits, unitsRead, issues, `subjects/${id}/${FILES.units}`)
    if (!unitsChecked) continue
    const units = unitsChecked.units.units
    counts.units += units.length

    const missingConcepts = units.filter(unit => (unit.concepts ?? []).length === 0).length
    if (missingConcepts > 0) {
      warnings.push(t('curriculum.validate.concepts_missing', { id, count: missingConcepts }))
    }
    const missingCriteria = units.filter(unit => (unit.criteria ?? '').length === 0).length
    if (missingCriteria > 0) {
      warnings.push(t('curriculum.validate.criteria_missing', { id, count: missingCriteria }))
    }
    try {
      assertDependencies(units, id)
    } catch (error) {
      issues.push({ code: error.code ?? CODES.DEP_MISSING, message: error.message })
    }

    const cardsRead = readRawJson(root, path.join('subjects', id, FILES.cards))
    const cardsChecked = validateFile(validateCards, cardsRead, issues, `subjects/${id}/${FILES.cards}`)
    if (cardsChecked) {
      const cards = cardsChecked.cards.cards
      counts.cards += cards.length
      const unitIds = new Set(units.map(unit => unit.id))
      for (const orphan of cards.filter(card => !unitIds.has(card.unitId))) {
        issues.push({
          code: CODES.UNIT_NOT_FOUND,
          message: t('curriculum.validate.orphan_card', { id, card: orphan.id, unit: orphan.unitId }),
        })
        if (deep) {
          counts.orphanCards += 1
          const last = issues[issues.length - 1]
          last.data = { id, card: orphan.id, unitId: orphan.unitId }
        }
      }
      if (deep) {
        const seen = new Map()
        for (const card of cards) {
          const bucket = seen.get(card.id) ?? []
          bucket.push(card.id)
          seen.set(card.id, bucket)
        }
        for (const [cardId, bucket] of seen) {
          if (bucket.length < 2) continue
          counts.duplicateCardIds += bucket.length - 1
          issues.push({
            code: CODES.CORRUPT_JSON,
            message: t('curriculum.validate.duplicate_card_ids', { id, card: cardId, count: bucket.length }),
            data: { id, cardIds: bucket },
          })
        }
        for (const unit of units) {
          const active = cards.filter(card => card.unitId === unit.id && card.retired !== true).length
          if (active > 6) counts.overCapUnits += 1
        }
      }
    }

    const resumeRead = readRawJson(root, path.join('subjects', id, FILES.resume))
    const resumeChecked = validateFile(validateResume, resumeRead, issues, `subjects/${id}/${FILES.resume}`)
    if (resumeChecked) {
      const resume = resumeChecked.resume
      const unitIds = new Set(units.map(unit => unit.id))
      if (resume.status === 'open' && typeof resume.unit === 'string' && !unitIds.has(resume.unit)) {
        issues.push({
          code: CODES.UNIT_NOT_FOUND,
          message: t('curriculum.validate.resume_unit', { id, unit: resume.unit }),
        })
      }
    }
    if (subject.stance === 'sprint' && !subject.deadline) {
      warnings.push(t('curriculum.validate.sprint_no_deadline', { id }))
    }

    if (deep) {
      warnings.push(...explainGapWarnings(store.root, id, units))
    }
  }

  const journalScan = scanJournalFile(store.root)
  counts.journalLines = journalScan.total
  if (journalScan.badLines > 0) {
    warnings.push(t('journal.lines.skipped', { count: journalScan.badLines }))
    if (deep) counts.journalBadLines = journalScan.badLines
  }

  const ok = issues.length === 0
  const body = [
    ok
      ? t('curriculum.validate.ok')
      : t('curriculum.validate.issues', { count: issues.length }),
    '',
    ...(ok
      ? []
      : issues.map(issue => t('curriculum.validate.line', {
        code: issue.code,
        message: issue.message,
      }))),
    t('curriculum.validate.counts', {
      subjects: counts.subjects,
      units: counts.units,
      cards: counts.cards,
      materials: counts.materials,
      lines: counts.journalLines,
    }),
    deep
      ? t('curriculum.validate.deep_counts', {
        bad: counts.journalBadLines,
        orphan: counts.orphanCards,
        over: counts.overCapUnits,
      })
      : '',
    warnings.length > 0 ? t('curriculum.validate.warnings', { count: warnings.length }) : '',
  ].filter(line => line !== '').join('\n')

  const data = deep
    ? { ok, deep: true, errors: issues, counts, ids, total: counts.units }
    : { ok, errors: issues, counts, ids, total: counts.units }
  return { data, body, warnings }
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Read one JSON file exactly as it sits on disk. Parse failures are returned,
 * not thrown: `validate` must keep going (§15.2.4).
 * @param {string} root
 * @param {string} relative
 * @returns {{exists: boolean, value: any, parseError: Error|null}}
 */
function readRawJson(root, relative) {
  let text
  try {
    text = fs.readFileSync(path.join(root, relative), 'utf8')
  } catch (error) {
    return { exists: false, value: null, parseError: null }
  }
  try {
    return { exists: true, value: JSON.parse(text), parseError: null }
  } catch (error) {
    return { exists: true, value: null, parseError: error }
  }
}

/**
 * Run the normal reader for a file with its version pinned to the current one,
 * so the check is about content, never about the version (§15.2.4).
 * @param {(raw: object) => object} validateFn
 * @param {{exists: boolean, value: any, parseError: Error|null}} read
 * @param {object[]} issues
 * @param {string} relative
 * @returns {any|null}
 */
function validateFile(validateFn, read, issues, relative) {
  if (read.parseError) {
    issues.push({ code: CODES.CORRUPT_JSON, message: t('curriculum.validate.file_broken', { file: relative }) })
    return null
  }
  if (!read.exists) {
    issues.push({ code: CODES.CORRUPT_JSON, message: t('curriculum.validate.file_missing', { file: relative }) })
    return null
  }
  if (!isPlainObject(read.value)) {
    issues.push({ code: CODES.CORRUPT_JSON, message: t('curriculum.validate.file_broken', { file: relative }) })
    return null
  }
  try {
    return validateFn({ ...read.value, schemaVersion: SCHEMA_VERSION })
  } catch (error) {
    issues.push({ code: error.code ?? CODES.CORRUPT_JSON, message: error.message })
    return null
  }
}

/**
 * Count files whose raw `schemaVersion` is not what this plugin expects —
 * lower and higher both count, nothing is migrated here (§15.2.4).
 * @param {string} root
 * @param {string[]} subjectIds
 * @returns {number}
 */
function countOutdatedVersions(root, subjectIds) {
  const files = ['index.json']
  if (exists(path.join(root, 'settings.json'))) files.push('settings.json')
  for (const id of subjectIds) {
    for (const name of [FILES.subject, FILES.units, FILES.resume, FILES.cards, FILES.materials, FILES.knowledge]) {
      const relative = path.join('subjects', id, name)
      if (exists(path.join(root, relative))) files.push(relative)
    }
  }
  let outdated = 0
  for (const relative of files) {
    const read = readRawJson(root, relative)
    if (!isPlainObject(read.value)) continue
    const target = TARGETS[path.basename(relative)]
    if (!Number.isInteger(target)) continue
    if (read.value.schemaVersion !== target) outdated += 1
  }
  return outdated
}

/**
 * @param {string} root
 * @returns {{total: number, badLines: number}}
 */
function scanJournalFile(root) {
  let text
  try {
    text = fs.readFileSync(journalPath(root), 'utf8')
  } catch {
    return { total: 0, badLines: 0 }
  }
  let total = 0
  let badLines = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    total += 1
    try {
      const parsed = JSON.parse(trimmed)
      if (!isPlainObject(parsed)) badLines += 1
    } catch {
      badLines += 1
    }
  }
  return { total, badLines }
}

/**
 * Explain transcripts are versioned v1, v2, …; a gap means a version file went
 * missing. Only a warning: the transcript that is there still reads fine.
 * @param {string} root
 * @param {string} id
 * @param {object[]} units
 * @returns {string[]}
 */
function explainGapWarnings(root, id, units) {
  const warnings = []
  for (const unit of units) {
    const dir = path.join(explainDir(root, id), unit.id)
    let names = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      continue
    }
    const versions = names
      .map(name => /^v(\d+)\.md$/.exec(name))
      .filter(Boolean)
      .map(match => Number(match[1]))
      .sort((left, right) => left - right)
    if (versions.length === 0) continue
    const highest = versions[versions.length - 1]
    const missing = highest - versions.length
    if (missing > 0) warnings.push(t('curriculum.validate.explain_gap', { id, unit: unit.id, count: missing }))
  }
  return warnings
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
async function show(store, args) {
  const warnings = []
  const id = assertId(args.subject ?? args.id, t('core.label.subject_id'))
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
    const key = unit.block || t('curriculum.show.ungrouped')
    if (!blocks.has(key)) blocks.set(key, [])
    blocks.get(key).push(unit)
  }

  const lines = [
    t('curriculum.show.header', {
      title: subject.title,
      posture: label(POSTURE_KEYS, subject.stance),
      units: unitCount(ordered.length),
    }),
    '',
  ]
  // QA-2 ruling: rows name units by title; ids stay in `data` for upsert.
  const labels = unitLabels(ordered)
  if (ordered.length === 0) {
    lines.push(t('curriculum.show.empty'), '')
  }
  for (const [block, list] of blocks) {
    lines.push(block, '')
    for (const unit of list) {
      // P3: one space after the bullet; meta joined with `·` instead of stacked
      // parentheses, so a line reads `- 论证 · 30 分钟 · 可以先开`.
      const mark = unit.status === 'done' ? '✓ ' : unit.status === 'doing' ? '→ ' : unit.status === 'skipped' ? '· ' : ''
      const depends = unit.dependsOn.length > 0
        ? t('curriculum.show.depends', {
          list: unit.dependsOn
            .map(unitId => t('curriculum.show.depends.item', {
              title: labels.get(unitId) ?? t('curriculum.show.depends.missing'),
            }))
            .join(t('curriculum.list.comma')),
        })
        : ''
      const state = readiness.get(unit.id)?.state
      const hint = state === 'ready' && unit.status === 'todo' ? t('curriculum.show.ready') : ''
      lines.push(t('curriculum.show.row', {
        mark,
        title: labels.get(unit.id),
        minutes: t('core.minutes', { minutes: unit.minutes }),
        depends,
        hint,
      }))
    }
    lines.push('')
  }
  const done = ordered.filter(unit => unit.status === 'done').length
  if (truncated) {
    lines.push(t('curriculum.show.truncated', { count: ordered.length - shown.length, limit }))
  }
  lines.push(t('curriculum.show.progress', {
    done,
    total: ordered.length,
    minutes: t('core.minutes', { minutes: totalMinutes }),
  }))
  if (subject.materials.length > 0) {
    lines.push(t('curriculum.show.materials', {
      count: subject.materials.length,
      titles: subject.materials.slice(0, 5).map(material => material.title).join(t('curriculum.list.comma')),
    }))
  }
  if (cards.cards.length > 0) lines.push(t('curriculum.show.cards', { count: cards.cards.length }))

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
    fail(
      CODES.SUBJECT_REQUIRED,
      t('curriculum.error.promote_subject'),
      t('curriculum.error.status_hint'),
    )
  }
  const id = assertId(only, t('core.label.subject_id'))
  if (args.units !== undefined) {
    fail(
      CODES.INPUT_INVALID,
      t('curriculum.error.promote_units'),
      t('curriculum.error.promote_units.hint'),
    )
  }
  store.checkLegacy()
  const { subject, warnings: subjectWarnings } = store.readSubject(id)
  warnings.push(...subjectWarnings)
  if (subject.status === 'archived') {
    fail(
      CODES.ARCHIVED,
      t('curriculum.error.archived'),
      t('curriculum.error.archived.hint'),
    )
  }
  if (subject.frozen === true) {
    fail(
      CODES.ARCHIVED,
      t('curriculum.error.frozen'),
      t('curriculum.error.frozen.promote_hint'),
    )
  }
  const target = args.stance
  if (target !== 'build' && target !== 'sprint') {
    // A bad stance is a bad *value*, not an unknown section (review QA-1 / 0.4.2).
    fail(
      CODES.INPUT_INVALID,
      t('curriculum.error.promote_stance', { value: JSON.stringify(target) }),
      t('curriculum.error.promote_stance.hint'),
    )
  }
  const from = subject.stance
  if (target === from) {
    return {
      data: { action: 'promote', from, to: target, confirmed: true, unchanged: true, kept: null, added: [] },
      body: t('curriculum.promote.same', { posture: label(POSTURE_KEYS, target) }),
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
      t('curriculum.error.promote_missing', {
        posture: label(POSTURE_KEYS, target),
        fields: missing.map(field => ` ${field}`).join(t('curriculum.list.comma')),
      }),
      target === 'build'
        ? t('curriculum.error.promote_missing.hint_build')
        : t('curriculum.error.promote_missing.hint_sprint'),
      { missing },
    )
  }
  if (args.confirmed !== true) {
    return {
      data: { action: 'promote', from, to: target, confirmed: false, wrote: false, missing: [] },
      body: [
        t('curriculum.promote.proposal', {
          from: label(POSTURE_KEYS, from),
          to: label(POSTURE_KEYS, target),
        }),
        '',
        t('curriculum.promote.proposal.body'),
        t('curriculum.confirm.confirmed'),
      ].join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  }
  return store.withLock(async () => {
    const { subject: stored } = store.readSubject(id)
    if (stored.stance !== from) {
      fail(
        CODES.CONCURRENT_WRITE,
        t('curriculum.error.promote_concurrent'),
        t('curriculum.error.promote_concurrent.hint'),
      )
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
      warnings.push(t('curriculum.journal.failed'))
    }
    const headline = t('curriculum.promote.done', {
      from: label(POSTURE_KEYS, from),
      to: label(POSTURE_KEYS, target),
    })
    const body = journalFailed
      ? [headline, '', t('curriculum.promote.done.journal_failed')].join('\n')
      : [headline, '', t('curriculum.promote.done.kept')].join('\n')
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
    fail(
      CODES.SUBJECT_REQUIRED,
      t('curriculum.error.archive_subject'),
      t('curriculum.error.status_hint'),
    )
  }
  const id = assertId(only, t('core.label.subject_id'))
  store.checkLegacy()
  const { subject, warnings: subjectWarnings } = store.readSubject(id)
  warnings.push(...subjectWarnings)
  if (subject.status === 'archived') {
    return {
      data: { action: 'archive', status: 'archived', archivedAt: subject.archivedAt ?? null, unchanged: true },
      body: t('curriculum.archive.same'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  }
  if (subject.frozen === true) {
    fail(
      CODES.ARCHIVED,
      t('curriculum.error.frozen'),
      t('curriculum.error.frozen.archive_hint'),
    )
  }
  if (args.confirmed !== true) {
    return {
      data: { action: 'archive', status: subject.status, confirmed: false, wrote: false },
      body: [
        t('curriculum.archive.proposal', { title: subject.title }),
        '',
        t('curriculum.archive.proposal.body'),
        t('curriculum.confirm.confirmed'),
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
        body: t('curriculum.archive.same'),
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
        warnings.push(t('curriculum.archive.index_failed', {
          code: error?.code ?? t('curriculum.label.unknown'),
        }))
      }
    }
    let journalFailed = false
    try {
      store.appendJournal({ subject: id, event: '归档', payload: { reason: String(args.reason ?? '').slice(0, 200) } })
    } catch {
      journalFailed = true
      warnings.push(t('curriculum.journal.failed'))
    }
    return {
      data: {
        action: 'archive',
        status: 'archived',
        archivedAt: stamp,
        unchanged: false,
        journalWriteFailed: journalFailed,
      },
      body: t('curriculum.archive.done', { title: next.title }),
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
      t('curriculum.error.missing_action'),
      t('curriculum.error.action_hint'),
    )
  }
  const subjectArg = input.subject ?? input.id
  if (action !== 'validate' && (subjectArg === undefined || subjectArg === null || subjectArg === '')) {
    fail(
      CODES.SUBJECT_REQUIRED,
      t('curriculum.error.subject_required', { action }),
      t('curriculum.error.subject_required.hint'),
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
      t('curriculum.error.action_unknown', { value: JSON.stringify(action) }),
      t('curriculum.error.action_hint'),
    )
  }
  return result
}

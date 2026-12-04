/**
 * `study_session`: the loop of one sitting.
 *
 * open  → 定落点与时长（时长必须现场给，绝不沿用上次）
 * note  → 便签只有一个落点：`note.md` 的 `## <单元>` 分节
 * chat  → 板块复盘写 `review/<板块>.md`，再次聊追加日期小节
 * close → 写游标、收窄下一步；同 payload 重放幂等
 *
 * explain 的状态机在 `explain.js`，这里不 import 它，避免 session ↔ explain 成环；
 * `index.js` 按 `action` 分派（`explain.js` 单向依赖本模块的读上下文助手）。
 * @module dsh-self-study/session
 */

import crypto from 'node:crypto'

import {
  CODES,
  LIMITS,
  SESSION_MINUTES,
  StudyError,
  TEXT_LIMITS,
  assertId,
  daysBetween,
  fail,
  isDate,
  nowIso,
  today,
} from './schema.js'
import { t } from './i18n.js'
import { stateOf } from './knowledge.js'
import { sortUnits, unitReadiness } from './store.js'
import { byTone, quoteLearner, unitLabels } from './render.js'
import { cardLimit, dueCards } from './schedule.js'
import {
  CARD_FROM_POINTS_MAX,
  LIMITED_SOURCES,
  UNIT_CARD_LIMIT,
  mergeCards,
  pointsToEntries,
} from './cards.js'

// 卡量规则只在 `schedule.js` 有一份；这里 re-export 保持旧调用面不变。
export { cardLimit, dueCards } from './schedule.js'

/** 追问上限：一个 active 段内最多 3 次。 */
export const PROBE_LIMIT = 3

/** `content` 超过这个字节数就截断（ARCH §4.1 第 9 步）。 */
export const CONTENT_LIMIT = 8 * 1024

/** 便签分节里固定的四个小标题（顺序即渲染顺序）。 */
export const NOTE_BLOCKS = Object.freeze(['定位', '要点', '什么时候想起它', '还没搞懂'])

/**
 * `NOTE_BLOCKS` 是 `note.md` 里的固定分节名（写入文件时保持中文）；只在把便签
 * 拼成给人读的正文时换成当前语言。
 * @type {Record<string, string>}
 */
const NOTE_BLOCK_KEYS = Object.freeze({
  '定位': 'session.note.block.positioning',
  '要点': 'session.note.block.points',
  '什么时候想起它': 'session.note.block.recall_cue',
  '还没搞懂': 'session.note.block.unclear',
})

/** @param {string} name @returns {string} 分节名的当前语言写法 */
function noteBlockLabel(name) {
  const key = NOTE_BLOCK_KEYS[name]
  return key ? t(key) : name
}

/** 下一步的短标签，用来拼「下次从「论证」的「讲解」接着」。 */
export const STEP_LABELS = Object.freeze({
  locate: '定位',
  read: '读',
  explain: '讲解',
  quiz: '出题',
  note: '便签',
  chat: '聊',
  close: '收尾',
  closed: '读',
})

/** close 可写的 step（`closed` 只是读出来的历史值）。 */
const WRITABLE_STEPS = ['locate', 'read', 'explain', 'quiz', 'note', 'chat', 'close']

/** 句子里的 step 标签走 i18n；`STEP_LABELS` 仍是导出的中文常量，供旧调用面使用。 */
function stepLabel(step) {
  return STEP_LABELS[step] ? t(`session.step.${step}`) : t('session.step.read')
}

const VERDICTS = ['passed', 'partial', 'failed']

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/**
 * @param {object} unit
 * @returns {string} the label used next to a unit title in the plan
 */
function unitLine(unit) {
  return unit.partial
    ? t('session.plan.partial_note', { minutes: unit.minutes })
    : t('core.minutes', { minutes: unit.minutes })
}

/**
 * 一组名字按当前语言加引号、连接（概念清单等）。
 * @param {string[]} items
 * @returns {string}
 */
function quotedList(items) {
  return items.map(item => t('session.name_quote', { name: item })).join(t('session.list_sep'))
}

/**
 * @param {object[]} units
 * @param {string|null} anchorId
 * @returns {object[]} topologically sorted units after the anchor
 */
function unitsAfter(units, anchorId) {
  const byId = new Map((units ?? []).map(unit => [unit.id, unit]))
  const { order } = sortUnits(units)
  const index = anchorId ? order.indexOf(anchorId) : -1
  const ids = index >= 0 ? order.slice(index + 1) : order
  return ids.map(id => byId.get(id)).filter(Boolean)
}

/**
 * @param {object[]} units
 * @param {string|null} currentId
 * @returns {object|null} the next ready unit after the current one
 */
export function nextReadyAfter(units, currentId) {
  const readiness = unitReadiness(units)
  const after = unitsAfter(units, currentId ?? null)
  const found = after.find(unit => readiness.get(unit.id)?.state === 'ready')
  return found ?? null
}

/**
 * What `study_status` would recommend right now: the first not-finished unit in
 * topological order whose prerequisites are met (F2, QA-2).
 *
 * `close` must agree with `study_status` — status is the single source of truth.
 * After a partial/failed sitting the learner stays on the unit they just
 * struggled with, so a hand-picked `nextUnit` is not adopted.
 * @param {object[]} units
 * @returns {object|null}
 */
export function recommendedUnit(units) {
  const readiness = unitReadiness(units)
  const byId = new Map(units.map(unit => [unit.id, unit]))
  const { order } = sortUnits(units)
  for (const id of order) {
    const unit = byId.get(id)
    if (!unit) continue
    if (unit.status === 'done' || unit.status === 'skipped') continue
    if (readiness.get(id)?.state !== 'ready') continue
    return unit
  }
  return null
}

// ---------------------------------------------------------------------------
// 上下文与落盘
// ---------------------------------------------------------------------------

/**
 * Read the four files a session action needs, refusing archived subjects.
 *
 * Deliberately not locked: callers run it *inside* `store.withLock`, which is
 * the only place a write transaction may start (ARCH §5.1).
 * @param {import('./store.js').Store} store
 * @param {unknown} subjectArg
 * @returns {{id: string, subject: object, units: object[], resume: object, cards: object, warnings: string[]}}
 */
export function loadContext(store, subjectArg) {
  const id = assertId(subjectArg, t('core.label.subject_id'))
  store.checkLegacy()
  if (!store.hasSubject(id)) {
    throw new StudyError(
      CODES.SUBJECT_NOT_FOUND,
      t('session.err.no_subject'),
      { hint: t('session.err.no_subject.hint') },
    )
  }

  const warnings = []
  const subjectRead = store.readSubject(id)
  warnings.push(...subjectRead.warnings)
  const subject = subjectRead.subject
  if (subject.status === 'archived') {
    fail(
      CODES.ARCHIVED,
      t('session.err.archived', { title: subject.title }),
      t('session.err.archived.hint'),
    )
  }

  const unitsRead = store.readUnits(id)
  warnings.push(...unitsRead.warnings)
  const resumeRead = store.readResume(id)
  warnings.push(...resumeRead.warnings)
  const cardsRead = store.readCards(id)
  warnings.push(...cardsRead.warnings)

  return {
    id,
    subject,
    units: unitsRead.units.units,
    resume: resumeRead.resume,
    cards: cardsRead.cards,
    warnings,
  }
}

/**
 * @param {string} subjectId
 * @returns {string} `s-<8hex>`
 */
export function newSessionId(subjectId) {
  return `s-${crypto.createHash('sha256').update(`${subjectId}:${nowIso()}:${crypto.randomBytes(8).toString('hex')}`).digest('hex').slice(0, 8)}`
}

/**
 * Append one ledger line; a failed append never rolls back what is already on
 * disk (ARCH §5.4). Returns the warning instead of throwing.
 * @param {import('./store.js').Store} store
 * @param {object} entry
 * @returns {{warnings: string[], failed: boolean}}
 */
export function safeLedger(store, entry) {
  try {
    const { warnings } = store.appendJournal(entry)
    return { warnings, failed: false }
  } catch (error) {
    if (error instanceof StudyError) {
      return {
        warnings: [t('session.ledger.failed', { code: error.code })],
        failed: true,
      }
    }
    throw error
  }
}

/**
 * @param {object} resume
 * @returns {object} a copy with `rev + 1`
 */
export function bumpResume(resume) {
  return { ...resume, rev: resume.rev + 1, schemaVersion: 2 }
}

/**
 * @param {string} unitId
 * @param {string} at
 * @returns {object} a fresh explain segment for a new session
 */
export function freshExplain(unitId, at = nowIso()) {
  return {
    unit: unitId ?? '',
    probeCount: 0,
    active: true,
    mustRestate: false,
    degraded: false,
    lastReaction: null,
    pendingUnclear: false,
    updatedAt: at,
  }
}

/**
 * B10 touch point (ARCH §5.1): after a sitting writes its main file, record
 * "last studied" in `subject.json` and "last touched" in `index.json` inside the
 * same lock. Both revs advance; a failed write surfaces as CONCURRENT_WRITE.
 * @param {import('./store.js').Store} store
 * @param {string} subjectId
 * @param {object} subject
 * @param {string} at
 * @returns {string[]} warnings
 */
export function touchSubject(store, subjectId, subject, at) {
  const warnings = []
  const { index, warnings: indexWarnings } = store.readIndex({ required: false })
  if (!index) {
    warnings.push(...indexWarnings.filter(item => typeof item === 'string'))
    warnings.push(t('session.index.no_list'))
    return warnings
  }
  const entry = index.subjects.find(item => item.id === subjectId)
  if (!entry) {
    warnings.push(t('session.index.no_subject', { subject: subjectId }))
    return warnings
  }
  // One touch per subject per day is enough (ARCH §5.2 B10): open already moved
  // both fields, so note/explain/close in the same sitting must not write index
  // again just to store the same date. A fresh subject still needs its first
  // touch even though scaffold stamped `index.lastTouchedAt` today.
  const day = String(at).slice(0, 10)
  const subjectDay = typeof subject.lastStudiedAt === 'string' ? subject.lastStudiedAt.slice(0, 10) : null
  if (
    subjectDay === day
    && typeof entry.lastTouchedAt === 'string'
    && entry.lastTouchedAt.slice(0, 10) === day
  ) {
    return warnings
  }

  const rev = Number.isInteger(subject.rev) ? subject.rev : 0
  store.writeSubject(subjectId, { ...subject, lastStudiedAt: at, updatedAt: at, rev: rev + 1 }, { expectedRev: rev })

  const indexRev = Number.isInteger(index.rev) ? index.rev : 0
  store.writeIndex({
    ...index,
    rev: indexRev + 1,
    subjects: index.subjects.map(item => (item.id === subjectId ? { ...item, lastTouchedAt: at } : item)),
  }, { expectedRev: indexRev })
  return warnings
}

/**
 * @param {object} resume
 * @returns {string} the step the next sitting should pick up
 */
export function nextStep(resume) {  if (!resume || !resume.unit) return 'locate'
  if (resume.step === 'closed' || resume.step === 'close') return 'read'
  return STEP_LABELS[resume.step] ? resume.step : 'read'
}

// ---------------------------------------------------------------------------
// 计划
// ---------------------------------------------------------------------------

/**
 * Fit the sitting into `minutes`. Pure: no IO, no clock (ARCH §4.1 第 7 步).
 *
 * 收尾项不参与总和；剩余不足 5 分钟就留在收尾里，够 5 分钟又没下一节时
 * 把时间加给当前单元（`partial=false`）。计划总和恒 ≤ minutes。
 * @param {object[]} units
 * @param {number} minutes
 * @param {object|null} resume the anchor: `resume.unit` is where we continue
 * @param {object[]} cardsDue
 * @returns {{items: object[], totalMinutes: number, truncated: boolean, reviewCount: number, reviewMinutes: number, unplaced: number}}
 */
export function fitPlan(units, minutes, resume, cardsDue) {
  const reviewCount = Math.min(cardLimit(minutes), cardsDue.length)
  const reviewMinutes = reviewCount > 0 ? Math.min(5, Math.max(1, Math.round(reviewCount * 0.5))) : 0

  /** @type {object[]} */
  const items = []
  let remaining = minutes
  if (reviewCount > 0) {
    items.push({ unitId: null, title: t('session.plan.review_title', { count: reviewCount }), minutes: reviewMinutes, partial: false, kind: 'review' })
    remaining -= reviewMinutes
  }

  const anchor = resume?.unit ? units.find(unit => unit.id === resume.unit) : null
  const readiness = unitReadiness(units)
  /** @type {object[]} */
  const candidates = []
  if (anchor && anchor.status !== 'done' && readiness.get(anchor.id)?.state !== 'blocked') candidates.push(anchor)
  for (const unit of unitsAfter(units, anchor?.id ?? null)) {
    if (unit.status === 'done') continue
    if (readiness.get(unit.id)?.state !== 'ready') continue
    if (candidates.some(item => item.id === unit.id)) continue
    candidates.push(unit)
  }

  let truncated = false
  for (const unit of candidates) {
    if (remaining < 5) break
    const take = Math.min(unit.minutes, remaining)
    items.push({
      unitId: unit.id,
      title: unit.title,
      minutes: take,
      partial: take < unit.minutes,
      kind: 'unit',
    })
    if (take < unit.minutes) truncated = true
    remaining -= take
    if (take < unit.minutes) break
  }

  let unplaced = 0
  const lastUnit = [...items].reverse().find(item => item.kind === 'unit')
  if (remaining >= 5 && lastUnit) {
    lastUnit.minutes += remaining
    lastUnit.partial = false
    remaining = 0
  } else if (remaining >= 5) {
    unplaced = remaining
    remaining = 0
    truncated = true
  }

  items.push({ unitId: null, title: t('session.plan.close_title'), minutes: remaining, partial: false, kind: 'close' })
  const totalMinutes = items
    .filter(item => item.kind !== 'close')
    .reduce((sum, item) => sum + item.minutes, 0)

  return { items, totalMinutes, truncated, reviewCount, reviewMinutes, unplaced }
}

// ---------------------------------------------------------------------------
// note.md：解析只看 `##` / `###` 标题与 `- ` 行
// ---------------------------------------------------------------------------

/**
 * @param {string|undefined} text
 * @returns {{head: string, preamble: string[], sections: object[]}}
 */
export function parseNote(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const doc = { head: '', preamble: [], sections: [] }
  /** @type {object|null} */
  let section = null
  /** @type {{name: string, lines: string[]}|null} */
  let block = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (index === 0 && line.startsWith('# ')) {
      doc.head = line.trim()
      continue
    }
    if (line.startsWith('## ')) {
      section = { title: line.slice(3).trim(), blocks: {}, extra: [], preamble: [] }
      doc.sections.push(section)
      block = null
      continue
    }
    if (line.startsWith('### ')) {
      if (!section) {
        doc.preamble.push(line)
        continue
      }
      const name = line.slice(4).trim()
      block = { name, lines: [] }
      if (NOTE_BLOCKS.includes(name)) section.blocks[name] = block
      else section.extra.push(block)
      continue
    }
    if (block) {
      block.lines.push(line)
      continue
    }
    if (section) section.preamble.push(line)
    else doc.preamble.push(line)
  }

  // 块内的排版空行不属于内容：只留中间的空行，两头去掉。
  for (const sect of doc.sections) {
    const blocks = [...Object.values(sect.blocks), ...sect.extra]
    for (const item of blocks) {
      while (item.lines.length > 0 && item.lines[0].trim() === '') item.lines.shift()
      while (item.lines.length > 0 && item.lines[item.lines.length - 1].trim() === '') item.lines.pop()
    }
  }
  return doc
}

/**
 * @param {object} doc
 * @param {string} fallbackHead
 * @returns {string}
 */
export function renderNoteDocument(doc, fallbackHead) {
  const out = []
  const head = doc.head || fallbackHead
  if (head) out.push(head, '')

  const preamble = doc.preamble.filter(line => line.trim().length > 0)
  if (preamble.length > 0) out.push(...preamble, '')

  for (const section of doc.sections) {
    out.push(`## ${section.title}`, '')
    const sectionPreamble = (section.preamble ?? []).filter(line => line.trim().length > 0)
    if (sectionPreamble.length > 0) out.push(...sectionPreamble, '')

    for (const name of NOTE_BLOCKS) {
      const block = section.blocks?.[name]
      const body = (block?.lines ?? []).filter(line => line.trim().length > 0)
      // A `##` section the learner added by hand has no template blocks; do not
      // invent four empty `###` headings under it (review N2).
      if (!block && body.length === 0) continue
      out.push(`### ${name}`, '')
      if (body.length > 0) out.push(...body, '')
    }
    for (const extra of section.extra ?? []) {
      const body = extra.lines.filter(line => line.trim().length > 0)
      out.push(`### ${extra.name}`, '')
      if (body.length > 0) out.push(...body, '')
    }
  }
  return `${out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
}

/**
 * @param {object} section
 * @param {string} title
 * @returns {number} 1-based index of the section, for「第 N 节」
 */
function sectionIndex(doc, title) {
  return doc.sections.findIndex(section => section.title === title) + 1
}

/**
 * @param {object} doc
 * @param {string} title
 * @returns {object} the (possibly new) section
 */
function ensureSection(doc, title) {
  let section = doc.sections.find(candidate => candidate.title === title)
  if (!section) {
    section = { title, blocks: {}, extra: [], preamble: [] }
    doc.sections.push(section)
  }
  return section
}

/**
 * @param {object} section
 * @param {string} name
 * @returns {{name: string, lines: string[]}}
 */
function blockOf(section, name) {
  if (!section.blocks[name]) section.blocks[name] = { name, lines: [] }
  return section.blocks[name]
}

/**
 * @param {object} section
 * @param {string} name
 * @param {string} text
 */
function putParagraph(section, name, text) {
  const block = blockOf(section, name)
  block.lines = [text]
}

/**
 * 课纲模板里的小节是「（待补）」；第一次往里写东西时把它清掉，
 * 否则会留下一个占位符加一条真内容。
 * @param {object} block
 */
function dropPlaceholder(block) {
  block.lines = block.lines.filter(line => line.trim().length > 0 && line.trim() !== '（待补）')
}

/**
 * @param {object} section
 * @param {string} name
 * @param {string} item
 */
function addBullet(section, name, item) {
  const block = blockOf(section, name)
  const clean = String(item).trim().replace(/^-\s*/, '')
  if (clean.length === 0) return
  dropPlaceholder(block)
  const known = new Set(block.lines.map(line => line.trim().replace(/^-\s*/, '')))
  if (known.has(clean)) return
  block.lines.push(`- ${clean}`)
}

/**
 * @param {object} section
 * @param {string} name
 * @param {string} text
 */
function addParagraph(section, name, text) {
  const clean = String(text).trim()
  if (clean.length === 0) return
  const block = blockOf(section, name)
  dropPlaceholder(block)
  if (block.lines.some(line => line.trim() === clean)) return
  block.lines.push(clean)
}

// ---------------------------------------------------------------------------
// 输入校验
// ---------------------------------------------------------------------------

/**
 * @param {unknown} value
 * @param {number} max
 * @param {string} label
 * @param {{required?: boolean}} [options]
 * @returns {string}
 */
function readText(value, max, label, options = {}) {
  if (value === undefined || value === null) {
    if (options.required) fail(CODES.NOTE_INCOMPLETE, t('session.err.required', { label }), t('session.err.hint.write_one'))
    return ''
  }
  if (typeof value !== 'string') {
    fail(CODES.NOTE_INCOMPLETE, t('session.err.not_text', { label }), t('session.err.hint.write_one'))
  }
  const text = value.trim()
  if (options.required && text.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, t('session.err.required', { label }), t('session.err.hint.write_one'))
  }
  if (text.length > max) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('session.err.too_long', { label, max, length: text.length }),
      t('session.err.hint.shorten'),
    )
  }
  return text
}

/**
 * @param {unknown} value
 * @param {number} max
 * @returns {string[]}
 */
function readTextList(value, max) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    fail(CODES.NOTE_INCOMPLETE, t('session.err.list_expected'), t('session.err.hint.one_per_line'))
  }
  if (value.length > 20) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('session.err.list_limit', { count: value.length }),
      t('session.err.hint.split'),
    )
  }
  return value.map((item, index) => readText(item, max, t('session.err.item', { index: index + 1 })))
}

/**
 * @param {unknown} value
 * @param {number} previous
 * @returns {number}
 */
function assertMinutes(value, previous) {
  if (value === undefined || value === null) {
    const hint = Number.isInteger(previous) && previous > 0
      ? `\n${t('session.minutes.previous', { minutes: previous })}`
      : `\n${t('session.minutes.no_previous')}`
    fail(
      CODES.MINUTES_REQUIRED,
      t('session.minutes.required', { min: SESSION_MINUTES.min, max: SESSION_MINUTES.max, hint }),
      t('session.minutes.required.hint'),
    )
  }
  if (!Number.isInteger(value) || value < SESSION_MINUTES.min || value > SESSION_MINUTES.max) {
    fail(
      CODES.MINUTES_RANGE,
      t('session.minutes.range', {
        min: SESSION_MINUTES.min,
        max: SESSION_MINUTES.max,
        value: String(value),
      }),
      t('session.minutes.range.hint'),
    )
  }
  return value
}

// ---------------------------------------------------------------------------
// open
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function open(store, args) {
  const subjectId = assertId(args.subject, t('core.label.subject_id'))
  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(
      CODES.SUBJECT_NOT_FOUND,
      t('session.err.no_subject'),
      { hint: t('session.err.no_subject.hint') },
    )
  }

  return store.withLock(async () => {
    const context = loadContext(store, subjectId)
    const { subject, units, resume, cards } = context
    // F4 (QA-3): sentences must use the same `标题（2）` label as show/status.
    const labels = unitLabels(units)
    const warnings = [...context.warnings]
    const on = today()
    const at = nowIso()

    const minutes = assertMinutes(args.minutes, resume.minutes)
    const tone = subject.tone
    // 上一节还没收尾就再开一节：允许，但正文要说清楚（ruling 9）。
    const previousSessionId = resume.status === 'open' && resume.sessionId ? resume.sessionId : null

    // 体检闸门：隔了太久、还有没讲通的单元、今天没做过体检 → 先体检。
    if (args.unit === undefined || args.unit === null) {
      // lastStudiedAt 是带偏移的时间戳，只取日期部分算间隔。
      const lastRaw = subject.lastStudiedAt ?? resume.closedAt ?? null
      const last = typeof lastRaw === 'string' ? lastRaw.slice(0, 10) : null
      const gap = isDate(last) ? daysBetween(last, on) : null
      const threshold = Number.isInteger(subject.checkupAfterDays) ? subject.checkupAfterDays : 7
      const anchorUnit = resume.unit ? units.find(unit => unit.id === resume.unit) : null
      if (gap !== null && gap > threshold && anchorUnit && resume.checkup?.date !== on) {
        const journal = store.readJournal(LIMITS.journalKeep)
        if (stateOf(anchorUnit, journal.entries) !== 'solid') {
          const body = [
            t('session.open.checkup', { subject: subject.title }),
            t('session.open.checkup.next'),
          ].join('\n')
          return {
            data: {
              action: 'open',
              sessionId: null,
              minutes,
              checkupRequired: true,
              resumeSource: 'checkup',
              resume: { unit: resume.unit, step: resume.step, lastLine: resume.lastLine },
              unit: null,
              plan: [],
              cards: { count: 0, minutes: 0 },
              notePath: null,
              unitDocPath: null,
              content: body,
            },
            body,
            stance: subject.stance,
            subject: subject.title,
            warnings,
          }
        }
      }
    }

    // 选这一节的落点。
    const explicitUnit = args.unit === undefined || args.unit === null
      ? null
      : assertId(args.unit, t('core.label.unit_id'))
    let anchor = null
    let unitNote = ''
    if (explicitUnit) {
      anchor = units.find(unit => unit.id === explicitUnit) ?? null
      if (!anchor) {
        throw new StudyError(
          CODES.UNIT_NOT_FOUND,
          t('session.err.unit_missing', { subject: subject.title, unit: explicitUnit }),
          { hint: t('session.err.unit_missing.hint') },
        )
      }
      unitNote = ` · ${t('session.open.unit_note.learn', { title: labels.get(anchor.id) })}`
    } else if (args.continue !== false && resume.unit && resume.step !== 'closed') {
      const found = units.find(unit => unit.id === resume.unit) ?? null
      if (found && found.status !== 'done') {
        anchor = found
        unitNote = ` · ${t('session.open.unit_note.resume', { title: labels.get(found.id) })}`
      }
    }
    if (!anchor) {
      anchor = nextReadyAfter(units, null)
      if (anchor) unitNote = ` · ${t('session.open.unit_note.start', { title: labels.get(anchor.id) })}`
    }

    // 没有可开的单元就不建 session：resume.unit 会是 null，写到 explain.unit
    // 就成了空串，之后 close/note/status 都过不了校验（review M1）。
    // 空课纲与「全学完」走同一个出口：先让用户加单元，零写盘。
    if (!anchor) {
      const emptyCurriculum = units.length === 0
      const body = emptyCurriculum
        ? [
          t('session.open.curriculum_empty', { subject: subject.title }),
          t('session.open.add_units'),
        ].join('\n')
        : [
          t('session.open.no_openable', { subject: subject.title }),
          t('session.open.add_units'),
        ].join('\n')
      return {
        data: {
          action: 'open',
          sessionId: null,
          emptyCurriculum: true,
          minutes,
          checkupRequired: false,
          resumeSource: 'pre-write',
          resume: null,
          unit: null,
          plan: [],
          cards: { count: 0, minutes: 0 },
          notePath: null,
          unitDocPath: null,
          content: body,
        },
        body,
        stance: subject.stance,
        subject: subject.title,
        warnings,
      }
    }

    const due = dueCards(cards, on)
    const plan = fitPlan(units, minutes, anchor ? { ...resume, unit: anchor.id } : { ...resume, unit: null }, due)

    const sessionId = newSessionId(subjectId)
    const nextResume = {
      ...bumpResume(resume),
      sessionId,
      unit: anchor ? anchor.id : null,
      step: 'locate',
      minutes,
      status: 'open',
      plan: plan.items,
      openedAt: at,
      notePoints: [],
      explain: freshExplain(anchor.id, at),
    }
    store.writeResume(subjectId, nextResume)
    warnings.push(...touchSubject(store, subjectId, subject, at))
    const ledger = safeLedger(store, {
      event: '开节',
      subject: subjectId,
      unit: anchor ? anchor.id : undefined,
      payload: {
        minutes,
        plan: plan.items.map(item => ({ unitId: item.unitId, minutes: item.minutes })),
      },
    })
    warnings.push(...ledger.warnings)

    const notePath = 'note.md'
    const unitDocPath = anchor ? `units/${anchor.id}.md` : null
    const content = readSittingContent(store, subjectId, anchor, subject.title, warnings)

    // 渲染：先定落点，再列安排，最后问从哪儿开始。
    const lines = [t('session.open.header', { minutes, subject: subject.title, note: unitNote }), '']
    if (!anchor && units.length === 0) {
      lines.splice(1, 1, t('session.open.no_units'))
    } else if (!anchor) {
      lines.splice(1, 1, t('session.open.all_done'))
    }
    if (previousSessionId) lines.push(t('session.open.previous_open'), '')
    if (anchor && resume.lastLine) lines.push(t('session.open.last_line', { quote: quoteLearner(resume.lastLine) }))
    if (anchor) {
      lines.push(t('session.open.plan_title'))
      plan.items.forEach((item, index) => {
        if (item.kind === 'review') lines.push(t('session.plan.review_line', { index: index + 1, count: plan.reviewCount, minutes: item.minutes }))
        else if (item.kind === 'unit') lines.push(t('session.plan.unit_line', { index: index + 1, title: labels.get(item.unitId) ?? item.title, line: unitLine(item) }))
        else lines.push(item.minutes > 0
          ? t('session.plan.close_line', { index: index + 1, minutes: item.minutes })
          : t('session.plan.close_line_plain', { index: index + 1 }))
      })
      if (plan.unplaced > 0) lines.push(t('session.plan.unplaced', { minutes: plan.unplaced }))
      lines.push('')
      lines.push(byTone(
        tone,
        t('session.open.prompt.peer'),
        t('session.open.prompt.mentor'),
        t('session.open.prompt.neutral'),
      ))
    }

    return {
      data: {
        action: 'open',
        sessionId,
        rev: nextResume.rev,
        minutes,
        checkupRequired: false,
        resumeSource: 'pre-write',
        previousSessionId,
        resume: resume.sessionId || resume.unit
          ? { unit: resume.unit, step: resume.step, lastLine: resume.lastLine }
          : null,
        unit: anchor
          ? { id: anchor.id, title: anchor.title, minutes: anchor.minutes, path: unitDocPath }
          : null,
        plan: plan.items,
        cards: { count: plan.reviewCount, minutes: plan.reviewMinutes },
        notePath,
        unitDocPath,
        content,
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

/**
 * @param {import('./store.js').Store} store
 * @param {string} subjectId
 * @param {object|null} unit
 * @param {string} subjectTitle
 * @param {string[]} warnings
 * @returns {string}
 */
function readSittingContent(store, subjectId, unit, subjectTitle, warnings) {
  if (!unit) return ''
  let content = ''
  let doc = ''
  try {
    doc = store.readTextFile(subjectId, `units/${unit.id}.md`) ?? ''
  } catch {
    doc = ''
  }
  if (doc.trim().length === 0) {
    doc = [
      `# ${unit.title}`,
      '',
      t('session.unit_doc.kind', { kind: unit.kind }),
      t('session.unit_doc.minutes', { minutes: unit.minutes }),
      t('session.unit_doc.criteria', { criteria: unit.criteria || t('session.unit_doc.no_criteria') }),
      t('session.unit_doc.concepts', {
        concepts: unit.concepts.length > 0 ? unit.concepts.join(t('session.list_sep')) : t('session.unit_doc.no_concepts'),
      }),
      t('session.unit_doc.depends', {
        depends: unit.dependsOn.length > 0 ? unit.dependsOn.join(t('session.list_sep')) : t('session.unit_doc.no_depends'),
      }),
    ].join('\n')
  }
  content = doc

  try {
    const note = store.readTextFile(subjectId, 'note.md') ?? ''
    const parsed = parseNote(note)
    const section = parsed.sections.find(candidate => candidate.title === unit.title)
    if (section) {
      const noteLines = []
      for (const name of NOTE_BLOCKS) {
        const body = (section.blocks[name]?.lines ?? []).filter(line => line.trim().length > 0)
        if (body.length === 0) continue
        noteLines.push(`### ${noteBlockLabel(name)}`, ...body, '')
      }
      if (noteLines.length > 0) content = `${content.trimEnd()}\n\n${t('session.unit_doc.note_section')}\n\n${noteLines.join('\n').trimEnd()}`
    }
  } catch {
    // 便签读不出来不影响开场；下一次 note 会重建分节。
  }

  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > CONTENT_LIMIT) {
    warnings.push(t('session.unit_doc.truncated', { bytes, limit: CONTENT_LIMIT }))
    content = Buffer.from(content, 'utf8').subarray(0, CONTENT_LIMIT).toString('utf8')
  }
  if (content.trim().length === 0) content = t('session.unit_doc.no_body', { subject: subjectTitle, title: unit.title })
  return content
}

// ---------------------------------------------------------------------------
// note
// ---------------------------------------------------------------------------

/**
 * Read `cardFromPoints` at the tool boundary (ARCH §15.4.5): absent is fine,
 * anything that is not an array (including null) is `STUDY_E_INPUT_INVALID`,
 * and more than 20 indices is refused. Individual bad indices are **not**
 * refused here — they are ignored one by one inside `pointsToEntries`.
 * @param {unknown} value
 * @returns {number[]|null}
 */
function readCardFromPoints(value) {
  if (value === undefined) return null
  if (!Array.isArray(value)) {
    fail(
      CODES.INPUT_INVALID,
      t('session.card_from_points.type'),
      t('session.card_from_points.type.hint'),
    )
  }
  if (value.length > CARD_FROM_POINTS_MAX) {
    fail(
      CODES.INPUT_INVALID,
      t('session.card_from_points.too_many', { max: CARD_FROM_POINTS_MAX, count: value.length }),
      t('session.card_from_points.too_many.hint'),
    )
  }
  return value
}

/**
 * Turn the chosen points into cards and persist them (ARCH §15.4.5).
 *
 * Shared by `note` and `close`: the only difference is the index space the
 * caller passes in. A cards write failure is reported as a warning and never
 * fails the sitting — the note / close itself is already on disk.
 *
 * @param {import('./store.js').Store} store
 * @param {string} subjectId
 * @param {object|null} unit
 * @param {string[]} points the index space
 * @param {number[]|null} indices
 * @param {string} on today (YYYY-MM-DD)
 * @param {string[]} warnings
 * @returns {{cards: string[], mergedCards: {keptId: string, droppedPrompt: string}[],
 *   skippedCards: number, cardCap: {unit: string, active: number, limit: number}|null,
 *   cardsWriteFailed: boolean}}
 */
async function writePointCards(store, subjectId, unit, points, indices, on, warnings) {
  const outcome = {
    cards: [],
    mergedCards: [],
    skippedCards: 0,
    cardCap: null,
    cardsWriteFailed: false,
  }
  if (!Array.isArray(indices) || indices.length === 0) return outcome

  const resolved = pointsToEntries(indices, points, unit, warnings)
  outcome.skippedCards += resolved.skipped
  if (resolved.usable === 0) {
    warnings.push(t('cards.index.none'))
    return outcome
  }

  const cardsRead = store.readCards(subjectId)
  warnings.push(...cardsRead.warnings)
  const merged = mergeCards(cardsRead.cards, subjectId, resolved.entries, on, warnings, {
    unitLimit: UNIT_CARD_LIMIT,
    limitedSources: LIMITED_SOURCES,
  })
  outcome.mergedCards = merged.merged
  outcome.skippedCards += merged.skipped.length
  if (merged.cap) outcome.cardCap = merged.cap
  outcome.cards = merged.created

  if (merged.changed) {
    try {
      await store.writeCards(subjectId, {
        ...cardsRead.cards,
        rev: (cardsRead.cards.rev ?? 0) + 1,
        cards: merged.cards,
      })
    } catch (error) {
      outcome.cardsWriteFailed = true
      outcome.cards = []
      warnings.push(t('cards.write.failed', { code: error?.code ?? 'STUDY_E_CONCURRENT_WRITE' }))
    }
  }
  return outcome
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function note(store, args) {
  const subjectId = assertId(args.subject, t('core.label.subject_id'))
  const positioning = readText(args.positioning, TEXT_LIMITS.note, t('session.label.positioning'), { required: true })

  if (!Array.isArray(args.points) || args.points.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, t('session.note.empty'), t('session.note.empty.hint'))
  }
  if (args.points.length > 20) {
    fail(CODES.NOTE_INCOMPLETE, t('session.note.too_many', { count: args.points.length }), t('session.note.too_many.hint'))
  }
  const points = args.points.map((item, index) => readText(item, 200, t('session.label.point', { index: index + 1 }), { required: true }))
  const quote = readText(args.quote, TEXT_LIMITS.lastLine, t('session.label.quote'))
  const recallCue = readText(args.recallCue, TEXT_LIMITS.note, t('session.label.recall_cue'))
  const unclear = readTextList(args.unclear, TEXT_LIMITS.note)
  const skippedConcepts = readTextList(args.skippedConcepts, TEXT_LIMITS.concept)
  const unitId = args.unit === undefined || args.unit === null ? null : assertId(args.unit, t('core.label.unit_id'))
  const cardFromPoints = readCardFromPoints(args.cardFromPoints)

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, t('session.err.no_subject'), {
      hint: t('session.err.no_subject.hint_short'),
    })
  }

  return store.withLock(async () => {
    const context = loadContext(store, subjectId)
    const { subject, units, resume } = context
    const warnings = [...context.warnings]
    const on = today()

    // 没给 unit 就写上次停的那一节——便签跟着开场单元走，不落到「未分单元」。
    const anchorId = unitId ?? (resume.unit || null)
    const unit = anchorId ? units.find(candidate => candidate.id === anchorId) : null
    if (anchorId && !unit) {
      throw new StudyError(CODES.UNIT_NOT_FOUND, t('session.err.unit_missing', { subject: subject.title, unit: anchorId }), {
        hint: t('session.err.unit_missing.hint'),
      })
    }

    const sectionTitle = unit ? unit.title : '未分单元'
    const existing = store.readTextFile(subjectId, 'note.md') ?? ''
    const doc = parseNote(existing)
    const head = `# ${subject.title} · 便签`
    const section = ensureSection(doc, sectionTitle)

    putParagraph(section, '定位', positioning)
    // The learner's sentence belongs in the note itself, not only in the ledger:
    // export must be able to print it later (A35/A37). One line, replaced on edit.
    if (quote) {
      const block = blockOf(section, '定位')
      block.lines = block.lines.filter(line => !line.trim().startsWith('- 你的原话：'))
      addBullet(section, '定位', `你的原话：${quote}`)
    }
    for (const point of points) addBullet(section, '要点', point)
    if (recallCue) addParagraph(section, '什么时候想起它', recallCue)
    for (const item of unclear) addBullet(section, '还没搞懂', item)

    const markdown = renderNoteDocument(doc, head)
    store.writeTextFile(subjectId, 'note.md', markdown)

    // 覆盖度：概念出现在定位+要点里就算写过；跳过的不算缺。
    const haystack = `${positioning} ${points.join(' ')}`.toLowerCase()
    const concepts = unit?.concepts ?? []
    const covered = concepts.filter(concept => haystack.includes(concept.toLowerCase()))
    const skipped = new Set(skippedConcepts)
    const missingConcepts = concepts.filter(concept => !covered.includes(concept) && !skipped.has(concept))

    const nextResume = {
      ...bumpResume(resume),
      lastLine: quote || resume.lastLine,
      // Snapshot of this call's points: the index space of `close.cardFromPoints`.
      notePoints: points.slice(0, CARD_FROM_POINTS_MAX),
    }
    store.writeResume(subjectId, nextResume)
    warnings.push(...touchSubject(store, subjectId, subject, nowIso()))

    const cardOutcome = await writePointCards(store, subjectId, unit, points, cardFromPoints, on, warnings)

    const ledgerWarnings = []
    if (quote) {
      ledgerWarnings.push(...safeLedger(store, {
        event: '记原话',
        subject: subjectId,
        unit: unit ? unit.id : undefined,
        payload: { quote, source: 'note' },
      }).warnings)
    }
    ledgerWarnings.push(...safeLedger(store, {
      event: '便签',
      subject: subjectId,
      unit: unit ? unit.id : undefined,
      file: 'note.md',
      payload: {
        points: points.length,
        missingConcepts,
        skippedConcepts,
        covered,
        cardsCreated: cardOutcome.cards.length,
        skippedCards: cardOutcome.skippedCards,
      },
    }).warnings)
    warnings.push(...ledgerWarnings)

    const index = Math.max(1, sectionIndex(parseNote(markdown), sectionTitle))
    const lines = [t('session.note.written', { index })]
    if (missingConcepts.length > 0) {
      lines.push(t('session.note.missing', { concepts: quotedList(missingConcepts) }))
    }

    return {
      data: {
        action: 'note',
        file: 'note.md',
        written: true,
        missingConcepts,
        covered,
        rev: nextResume.rev,
        cards: cardOutcome.cards,
        mergedCards: cardOutcome.mergedCards,
        skippedCards: cardOutcome.skippedCards,
        ...(cardOutcome.cardCap ? { cardCap: cardOutcome.cardCap } : {}),
        ...(cardOutcome.cardsWriteFailed ? { cardsWriteFailed: true } : {}),
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------

/** @type {readonly string[]} */
const CHAT_BLOCKS = Object.freeze(['脉络', '连接', '深聊', '开放问题'])

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function chat(store, args) {
  const subjectId = assertId(args.subject, t('core.label.subject_id'))
  const sectionId = assertId(args.sectionId, t('session.label.section_id'))
  const sectionTitle = readText(args.sectionTitle, TEXT_LIMITS.title, t('session.label.section_title'), { required: true })
  const thread = readText(args.thread, TEXT_LIMITS.note, t('session.label.thread'))
  const connections = readTextList(args.connections, TEXT_LIMITS.note)
  const deepPoint = readText(args.deepPoint, TEXT_LIMITS.note, t('session.label.deep_point'))
  const openQuestion = readText(args.openQuestion, TEXT_LIMITS.note, t('session.label.open_question'))
  if (!thread && connections.length === 0 && !deepPoint && !openQuestion) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('session.chat.empty'),
      t('session.chat.empty.hint'),
    )
  }

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, t('session.err.no_subject'), {
      hint: t('session.err.no_subject.hint_short'),
    })
  }

  return store.withLock(async () => {
    const context = loadContext(store, subjectId)
    const warnings = [...context.warnings]
    const relative = `review/${sectionId}.md`
    const existing = store.readTextFile(subjectId, relative)
    const appended = typeof existing === 'string' && existing.trim().length > 0

    const blockLines = [
      '### 脉络',
      thread || '（这次没写）',
      '',
      '### 连接',
      ...(connections.length > 0 ? connections.map(item => `- ${item}`) : ['- （这次没写）']),
      '',
      '### 深聊',
      deepPoint || '（这次没写）',
      '',
      '### 开放问题',
      openQuestion || '（这次没留）',
    ]

    const markdown = appended
      ? `${String(existing).replace(/\s+$/, '')}\n\n## ${today()}\n\n${blockLines.join('\n')}\n`
      : `# ${sectionTitle} · 复盘\n\n${blockLines.join('\n')}\n`
    store.writeTextFile(subjectId, relative, markdown)

    const points = [thread, deepPoint, openQuestion].filter(Boolean).length + connections.length
    const ledger = safeLedger(store, {
      event: '聊',
      subject: subjectId,
      file: relative,
      payload: { sectionId, points, hasOpenQuestion: Boolean(openQuestion) },
    })
    warnings.push(...ledger.warnings)

    const lines = [t('session.chat.saved', { file: relative })]
    if (openQuestion) lines.push(t('session.chat.open_question', { question: openQuestion }))
    if (appended) lines.push(t('session.chat.appended'))

    return {
      data: {
        action: 'chat',
        file: relative,
        points,
        appended,
      },
      body: lines.join('\n'),
      stance: context.subject.stance,
      subject: context.subject.title,
      warnings,
      tone: context.subject.tone,
    }
  })
}

// ---------------------------------------------------------------------------
// close
// ---------------------------------------------------------------------------

/**
 * @param {object} next `{unit, step}`
 * @param {string} unitTitle
 * @returns {string} the one line stored as `lastClose.journalLine`
 */
export function closeLine(next, unitTitle) {
  if (!next || !next.unit) return t('session.close.line_none')
  return t('session.close.line', { unit: unitTitle, step: stepLabel(next.step) })
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function close(store, args) {
  const subjectId = assertId(args.subject, t('core.label.subject_id'))
  // F1: sessionId is optional — the model cannot see `data`, so requiring it
  // meant every real session was impossible to close. Omitted = the session
  // that is currently open.
  const hasSessionArg = args.sessionId !== undefined && args.sessionId !== null && String(args.sessionId).trim() !== ''
  const sessionIdArg = hasSessionArg ? readText(args.sessionId, 80, 'sessionId', { required: true }) : null

  if (args.expectedRev !== undefined && args.expectedRev !== null
    && (!Number.isInteger(args.expectedRev) || args.expectedRev < 0)) {
    fail(CODES.NOTE_INCOMPLETE, t('session.close.err.expected_rev'), t('session.close.err.expected_rev.hint'))
  }
  const unitVerdict = args.unitVerdict ?? 'none'
  if (![...VERDICTS, 'none'].includes(unitVerdict)) {
    fail(CODES.SECTION_UNKNOWN, t('session.close.err.verdict', { value: String(unitVerdict) }), t('session.close.err.verdict.hint'))
  }
  if (args.step !== undefined && args.step !== null && !WRITABLE_STEPS.includes(args.step)) {
    fail(CODES.SECTION_UNKNOWN, t('session.close.err.step', { steps: WRITABLE_STEPS.join(' / ') }), t('session.close.err.step.hint'))
  }
  const summary = readText(args.summary, TEXT_LIMITS.lastLine, t('session.label.summary'))
  const lastLineArg = readText(args.lastLine, TEXT_LIMITS.lastLine, t('session.label.last_line'))
  const nextUnitArg = args.nextUnit === undefined || args.nextUnit === null ? null : assertId(args.nextUnit, t('session.label.next_unit'))
  const minutesArg = args.minutes === undefined || args.minutes === null ? null : assertMinutes(args.minutes, 0)
  // A53: a non-array (including null) is refused here, before any write.
  const cardFromPoints = readCardFromPoints(args.cardFromPoints)

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, t('session.err.no_subject'), {
      hint: t('session.err.no_subject.hint_short'),
    })
  }

  return store.withLock(async () => {
    const context = loadContext(store, subjectId)
    const { subject, units, resume } = context
    const warnings = [...context.warnings]
    const at = nowIso()

    // F1: resolve the session inside the lock so "currently open" is the truth
    // on disk, not a guess made before the lock.
    const digest = crypto.createHash('sha256').update(JSON.stringify({
      unitVerdict: unitVerdict ?? 'none',
      lastLine: lastLineArg || null,
      nextUnit: nextUnitArg,
      step: args.step ?? null,
      summary: summary || null,
      minutes: minutesArg,
      // 幂等：同一组下标换个顺序也是同一件事（ARCH §15.4.5）。
      cardFromPoints: cardFromPoints ? [...cardFromPoints].sort((a, b) => a - b) : null,
    })).digest('hex')
    // A retry of the same payload with no id given must stay a no-op (B2), so a
    // matching `lastClose` also resolves the session id.
    const replayKey = resume.lastClose && !sessionIdArg
      ? `close:${resume.lastClose.sessionId}:${digest}`
      : null
    const sessionId = sessionIdArg
      ?? (resume.status === 'open' ? resume.sessionId : null)
      ?? (resume.lastClose && resume.lastClose.key === replayKey ? resume.lastClose.sessionId : null)
    if (!sessionId) {
      fail(
        CODES.INPUT_INVALID,
        t('session.close.no_open'),
        t('session.close.no_open.hint'),
      )
    }

    const key = `close:${sessionId}:${digest}`

    if (resume.lastClose && resume.lastClose.key === key && resume.lastClose.sessionId === sessionId) {
      const replay = resume.lastClose
      const lines = [replay.journalLine || t('session.close.line_none')]
      return {
        data: {
          action: 'close',
          closed: true,
          idempotent: true,
          rev: replay.resultRev,
          next: replay.next,
          journalLine: replay.journalLine,
          journalWriteFailed: false,
          // Replay reports the cards of the first close; the snapshot is gone.
          cards: Array.isArray(replay.cards) ? replay.cards : [],
          mergedCards: [],
          skippedCards: 0,
          cardsWriteFailed: false,
        },
        body: lines.join('\n'),
        stance: subject.stance,
        subject: subject.title,
        warnings,
      }
    }

    if (resume.status === 'closed' && resume.sessionId && resume.sessionId !== sessionId) {
      fail(
        CODES.CONCURRENT_WRITE,
        t('session.close.elsewhere'),
        t('session.close.elsewhere.hint'),
      )
    }
    if (resume.status === 'closed') {
      fail(
        CODES.CONCURRENT_WRITE,
        t('session.close.already'),
        t('session.close.already.hint'),
      )
    }
    if (resume.sessionId !== sessionId) {
      fail(
        CODES.CONCURRENT_WRITE,
        t('session.close.wrong_session'),
        t('session.close.wrong_session.hint'),
      )
    }
    if (Number.isInteger(args.expectedRev) && resume.rev < args.expectedRev) {
      fail(
        CODES.CONCURRENT_WRITE,
        t('session.close.rev_behind', { given: args.expectedRev, stored: resume.rev }),
        t('session.close.rev_behind.hint'),
      )
    }

    const currentUnit = resume.unit ? units.find(unit => unit.id === resume.unit) ?? null : null

    // Points become cards before the resume is rewritten, so `lastClose.cards`
    // can record the ids the replay has to hand back (ARCH §15.4.5).
    const cardOutcome = await writePointCards(
      store,
      subjectId,
      currentUnit,
      Array.isArray(resume.notePoints) ? resume.notePoints : [],
      cardFromPoints,
      today(),
      warnings,
    )

    // 先算出收尾后的单元状态，再用它挑下一个单元：刚学完的这节不该还挡着后面。
    const statusAfter = currentUnit && unitVerdict !== 'none'
      ? (unitVerdict === 'passed' ? 'done' : 'doing')
      : null
    const plannedUnits = statusAfter && currentUnit.status !== statusAfter
      ? units.map(unit => (unit.id === currentUnit.id ? { ...unit, status: statusAfter, updatedAt: at } : unit))
      : units

    let nextUnit = null
    if (unitVerdict === 'passed') {
      nextUnit = nextUnitArg
        ? plannedUnits.find(unit => unit.id === nextUnitArg) ?? null
        : nextReadyAfter(plannedUnits, resume.unit ?? null)
      if (nextUnitArg && !nextUnit) {
        throw new StudyError(CODES.UNIT_NOT_FOUND, t('session.err.unit_missing', { subject: subject.title, unit: nextUnitArg }), {
          hint: t('session.err.unit_missing.hint'),
        })
      }
    } else {
      // F2 (QA-2): study_status is the single source of truth. A partial or
      // failed sitting stays on what the learner just struggled with, so a
      // hand-picked `nextUnit` is not adopted — otherwise close and status
      // would recommend different units at the same moment.
      nextUnit = recommendedUnit(plannedUnits)
      if (nextUnitArg) {
        const wanted = plannedUnits.find(unit => unit.id === nextUnitArg)
        const here = nextUnit?.title ?? null
        const tail = here ? t('session.close.tail_named', { here }) : t('session.close.tail_here')
        warnings.push(wanted
          ? t('session.close.stay_named', { wanted: wanted.title, tail })
          : t('session.close.stay', { tail }))
      }
    }

    const targetUnitId = nextUnit ? nextUnit.id : (resume.unit ?? null)
    let step = args.step ?? (unitVerdict === 'passed' ? 'read' : 'explain')
    if (targetUnitId !== resume.unit) step = 'read'
    const lastLine = lastLineArg || resume.lastLine

    // 单元状态：passed → done；partial/failed → doing；none 不动。
    let unitsDoc = null
    if (plannedUnits !== units) {
      const stored = store.readUnits(subjectId).units
      unitsDoc = {
        ...stored,
        rev: (stored.rev ?? 0) + 1,
        updatedAt: at,
        units: plannedUnits,
      }
    }

    const next = { unit: targetUnitId, step }
    // QA-2/QA-3 ruling: a sentence names the unit by title, never by id, and a
    // repeated title gets the same `（2）` label show/status use.
    const unitTitle = targetUnitId
      ? (unitLabels(plannedUnits).get(targetUnitId) ?? t('session.close.fallback_unit'))
      : ''
    const journalLine = closeLine(next, unitTitle)

    if (unitsDoc) store.writeUnits(subjectId, unitsDoc)

    const nextResume = {
      ...bumpResume(resume),
      sessionId: null,
      unit: targetUnitId,
      step,
      lastLine,
      minutes: minutesArg ?? resume.minutes,
      status: 'closed',
      closedAt: at,
      plan: [],
      notePoints: [],
      lastClose: {
        sessionId,
        key,
        at,
        resultRev: resume.rev + 1,
        summary: summary || '',
        unitVerdict,
        nextUnit: targetUnitId,
        next,
        journalLine,
        cards: cardOutcome.cards,
      },
      explain: {
        unit: targetUnitId ?? '',
        probeCount: 0,
        active: false,
        mustRestate: false,
        degraded: false,
        lastReaction: null,
        pendingUnclear: false,
        updatedAt: at,
      },
    }
    store.writeResume(subjectId, nextResume)
    warnings.push(...touchSubject(store, subjectId, subject, at))

    const ledger = safeLedger(store, {
      event: '收尾',
      subject: subjectId,
      unit: targetUnitId ?? undefined,
      verdict: unitVerdict,
      payload: {
        verdict: unitVerdict,
        nextUnit: targetUnitId,
        minutes: nextResume.minutes,
        summary: summary || '',
        idempotent: false,
      },
    })
    warnings.push(...ledger.warnings)

    const lines = [journalLine]
    // 提示放 warning，不放正文：同一个 payload 重放时正文必须逐字一样。
    if (resume.explain?.active === true) {
      warnings.push(t('session.close.explain_unfinished'))
    }

    return {
      data: {
        action: 'close',
        closed: true,
        idempotent: false,
        rev: nextResume.rev,
        next,
        journalLine,
        journalWriteFailed: ledger.failed,
        cards: cardOutcome.cards,
        mergedCards: cardOutcome.mergedCards,
        skippedCards: cardOutcome.skippedCards,
        ...(cardOutcome.cardCap ? { cardCap: cardOutcome.cardCap } : {}),
        ...(cardOutcome.cardsWriteFailed ? { cardsWriteFailed: true } : {}),
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

/**
 * Dispatch an `open` / `note` / `chat` / `close` action.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function sessionTool(store, args) {
  const action = args.action
  if (action === 'open') return open(store, args)
  if (action === 'note') return note(store, args)
  if (action === 'chat') return chat(store, args)
  if (action === 'close') return close(store, args)
  if (action === 'explain') {
    fail(CODES.SECTION_UNKNOWN, t('session.action.explain'), t('session.action.explain.hint'))
  }
  fail(
    CODES.SECTION_UNKNOWN,
    t('session.action.unknown', { action: JSON.stringify(action) }),
    t('session.action.unknown.hint'),
  )
}

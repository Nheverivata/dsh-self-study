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
import { stateOf } from './knowledge.js'
import { sortUnits, unitReadiness } from './store.js'
import { byTone, quoteLearner, unitLabels } from './render.js'
import { cardLimit, dueCards } from './schedule.js'

// 卡量规则只在 `schedule.js` 有一份；这里 re-export 保持旧调用面不变。
export { cardLimit, dueCards } from './schedule.js'

/** 追问上限：一个 active 段内最多 3 次。 */
export const PROBE_LIMIT = 3

/** `content` 超过这个字节数就截断（ARCH §4.1 第 9 步）。 */
export const CONTENT_LIMIT = 8 * 1024

/** 便签分节里固定的四个小标题（顺序即渲染顺序）。 */
export const NOTE_BLOCKS = Object.freeze(['定位', '要点', '什么时候想起它', '还没搞懂'])

/** 下一步的短标签，用来拼「下次从「论证」的「讲给我听」接着」。 */
export const STEP_LABELS = Object.freeze({
  locate: '定位',
  read: '读',
  explain: '讲给我听',
  quiz: '出题',
  note: '便签',
  chat: '聊',
  close: '收尾',
  closed: '读',
})

/** close 可写的 step（`closed` 只是读出来的历史值）。 */
const WRITABLE_STEPS = ['locate', 'read', 'explain', 'quiz', 'note', 'chat', 'close']

const VERDICTS = ['passed', 'partial', 'failed']

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/**
 * @param {object} unit
 * @returns {string} the label used next to a unit title in the plan
 */
function unitLine(unit) {
  return unit.partial ? `${unit.minutes} 分钟 · 先做这么多` : `${unit.minutes} 分钟`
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
  const id = assertId(subjectArg, '学科 id')
  store.checkLegacy()
  if (!store.hasSubject(id)) {
    throw new StudyError(
      CODES.SUBJECT_NOT_FOUND,
      '没有这个学科。',
      { hint: '先用 study_curriculum show 看看有哪些学科，或者 scaffold 建一个。' },
    )
  }

  const warnings = []
  const subjectRead = store.readSubject(id)
  warnings.push(...subjectRead.warnings)
  const subject = subjectRead.subject
  if (subject.status === 'archived') {
    fail(
      CODES.ARCHIVED,
      `「${subject.title}」已经归档了，这节先开不了。`,
      '归档的学科只能 show / export；要接着学就先把它改回 active。',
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
        warnings: [`台账没写成（${error.code}），数据已经保存。`],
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
    warnings.push(`暂存里没有学科列表，这次没记「上次动过」。`)
    return warnings
  }
  const entry = index.subjects.find(item => item.id === subjectId)
  if (!entry) {
    warnings.push(`暂存里没有 ${subjectId}，它的「上次动过」这次没记上。`)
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
    items.push({ unitId: null, title: `复习 ${reviewCount} 张卡`, minutes: reviewMinutes, partial: false, kind: 'review' })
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

  items.push({ unitId: null, title: '收尾', minutes: remaining, partial: false, kind: 'close' })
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
    if (options.required) fail(CODES.NOTE_INCOMPLETE, `${label} 不能空着。`, '写一句就好。')
    return ''
  }
  if (typeof value !== 'string') {
    fail(CODES.NOTE_INCOMPLETE, `${label} 要一段文字。`, '写一句就好。')
  }
  const text = value.trim()
  if (options.required && text.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, `${label} 不能空着。`, '写一句就好。')
  }
  if (text.length > max) {
    fail(CODES.NOTE_INCOMPLETE, `${label} 太长了（最多 ${max} 字，这次 ${text.length} 字）。`, '压短一点再写。')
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
    fail(CODES.NOTE_INCOMPLETE, '这里要一个列表（数组），不是单个值。', '一条一项。')
  }
  if (value.length > 20) {
    fail(CODES.NOTE_INCOMPLETE, `一次最多 20 条（这次 ${value.length} 条）。`, '拆成两次写。')
  }
  return value.map((item, index) => readText(item, max, `第 ${index + 1} 条`))
}

/**
 * @param {unknown} value
 * @param {number} previous
 * @returns {number}
 */
function assertMinutes(value, previous) {
  if (value === undefined || value === null) {
    const hint = Number.isInteger(previous) && previous > 0
      ? `\n上次你是 ${previous} 分钟。`
      : '\n没有上次的记录，这次你定。'
    fail(
      CODES.MINUTES_REQUIRED,
      `先定一下今天学多久：${SESSION_MINUTES.min}–${SESSION_MINUTES.max} 分钟，你说个数字。${hint}`,
      '时长必须由你现场给：没有默认值，也不沿用上次。',
    )
  }
  if (!Number.isInteger(value) || value < SESSION_MINUTES.min || value > SESSION_MINUTES.max) {
    fail(
      CODES.MINUTES_RANGE,
      `时长要在 ${SESSION_MINUTES.min}–${SESSION_MINUTES.max} 分钟之间，用整数（这次给的是 ${String(value)}）。`,
      '比如 15、25、45。',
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
  const subjectId = assertId(args.subject, '学科 id')
  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(
      CODES.SUBJECT_NOT_FOUND,
      '没有这个学科。',
      { hint: '先用 study_curriculum show 看看有哪些学科，或者 scaffold 建一个。' },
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
            `有一阵没碰「${subject.title}」了，先做 3 道体检题看看从哪儿接。`,
            '做完了告诉我，再接着开今天这节。',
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
    const explicitUnit = args.unit === undefined || args.unit === null ? null : assertId(args.unit, '单元 id')
    let anchor = null
    let unitNote = ''
    if (explicitUnit) {
      anchor = units.find(unit => unit.id === explicitUnit) ?? null
      if (!anchor) {
        throw new StudyError(
          CODES.UNIT_NOT_FOUND,
          `「${subject.title}」里没有单元 ${explicitUnit}。`,
          { hint: '先 study_curriculum show 看一眼单元 id。' },
        )
      }
      unitNote = ` · 学「${labels.get(anchor.id)}」`
    } else if (args.continue !== false && resume.unit && resume.step !== 'closed') {
      const found = units.find(unit => unit.id === resume.unit) ?? null
      if (found && found.status !== 'done') {
        anchor = found
        unitNote = ` · 从「${labels.get(found.id)}」接着`
      }
    }
    if (!anchor) {
      anchor = nextReadyAfter(units, null)
      if (anchor) unitNote = ` · 从「${labels.get(anchor.id)}」开始`
    }

    // 没有可开的单元就不建 session：resume.unit 会是 null，写到 explain.unit
    // 就成了空串，之后 close/note/status 都过不了校验（review M1）。
    // 空课纲与「全学完」走同一个出口：先让用户加单元，零写盘。
    if (!anchor) {
      const emptyCurriculum = units.length === 0
      const body = emptyCurriculum
        ? [
          `「${subject.title}」的课纲还是空的，先加两三个单元再开节。`,
          '用 study_curriculum upsert 加单元；加好回来，我再给你排这一节。',
        ].join('\n')
        : [
          `「${subject.title}」现在没有能开的单元（学完了，或者前提还没满足），先加两三个单元再开节。`,
          '用 study_curriculum upsert 加单元；加好回来，我再给你排这一节。',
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
    const lines = [`今天 ${minutes} 分钟 · ${subject.title}${unitNote}`, '']
    if (!anchor && units.length === 0) {
      lines.splice(1, 1, '这一科还没有单元，要不要先加一节？')
    } else if (!anchor) {
      lines.splice(1, 1, '这一科都过了，要不要加一节？')
    }
    if (previousSessionId) lines.push('上一节还没收尾，这次按新的一节开。', '')
    if (anchor && resume.lastLine) lines.push(`上次你说：${quoteLearner(resume.lastLine)}`)
    if (anchor) {
      lines.push('今天这样安排：')
      plan.items.forEach((item, index) => {
        if (item.kind === 'review') lines.push(`${index + 1}. 复习 ${plan.reviewCount} 张卡（${item.minutes} 分钟）`)
        else if (item.kind === 'unit') lines.push(`${index + 1}. ${labels.get(item.unitId) ?? item.title}（${unitLine(item)}）`)
        else lines.push(`${index + 1}. 收尾${item.minutes > 0 ? `（${item.minutes} 分钟）` : ''}`)
      })
      if (plan.unplaced > 0) lines.push(`还剩 ${plan.unplaced} 分钟没安排（这一科都过了）。`)
      lines.push('')
      lines.push(byTone(
        tone,
        '先读这一节，还是先讲给我听？',
        '先读一遍，还是先讲给我听？我听着。',
        '先读，还是先讲？',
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
      `- 类型：${unit.kind}`,
      `- 估算：${unit.minutes} 分钟`,
      `- 算过：${unit.criteria || '（还没写）'}`,
      `- 概念：${unit.concepts.length > 0 ? unit.concepts.join('、') : '（还没列）'}`,
      `- 依赖：${unit.dependsOn.length > 0 ? unit.dependsOn.join('、') : '（没有）'}`,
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
        noteLines.push(`### ${name}`, ...body, '')
      }
      if (noteLines.length > 0) content = `${content.trimEnd()}\n\n## 便签\n\n${noteLines.join('\n').trimEnd()}`
    }
  } catch {
    // 便签读不出来不影响开场；下一次 note 会重建分节。
  }

  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > CONTENT_LIMIT) {
    warnings.push(`这一节的正文有 ${bytes} 字节，超过 ${CONTENT_LIMIT} 字节，读到的是前一段。`)
    content = Buffer.from(content, 'utf8').subarray(0, CONTENT_LIMIT).toString('utf8')
  }
  if (content.trim().length === 0) content = `${subjectTitle} 的「${unit.title}」还没有正文，先看看单元估算与概念吧。`
  return content
}

// ---------------------------------------------------------------------------
// note
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function note(store, args) {
  const subjectId = assertId(args.subject, '学科 id')
  const positioning = readText(args.positioning, TEXT_LIMITS.note, '定位', { required: true })

  if (!Array.isArray(args.points) || args.points.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, '便签至少要有一条要点（points 至少一条）。', '一条一句，别写成一段。')
  }
  if (args.points.length > 20) {
    fail(CODES.NOTE_INCOMPLETE, `要点最多 20 条（这次 ${args.points.length} 条）。`, '挑最重要的写。')
  }
  const points = args.points.map((item, index) => readText(item, 200, `第 ${index + 1} 条要点`, { required: true }))
  const quote = readText(args.quote, TEXT_LIMITS.lastLine, '原话')
  const recallCue = readText(args.recallCue, TEXT_LIMITS.note, '什么时候想起它')
  const unclear = readTextList(args.unclear, TEXT_LIMITS.note)
  const skippedConcepts = readTextList(args.skippedConcepts, TEXT_LIMITS.concept)
  const unitId = args.unit === undefined || args.unit === null ? null : assertId(args.unit, '单元 id')

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, '没有这个学科。', {
      hint: '先用 study_curriculum show 看看有哪些学科。',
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
      throw new StudyError(CODES.UNIT_NOT_FOUND, `「${subject.title}」里没有单元 ${anchorId}。`, {
        hint: '先 study_curriculum show 看一眼单元 id。',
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

    const nextResume = { ...bumpResume(resume), lastLine: quote || resume.lastLine }
    store.writeResume(subjectId, nextResume)
    warnings.push(...touchSubject(store, subjectId, subject, nowIso()))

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
      },
    }).warnings)
    warnings.push(...ledgerWarnings)

    const index = Math.max(1, sectionIndex(parseNote(markdown), sectionTitle))
    const lines = [`便签已写进 note.md（第 ${index} 节）。`]
    if (missingConcepts.length > 0) {
      lines.push(`${missingConcepts.map(concept => `「${concept}」`).join('、')}还没写进去——要现在补一句，还是先跳过？`)
    }

    return {
      data: {
        action: 'note',
        file: 'note.md',
        written: true,
        missingConcepts,
        covered,
        rev: nextResume.rev,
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
  const subjectId = assertId(args.subject, '学科 id')
  const sectionId = assertId(args.sectionId, '板块 id')
  const sectionTitle = readText(args.sectionTitle, TEXT_LIMITS.title, '板块标题', { required: true })
  const thread = readText(args.thread, TEXT_LIMITS.note, '脉络')
  const connections = readTextList(args.connections, TEXT_LIMITS.note)
  const deepPoint = readText(args.deepPoint, TEXT_LIMITS.note, '深聊')
  const openQuestion = readText(args.openQuestion, TEXT_LIMITS.note, '开放问题')
  if (!thread && connections.length === 0 && !deepPoint && !openQuestion) {
    fail(
      CODES.NOTE_INCOMPLETE,
      '这次聊的四段里至少要写一段（脉络 / 连接 / 深聊 / 开放问题），不然复盘是空的。',
      '写一句你最想记住的就行。',
    )
  }

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, '没有这个学科。', {
      hint: '先用 study_curriculum show 看看有哪些学科。',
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

    const lines = [`复盘写进 ${relative} 了。`]
    if (openQuestion) lines.push(`留了一个开放问题：${openQuestion}`)
    if (appended) lines.push('（今天这轮追加在下面，前面的没动。）')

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
  if (!next || !next.unit) return '这节先到这儿。'
  const label = STEP_LABELS[next.step] ?? '读'
  return `这节先到这儿。下次从「${unitTitle}」的「${label}」接着。`
}

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function close(store, args) {
  const subjectId = assertId(args.subject, '学科 id')
  // F1: sessionId is optional — the model cannot see `data`, so requiring it
  // meant every real session was impossible to close. Omitted = the session
  // that is currently open.
  const hasSessionArg = args.sessionId !== undefined && args.sessionId !== null && String(args.sessionId).trim() !== ''
  const sessionIdArg = hasSessionArg ? readText(args.sessionId, 80, 'sessionId', { required: true }) : null

  if (args.expectedRev !== undefined && args.expectedRev !== null
    && (!Number.isInteger(args.expectedRev) || args.expectedRev < 0)) {
    fail(CODES.NOTE_INCOMPLETE, 'expectedRev 要一个 ≥ 0 的整数。', '这是 CAS 下限，不传也行。')
  }
  const unitVerdict = args.unitVerdict ?? 'none'
  if (![...VERDICTS, 'none'].includes(unitVerdict)) {
    fail(CODES.SECTION_UNKNOWN, `unitVerdict 只能是 passed / partial / failed / none（这次是 ${String(unitVerdict)}）。`, '不确定就传 none。')
  }
  if (args.step !== undefined && args.step !== null && !WRITABLE_STEPS.includes(args.step)) {
    fail(CODES.SECTION_UNKNOWN, `step 只能是 ${WRITABLE_STEPS.join(' / ')}。`, '不确定就别传。')
  }
  const summary = readText(args.summary, TEXT_LIMITS.lastLine, '一句话小结')
  const lastLineArg = readText(args.lastLine, TEXT_LIMITS.lastLine, '原话卡点')
  const nextUnitArg = args.nextUnit === undefined || args.nextUnit === null ? null : assertId(args.nextUnit, '下一个单元 id')
  const minutesArg = args.minutes === undefined || args.minutes === null ? null : assertMinutes(args.minutes, 0)

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, '没有这个学科。', {
      hint: '先用 study_curriculum show 看看有哪些学科。',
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
        '现在没有开着的一节，先 open 一节。',
        'study_session open 之后再来 close；想续上次的内容就再 open 一次。',
      )
    }

    const key = `close:${sessionId}:${digest}`

    if (resume.lastClose && resume.lastClose.key === key && resume.lastClose.sessionId === sessionId) {
      const replay = resume.lastClose
      const lines = [replay.journalLine || '这节先到这儿。']
      return {
        data: {
          action: 'close',
          closed: true,
          idempotent: true,
          rev: replay.resultRev,
          next: replay.next,
          journalLine: replay.journalLine,
          journalWriteFailed: false,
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
        '这节已经被另一次收尾改过（session 对不上），先 study_status 看一眼。',
        '别重复收尾；要从新的一节开始就 study_session open。',
      )
    }
    if (resume.status === 'closed') {
      fail(
        CODES.CONCURRENT_WRITE,
        '这一节已经收过尾了（内容不一样），先 study_status 看一眼。',
        '同一个 payload 重放才是幂等的；要改结果就重新开一节。',
      )
    }
    if (resume.sessionId !== sessionId) {
      fail(
        CODES.CONCURRENT_WRITE,
        '这个 sessionId 不是当前开着的那一节（可能已经收过，或者被另一个窗口换掉了）。',
        '先 study_status 看一眼，再重开一节。',
      )
    }
    if (Number.isInteger(args.expectedRev) && resume.rev < args.expectedRev) {
      fail(
        CODES.CONCURRENT_WRITE,
        `状态倒退了：你给的是 rev=${args.expectedRev}，盘上只有 rev=${resume.rev}。`,
        '重读一次再收尾。',
      )
    }

    const currentUnit = resume.unit ? units.find(unit => unit.id === resume.unit) ?? null : null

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
        throw new StudyError(CODES.UNIT_NOT_FOUND, `「${subject.title}」里没有单元 ${nextUnitArg}。`, {
          hint: '先 study_curriculum show 看一眼单元 id。',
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
        warnings.push(wanted
          ? `这节还没讲通，先不跳到「${wanted.title}」；${here ? `从「${here}」接着` : '还在这一节'}。`
          : `这节还没讲通，先不跳单元；${here ? `从「${here}」接着` : '还在这一节'}。`)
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
      ? (unitLabels(plannedUnits).get(targetUnitId) ?? '这一节')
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
      warnings.push('上一段讲解没收尾，下次开节要重新讲。')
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
    fail(CODES.SECTION_UNKNOWN, 'explain 不经过这里（它由 explain.js 处理）。', '这是内部错误，报给维护者。')
  }
  fail(
    CODES.SECTION_UNKNOWN,
    `study_session 不认识 action ${JSON.stringify(action)}。`,
    '只支持 open / note / explain / chat / close。',
  )
}

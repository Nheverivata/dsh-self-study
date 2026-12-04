/**
 * `study_quiz`: 出题 / 批改 / 体检。
 *
 * ask 只记账（题目由模型给，插件验数量/单元/模式并记轮次）；
 * grade 记结果、错题落卡、体检时按结果改游标；
 * checkup 只挑单元，不生成题目。
 *
 * 输出里没有分数、正确率、百分比，也不报「还有多少张到期」这类积压总数。
 * @module dsh-self-study/quiz
 */

import crypto from 'node:crypto'

import { hasKey, t } from './i18n.js'
import {
  CODES,
  StudyError,
  addDays,
  assertId,
  fail,
  isDate,
  nowIso,
  today,
} from './schema.js'
import { bumpResume, loadContext, safeLedger } from './session.js'
import { sortUnits, unitReadiness } from './store.js'

/** 同一天最多两轮（第三轮必须 override）。 */
export const QUIZ_ROUNDS_PER_DAY = 2

/** 一轮最多几道题。 */
export const MAX_QUESTIONS = 5

/** 体检抽几块。 */
export const CHECKUP_MIN = 3
export const CHECKUP_MAX = 5
export const CHECKUP_PASS = 0.8
export const CHECKUP_PARTIAL = 0.4

const MODES = ['normal', 'degrade', 'checkup']
const QUESTION_KINDS = ['recall', 'apply', 'explain']

/**
 * 中文的数词写成汉字（三块），英文写成数字（3 blocks）；模板共用一个
 * `{count}` 占位，只有值随语言变，句子不必分语言写两套。
 * @param {number} value
 * @returns {string}
 */
function countWord(value) {
  const key = `quiz.numeral.${value}`
  return hasKey(key) ? t(key) : String(value)
}

/**
 * 体检结果三档，和 `resume.checkup.disposition` 的持久化词表一致：
 * pass 续、partial 退一单元、fail 回到起点。
 * @param {number} correct
 * @param {number} total
 * @returns {'pass'|'partial'|'fail'}
 */
export function dispositionOf(correct, total) {
  if (!Number.isFinite(total) || total <= 0) return 'pass'
  const ratio = correct / total
  if (ratio >= CHECKUP_PASS) return 'pass'
  if (ratio >= CHECKUP_PARTIAL) return 'partial'
  return 'fail'
}

/**
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
function readMode(value, fallback = 'normal') {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string' || !MODES.includes(value)) {
    fail(CODES.SECTION_UNKNOWN, t('quiz.mode.invalid', { modes: MODES.join(' / '), value: String(value) }))
  }
  return value
}

/**
 * @param {object[]} units
 * @returns {string[]} topological order
 */
function topoIds(units) {
  return sortUnits(units).order
}

/**
 * 上一个单元（拓扑序里紧挨着当前单元的那一个）。
 * @param {object[]} units
 * @param {string|null} currentId
 * @returns {string|null}
 */
export function previousUnitId(units, currentId) {
  const order = topoIds(units)
  if (order.length === 0) return null
  const index = currentId ? order.indexOf(currentId) : -1
  if (index <= 0) return order[0]
  return order[index - 1]
}

/**
 * @param {object[]} units
 * @param {string|null} currentId
 * @returns {string|null}
 */
export function firstUnitId(units, currentId) {
  const order = topoIds(units)
  if (order.length === 0) return null
  return currentId && order.includes(currentId) ? currentId : order[0]
}

/**
 * @returns {string} `card-<8hex>`
 */
function newCardId() {
  return `card-${crypto.randomBytes(4).toString('hex')}`
}

/**
 * @param {object[]} units
 * @param {string|null} unitId
 * @returns {object|null}
 */
function findUnit(units, unitId) {
  if (!unitId) return null
  return units.find(unit => unit.id === unitId) ?? null
}

/**
 * @param {string|null|undefined} value
 * @param {string} label
 * @returns {string|null}
 */
function optionalId(value, label) {
  if (value === undefined || value === null || value === '') return null
  return assertId(value, label)
}

/**
 * 题面校验（ask 与 grade 复用）。
 * @param {unknown} raw
 * @param {object[]} units
 * @param {string|null} fallbackUnitId
 * @returns {{id: string, prompt: string, unit: string|null, kind: string|null}[]}
 */
export function normalizeQuestions(raw, units, fallbackUnitId = null) {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, t('quiz.questions.empty'), t('quiz.questions.empty.hint'))
  }
  if (raw.length > MAX_QUESTIONS) {
    fail(CODES.UNITS_LIMIT, t('quiz.questions.too_many', { max: MAX_QUESTIONS, count: raw.length }))
  }
  const seen = new Set()
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') {
      fail(CODES.NOTE_INCOMPLETE, t('quiz.questions.not_object', { index: index + 1 }))
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) fail(CODES.NOTE_INCOMPLETE, t('quiz.questions.missing_id', { index: index + 1 }))
    if (seen.has(id)) fail(CODES.NOTE_INCOMPLETE, t('quiz.questions.duplicate_id', { id }))
    seen.add(id)
    const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : ''
    if (!prompt) fail(CODES.NOTE_INCOMPLETE, t('quiz.questions.empty_prompt', { index: index + 1 }))
    if (prompt.length > 500) {
      fail(CODES.NOTE_INCOMPLETE, t('quiz.questions.prompt_too_long', { index: index + 1 }))
    }
    if (item.kind !== undefined && item.kind !== null && !QUESTION_KINDS.includes(item.kind)) {
      fail(CODES.SECTION_UNKNOWN, t('quiz.questions.bad_kind', { kinds: QUESTION_KINDS.join(' / ') }))
    }
    const unitId = optionalId(item.unit, t('core.label.unit_id')) ?? fallbackUnitId
    if (unitId && !findUnit(units, unitId)) {
      throw new StudyError(CODES.UNIT_NOT_FOUND, t('quiz.questions.unit_missing', { unit: unitId }), {
        hint: t('quiz.questions.unit_missing.hint'),
      })
    }
    return { id, prompt, unit: unitId, kind: item.kind ?? null }
  })
}

/**
 * @param {unknown} raw
 * @returns {{id: string, correct: boolean, note: string}[]}
 */
export function normalizeResults(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, t('quiz.results.empty'), t('quiz.results.empty.hint'))
  }
  if (raw.length > MAX_QUESTIONS) {
    fail(CODES.UNITS_LIMIT, t('quiz.results.too_many', { max: MAX_QUESTIONS, count: raw.length }))
  }
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') {
      fail(CODES.NOTE_INCOMPLETE, t('quiz.results.not_object', { index: index + 1 }))
    }
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) fail(CODES.NOTE_INCOMPLETE, t('quiz.results.missing_id', { index: index + 1 }))
    if (typeof item.correct !== 'boolean') {
      fail(CODES.NOTE_INCOMPLETE, t('quiz.results.bad_correct', { index: index + 1 }))
    }
    return { id, correct: item.correct, note: typeof item.note === 'string' ? item.note.trim() : '' }
  })
}

/**
 * 错题落卡；同一 `(unitId, concept)` 只留一张。
 * @param {object} cardsDoc
 * @param {{unitId: string, concept: string, prompt: string, answer: string, source: string}[]} entries
 * @param {string} on
 * @param {string[]} warnings
 * @returns {{cards: object[], created: string[], updated: string[], changed: boolean}}
 */
export function mergeWrongCards(cardsDoc, entries, on, warnings) {
  const cards = Array.isArray(cardsDoc?.cards) ? [...cardsDoc.cards] : []
  const created = []
  const updated = []
  let changed = false

  for (const entry of entries) {
    if (!entry.unitId || !entry.concept) continue
    const existing = cards.find(card => card.unitId === entry.unitId && card.concept === entry.concept)
    if (existing) {
      existing.lapses += 1
      existing.due = addDays(on, 1)
      existing.intervalDays = 1
      updated.push(existing.id)
      changed = true
      continue
    }
    if (cards.length >= 500) {
      warnings.push(t('quiz.card.limit', { limit: 500 }))
      continue
    }
    const card = {
      id: newCardId(),
      unitId: entry.unitId,
      concept: entry.concept.slice(0, 80),
      prompt: entry.prompt.slice(0, 300),
      answer: entry.answer.slice(0, 500),
      source: entry.source,
      due: addDays(on, 1),
      intervalDays: 1,
      lapses: 1,
      createdAt: nowIso(),
      lastReviewedAt: null,
      lastResult: null,
      skippedOn: null,
      retired: false,
    }
    cards.push(card)
    created.push(card.id)
    changed = true
  }

  return { cards, created, updated, changed }
}

// ---------------------------------------------------------------------------
// ask
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function ask(store, args) {
  const mode = readMode(args.mode)
  const fallbackUnit = optionalId(args.unit, t('core.label.unit_id'))

  return store.withLock(async () => {
    const context = loadContext(store, args.subject)
    const { id, subject, units, resume } = context
    const warnings = [...context.warnings]
    const on = today()

    const questions = normalizeQuestions(args.questions, units, fallbackUnit ?? (resume.unit || null))

    const quiz = subject.quiz && typeof subject.quiz === 'object'
      ? { date: subject.quiz.date ?? '', rounds: Number.isInteger(subject.quiz.rounds) ? subject.quiz.rounds : 0 }
      : { date: '', rounds: 0 }
    const sameDay = isDate(quiz.date) && quiz.date === on
    const roundsToday = sameDay ? quiz.rounds : 0
    const overrideApplied = args.override === true

    if (mode === 'normal' && roundsToday >= QUIZ_ROUNDS_PER_DAY && !overrideApplied) {
      throw new StudyError(
        CODES.TWO_ROUNDS_SAME_DAY,
        t('quiz.ask.two_rounds'),
        {
          hint: t('quiz.ask.two_rounds.hint'),
          data: { rounds: QUIZ_ROUNDS_PER_DAY, resetAt: '明天', hint: '用户主动要就传 override:true' },
        },
      )
    }

    const round = mode === 'normal' ? roundsToday + 1 : roundsToday
    const subjectChanged = mode === 'normal'
    if (subjectChanged) {
      subject.quiz = { date: on, rounds: round }
      subject.rev = (subject.rev ?? 0) + 1
      subject.updatedAt = nowIso()
      store.writeSubject(id, subject)
    }

    // 正在学的单元从 todo 变 doing（只动状态，不碰内容）。
    // 没有开场单元时（直接出题），把第一个能开的单元当作「正在学」。
    const readiness = unitReadiness(units)
    const firstReady = units.find(unit => readiness.get(unit.id)?.state === 'ready')
    const anchorId = fallbackUnit ?? (resume.unit || null) ?? firstReady?.id ?? null
    const anchor = findUnit(units, anchorId)
    if (anchor && anchor.status === 'todo') {
      const nextUnits = units.map(unit => (unit.id === anchor.id
        ? { ...unit, status: 'doing', updatedAt: nowIso() }
        : unit))
      const doc = store.readUnits(id)
      store.writeUnits(id, { ...doc.units, rev: (doc.units.rev ?? 0) + 1, units: nextUnits, updatedAt: nowIso() })
    }

    const ledger = safeLedger(store, {
      event: '出题',
      subject: id,
      unit: anchor ? anchor.id : undefined,
      payload: {
        round,
        mode,
        questionIds: questions.map(item => item.id),
        ...(overrideApplied ? { override: true } : {}),
      },
    })
    warnings.push(...ledger.warnings)

    const mustSwitchTo = mode === 'normal' && Number(resume.explain?.probeCount ?? 0) >= 2 ? 'explain' : null
    const remainingRounds = Math.max(0, QUIZ_ROUNDS_PER_DAY - (mode === 'normal' ? round : roundsToday))

    const lines = []
    if (mode === 'degrade') {
      lines.push(t('quiz.ask.light_recorded', { count: questions.length }))
    } else if (mode === 'checkup') {
      lines.push(t('quiz.ask.checkup_recorded', { count: questions.length }))
    } else {
      const progress = round > QUIZ_ROUNDS_PER_DAY
        ? t('quiz.ask.round_over', { round })
        : remainingRounds > 0
          ? t('quiz.ask.round_more', { round, remaining: remainingRounds })
          : t('quiz.ask.round_done', { round })
      lines.push(t('quiz.ask.recorded', { count: questions.length, progress }))
    }
    if (overrideApplied && mode === 'normal') lines.push(t('quiz.ask.override'))
    if (mustSwitchTo) lines.push(t('quiz.ask.explain_first'))

    return {
      data: {
        action: 'ask',
        round,
        remainingRounds,
        mode,
        questions: questions.map(item => ({ id: item.id, prompt: item.prompt, unit: item.unit })),
        mustSwitchTo,
        overrideApplied,
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// grade
// ---------------------------------------------------------------------------

/**
 * 错题落卡需要的题面：优先用本次带的 questions，其次用 note，最后用 id。
 * @param {{id: string, note: string}} result
 * @param {Map<string, object>} byId
 * @param {string|null} unitId
 * @param {string} source
 * @returns {{unitId: string, concept: string, prompt: string, answer: string, source: string}|null}
 */
function cardEntryFor(result, byId, unitId, source) {
  if (!unitId) return null
  const question = byId.get(result.id) ?? null
  // 用 `||` 而不是 `??`：批改时 note 常常是空串，空串也算「没有」。
  const prompt = question?.prompt || result.note || t('quiz.card.from_id', { id: result.id })
  const concept = (question?.concept || question?.prompt || result.note || result.id).slice(0, 80)
  const answer = (question?.answer || result.note || '').slice(0, 500)
  return { unitId, concept, prompt, answer, source }
}

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function grade(store, args) {
  const mode = readMode(args.mode)
  const fallbackUnit = optionalId(args.unit, t('core.label.unit_id'))

  return store.withLock(async () => {
    const context = loadContext(store, args.subject)
    const { id, subject, units, resume } = context
    const warnings = [...context.warnings]
    const on = today()
    const at = nowIso()

    const results = normalizeResults(args.results)
    const byId = new Map()
    if (Array.isArray(args.questions)) {
      const questions = normalizeQuestions(args.questions, units, fallbackUnit)
      for (const question of questions) byId.set(question.id, question)
    }

    const total = results.length
    const correctIds = results.filter(item => item.correct).map(item => item.id)
    const wrongIds = results.filter(item => !item.correct).map(item => item.id)
    const correct = correctIds.length

    const cardsRead = store.readCards(id)
    warnings.push(...cardsRead.warnings)
    const cardsDoc = cardsRead.cards
    // 错题落卡要挂到某一节上。优先用题目自己带的单元，其次当前游标，
    // 最后退到第一节——否则「只带 results 来批改」的正常用法会一张卡都落不下。
    const unitForCards = fallbackUnit ?? (resume.unit || null) ?? units[0]?.id ?? null
    const source = mode === 'checkup' ? 'checkup' : 'quiz'
    const entries = results
      .filter(item => !item.correct)
      .map(item => cardEntryFor(item, byId, byId.get(item.id)?.unit ?? unitForCards, source))
      .filter(Boolean)
    if (entries.length !== wrongIds.length) {
      warnings.push(t('quiz.card.no_unit'))
    }
    const merged = mergeWrongCards(cardsDoc, entries, on, warnings)
    if (merged.changed) {
      store.writeCards(id, { ...cardsDoc, rev: (cardsDoc.rev ?? 0) + 1, cards: merged.cards })
    }

    /** @type {'pass'|'partial'|'fail'|null} */
    let disposition = null
    let askUnclear = false
    /** 体检后游标落在哪一节（正文要报这一节，而不是体检前那一节）。 */
    let checkupTarget = null

    if (mode === 'checkup') {
      disposition = dispositionOf(correct, total)
      let cursorUnit = resume.unit || null
      let step = 'explain'
      if (disposition === 'partial') {
        cursorUnit = previousUnitId(units, cursorUnit)
      } else if (disposition === 'fail') {
        cursorUnit = firstUnitId(units, cursorUnit)
      }
      checkupTarget = findUnit(units, cursorUnit)
      store.writeResume(id, {
        ...bumpResume(resume),
        unit: cursorUnit,
        step: cursorUnit ? step : resume.step,
        checkup: { date: on, required: true, disposition },
      })
    } else if (mode === 'degrade') {
      askUnclear = true
      const explain = resume.explain && typeof resume.explain === 'object'
        ? { ...resume.explain, degraded: true, active: true, updatedAt: at }
        : {
          unit: resume.unit ?? '',
          probeCount: 0,
          active: true,
          mustRestate: false,
          degraded: true,
          lastReaction: null,
          pendingUnclear: false,
          updatedAt: at,
        }
      store.writeResume(id, { ...bumpResume(resume), explain })
    }

    const ledger = safeLedger(store, {
      event: '批改',
      subject: id,
      unit: unitForCards || undefined,
      payload: {
        correct,
        total,
        mode,
        ...(disposition ? { disposition } : {}),
        wrongIds,
        cardsCreated: merged.created,
      },
    })
    warnings.push(...ledger.warnings)

    const suggestSwitchTo = mode === 'normal' && total > 0 && correct / total < 0.6 ? 'explain' : null
    const lines = []

    if (mode === 'checkup') {
      lines.push(disposition === 'pass'
        ? t('quiz.grade.checkup_pass')
        : t('quiz.grade.checkup_partial', { count: countWord(total - correct) }))
      if (disposition === 'pass') {
        lines.push(t('quiz.grade.keep_going'))
      } else if (disposition === 'partial') {
        const target = checkupTarget ?? findUnit(units, resume.unit) ?? findUnit(units, previousUnitId(units, resume.unit))
        lines.push(t('quiz.grade.rewind', { title: target ? target.title : t('quiz.grade.previous_unit') }))
      } else {
        const target = checkupTarget ?? findUnit(units, firstUnitId(units, resume.unit))
        lines.push(t('quiz.grade.restart', { title: target ? target.title : t('quiz.grade.first_unit') }))
      }
    } else if (mode === 'degrade') {
      lines.push(total > 0 && correct === total ? t('quiz.grade.degraded_pass') : t('quiz.grade.degraded_fail'))
      lines.push(t('quiz.grade.unclear'))
    } else if (wrongIds.length === 0) {
      lines.push(t('quiz.grade.all_right'))
    } else {
      lines.push(t('quiz.grade.some_wrong', { count: countWord(wrongIds.length) }))
      if (merged.created.length > 0) lines.push(t('quiz.grade.cards_saved'))
      if (suggestSwitchTo) lines.push(t('quiz.grade.suggest_explain'))
    }

    return {
      data: {
        action: 'grade',
        correct,
        total,
        mode,
        disposition,
        askUnclear,
        correctIds,
        wrongIds,
        cardsCreated: merged.created,
        suggestSwitchTo,
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// checkup
// ---------------------------------------------------------------------------

/**
 * 挑体检单元：先学过的（最久没动的优先），不够再补依赖已满足的 todo。
 * @param {object[]} units
 * @param {number} count
 * @returns {object[]}
 */
export function pickCheckupUnits(units, count) {
  const order = topoIds(units)
  const rank = new Map(order.map((unitId, index) => [unitId, index]))
  const readiness = unitReadiness(units)
  const stamp = unit => String(unit.updatedAt ?? '')

  const learned = units
    .filter(unit => unit.status === 'done' || unit.status === 'doing')
    .sort((left, right) => {
      if (stamp(left) !== stamp(right)) return stamp(left) < stamp(right) ? -1 : 1
      return (rank.get(left.id) ?? 0) - (rank.get(right.id) ?? 0)
    })
  const fresh = units
    .filter(unit => unit.status === 'todo' && readiness.get(unit.id)?.state === 'ready')
    .sort((left, right) => (rank.get(left.id) ?? 0) - (rank.get(right.id) ?? 0))

  return [...learned, ...fresh].slice(0, count)
}

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function checkup(store, args) {
  return store.withLock(async () => {
    const context = loadContext(store, args.subject)
    const { id, subject, units, resume } = context
    const warnings = [...context.warnings]
    const on = today()

    const raw = Number.isInteger(args.count) ? args.count : CHECKUP_MIN
    const count = Math.min(CHECKUP_MAX, Math.max(CHECKUP_MIN, raw))
    const picked = pickCheckupUnits(units, count)

    if (picked.length === 0) {
      return {
        data: { action: 'checkup', units: [], topics: [], count: 0 },
        body: t('quiz.checkup.no_units'),
        stance: subject.stance,
        subject: subject.title,
        warnings,
      }
    }

    store.writeResume(id, {
      ...bumpResume(resume),
      checkup: { date: on, required: true, disposition: null },
    })
    const ledger = safeLedger(store, {
      event: '体检',
      subject: id,
      payload: { count: picked.length, units: picked.map(unit => unit.id) },
    })
    warnings.push(...ledger.warnings)

    const lines = [t('quiz.checkup.intro', { count: countWord(picked.length) })]
    for (const unit of picked) lines.push(`- ${unit.title}`)
    lines.push(t('quiz.checkup.instruction'))

    return {
      data: {
        action: 'checkup',
        units: picked.map(unit => ({ id: unit.id, title: unit.title, concepts: [...unit.concepts] })),
        topics: picked.map(unit => unit.title),
        count: picked.length,
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// 工具入口
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function quizTool(store, args) {
  const action = args.action
  if (action === 'ask') return ask(store, args)
  if (action === 'grade') return grade(store, args)
  if (action === 'checkup') return checkup(store, args)
  return fail(
    CODES.SECTION_UNKNOWN,
    t('quiz.tool.unknown_action', { action: String(action) }),
    t('quiz.tool.unknown_action.hint', { actions: 'ask / grade / checkup' }),
  )
}

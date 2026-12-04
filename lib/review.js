/**
 * `study_review`: 到期卡、提交、跳过。
 *
 * 只报「今天这一批」有多少张，不报积压总数；不出现百分比与正确率。
 * 卡片的间隔调度全在 `lib/schedule.js`，这里只管读写与文案。
 * @module dsh-self-study/review
 */

import { t } from './i18n.js'
import {
  CODES,
  StudyError,
  addDays,
  assertId,
  fail,
  today,
} from './schema.js'
import { loadContext, safeLedger } from './session.js'
import { cardLimit, dueCards, pickCards } from './schedule.js'

const MIN_MINUTES = 5
const MAX_MINUTES = 120
const MAX_INTERVAL_DAYS = 180

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function readMinutes(value) {
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || value < MIN_MINUTES || value > MAX_MINUTES) {
    fail(CODES.MINUTES_RANGE, t('review.minutes.invalid', { min: MIN_MINUTES, max: MAX_MINUTES, value: String(value) }))
  }
  return value
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string}
 */
function requireId(value, label) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(CODES.NOTE_INCOMPLETE, t('review.card_id.empty', { label }))
  }
  return assertId(value, label)
}

/**
 * @param {object} args
 * @returns {{minutes: number|null, limit: number}}
 */
export function reviewScope(args) {
  const minutes = readMinutes(args.minutes)
  return { minutes, limit: cardLimit(minutes) }
}

/**
 * 队列里还剩下几张。
 * @param {object|null} queue
 * @param {string} on
 * @param {string} [removedId]
 * @returns {number}
 */
export function remainingInQueue(queue, on, removedId) {
  if (!queue || queue.date !== on || !Array.isArray(queue.today)) return 0
  return queue.today.filter(cardId => cardId !== removedId).length
}

/**
 * 队列是否可以直接复用（同一天、同一批时长、卡片还在）。
 * @param {object|null} queue
 * @param {string} on
 * @param {number|null} minutes
 * @param {object[]} cards
 * @returns {string[]|null}
 */
export function reusableQueue(queue, on, minutes, cards) {
  if (!queue || queue.date !== on) return null
  if ((queue.minutes ?? null) !== (minutes ?? null)) return null
  if (!Array.isArray(queue.today)) return null
  const known = new Set(cards.map(card => card.id))
  const alive = queue.today.filter(cardId => known.has(cardId))
  return alive.length === queue.today.length ? alive : alive.length > 0 ? alive : null
}

/**
 * 写 cards.json，rev 冲突时重读并再试一次。
 * @param {import('./store.js').Store} store
 * @param {string} subjectId
 * @param {(doc: object) => {doc: object, changed: boolean, value?: any}} mutate
 * @returns {{value: any, warnings: string[]}}
 */
export async function withCardsCas(store, subjectId, mutate) {
  const warnings = []
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const read = store.readCards(subjectId)
    warnings.push(...read.warnings)
    const doc = read.cards
    const base = { schemaVersion: doc.schemaVersion, rev: doc.rev, cards: doc.cards, queue: doc.queue }
    const outcome = mutate(base)
    if (!outcome.changed) return { value: outcome.value, warnings }
    try {
      store.writeCards(subjectId, { ...outcome.doc, rev: (doc.rev ?? 0) + 1 }, { expectedRev: doc.rev ?? 0 })
      return { value: outcome.value, warnings }
    } catch (error) {
      const conflict = error instanceof Error && 'code' in error && error.code === CODES.CONCURRENT_WRITE
      if (!conflict || attempt === 1) throw error
      warnings.push(t('review.queue.conflict'))
    }
  }
  return { value: undefined, warnings }
}

// ---------------------------------------------------------------------------
// due
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function due(store, args) {
  const { minutes, limit } = reviewScope(args)
  return store.withLock(async () => {
    const context = loadContext(store, args.subject)
    const { id, subject, units, cards: cardsDoc } = context
    const warnings = [...context.warnings]
    const on = today()

    const cards = Array.isArray(cardsDoc.cards) ? cardsDoc.cards : []
    const reusable = reusableQueue(cardsDoc.queue ?? null, on, minutes, cards)
    // 只有今天到期的卡才进批次；排序只决定先看哪张，不改变「到期」这件事。
    const candidates = dueCards(cardsDoc, on)
    const picked = pickCards(candidates, units, minutes, on)

    if (picked.today.length === 0 && (!reusable || reusable.length === 0)) {
      return {
        data: { action: 'due', today: [], queueDate: on, limit, minutes, remaining: 0, remainingMinutes: 0 },
        body: t('review.due.none'),
        stance: subject.stance,
        subject: subject.title,
        warnings,
      }
    }

    /** @type {string[]} */
    let todayIds
    if (reusable && reusable.length > 0) {
      todayIds = reusable
    } else {
      todayIds = picked.today.map(card => card.id)
      const outcome = await withCardsCas(store, id, doc => ({
        changed: true,
        doc: {
          ...doc,
          queue: {
            date: on,
            minutes: minutes ?? null,
            today: todayIds,
            backlog: picked.backlog.map(card => card.id),
          },
        },
      }))
      warnings.push(...outcome.warnings)
    }

    const byId = new Map(cards.map(card => [card.id, card]))
    const lines = [t('review.due.head', { count: todayIds.length })]
    todayIds.forEach((cardId, index) => {
      const card = byId.get(cardId)
      if (!card) return
      const head = card.concept && !card.prompt.includes(card.concept)
        ? t('review.due.concept_head', { concept: card.concept })
        : ''
      lines.push(`${index + 1}. ${head}${card.prompt}`)
    })
    lines.push(t('review.due.instruction'))

    const ledger = safeLedger(store, {
      event: '复习',
      subject: id,
      payload: { limit: picked.limit ?? limit, minutes: minutes, today: todayIds },
    })
    warnings.push(...ledger.warnings)

    return {
      data: {
        action: 'due',
        today: todayIds.map(cardId => {
          const card = byId.get(cardId)
          return {
            cardId,
            unitId: card?.unitId ?? null,
            concept: card?.concept ?? '',
            prompt: card?.prompt ?? '',
            due: card?.due ?? on,
          }
        }),
        queueDate: on,
        limit: picked.limit ?? limit,
        minutes,
        remaining: todayIds.length,
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// submit
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function submitCard(store, args) {
  const cardId = requireId(args.cardId, 'cardId')
  const result = args.result
  if (result !== 'pass' && result !== 'fail') {
    fail(CODES.NOTE_INCOMPLETE, t('review.submit.bad_result'))
  }
  return store.withLock(async () => {
    const context = loadContext(store, args.subject)
    const { id, subject, cards: cardsDoc } = context
    const warnings = [...context.warnings]
    const on = today()

    const cards = Array.isArray(cardsDoc.cards) ? cardsDoc.cards : []
    const found = cards.find(card => card.id === cardId)
    if (!found || found.retired === true) {
      throw new StudyError(CODES.UNIT_NOT_FOUND, t('review.card.missing', { cardId }), {
        hint: t('review.card.missing.hint'),
      })
    }

    const replay = found.lastReviewedAt === on && found.lastResult === result
    if (replay) {
      const remaining = remainingInQueue(cardsDoc.queue ?? null, on, cardId)
      return {
        data: { action: 'submit', cardId, due: found.due, intervalDays: found.intervalDays, remaining, idempotent: true },
        body: submitBody(result, found.intervalDays, remaining),
        stance: subject.stance,
        subject: subject.title,
        warnings,
      }
    }

    let nextInterval
    let lapses = found.lapses ?? 0
    if (result === 'pass') {
      nextInterval = found.intervalDays <= 1 ? 3 : Math.min(MAX_INTERVAL_DAYS, Math.round(found.intervalDays * 2.5))
    } else {
      nextInterval = 1
      lapses += 1
    }
    const nextDue = addDays(on, nextInterval)
    // Review M2: the text is built *before* anything is written. `submitBody`
    // must never throw after the card has already moved.
    const plannedRemaining = remainingInQueue(cardsDoc.queue ?? null, on, cardId)
    const plannedBody = submitBody(result, nextInterval, plannedRemaining)

    const outcome = await withCardsCas(store, id, doc => {
      const target = doc.cards.find(card => card.id === cardId)
      if (!target) {
        throw new StudyError(CODES.UNIT_NOT_FOUND, t('review.card.missing', { cardId }))
      }
      target.intervalDays = nextInterval
      target.due = nextDue
      target.lapses = lapses
      target.lastReviewedAt = on
      target.lastResult = result
      target.skippedOn = null
      const remaining = remainingInQueue(doc.queue ?? null, on, cardId)
      if (doc.queue && doc.queue.date === on && Array.isArray(doc.queue.today)) {
        doc.queue.today = doc.queue.today.filter(id => id !== cardId)
        doc.queue.backlog = (doc.queue.backlog ?? []).filter(id => id !== cardId)
      }
      return { changed: true, doc, value: { remaining } }
    })
    warnings.push(...outcome.warnings)
    const remaining = plannedRemaining

    const ledger = safeLedger(store, {
      event: '提交',
      subject: id,
      unit: found.unitId || undefined,
      payload: { cardId, result, due: nextDue, intervalDays: nextInterval },
    })
    warnings.push(...ledger.warnings)

    return {
      data: { action: 'submit', cardId, due: nextDue, intervalDays: nextInterval, remaining, idempotent: false },
      body: plannedBody,
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

/**
 * @param {'pass'|'fail'} result
 * @param {number} intervalDays
 * @param {number} remaining
 * @returns {string}
 */
export function submitBody(result, intervalDays, remaining) {
  const lines = []
  if (result === 'pass') {
    lines.push(t('review.submit.pass'))
  } else {
    lines.push(t('review.submit.fail'))
  }
  if (remaining > 0) lines.push(t('review.remaining', { count: remaining }))
  else lines.push(t('review.submit.batch_done'))
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// skip
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function skip(store, args) {
  const cardId = requireId(args.cardId, 'cardId')
  return store.withLock(async () => {
    const context = loadContext(store, args.subject)
    const { id, subject, cards: cardsDoc } = context
    const warnings = [...context.warnings]
    const on = today()

    const cards = Array.isArray(cardsDoc.cards) ? cardsDoc.cards : []
    const found = cards.find(card => card.id === cardId)
    if (!found || found.retired === true) {
      throw new StudyError(CODES.UNIT_NOT_FOUND, t('review.card.missing', { cardId }), {
        hint: t('review.card.missing.hint'),
      })
    }

    if (found.skippedOn === on) {
      const remaining = remainingInQueue(cardsDoc.queue ?? null, on, cardId)
      return {
        data: { action: 'skip', cardId, skipped: true, nextDue: found.due, remaining },
        body: skipBody(remaining),
        stance: subject.stance,
        subject: subject.title,
        warnings,
      }
    }

    let nextDue = found.due
    const outcome = await withCardsCas(store, id, doc => {
      const target = doc.cards.find(card => card.id === cardId)
      if (!target) throw new StudyError(CODES.UNIT_NOT_FOUND, t('review.card.missing', { cardId }))
      target.skippedOn = on
      target.lastReviewedAt = null
      target.lastResult = 'skip'
      nextDue = target.due
      const remaining = remainingInQueue(doc.queue ?? null, on, cardId)
      if (doc.queue && doc.queue.date === on && Array.isArray(doc.queue.today)) {
        doc.queue.today = doc.queue.today.filter(id => id !== cardId)
        doc.queue.backlog = (doc.queue.backlog ?? []).filter(id => id !== cardId)
      }
      return { changed: true, doc, value: { remaining } }
    })
    warnings.push(...outcome.warnings)
    const remaining = outcome.value?.remaining ?? 0

    const ledger = safeLedger(store, { event: '跳过', subject: id, unit: found.unitId || undefined, payload: { cardId } })
    warnings.push(...ledger.warnings)

    return {
      data: { action: 'skip', cardId, skipped: true, nextDue, remaining },
      body: skipBody(remaining),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

/**
 * @param {number} remaining
 * @returns {string}
 */
export function skipBody(remaining) {
  const lines = [t('review.skip.done')]
  if (remaining > 0) lines.push(t('review.remaining', { count: remaining }))
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// 工具入口
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {object} args
 * @returns {Promise<object>}
 */
export async function reviewTool(store, args) {
  if (args.action === 'due') return due(store, args)
  if (args.action === 'submit') return submitCard(store, args)
  if (args.action === 'skip') return skip(store, args)
  return fail(
    CODES.SECTION_UNKNOWN,
    t('review.tool.unknown_action', { action: String(args.action) }),
    t('review.tool.unknown_action.hint'),
  )
}

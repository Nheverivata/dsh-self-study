/**
 * Card scheduling: how many cards fit in a sitting, which ones come first.
 *
 * 这一层只做纯计算，不读盘、不写盘。`session.js`（开场计划）与
 * `review.js`（复习）共用同一份选择规则，避免两份实现漂移。
 * @module dsh-self-study/schedule
 */

import { daysBetween, isDate, today } from './schema.js'

/** `limit = clamp(round(minutes / 1.2), 3, 12)`；不给时长只按上限 12 取。 */
export const CARD_MINUTES_PER_CARD = 1.2
export const CARD_MIN = 3
export const CARD_MAX = 12

/**
 * @param {number|null|undefined} minutes
 * @returns {number} how many cards fit in `minutes` (ARCH §2.5 / §4.4)
 */
export function cardLimit(minutes) {
  if (!Number.isFinite(minutes) || minutes === null) return CARD_MAX
  const raw = Math.round(minutes / CARD_MINUTES_PER_CARD)
  return Math.min(CARD_MAX, Math.max(CARD_MIN, raw))
}

/**
 * 今天到期、没退休、今天没跳过的卡。
 * @param {object} cardsDoc
 * @param {string} on local date
 * @returns {object[]}
 */
export function dueCards(cardsDoc, on = today()) {
  const cards = Array.isArray(cardsDoc?.cards) ? cardsDoc.cards : []
  return cards.filter(card => !card.retired && card.skippedOn !== on && isDate(card.due) && card.due <= on)
}

/**
 * 被依赖越多越先出（ARCH §4.4 第 5 步）。
 * @param {object} card
 * @param {object[]} units
 * @returns {number}
 */
export function dependentWeight(card, units) {
  const list = Array.isArray(units) ? units : []
  const dependents = list.filter(unit => Array.isArray(unit.dependsOn) && unit.dependsOn.includes(card.unitId)).length
  return 1 + 0.5 * dependents
}

/**
 * 逾期越久越先出；权重只影响顺序，不改变张数。
 * @param {object} card
 * @param {string} on
 * @returns {number}
 */
export function forgettingRisk(card, on = today()) {
  const overdue = isDate(card.due) ? Math.max(0, daysBetween(card.due, on)) : 0
  return 1 + Math.min(1, overdue / 7)
}

/**
 * 选择顺序：权重降序，同分按 `due` 升序、`id` 升序。只用于挑卡，不展示。
 * @param {object[]} cards
 * @param {object[]} units
 * @param {string} on
 * @returns {object[]}
 */
export function rankCards(cards, units, on = today()) {
  return [...cards].sort((left, right) => {
    const diff = dependentWeight(right, units) * forgettingRisk(right, on)
      - dependentWeight(left, units) * forgettingRisk(left, on)
    if (diff !== 0) return diff
    if (left.due !== right.due) return left.due < right.due ? -1 : 1
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
  })
}

/**
 * 今天该看哪些卡：先排序再截断。
 * @param {object[]} cards
 * @param {object[]} units
 * @param {number|null} minutes
 * @param {string} [on]
 * @returns {{today: object[], backlog: object[], limit: number}}
 */
export function pickCards(cards, units, minutes, on = today()) {
  const limit = cardLimit(minutes)
  const sorted = rankCards(cards, units, on)
  return { today: sorted.slice(0, limit), backlog: sorted.slice(limit), limit }
}

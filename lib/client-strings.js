/**
 * The words the web client shows, assembled on the host.
 *
 * The client is shipped as a hand-written bundle with no build step and no
 * access to the message catalogs, so the host hands it a flat dictionary in the
 * payload (`data.strings`) instead. The client keeps a small local table as a
 * fallback for old payloads, but the host copy is authoritative — that is what
 * makes a language switch show up in the card and the panel on the next poll
 * (DESIGN §17.9).
 * @module dsh-self-study/lib/client-strings
 */

import { t } from './i18n.js'

/**
 * Wire name → message key. Keep this in sync with `lib/client.js`.
 * @type {Record<string, string>}
 */
const KEYS = Object.freeze({
  title: 'card.title',
  resume: 'card.resume',
  ready: 'card.ready',
  reviews: 'card.reviews',
  empty: 'card.empty',
  notStarted: 'card.not_started',
  allDone: 'card.all_done',
  noReviews: 'card.no_reviews',
  step_locate: 'card.step.locate',
  step_read: 'card.step.read',
  step_explain: 'card.step.explain',
  step_quiz: 'card.step.quiz',
  step_note: 'card.step.note',
  step_chat: 'card.step.chat',
  step_close: 'card.step.close',
  step_closed: 'card.step.closed',
  panelTitle: 'card.panel.title',
  panelHint: 'card.panel.hint',
  panelSaving: 'card.panel.saving',
  panelSaved: 'card.panel.saved',
  panelError: 'card.panel.error',
  langZh: 'card.lang.zh',
  langEn: 'card.lang.en',
})

/**
 * @param {string} [language]
 * @returns {Record<string, string>}
 */
export function clientStrings(language) {
  /** @type {Record<string, string>} */
  const strings = {}
  for (const [name, key] of Object.entries(KEYS)) {
    strings[name] = t(key, undefined, language)
  }
  return strings
}

/**
 * The reviews line needs numbers interpolated, so it is built here, not in the
 * client: the client would otherwise have to know how a sentence is assembled
 * in two languages.
 * @param {string} [language]
 * @param {{count: number, minutes: number}} counts
 * @returns {string}
 */
export function reviewsLeft(language, counts) {
  return t('card.reviews_left', { count: counts.count, minutes: counts.minutes }, language)
}

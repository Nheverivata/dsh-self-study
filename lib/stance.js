/**
 * Learning posture (`stance`) and teaching tone (`tone`): the two subject-level
 * switches that change wording, never data shape.
 *
 * The label maps are lazy: their values are resolved through `i18n.t()` each
 * time a key is read, so a label follows the language of the call that prints
 * it while every caller keeps the `LABELS[id]` shape it already uses.
 *
 * This module imports only the language layer, so `schema.js` can depend on it
 * without a cycle.
 * @module dsh-self-study/stance
 */

import { t } from './i18n.js'

/**
 * A label map whose values are looked up when read, not when this module loads.
 * Unknown ids stay absent, so callers keep their `?? fallback` behavior.
 * @param {Record<string, string>} keys id → message key
 * @returns {Record<string, string>}
 */
function lazyLabels(keys) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const [id, key] of Object.entries(keys)) {
    Object.defineProperty(out, id, { enumerable: true, get: () => t(key) })
  }
  return out
}

/** Three postures, in ascending order (used by `canPromote`). */
export const POSTURES = ['explore', 'build', 'sprint']

/** Posture labels used in one-line sentences. */
export const POSTURE_LABELS = lazyLabels({
  explore: 'stance.explore.name',
  build: 'stance.build.name',
  sprint: 'stance.sprint.name',
})

/** One-sentence summaries used by the scaffold confirmation only. */
export const POSTURE_SUMMARIES = lazyLabels({
  explore: 'stance.explore.summary',
  build: 'stance.build.summary',
  sprint: 'stance.sprint.summary',
})

/**
 * Three tones, chosen per subject by the learner. There is deliberately no
 * default: a missing tone must be asked for, not guessed.
 */
export const TONES = ['peer', 'mentor', 'neutral']

/** Labels for the three tones. */
export const TONE_LABELS = lazyLabels({
  peer: 'stance.tone.peer',
  mentor: 'stance.tone.mentor',
  neutral: 'stance.tone.neutral',
})

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isDateString(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const probe = new Date(year, month - 1, day)
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPosture(value) {
  return typeof value === 'string' && POSTURES.includes(value)
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isTone(value) {
  return typeof value === 'string' && TONES.includes(value)
}

/**
 * Infer the posture from the three things a learner actually knows on day one.
 * Order matters: a deadline wins, then something to show for it, then talk first.
 * @param {{title?: unknown, goal?: unknown, evidence?: unknown, deadline?: unknown}} [input]
 * @returns {{stance: string, why: string, question: string}}
 */
export function inferStance(input = {}) {
  const goal = typeof input.goal === 'string' ? input.goal.trim() : ''
  const evidence = Array.isArray(input.evidence)
    ? input.evidence.filter(item => typeof item === 'string' && item.trim().length > 0)
    : []
  const deadline = isDateString(input.deadline) ? input.deadline : null
  const target = typeof input.title === 'string' && input.title.trim().length > 0
    ? input.title.trim()
    : goal.slice(0, 20)

  if (deadline !== null) {
    return {
      stance: 'sprint',
      why: t('stance.infer.deadline.why'),
      question: t('stance.infer.question.sprint', { target }),
    }
  }
  if (evidence.length > 0 || /做|写|实现|产出|交付|项目|build|ship/i.test(goal)) {
    return {
      stance: 'build',
      why: t('stance.infer.build.why'),
      question: t('stance.infer.question.build', { target }),
    }
  }
  return {
    stance: 'explore',
    why: t('stance.infer.explore.why'),
    question: t('stance.infer.question.explore', { target }),
  }
}

/**
 * Only upwards, and only to a known posture.
 * @param {unknown} from
 * @param {unknown} to
 * @returns {boolean}
 */
export function canPromote(from, to) {
  if (!isPosture(from) || !isPosture(to)) return false
  return POSTURES.indexOf(to) > POSTURES.indexOf(from)
}

/**
 * What the dashboard may show for a posture: no outline for explore, no
 * percentage anywhere except sprint.
 * @param {string} stance
 * @returns {{outline: 'none'|'grow'|'frozen', progress: 'none'|'stock'|'coverage'}}
 */
export function stanceRules(stance) {
  switch (stance) {
    case 'explore': return { outline: 'none', progress: 'none' }
    case 'sprint': return { outline: 'frozen', progress: 'coverage' }
    default: return { outline: 'grow', progress: 'stock' }
  }
}

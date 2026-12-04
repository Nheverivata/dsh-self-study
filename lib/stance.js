/**
 * Learning posture (`stance`) and teaching tone (`tone`): the two subject-level
 * switches that change wording, never data shape.
 *
 * This module imports nothing from the rest of the plugin so that `schema.js`
 * can depend on it without a cycle.
 * @module dsh-self-study/stance
 */

/** Three postures, in ascending order (used by `canPromote`). */
export const POSTURES = ['explore', 'build', 'sprint']

/** Chinese label used in one-line sentences. */
export const POSTURE_LABELS = { explore: '探', build: '建', sprint: '冲' }

/** One-sentence summaries used by the scaffold confirmation only. */
export const POSTURE_SUMMARIES = {
  explore: '先聊清楚再决定要不要课纲',
  build: '先搭骨架，边学边加',
  sprint: '一次列全，冻结后照单推进',
}

/**
 * Three tones, chosen per subject by the learner. There is deliberately no
 * default: a missing tone must be asked for, not guessed.
 */
export const TONES = ['peer', 'mentor', 'neutral']

/** Chinese labels for the three tones. */
export const TONE_LABELS = { peer: '同伴式', mentor: '导师式', neutral: '中性' }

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
      why: '有截止日期',
      question: `我理解成「${target}」按冲走——一次列全，冻结后照单推进。\n对吗？确认后我再落盘。`,
    }
  }
  if (evidence.length > 0 || /做|写|实现|产出|交付|项目|build|ship/i.test(goal)) {
    return {
      stance: 'build',
      why: '有要交的东西',
      question: `我理解成「${target}」按建走——先搭骨架，边学边加。\n对吗？确认后我再落盘。`,
    }
  }
  return {
    stance: 'explore',
    why: '先聊清楚再决定要不要课纲',
    question: `我理解成「${target}」按探走——先聊几节，不急着排课纲。\n对吗？确认后我再落盘。`,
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

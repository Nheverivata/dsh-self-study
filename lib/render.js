/**
 * Every string the learner sees is shaped here, and every line passes a guard
 * before it leaves. The guard is not style advice: SPEC A15 forbids counts of
 * days, scores, ranks, and non-sprint percentages in output, so a renderer that
 * emits them is a bug that tests can catch.
 *
 * The guard has two faces on purpose:
 * - {@link findForbidden} returns the hits (empty array = clean). Pure, total,
 *   never throws — that is what tests and callers that want to *replace* text
 *   use.
 * - {@link assertNoForbidden} is the throwing wrapper used on every path that
 *   builds learner-facing text.
 * @module dsh-self-study/render
 */

import { CODES, StudyError } from './schema.js'
import { currentLanguage, t } from './i18n.js'
import { isTone } from './stance.js'

/** How a header names the thing it describes (message key, not the word). */
const KINDS = {
  curriculum: 'core.kind.curriculum',
  status: 'core.kind.status',
  session: 'core.kind.session',
  quiz: 'core.kind.quiz',
  review: 'core.kind.review',
  materials: 'core.kind.materials',
  map: 'core.kind.map',
}

/**
 * One text block, ready for `output.render`.
 * @param {string} value
 * @returns {Array<{type: 'text', text: string}>}
 */
export function text(value) {
  const body = String(value ?? '').replace(/[ \t]+$/gm, '').trimEnd()
  return [{ type: 'text', text: body.length > 0 ? body + '\n' : '\n' }]
}

/**
 * `「学情 · logic」` — the matte brass plate every tool starts with.
 * @param {string} kind
 * @param {string} [subject]
 * @returns {string}
 */
export function headerLine(kind, subject) {
  const label = t(KINDS[kind] ?? '') || String(kind)
  const tail = typeof subject === 'string' && subject.length > 0 ? ` · ${subject}` : ''
  return `「${label}${tail}」`
}

/**
 * @param {number} minutes
 * @returns {string}
 */
export function formatMinutes(minutes) {
  const value = Number(minutes)
  if (!Number.isFinite(value) || value <= 0) return ''
  return t('core.minutes', { minutes: Math.round(value) })
}

/**
 * @param {string} line
 * @returns {string}
 */
export function bullet(line) {
  return `- ${line}`
}

/**
 * Human-facing label for each unit (lead ruling, QA-2 follow-up).
 *
 * Sentences show the unit *title*, never the id: an id like `u1` or `p3` is a
 * handle for `upsert`, not something a learner should read. Ids stay in `data`
 * and in diagnostics. Two units may legitimately share a title, so repeats get
 * a `（2）`, `（3）`… suffix — first occurrence keeps the bare title.
 * @param {Array<{id: string, title: string}>} units
 * @returns {Map<string, string>}
 */
export function unitLabels(units) {
  /** @type {Map<string, number>} */
  const seen = new Map()
  /** @type {Map<string, string>} */
  const labels = new Map()
  for (const unit of units ?? []) {
    const base = typeof unit.title === 'string' && unit.title.length > 0 ? unit.title : t('core.unit.untitled')
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    labels.set(unit.id, count === 1 ? base : t('core.unit.repeat', { title: base, count }))
  }
  return labels
}

/**
 * Wrap a learner's own words in Chinese quotation marks (lead ruling, QA-2 F1).
 *
 * The refusal vocabulary applies to the product's own voice — template lines,
 * prompts, errors. A learner may say "我连续三天没学了" or "昨天得分很低";
 * echoing that back verbatim is the point, so the words stay untouched and are
 * always attributed rather than silently dropped or paraphrased.
 * @param {unknown} value
 * @returns {string}
 */
export function quoteLearner(value) {
  const text = String(value ?? '').trim()
  return `「${text}」`
}

/**
 * A source title or note is the learner's material, not our prose (ARCH
 * §13.1.5). It is quoted and attributed, never rejected for containing a word
 * such as 「分数」 — a book may be called that. `stripLearnerQuotes` in the test
 * helpers strips the whole `「…」`, so the surrounding sentence must stay clean
 * on its own.
 * @param {unknown} value
 * @returns {string}
 */
export function renderMaterialQuote(value) {
  return t('core.material.quote', { quote: quoteLearner(value) })
}

/**
 * The banned vocabulary, one rule per way study turns into a report card.
 *
 * The `score` rule only catches graded wording (`得分|评分|满分|扣分|打分`), not
 * the arithmetic topic itself: the guard runs on our templates, and a subject
 * that genuinely studies fractions must be nameable. `points` and
 * `decimal-score` cover `85 分` / `0.6 分` when the number is not a duration.
 * @type {ReadonlyArray<{id: string, re: RegExp, code: string, why: string, sprint?: boolean}>}
 */
export const FORBIDDEN_RULES = Object.freeze([
  { id: 'percent', re: /[%％]/g, code: CODES.PERCENT_DISPLAY, whyKey: 'render.why.percent', why: '百分比', sprint: true },
  { id: 'day-count', re: /(?:\d{1,3}\s*天|第\s*[0-9一二三四五六七八九十]+\s*天|[一二两三四五六七八九十]{1,3}\s*天)/g, code: CODES.SCHEDULE, whyKey: 'render.why.day_count', why: '天数' },
  { id: 'guilt', re: /落后|逾期|欠账|欠了|你应该|该复习了|该补了/g, code: CODES.SCHEDULE, whyKey: 'render.why.guilt', why: '催缴口吻' },
  { id: 'streak', re: /打卡/g, code: CODES.SCHEDULE, whyKey: 'render.why.streak', why: '打卡' },
  { id: 'streak-run', re: /连续\s*[0-9一二三四五六七八九十]*\s*(?:天|日|周|月)|连续打卡/g, code: CODES.SCHEDULE, whyKey: 'render.why.streak_run', why: '连续天数' },
  { id: 'rank', re: /排名|排行榜/g, code: CODES.SCHEDULE, whyKey: 'render.why.rank', why: '排名' },
  // Ruling B + N1: only scoring *language* is refused, never subject matter.
  // 信用评级 / 等级反应模型 / 分值分布 are real topics; a report-card sentence
  // is caught by these words plus the numeric rule below (`8 分`, `0.85 分`).
  { id: 'score', re: /得分|评分|满分|扣分|打分/g, code: CODES.SCHEDULE, whyKey: 'render.why.score', why: '打分' },
  { id: 'rate', re: /错误率|正确率|通过率/g, code: CODES.SCHEDULE, whyKey: 'render.why.rate', why: '正确率' },
  { id: 'due-total', re: /到期总数|到期一共|总共\s*\d*\s*张?\s*到期/g, code: CODES.SCHEDULE, whyKey: 'render.why.due_total', why: '到期总数' },
  { id: 'points', re: /\d+(?:\.\d+)?\s*分(?!钟)/g, code: CODES.SCHEDULE, whyKey: 'render.why.points', why: '分数' },
  { id: 'decimal-score', re: /0\.\d+\s*(?:分|得分|正确率|通过率)/g, code: CODES.SCHEDULE, whyKey: 'render.why.decimal_score', why: '小数分数' },
])

/**
 * The same ban in English (DESIGN §17.6): an English sentence must trip the
 * guard for English report-card wording, or `en` output could carry exactly the
 * vocabulary `zh` refuses. Kept separate from {@link FORBIDDEN_RULES} so the
 * Chinese rules stay byte-for-byte the frozen pair tests already pin.
 * @type {ReadonlyArray<{id: string, re: RegExp, code: string, whyKey: string, why: string, sprint?: boolean}>}
 */
export const EN_FORBIDDEN_RULES = Object.freeze([
  { id: 'percent', re: /[%％]/g, code: CODES.PERCENT_DISPLAY, whyKey: 'render.why.percent', why: 'percentages', sprint: true },
  { id: 'day-count', re: /\b\d{1,3}\s+days?\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.day_count', why: 'day counts' },
  { id: 'guilt', re: /\byou should\b|\boverdue\b|\bbehind\b|\bcatch up\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.guilt', why: 'a dunning tone' },
  { id: 'streak', re: /\bcheck[- ]?ins?\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.streak', why: 'check-ins' },
  { id: 'streak-run', re: /\bstreaks?\b|\b\d+\s+days? in a row\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.streak_run', why: 'streak counts' },
  { id: 'rank', re: /\brankings?\b|\bleaderboards?\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.rank', why: 'rankings' },
  { id: 'score', re: /\bscores?\b|\bscored\b|\bscoring\b|\bgrades?\b|\bgraded\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.score', why: 'grades' },
  { id: 'rate', re: /\baccuracy\b|\berror rates?\b|\bpass rates?\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.rate', why: 'accuracy rates' },
  { id: 'due-total', re: /\bdue in total\b|\btotal due\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.due_total', why: 'due totals' },
  { id: 'points', re: /\b\d+(?:\.\d+)?\s+points?\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.points', why: 'scores' },
  { id: 'decimal-score', re: /\b0\.\d+\s+(?:points?|scores?)\b/gi, code: CODES.SCHEDULE, whyKey: 'render.why.decimal_score', why: 'decimal scores' },
])

/**
 * @param {string} [language]
 * @returns {ReadonlyArray<{id: string, re: RegExp, code: string, whyKey?: string, why: string, sprint?: boolean}>}
 */
function rulesFor(language) {
  const active = language === 'en' ? 'en' : language === 'zh' ? 'zh' : currentLanguage()
  return active === 'en' ? EN_FORBIDDEN_RULES : FORBIDDEN_RULES
}

/**
 * Every forbidden hit in `value`, in order. Empty array means the text is OK.
 * @param {unknown} value
 * @param {{stance?: string, posture?: string, allowPercent?: boolean, allowWords?: string[], language?: string}} [options]
 * @returns {Array<{word: string, code: string, why: string, index: number}>}
 */
export function findForbidden(value, options = {}) {
  const body = String(value ?? '')
  const stance = options.stance ?? options.posture
  const allowPercent = options.allowPercent === true || stance === 'sprint'
  const allowWords = new Set(Array.isArray(options.allowWords) ? options.allowWords : [])
  const rules = rulesFor(options.language)
  /** @type {Array<{word: string, code: string, why: string, index: number}>} */
  const hits = []
  for (const rule of rules) {
    if (rule.id === 'percent' && allowPercent) continue
    const re = new RegExp(rule.re.source, rule.re.flags)
    for (const match of body.matchAll(re)) {
      const word = match[0]
      if (allowWords.has(word)) continue
      const why = rule.whyKey ? t(rule.whyKey) : rule.why
      hits.push({ word, code: rule.code, why, index: match.index ?? 0 })
    }
  }
  hits.sort((left, right) => left.index - right.index)
  return hits
}

/**
 * Refuse to show text that would turn study into a report card.
 * @param {unknown} value
 * @param {{stance?: string, posture?: string, allowPercent?: boolean, allowWords?: string[], language?: string}} [options]
 * @returns {string} the text unchanged, when it is clean
 */
export function assertNoForbidden(value, options = {}) {
  const body = String(value ?? '')
  const hits = findForbidden(body, options)
  if (hits.length === 0) return body
  const hit = hits[0]
  throw new StudyError(
    hit.code,
    t('render.forbidden.hit', { word: hit.word, why: hit.why }),
    {
      hint: hit.code === CODES.PERCENT_DISPLAY
        ? t('render.forbidden.hint_percent')
        : t('render.forbidden.hint_generic'),
      data: { hits },
    },
  )
}

/**
 * Render a tool result, guarded. `sprint` subjects may show percentages.
 * @param {{kind: string, subject?: string, stance?: string, body: string}} input
 * @returns {Array<{type: 'text', text: string}>}
 */
export function toolText(input) {
  const body = assertNoForbidden(input.body, { stance: input.stance })
  const head = headerLine(input.kind, input.subject)
  return text(`${head}\n\n${body}`)
}

/**
 * A labelled block used by the three status sections.
 * @param {string} title
 * @param {string[]} lines
 * @returns {string}
 */
export function section(title, lines) {
  const body = lines.filter(line => typeof line === 'string' && line.length > 0).join('\n')
  return body.length > 0 ? `${title}\n\n${body}` : `${title}\n\n- ${t('core.empty')}`
}

/**
 * @param {string|undefined} tone
 * @param {string} peer
 * @param {string} mentor
 * @param {string} neutral
 * @returns {string}
 */
export function byTone(tone, peer, mentor, neutral) {
  if (!isTone(tone)) return neutral
  if (tone === 'peer') return peer
  if (tone === 'mentor') return mentor
  return neutral
}

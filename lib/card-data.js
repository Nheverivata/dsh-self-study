/**
 * The host half of the "today's self-study" card (stage 4, v0.6.0 language).
 *
 * The card lives in the web client, but all learning data is on disk. This
 * module turns the two read-only status views into one small JSON payload and
 * never lets an exception escape: a broken subject or a missing data root must
 * degrade to `{ok:false}` so the route answers with JSON, not a 500.
 *
 * Wording rule: this payload carries data, not prose. `lastLine` is the
 * learner's own sentence and is passed through verbatim; the client truncates
 * it for display. The only prose here is the card's fixed strings, and those
 * come from the same catalogs as the tool text, resolved in the language
 * `settings.json` names right now (DESIGN §17.9).
 *
 * @module dsh-self-study/lib/card-data
 */

import { nowIso } from './schema.js'
import { statusTool } from './status.js'
import { resolveLanguage } from './i18n.js'
import { clientStrings, reviewsLeft } from './client-strings.js'

/**
 * @typedef {{subject: string, title: string, unit: string, step: string, lastLine: string}} CardResume
 * @typedef {{subject: string, title: string, reason: string}} CardReady
 * @typedef {{queueDate: string, remaining: number, remainingMinutes: number, line: string}} CardReviews
 * @typedef {{ok: true, generatedAt: string, language: string, strings: Record<string,string>, subjects: number, resume: CardResume|null, ready: CardReady|null, reviews: CardReviews, warnings: string[]}} CardPayload
 * @typedef {{ok: false, error: 'UNAVAILABLE'}} CardUnavailable
 */

/**
 * @param {import('./store.js').Store} store
 * @returns {Promise<CardPayload|CardUnavailable>}
 */
export async function cardPayload(store) {
  try {
    const resolved = resolveLanguage(store, store.config ? store.config.language : undefined)
    const language = resolved.language
    const overview = await statusTool(store, { section: 'overview' })
    const reviews = await statusTool(store, { section: 'reviews' })

    const resumeLine = overview?.data?.sections?.resume?.[0] ?? null
    const readyLine = overview?.data?.sections?.ready?.[0] ?? null
    const subjects = Array.isArray(overview?.data?.subjects) ? overview.data.subjects.length : 0
    // A subject with no session yet still gets a "resume" row from status
    // (unit: null, lastLine: ""). On the card that would read as "逻辑学 · 定位",
    // so only a real cursor counts as a resume.
    const hasResume = Boolean(resumeLine && resumeLine.unit)
    const remaining = Number.isInteger(reviews?.data?.remaining) ? reviews.data.remaining : 0
    const remainingMinutes = Number.isInteger(reviews?.data?.remainingMinutes) ? reviews.data.remainingMinutes : 0

    return {
      ok: true,
      generatedAt: nowIso(),
      language,
      strings: clientStrings(language),
      subjects,
      resume: hasResume
        ? {
          subject: resumeLine.subject,
          title: resumeLine.title,
          unit: resumeLine.unit,
          step: resumeLine.step,
          lastLine: typeof resumeLine.lastLine === 'string' ? resumeLine.lastLine : '',
        }
        : null,
      ready: readyLine
        ? { subject: readyLine.subject, title: readyLine.title, reason: readyLine.reason }
        : null,
      reviews: {
        queueDate: typeof reviews?.data?.queueDate === 'string' ? reviews.data.queueDate : '',
        remaining,
        remainingMinutes,
        line: remaining > 0 ? reviewsLeft(language, { count: remaining, minutes: remainingMinutes }) : '',
      },
      warnings: [...(overview?.warnings ?? []), ...(reviews?.warnings ?? [])],
    }
  } catch {
    // The route must not 500: if the data cannot be read at all, the card hides.
    return { ok: false, error: 'UNAVAILABLE' }
  }
}

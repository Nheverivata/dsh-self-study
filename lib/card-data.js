/**
 * The host half of the "today's self-study" card (stage 4).
 *
 * The card lives in the web client, but all learning data is on disk. This
 * module turns the two read-only status views into one small JSON payload and
 * never lets an exception escape: a broken subject or a missing data root must
 * degrade to `{ok:false}` so the route answers with JSON, not a 500.
 *
 * Wording rule: this payload carries data, not prose. `lastLine` is the
 * learner's own sentence and is passed through verbatim; the client truncates
 * it for display. We never compose sentences here (no forbidden words to leak).
 *
 * @module dsh-self-study/lib/card-data
 */

import { nowIso } from './schema.js'
import { statusTool } from './status.js'

/**
 * @typedef {{subject: string, title: string, unit: string, step: string, lastLine: string}} CardResume
 * @typedef {{subject: string, title: string, reason: string}} CardReady
 * @typedef {{queueDate: string, remaining: number, remainingMinutes: number}} CardReviews
 * @typedef {{ok: true, generatedAt: string, subjects: number, resume: CardResume|null, ready: CardReady|null, reviews: CardReviews, warnings: string[]}} CardPayload
 * @typedef {{ok: false, error: 'UNAVAILABLE'}} CardUnavailable
 */

/**
 * @param {import('./store.js').Store} store
 * @returns {Promise<CardPayload|CardUnavailable>}
 */
export async function cardPayload(store) {
  try {
    const overview = await statusTool(store, { section: 'overview' })
    const reviews = await statusTool(store, { section: 'reviews' })

    const resumeLine = overview?.data?.sections?.resume?.[0] ?? null
    const readyLine = overview?.data?.sections?.ready?.[0] ?? null
    const subjects = Array.isArray(overview?.data?.subjects) ? overview.data.subjects.length : 0
    // A subject with no session yet still gets a "resume" row from status
    // (unit: null, lastLine: ""). On the card that would read as "逻辑学 · 定位",
    // so only a real cursor counts as a resume.
    const hasResume = Boolean(resumeLine && resumeLine.unit)

    return {
      ok: true,
      generatedAt: nowIso(),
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
        remaining: Number.isInteger(reviews?.data?.remaining) ? reviews.data.remaining : 0,
        remainingMinutes: Number.isInteger(reviews?.data?.remainingMinutes) ? reviews.data.remainingMinutes : 0,
      },
      warnings: [...(overview?.warnings ?? []), ...(reviews?.warnings ?? [])],
    }
  } catch {
    // The route must not 500: if the data cannot be read at all, the card hides.
    return { ok: false, error: 'UNAVAILABLE' }
  }
}

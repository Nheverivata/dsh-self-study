/**
 * Card quality helpers shared by quiz / session / explain (ARCH §15.4).
 *
 * Stage 5 turns the dedupe key subject-level and normalised, adds the per-unit
 * soft cap of six active cards (only for `unclear` / `points` sources), and
 * provides the `cardFromPoints` index resolution used by `note` / `close`.
 */

import crypto from 'node:crypto'

import { CARD_CONCEPT_SOURCES, LIMITS, addDays, nowIso, today } from './schema.js'
import { t } from './i18n.js'

/** Soft cap of active cards per unit (ARCH §15.4.4). */
export const UNIT_CARD_LIMIT = 6
/** Upper bound of `cardFromPoints` and `resume.notePoints` (ARCH §15.4.5). */
export const CARD_FROM_POINTS_MAX = 20
/** Sources the per-unit cap applies to. */
export const LIMITED_SOURCES = ['unclear', 'points']

/**
 * NFKC → trim → collapse whitespace → lower case (ARCH §15.4.2).
 * @param {unknown} text
 * @returns {string}
 */
export function normalize(text) {
  return String(text).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * The only dedupe key of stage 5: subject level + normalised concept.
 * Returns null when the card does not take part in dedupe.
 * @param {string} subjectId
 * @param {{concept?: string|null}} card
 * @returns {string|null}
 */
export function dedupeKey(subjectId, card) {
  if (typeof card?.concept !== 'string' || card.concept.trim() === '') return null
  return `${subjectId}\u0000c:${normalize(card.concept)}`
}

/**
 * Match `text` against the unit's concepts by normalised equality
 * (ARCH §15.4.3): exactly one hit wins, zero or several become null.
 * @param {{concepts?: string[]}|null|undefined} unit
 * @param {string} text
 * @returns {string|null}
 */
export function conceptFor(unit, text) {
  const wanted = normalize(text)
  const hits = (Array.isArray(unit?.concepts) ? unit.concepts : []).filter(
    concept => typeof concept === 'string' && normalize(concept) === wanted,
  )
  return hits.length === 1 ? hits[0] : null
}

/** @returns {string} `card-<8hex>` (must stay a valid id: `assertId` reads it for review dirs) */
function newCardId() {
  return `card-${crypto.randomBytes(4).toString('hex')}`
}

/**
 * Write-side hard rule (ARCH §15.4.1): the four concept-bearing sources must
 * carry a non-empty concept. A violation is an internal bug, so fail loudly
 * before anything is written instead of storing an unusable card.
 * @param {{source: string, concept: string|null}} entry
 */
function assertWritableCard(entry) {
  if (!CARD_CONCEPT_SOURCES.includes(entry.source)) return
  if (typeof entry.concept === 'string' && entry.concept.trim() !== '') return
  throw new Error(`internal: a ${entry.source} card must carry a concept`)
}

/**
 * @param {{unitId: string, concept: string|null, prompt: string, answer: string, source: string}} entry
 * @param {string} on today (YYYY-MM-DD)
 * @returns {object}
 */
function createCard(entry, on) {
  assertWritableCard(entry)
  return {
    id: newCardId(),
    unitId: entry.unitId,
    concept: entry.concept ?? null,
    prompt: String(entry.prompt ?? '').slice(0, 300),
    answer: String(entry.answer ?? '').slice(0, 500),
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
}

/**
 * Merge card entries into a cards document (ARCH §15.4.7).
 *
 * Order per entry: dedupe hit → update existing card; per-unit cap (only for
 * new cards from `limitedSources`) → skip; subject cap of 500 (counts retired
 * cards too) → skip; otherwise create.
 *
 * @param {object} doc cards document
 * @param {string} subjectId
 * @param {{unitId: string, concept: string|null, prompt: string, answer: string, source: string}[]} entries
 * @param {string} on today (YYYY-MM-DD)
 * @param {string[]} warnings
 * @param {{unitLimit?: number, limitedSources?: string[]}} [opts]
 * @returns {{cards: object[], created: string[], updated: string[],
 *   merged: {keptId: string, droppedPrompt: string}[],
 *   skipped: {entry: object, reason: 'unit_limit'|'subject_limit'}[],
 *   changed: boolean, cap: {unit: string, active: number, limit: number}|null}}
 */
export function mergeCards(doc, subjectId, entries, on, warnings, opts = {}) {
  const unitLimit = Number.isFinite(opts.unitLimit) ? opts.unitLimit : Infinity
  const limitedSources = new Set(Array.isArray(opts.limitedSources) ? opts.limitedSources : [])
  const cards = Array.isArray(doc?.cards) ? doc.cards.slice() : []

  /** @type {Map<string, number>} */
  const keyToIndex = new Map()
  for (let index = 0; index < cards.length; index += 1) {
    const key = dedupeKey(subjectId, cards[index])
    if (key !== null && !keyToIndex.has(key)) keyToIndex.set(key, index)
  }

  /** @type {string[]} */
  const created = []
  /** @type {string[]} */
  const updated = []
  /** @type {{keptId: string, droppedPrompt: string}[]} */
  const merged = []
  /** @type {{entry: object, reason: 'unit_limit'|'subject_limit'}[]} */
  const skipped = []
  let changed = false
  let capWarned = false
  let subjectWarned = false
  /** @type {{unit: string, active: number, limit: number}|null} */
  let cap = null

  for (const entry of entries) {
    const key = dedupeKey(subjectId, { concept: entry.concept ?? null })
    if (key !== null && keyToIndex.has(key)) {
      const index = keyToIndex.get(key)
      const existing = cards[index]
      cards[index] = {
        ...existing,
        lapses: (Number.isInteger(existing.lapses) ? existing.lapses : 0) + 1,
        due: addDays(on, 1),
        intervalDays: 1,
        lastReviewedAt: null,
        retired: false,
      }
      updated.push(existing.id)
      merged.push({ keptId: existing.id, droppedPrompt: entry.prompt })
      changed = true
      continue
    }

    if (limitedSources.has(entry.source) && unitLimit !== Infinity) {
      const active = cards.filter(
        card => card.unitId === entry.unitId && card.retired !== true,
      ).length
      if (active >= unitLimit) {
        skipped.push({ entry, reason: 'unit_limit' })
        if (cap === null) cap = { unit: entry.unitId, active, limit: unitLimit }
        if (!capWarned) {
          capWarned = true
          warnings.push(t('cards.cap.hint'))
        }
        continue
      }
    }

    // 500 is the hard subject limit and counts retired cards (ARCH §15.4.4).
    if (cards.length >= LIMITS.cardsPerSubject) {
      skipped.push({ entry, reason: 'subject_limit' })
      if (!subjectWarned) {
        subjectWarned = true
        warnings.push(t('quiz.card.limit', { limit: LIMITS.cardsPerSubject }))
      }
      continue
    }

    const card = createCard(entry, on)
    cards.push(card)
    created.push(card.id)
    if (key !== null) keyToIndex.set(key, cards.length - 1)
    changed = true
  }

  return { cards, created, updated, merged, skipped, changed, cap }
}

/**
 * Legacy entry point (ARCH §15.4.7 S4): forwards to `mergeCards`.
 * `note` is a note reference: `{cards: CardsDoc, on?: string, warnings?: string[]}`.
 *
 * @param {string} subjectId
 * @param {{cards?: object, on?: string, warnings?: string[]}} note
 * @param {{id?: string}|null} unit
 * @param {{concept?: string|null, prompt?: string, answer?: string, source?: string, unitId?: string}[]} wrongs
 * @returns {{cards: object[], created: string[], updated: string[], merged: object[], skipped: object[], changed: boolean}}
 */
export function mergeWrongCards(subjectId, note, unit, wrongs) {
  const wrapped = note && typeof note === 'object' ? note : {}
  const warnings = Array.isArray(wrapped.warnings) ? wrapped.warnings : []
  const on = typeof wrapped.on === 'string' && wrapped.on !== '' ? wrapped.on : today()
  const entries = (Array.isArray(wrongs) ? wrongs : []).map(item => ({
    unitId: item.unitId ?? unit?.id ?? '',
    concept: typeof item.concept === 'string' ? item.concept : null,
    prompt: String(item.prompt ?? ''),
    answer: String(item.answer ?? ''),
    source: typeof item.source === 'string' ? item.source : 'quiz',
  }))
  return mergeCards(wrapped.cards ?? { cards: [] }, subjectId, entries, on, warnings, {
    unitLimit: Infinity,
    limitedSources: [],
  })
}

/**
 * Resolve `cardFromPoints` indices into card entries (ARCH §15.4.5).
 *
 * Bad indices are ignored one by one with a warning; the rest still become
 * cards. Returns the entries in call order plus how many items were skipped.
 *
 * @param {unknown} indices
 * @param {string[]} points the index space (this note's points or the snapshot)
 * @param {{id?: string, concepts?: string[]}|null} unit
 * @param {string[]} warnings
 * @returns {{entries: object[], skipped: number, usable: number}}
 */
export function pointsToEntries(indices, points, unit, warnings) {
  const list = (Array.isArray(points) ? points : []).slice(0, CARD_FROM_POINTS_MAX)
  const max = list.length - 1
  const entries = []
  let skipped = 0
  if (!Array.isArray(indices) || indices.length === 0) return { entries, skipped, usable: 0 }

  const seen = new Set()
  indices.forEach((raw, position) => {
    if (!Number.isInteger(raw)) {
      skipped += 1
      warnings.push(t('cards.index.not_integer', { value: String(raw) }))
      return
    }
    if (raw < 0 || raw > max) {
      skipped += 1
      warnings.push(t('cards.index.out_of_range', { i: position + 1, n: raw, max }))
      return
    }
    if (seen.has(raw)) {
      skipped += 1
      warnings.push(t('cards.index.duplicate', { i: raw }))
      return
    }
    seen.add(raw)
    const text = String(list[raw])
    entries.push({
      unitId: unit?.id ?? null,
      concept: conceptFor(unit, text),
      prompt: t('cards.prompt.points', { text }),
      answer: text.slice(0, 500),
      source: 'points',
    })
  })
  return { entries, skipped, usable: entries.length }
}

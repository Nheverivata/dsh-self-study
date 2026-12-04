/**
 * `study_status` — where we stopped, what is possible now, what else is there.
 *
 * Always those three sections in that order, always as options instead of
 * assignments. The whole point is that a learner who has been away for a month
 * reads the same calm page as one who left a day ago: no day counts, no
 * "behind", no list of everything due.
 *
 * Every user-facing string comes from `t()`: the same call answers in the
 * language `settings.json` names right now (DESIGN §17).
 * @module dsh-self-study/status
 */

import { CODES, LIMITS, assertId, fail, humanDate, materialLine, today } from './schema.js'
import { unitReadiness, sortUnits } from './store.js'
import { POSTURE_LABELS, TONE_LABELS } from './stance.js'
import { quoteLearner, renderMaterialQuote, unitLabels } from './render.js'
import { dueCards } from './schedule.js'
import { loadMaterials, kindLabel } from './materials.js'
import { trailView } from './map.js'
import { LANGUAGES, isLanguage, resolveLanguage, t } from './i18n.js'
import { setLanguage } from './settings.js'

/** Step names as the learner reads them; the key is the stored value. */
const STEP_KEYS = {
  locate: 'status.step.locate',
  read: 'status.step.read',
  explain: 'status.step.explain',
  quiz: 'status.step.quiz',
  note: 'status.step.note',
  chat: 'status.step.chat',
  close: 'status.step.close',
  closed: 'status.step.closed',
}

/**
 * The word this language uses for "today"/"yesterday", derived from
 * `humanDate` itself so this module never hard-codes 今天 (which would break
 * the moment the learner switches languages).
 * @param {number} offsetDays
 * @returns {string}
 */
function dayWord(offsetDays) {
  const date = new Date()
  date.setDate(date.getDate() + offsetDays)
  return humanDate(date)
}

/**
 * @param {object[]} units
 * @returns {{total: number, done: number, doing: number, todo: number, skipped: number}}
 */
export function unitCounts(units) {
  const counts = { total: 0, done: 0, doing: 0, todo: 0, skipped: 0 }
  for (const unit of units ?? []) {
    counts.total += 1
    if (unit.status === 'done') counts.done += 1
    else if (unit.status === 'doing') counts.doing += 1
    else if (unit.status === 'skipped') counts.skipped += 1
    else counts.todo += 1
  }
  return counts
}

/**
 * The stance word, in whatever shape `stance.js` exposes it. `stance.js` owns
 * the translations; this is only a lookup that tolerates both a label map and a
 * `postureLabel()` helper.
 * @param {string} stance
 * @returns {string}
 */
function postureText(stance) {
  const labels = POSTURE_LABELS && typeof POSTURE_LABELS === 'object' ? POSTURE_LABELS : null
  return (labels && labels[stance]) || stance
}

/**
 * @param {object} subject
 * @param {object} unitsDoc
 * @param {object} resume
 * @returns {{line: string, detail: string}}
 */
export function lastPosition(subject, unitsDoc, resume) {
  const units = unitsDoc?.units ?? []
  const labels = unitLabels(units)
  if (resume?.status === 'open' && typeof resume.unit === 'string') {
    const step = t(STEP_KEYS[resume.step] ?? '') || resume.step
    // QA-2 ruling: sentences carry the unit title, never `p3`/`u1`. A cursor
    // pointing at a unit that left the outline still reads as a sentence.
    const title = labels.get(resume.unit) ?? t('status.last_position.this_one')
    return {
      line: t('status.last_position.open', { title, step }),
      detail: resume.lastLine ? t('status.last_position.last_line', { quote: quoteLearner(resume.lastLine) }) : '',
    }
  }
  if (resume?.lastClose && typeof resume.lastClose.summary === 'string' && resume.lastClose.summary.length > 0) {
    return { line: t('status.last_position.last_close', { quote: quoteLearner(resume.lastClose.summary) }), detail: '' }
  }
  if (typeof subject?.lastStudiedAt === 'string' && subject.lastStudiedAt.length > 0) {
    const day = humanDate(subject.lastStudiedAt)
    return {
      line: day === dayWord(0) || day === dayWord(-1)
        ? t('status.last_position.today', { day })
        : t('status.last_position.day', { day }),
      detail: '',
    }
  }
  return { line: t('status.last_position.none'), detail: '' }
}

/**
 * The one or two things that can be done now, phrased as options.
 * @param {object} unitsDoc
 * @param {object} resume
 * @returns {string[]}
 */
export function nextOptions(unitsDoc, resume) {
  const units = unitsDoc?.units ?? []
  const byId = new Map(units.map(unit => [unit.id, unit]))
  const labels = unitLabels(units)
  const lines = []
  if (resume?.status === 'open' && typeof resume.unit === 'string') {
    const unit = byId.get(resume.unit)
    if (unit) {
      const minutes = unit.minutes ? t('core.minutes.paren', { minutes: unit.minutes }) : ''
      lines.push(t('status.next.resume', { title: labels.get(unit.id), minutes }))
    }
  }
  const readiness = unitReadiness(units)
  const { order } = sortUnits(units)
  for (const id of order) {
    if (lines.length >= 3) break
    const unit = byId.get(id)
    if (!unit) continue
    if (unit.status === 'done' || unit.status === 'skipped') continue
    if (resume?.status === 'open' && resume.unit === id) continue
    const state = readiness.get(id)?.state
    if (state !== 'ready') continue
    const minutes = unit.minutes ? t('core.minutes.paren', { minutes: unit.minutes }) : ''
    lines.push(t('status.next.open', { title: labels.get(unit.id), minutes }))
    if (lines.length >= 2) break
  }
  if (lines.length === 0) {
    if (units.length === 0) {
      lines.push(t('status.next.no_units'))
      return lines
    }
    const anyLeft = units.some(unit => unit.status !== 'done' && unit.status !== 'skipped')
    lines.push(anyLeft ? t('status.next.all_prereq') : t('status.next.done'))
  }
  return lines
}

/**
 * @param {object} unit
 * @returns {string}
 */
function unitLine(unit) {
  const minutes = unit.minutes ? t('core.minutes.paren', { minutes: unit.minutes }) : ''
  const block = unit.block ? ` · ${unit.block}` : ''
  return `${unit.title}${block}${minutes}`
}

/**
 * One material as a line: the title is the learner's own asset, so it is
 * quoted; the freshness word points at "check this" instead of counting days.
 * @param {object} material
 * @returns {string}
 */
function materialLineText(material) {
  const kind = kindLabel(material.kind)
  const expired = materialLine(material).expired
  return t('status.material.line', {
    quote: renderMaterialQuote(material.title),
    kind,
    due: expired ? t('status.material.due') : '',
  })
}

/**
 * The language section: read it, or switch it (DESIGN §17.4). A write is the
 * only place `study_status` touches disk, and it answers in the *new* language.
 * @param {import('./store.js').Store} store
 * @param {{value?: unknown}} input
 * @returns {Promise<{data: object, body: string, warnings: string[]}>}
 */
async function languageSection(store, input) {
  const requested = input.value
  if (requested !== undefined && requested !== null && requested !== '') {
    if (!isLanguage(requested)) {
      fail(
        CODES.INPUT_INVALID,
        t('settings.invalid', { value: String(requested) }),
        t('settings.invalid.hint'),
        { allowed: [...LANGUAGES] },
      )
    }
    const result = await setLanguage(store, requested)
    const language = result.language
    const name = t(`settings.name.${language}`, undefined, language)
    const lines = [
      result.changed
        ? t('settings.switched', { name, code: language }, language)
        : t('settings.switched.same', { name, code: language }, language),
      '',
      t('settings.section.title', undefined, language),
      '',
      `- ${t('settings.section.current', { name, code: language }, language)}`,
      `- ${t('settings.section.source.settings', undefined, language)}`,
      `- ${t('settings.section.options', undefined, language)}`,
    ]
    return {
      data: {
        language,
        source: result.source,
        changed: result.changed,
        rev: result.rev,
        options: [...LANGUAGES],
      },
      body: lines.join('\n'),
      warnings: [],
    }
  }

  const resolved = resolveLanguage(store, store.config ? store.config.language : undefined)
  const language = resolved.language
  const name = t(`settings.name.${language}`, undefined, language)
  const lines = [
    t('settings.section.title', undefined, language),
    '',
    `- ${t('settings.section.current', { name, code: language }, language)}`,
    `- ${t(`settings.section.source.${resolved.source}`, undefined, language)}`,
    `- ${t('settings.section.options', undefined, language)}`,
    `- ${t('settings.section.write', undefined, language)}`,
  ]
  if (resolved.warning) lines.splice(1, 0, `- ${resolved.warning}`)
  return {
    data: { language, source: resolved.source, changed: false, options: [...LANGUAGES] },
    body: lines.join('\n'),
    warnings: resolved.warning ? [resolved.warning] : [],
  }
}

/**
 * @param {import('./store.js').Store} store
 * @param {{action?: string, section?: string, subject?: string}} input
 * @returns {Promise<{data: object, body: string, stance?: string, subject?: string, warnings: string[]}>}
 */
export async function statusTool(store, input) {
  // ARCH §2.0: `assertNoForbidden` is a test-time assertion, never a runtime
  // filter. Status text is built from stored data, so it must never throw on it.
  return statusToolImpl(store, input)
}

/**
 * @param {import('./store.js').Store} store
 * @param {{section?: string, action?: string, subject?: string, value?: unknown}} input
 * @returns {Promise<{data: object, body: string, stance?: string, subject?: string, warnings: string[]}>}
 */
async function statusToolImpl(store, input) {
  const action = input.section ?? input.action
  const warnings = []

  // `value` belongs to the language section only. Saying so is a section error:
  // the model asked for something the chosen section does not have.
  if (action !== 'language' && input.value !== undefined && input.value !== null && input.value !== '') {
    fail(CODES.SECTION_UNKNOWN, t('status.value_only_language'), t('status.value_only_language.hint'))
  }

  if (action === 'language') return languageSection(store, input)

  if (action === 'overview') {
    const { index, warnings: indexWarnings } = store.readIndex({ required: false })
    warnings.push(...indexWarnings)
    if (!index || index.subjects.length === 0) {
      const ids = store.subjectIds()
      const body = ids.length === 0
        ? [
          t('status.section.resume'),
          '',
          `- ${t('status.overview.no_subject')}`,
          '',
          t('status.section.ready'),
          '',
          `- ${t('status.overview.no_subject.hint')}`,
          '',
          t('status.section.elsewhere'),
          '',
          `- ${t('status.overview.nothing_else')}`,
        ].join('\n')
        : [
          t('status.section.resume'),
          '',
          `- ${t('status.overview.unindexed')}`,
          '',
          t('status.section.ready'),
          '',
          `- ${t('status.overview.unindexed.hint')}`,
          '',
          t('status.section.elsewhere'),
          '',
          `- ${t('status.overview.dir_seen', { ids: ids.join(t('core.list_sep')) })}`,
        ].join('\n')
      return {
        data: { section: 'overview', sections: { resume: [], ready: [], elsewhere: [] }, subjects: [], warnings },
        body,
        warnings,
      }
    }

    const rows = []
    const unreadable = []
    const ordered = [...index.subjects].sort((left, right) => String(right.lastTouchedAt).localeCompare(String(left.lastTouchedAt)))
    for (const ref of ordered) {
      try {
        const { subject } = store.readSubject(ref.id)
        const { units } = store.readUnits(ref.id)
        const { resume } = store.readResume(ref.id)
        const counts = unitCounts(units.units)
        rows.push({
          subject,
          unitsDoc: units,
          resume,
          counts,
          lastTouchedAt: ref.lastTouchedAt,
        })
      } catch (error) {
        const code = error?.code ?? t('status.unknown_code')
        unreadable.push({ id: ref.id, code })
        warnings.push(t('status.warning.subject_unreadable', { title: ref.title, code }))
      }
    }

    // S6: an archived subject is still on the shelf, but it is not something
    // to suggest starting. Only the third section may mention it.
    const activeRows = rows.filter(row => row.subject.status !== 'archived')
    const archivedRows = rows.filter(row => row.subject.status === 'archived')
    const shown = activeRows.slice(0, 8)
    const lastLines = shown.map(row => `- ${t('status.row', { title: row.subject.title, line: lastPosition(row.subject, row.unitsDoc, row.resume).line })}`)
    if (activeRows.length > shown.length) {
      lastLines.push(`- ${t('status.overview.more_subjects', { count: activeRows.length - shown.length })}`)
    }
    if (lastLines.length === 0) {
      lastLines.push(`- ${archivedRows.length > 0 ? t('status.overview.archived_only') : t('status.overview.none_readable')}`)
    }

    const nextLines = []
    for (const row of shown) {
      const options = nextOptions(row.unitsDoc, row.resume)
      nextLines.push(`- ${t('status.row', { title: row.subject.title, line: options[0] })}`)
    }
    if (nextLines.length === 0) {
      nextLines.push(`- ${archivedRows.length > 0 ? t('status.overview.promote') : t('status.overview.start')}`)
    }

    const current = shown[0] ?? null
    const elsewhereRows = shown.filter(row => row !== current)
    const elsewhere = elsewhereRows.map(row => {
      const when = humanDate(row.lastTouchedAt)
      const stamp = when === dayWord(0)
        ? t('status.overview.stamp.today')
        : when === dayWord(-1)
          ? t('status.overview.stamp.yesterday')
          : t('status.overview.stamp.last', { day: when })
      return `- ${row.subject.title} · ${postureText(row.subject.stance)} · ${stamp}`
    })
    for (const row of archivedRows) {
      elsewhere.push(`- ${row.subject.title} · ${postureText(row.subject.stance)} · ${t('status.overview.archived')}`)
    }
    if (unreadable.length > 0) {
      // F3 (QA-2): a subject whose files cannot be read is not something to
      // suggest starting — it only gets one line in "elsewhere".
      elsewhere.push(`- ${t('status.overview.unreadable', {
        count: unreadable.length,
        ids: unreadable.map(item => item.id).join(t('core.list_sep')),
      })}`)
    }
    if (elsewhere.length === 0) elsewhere.push(`- ${t('status.overview.nothing_else')}`)

    const body = [
      t('status.section.resume'),
      '',
      ...lastLines,
      '',
      t('status.section.ready'),
      '',
      ...nextLines,
      '',
      t('status.section.elsewhere'),
      '',
      ...elsewhere,
    ].join('\n')

    const resumeSections = shown.map(row => ({
      subject: row.subject.id,
      title: row.subject.title,
      unit: row.resume?.unit ?? null,
      step: row.resume?.step ?? 'closed',
      lastLine: row.resume?.lastLine ?? '',
      rev: row.resume?.rev ?? 0,
      minutes: row.resume?.minutes ?? 0,
      when: humanDate(row.subject.lastStudiedAt ?? row.lastTouchedAt),
    }))

    return {
      data: {
        section: 'overview',
        sections: {
          resume: resumeSections,
          ready: shown.map(row => ({
            subject: row.subject.id,
            title: row.subject.title,
            reason: nextOptions(row.unitsDoc, row.resume)[0],
          })),
          elsewhere: [...elsewhereRows, ...archivedRows].map(row => ({
            subject: row.subject.id,
            title: row.subject.title,
            stance: row.subject.stance,
            status: row.subject.status,
            lastTouchedAt: row.lastTouchedAt,
          })),
        },
        subjects: rows.map(row => ({
          id: row.subject.id,
          title: row.subject.title,
          stance: row.subject.stance,
          status: row.subject.status,
          unitCount: row.counts.total,
          done: row.counts.done,
          evidence: row.subject.evidence.length,
          lastTouchedAt: row.lastTouchedAt,
        })),
      },
      body,
      warnings,
    }
  }

  if (action === 'subject') {
    if (typeof input.subject !== 'string' || input.subject.length === 0) {
      fail(CODES.SUBJECT_REQUIRED, t('status.subject.missing'), t('status.subject.missing.hint'))
    }
    const id = input.subject
    const { subject, warnings: subjectWarnings } = store.readSubject(id)
    warnings.push(...subjectWarnings)
    const { units, warnings: unitWarnings } = store.readUnits(id)
    warnings.push(...unitWarnings)
    const { resume, warnings: resumeWarnings } = store.readResume(id)
    warnings.push(...resumeWarnings)

    const counts = unitCounts(units.units)
    const position = lastPosition(subject, units, resume)
    const options = nextOptions(units, resume)
    const readiness = unitReadiness(units.units)
    const { order } = sortUnits(units.units)
    const byId = new Map(units.units.map(unit => [unit.id, unit]))
    const ready = order
      .map(unitId => byId.get(unitId))
      .filter(unit => unit && unit.status !== 'done' && unit.status !== 'skipped' && readiness.get(unit.id)?.state === 'ready')
      .slice(0, 5)
      .map(unit => ({ id: unit.id, title: unit.title, block: unit.block, minutes: unit.minutes }))

    // P1: progress appears in exactly one place — the "where was I" line. The
    // "what now" section lists next steps only. 探 keeps no counts; 冲 reports
    // coverage (the one place a percentage is allowed) instead of "学完".
    const explore = subject.stance === 'explore'
    const sprint = subject.stance === 'sprint'
    const covered = counts.done + counts.doing
    const coveragePercent = counts.total > 0 ? Math.round((covered / counts.total) * 100) : 0
    const progressSuffix = counts.total === 0
      ? ''
      : sprint
        ? t('status.subject.coverage', { covered, total: counts.total, percent: coveragePercent })
        : t('status.subject.progress', {
          done: counts.done,
          total: counts.total,
          doing: counts.doing > 0 ? t('status.subject.doing', { doing: counts.doing }) : '',
        })

    // Third section stays about the rest of the shelf, never about this subject.
    // QA: an archived subject must say so here too, not look like a live one.
    const others = []
    let unreadable = 0
    for (const otherId of store.subjectIds()) {
      if (otherId === id) continue
      try {
        const { subject: other } = store.readSubject(otherId)
        const archived = other.status === 'archived' ? t('status.subject.archived') : ''
        others.push(`- ${other.title} · ${postureText(other.stance)}${archived}`)
      } catch {
        unreadable += 1
      }
    }
    if (unreadable > 0) others.push(`- ${t('status.subject.unreadable', { count: unreadable })}`)
    if (others.length === 0) others.push(`- ${t('status.overview.nothing_else')}`)

    const lastLines = [`- ${position.line}${progressSuffix}`]
    if (sprint && counts.total > 0) lastLines.push(`- ${t('status.subject.coverage_note')}`)
    if (position.detail) lastLines.push(`- ${position.detail}`)
    const { file: materialFile, warnings: materialWarnings } = loadMaterials(store, id)
    warnings.push(...materialWarnings)
    const materialLines = materialFile.materials.map(material => ({ ...materialLine(material), line: materialLineText(material) }))
    const expiredCount = materialLines.filter(material => material.expired).length
    if (subject.goal) lastLines.push(`- ${t('status.subject.goal', { goal: subject.goal })}`)
    if (materialLines.length > 0) {
      lastLines.push(`- ${expiredCount > 0
        ? t('status.subject.materials_expired', { count: materialLines.length, expired: expiredCount })
        : t('status.subject.materials', { count: materialLines.length })}`)
      for (const material of materialLines.slice(0, 8)) lastLines.push(`- ${material.line}`)
      if (materialLines.length > 8) lastLines.push(`- ${t('status.subject.more_materials', { count: materialLines.length - 8 })}`)
    }

    // Next steps only. 探 has no outline to step through, so its one line is the
    // stance reminder rather than an empty "no units yet".
    const nextLines = []
    if (explore) {
      nextLines.push(`- ${t('status.subject.explore')}`)
    } else {
      for (const line of options) nextLines.push(`- ${line}`)
      if (sprint && counts.total === 0) nextLines.push(`- ${t('status.subject.sprint_empty')}`)
      if (ready.length > 1) {
        nextLines.push(`- ${t('status.subject.ready_now', { titles: ready.slice(1).map(unit => unit.title).join(t('core.list_sep')) })}`)
      }
    }

    const body = [
      t('status.section.resume'),
      '',
      ...lastLines,
      '',
      t('status.section.ready'),
      '',
      ...nextLines,
      '',
      t('status.section.elsewhere'),
      '',
      ...others,
    ].join('\n')

    return {
      data: {
        section: 'subject',
        subject: {
          id: subject.id,
          title: subject.title,
          stance: subject.stance,
          tone: subject.tone,
          goal: subject.goal,
          status: subject.status,
        },
        stance: subject.stance,
        evidence: subject.evidence.length,
        units: { total: counts.total, done: counts.done, doing: counts.doing, todo: counts.todo, skipped: counts.skipped },
        progress: { total: counts.total, done: counts.done, doing: counts.doing, todo: counts.todo, skipped: counts.skipped },
        coverage: sprint ? { covered, total: counts.total, percent: coveragePercent } : null,
        resume: resume.status === 'closed' && !resume.lastClose
          ? null
          : {
            unit: resume.unit,
            step: resume.step,
            lastLine: resume.lastLine,
            rev: resume.rev,
            minutes: resume.minutes,
            when: humanDate(subject.lastStudiedAt ?? subject.updatedAt),
          },
        next: ready,
        materials: materialLines,
      },
      body,
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  }

  if (action === 'trail') {
    // Exactly the same function `study_map trail` renders, so the two views
    // can never drift apart (SPEC A29).
    const result = trailView(store, { view: input.view, days: input.days, subject: input.subject })
    return {
      data: { ...result.data, section: 'trail' },
      body: result.body,
      warnings: [...warnings, ...result.warnings],
    }
  }

  if (action === 'reviews') {
    // QA-2/S1: only this batch. Never a backlog count, never a percentage.
    // Review M2: a subject id the learner typed is either valid or an error —
    // never silently turned into "all done for today".
    const wanted = typeof input.subject === 'string' && input.subject.length > 0
      ? assertId(input.subject, t('core.label.subject_id'))
      : null
    const onDate = today()
    /** @type {{id: string, title: string}[]} */
    let refs = []
    if (wanted) {
      if (!store.hasSubject(wanted)) {
        fail(CODES.SUBJECT_NOT_FOUND, t('status.reviews.missing'), t('status.reviews.missing.hint'))
      }
      const subject = store.readSubject(wanted).subject
      refs = [{ id: wanted, title: subject.title }]
    } else {
      const { index } = store.readIndex({ required: false })
      refs = (index?.subjects ?? [])
        .filter(ref => ref.status !== 'archived')
        .map(ref => ({ id: ref.id, title: ref.title }))
    }
    let remaining = 0
    const lines = []
    const todayCards = []
    // §15.5: this batch by source, six keys always present (zeros included).
    const bySource = { quiz: 0, explain: 0, unclear: 0, points: 0, checkup: 0, manual: 0 }
    for (const ref of refs) {
      let subject
      let cards
      if (wanted) {
        // Single subject: read errors are the answer (SUBJECT_NOT_FOUND, CORRUPT_JSON).
        subject = store.readSubject(ref.id).subject
        cards = store.readCards(ref.id).cards
      } else {
        try {
          subject = store.readSubject(ref.id).subject
          cards = store.readCards(ref.id).cards
        } catch (error) {
          warnings.push(t('status.warning.subject_skipped', {
            title: ref.title ?? t('status.one_subject'),
            code: error?.code ?? t('status.unknown_code'),
          }))
          continue
        }
      }
      if (subject.status === 'archived') continue
      const due = dueCards(cards, onDate)
      const queue = cards.queue
      const batch = queue && queue.date === onDate && Array.isArray(queue.today) && queue.today.length > 0
        ? queue.today
          .map(cardId => due.find(card => card.id === cardId))
          .filter(Boolean)
        : due.slice(0, 12)
      if (batch.length === 0) continue
      remaining += batch.length
      for (const card of batch) {
        if (Object.prototype.hasOwnProperty.call(bySource, card.source)) bySource[card.source] += 1
      }
      if (!wanted) lines.push(`- ${t('status.reviews.row', { title: subject.title, count: batch.length })}`)
      else {
        for (const card of batch) {
          todayCards.push({ id: card.id, concept: card.concept, prompt: card.prompt, due: card.due })
        }
      }
    }
    const remainingMinutes = remaining === 0 ? 0 : Math.ceil(remaining * 1.2)
    const sourceOrder = ['quiz', 'explain', 'unclear', 'points', 'checkup', 'manual']
    const sourceParts = sourceOrder
      .filter(source => bySource[source] > 0)
      .map(source => t('status.reviews.sources.part', {
        label: t(`status.reviews.source.${source}`),
        count: bySource[source],
      }))
    const sourceSentence = sourceParts.length === 0
      ? ''
      : t('status.reviews.sources', {
        count: remaining,
        parts: sourceParts.join(t('status.reviews.sources.join')),
      })
    const body = remaining === 0
      ? t('status.reviews.none')
      : [
        t('status.reviews.remaining', { count: remaining }),
        ...(sourceSentence ? [sourceSentence] : []),
        ...lines,
      ].join('\n')
    return {
      data: {
        section: 'reviews',
        today: todayCards,
        queueDate: onDate,
        limit: 12,
        remaining,
        remainingMinutes,
        bySource,
      },
      body,
      warnings,
    }
  }

  fail(
    CODES.SECTION_UNKNOWN,
    t('status.section_unknown', { value: JSON.stringify(action) }),
    t('status.section_unknown.hint'),
  )
  return { data: {}, body: '', warnings }
}

export { LIMITS, unitLine }

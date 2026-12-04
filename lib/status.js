/**
 * `study_status` — where we stopped, what is possible now, what else is there.
 *
 * Always those three sections in that order, always as options instead of
 * assignments. The whole point is that a learner who has been away for a month
 * reads the same calm page as one who left a day ago: no day counts, no
 * "behind", no list of everything due.
 * @module dsh-self-study/status
 */

import { CODES, LIMITS, assertId, fail, humanDate, materialLine, today } from './schema.js'
import { sortUnits, unitReadiness } from './store.js'
import { TONE_LABELS, POSTURE_LABELS } from './stance.js'
import { quoteLearner, renderMaterialQuote, unitLabels } from './render.js'
import { dueCards } from './schedule.js'
import { KIND_LABELS, loadMaterials } from './materials.js'
import { trailView } from './map.js'

const STEP_LABELS = {
  locate: '定位',
  read: '读',
  explain: '讲解',
  quiz: '出题',
  note: '便签',
  chat: '深聊',
  close: '收尾',
  closed: '收尾',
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
 * @param {object} subject
 * @param {object} unitsDoc
 * @param {object} resume
 * @returns {{line: string, detail: string}}
 */
export function lastPosition(subject, unitsDoc, resume) {
  const units = unitsDoc?.units ?? []
  const byId = new Map(units.map(unit => [unit.id, unit]))
  const labels = unitLabels(units)
  if (resume?.status === 'open' && typeof resume.unit === 'string') {
    const step = STEP_LABELS[resume.step] ?? resume.step
    // QA-2 ruling: sentences carry the unit title, never `p3`/`u1`. A cursor
    // pointing at a unit that left the outline still reads as a sentence.
    const title = labels.get(resume.unit)
    return {
      line: `上次停在「${title ?? '这一节'}」的${step}`,
      detail: resume.lastLine ? `当时你说：${quoteLearner(resume.lastLine)}` : '',
    }
  }
  if (resume?.lastClose && typeof resume.lastClose.summary === 'string' && resume.lastClose.summary.length > 0) {
    return { line: `上次收尾：${quoteLearner(resume.lastClose.summary)}`, detail: '' }
  }
  if (typeof subject?.lastStudiedAt === 'string' && subject.lastStudiedAt.length > 0) {
    const day = humanDate(subject.lastStudiedAt)
    return {
      line: day === '今天' || day === '昨天' ? `上次动过这科（${day}）` : `上次 ${day}`,
      detail: '',
    }
  }
  return { line: '还没开始', detail: '' }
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
      const minutes = unit.minutes ? `（${unit.minutes} 分钟）` : ''
      lines.push(`接着「${labels.get(unit.id)}」往下走${minutes}`)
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
    const minutes = unit.minutes ? `（${unit.minutes} 分钟）` : ''
    lines.push(`开「${labels.get(unit.id)}」${minutes}`)
    if (lines.length >= 2) break
  }
  if (lines.length === 0) {
    if (units.length === 0) {
      lines.push('还没有单元：开一节，边学边加')
      return lines
    }
    const anyLeft = units.some(unit => unit.status !== 'done' && unit.status !== 'skipped')
    lines.push(anyLeft ? '把所有前提都学完了，剩下的单元都能开' : '单元都学完了；可以 study_quiz checkup 看看还记不记得')
  }
  return lines
}

/**
 * @param {object} unit
 * @returns {string}
 */
function unitLine(unit) {
  const minutes = unit.minutes ? `（${unit.minutes} 分钟）` : ''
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
  const kind = KIND_LABELS[material.kind] ?? material.kind
  const expired = materialLine(material).expired
  return `${renderMaterialQuote(material.title)}（${kind}）${expired ? '，该核一下了' : ''}`
}

/**
 * @param {import('./store.js').Store} store
 * @param {{action: string, subject?: string}} input
 * @returns {Promise<{data: object, body: string, stance?: string, subject?: string, warnings: string[]}>}
 */
export async function statusTool(store, input) {
  // ARCH §2.0: `assertNoForbidden` is a test-time assertion, never a runtime
  // filter. Status text is built from stored data, so it must never throw on it.
  return statusToolImpl(store, input)
}

/**
 * @param {import('./store.js').Store} store
 * @param {{section?: string, action?: string, subject?: string}} input
 * @returns {Promise<{data: object, body: string, stance?: string, subject?: string, warnings: string[]}>}
 */
async function statusToolImpl(store, input) {
  const action = input.section ?? input.action
  const warnings = []

  if (action === 'overview') {
    const { index, warnings: indexWarnings } = store.readIndex({ required: false })
    warnings.push(...indexWarnings)
    if (!index || index.subjects.length === 0) {
      const ids = store.subjectIds()
      const body = ids.length === 0
        ? [
          '上次停在哪',
          '',
          '- 还没有学科。',
          '',
          '现在可以做什么',
          '',
          '- 开一个学科：`study_curriculum scaffold`，告诉我学什么、想达到什么（有要交的东西就说，没有就边聊边定）。',
          '',
          '别处还有什么',
          '',
          '- 没有别的了。',
        ].join('\n')
        : [
          '上次停在哪',
          '',
          '- 数据目录里有学科文件夹，但 index.json 没登记（可能是上次写到一半）。',
          '',
          '现在可以做什么',
          '',
          '- 重新跑一次 `study_curriculum scaffold`，会把登记补齐。',
          '',
          '别处还有什么',
          '',
          `- 目录里看到：${ids.join('、')}`,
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
        unreadable.push({ id: ref.id, code: error?.code ?? '未知' })
        warnings.push(`「${ref.title}」读不出来，先跳过（${error?.code ?? '未知'}）。`)
      }
    }

    // S6: an archived subject is still on the shelf, but it is not something
    // to suggest starting. Only the third section may mention it.
    const activeRows = rows.filter(row => row.subject.status !== 'archived')
    const archivedRows = rows.filter(row => row.subject.status === 'archived')
    const shown = activeRows.slice(0, 8)
    const lastLines = shown.map(row => `- ${row.subject.title}：${lastPosition(row.subject, row.unitsDoc, row.resume).line}`)
    if (activeRows.length > shown.length) {
      lastLines.push(`- 还有 ${activeRows.length - shown.length} 个学科，用 study_status subject 看单个。`)
    }
    if (lastLines.length === 0) {
      lastLines.push(archivedRows.length > 0
        ? '- 在学的都归档了；要接着学得先升格（阶段 2），或者开新的。'
        : '- 学科都读不出来，先看看数据目录。')
    }

    const nextLines = []
    for (const row of shown) {
      const options = nextOptions(row.unitsDoc, row.resume)
      nextLines.push(`- ${row.subject.title}：${options[0]}`)
    }
    if (nextLines.length === 0) {
      nextLines.push(archivedRows.length > 0 ? '- 先升格一个归档的学科，或者开新的。' : '- 先开一个学科。')
    }

    const current = shown[0] ?? null
    const elsewhereRows = shown.filter(row => row !== current)
    const elsewhere = elsewhereRows.map(row => {
      const when = humanDate(row.lastTouchedAt)
      const stamp = when === '今天' ? '今天动过' : when === '昨天' ? '昨天动过' : `上次 ${when}`
      return `- ${row.subject.title} · ${POSTURE_LABELS[row.subject.stance] ?? row.subject.stance} · ${stamp}`
    })
    for (const row of archivedRows) {
      elsewhere.push(`- ${row.subject.title} · ${POSTURE_LABELS[row.subject.stance] ?? row.subject.stance} · 已归档`)
    }
    if (unreadable.length > 0) {
      // F3 (QA-2): a subject whose files cannot be read is not something to
      // suggest starting — it only gets one line in "别处还有什么".
      elsewhere.push(`- 有 ${unreadable.length} 个学科读不出来（${unreadable.map(item => item.id).join('、')}），先 validate 一下。`)
    }
    if (elsewhere.length === 0) elsewhere.push('- 没有别的了。')

    const body = [
      '上次停在哪',
      '',
      ...lastLines,
      '',
      '现在可以做什么',
      '',
      ...nextLines,
      '',
      '别处还有什么',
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
      fail(CODES.SUBJECT_REQUIRED, 'subject 没给：要看哪个学科？', '先 study_status overview 看学科 id。')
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
        ? ` · 覆盖 ${covered}/${counts.total} 单元（${coveragePercent}%）`
        : ` · 学完 ${counts.done} / ${counts.total}${counts.doing > 0 ? `，在学 ${counts.doing}` : ''}`

    // Third section stays about the rest of the shelf, never about this subject.
    // QA: an archived subject must say so here too, not look like a live one.
    const others = []
    let unreadable = 0
    for (const otherId of store.subjectIds()) {
      if (otherId === id) continue
      try {
        const { subject: other } = store.readSubject(otherId)
        const archived = other.status === 'archived' ? '（已归档，只读）' : ''
        others.push(`- ${other.title} · ${POSTURE_LABELS[other.stance] ?? other.stance}${archived}`)
      } catch {
        unreadable += 1
      }
    }
    if (unreadable > 0) others.push(`- 有 ${unreadable} 个学科读不出来，先 validate 一下。`)
    if (others.length === 0) others.push('- 没有别的了。')

    const lastLines = [`- ${position.line}${progressSuffix}`]
    if (sprint && counts.total > 0) lastLines.push('- 覆盖率不是掌握度，冲刺只求过线。')
    if (position.detail) lastLines.push(`- ${position.detail}`)
    const { file: materialFile, warnings: materialWarnings } = loadMaterials(store, id)
    warnings.push(...materialWarnings)
    const materialLines = materialFile.materials.map(material => ({ ...materialLine(material), line: materialLineText(material) }))
    const expiredCount = materialLines.filter(material => material.expired).length
    if (subject.goal) lastLines.push(`- 目标：${subject.goal}`)
    if (materialLines.length > 0) {
      lastLines.push(expiredCount > 0
        ? `- 材料 ${materialLines.length} 份，其中 ${expiredCount} 份该核一下了。`
        : `- 材料 ${materialLines.length} 份。`)
      for (const material of materialLines.slice(0, 8)) lastLines.push(`- ${material.line}`)
      if (materialLines.length > 8) lastLines.push(`- 还有 ${materialLines.length - 8} 份，用 study_materials 看单个。`)
    }

    // Next steps only. 探 has no outline to step through, so its one line is the
    // stance reminder rather than an empty "no units yet".
    const nextLines = []
    if (explore) {
      nextLines.push('- 探模式先不列单元：先聊清楚要学什么，再决定要不要搭课纲。')
    } else {
      for (const line of options) nextLines.push(`- ${line}`)
      if (sprint && counts.total === 0) nextLines.push('- 冲刺还没有单元：一次列全，再冻住。')
      if (ready.length > 1) nextLines.push(`- 现在就能开的：${ready.slice(1).map(unit => unit.title).join('、')}`)
    }

    const body = [
      '上次停在哪',
      '',
      ...lastLines,
      '',
      '现在可以做什么',
      '',
      ...nextLines,
      '',
      '别处还有什么',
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
      ? assertId(input.subject, '学科 id')
      : null
    const onDate = today()
    /** @type {{id: string, title: string}[]} */
    let refs = []
    if (wanted) {
      if (!store.hasSubject(wanted)) {
        fail(CODES.SUBJECT_NOT_FOUND, '没有这个学科。', '用 study_status overview 看看有哪些学科。')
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
          warnings.push(`「${ref.title ?? '一个学科'}」读不出来，复习视图里先跳过（${error?.code ?? '未知'}）。`)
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
      if (!wanted) lines.push(`- ${subject.title}：${batch.length} 张`)
      else {
        for (const card of batch) {
          todayCards.push({ id: card.id, concept: card.concept, prompt: card.prompt, due: card.due })
        }
      }
    }
    const remainingMinutes = remaining === 0 ? 0 : Math.ceil(remaining * 1.2)
    const body = remaining === 0
      ? '今天没有要过的卡。'
      : [`这一批还剩 ${remaining} 张。`, ...lines].join('\n')
    return {
      data: {
        section: 'reviews',
        today: todayCards,
        queueDate: onDate,
        limit: 12,
        remaining,
        remainingMinutes,
      },
      body,
      warnings,
    }
  }

  fail(
    CODES.SECTION_UNKNOWN,
    `study_status 没有 section=${JSON.stringify(action)}。`,
    '可用的：overview / subject / reviews / trail。',
  )
  return { data: {}, body: '', warnings }
}

export { LIMITS, unitLine }

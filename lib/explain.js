/**
 * 费曼讲解的状态机（ARCH §2.3 explain / §4.1 explain）。
 *
 * 一个 active 段内最多追问 3 次；第 3 次转轻题，第 4 次直接拒绝；
 * `degrade` 可以在任意次数提前放弃，放弃后 finish 必须补一句
 * 「还有没有不懂的地方」的答案，否则只提示、不落版本。
 *
 * 只单向依赖 `session.js` 的读上下文助手，不反向 import，避免成环。
 * @module dsh-self-study/explain
 */

import fs from 'node:fs'
import path from 'node:path'

import {
  CODES,
  StudyError,
  TEXT_LIMITS,
  assertId,
  fail,
  nowIso,
  today,
} from './schema.js'
import { t } from './i18n.js'
import { explainDir } from './paths.js'
import { byTone, quoteLearner } from './render.js'
import {
  LIMITED_SOURCES,
  UNIT_CARD_LIMIT,
  conceptFor,
  mergeCards,
} from './cards.js'
import {
  PROBE_LIMIT,
  bumpResume,
  freshExplain,
  loadContext,
  touchSubject,
  safeLedger,
} from './session.js'

/** 三种追问反应：术语、跳步、反例。 */
export const REACTIONS = Object.freeze(['jargon', 'jump', 'counterexample'])

const AUDIENCES = ['lay', 'semi', 'hostile']
const VERDICTS = ['passed', 'partial', 'failed']

// 「还有没有不懂的地方？」答一句「没有」是讲通了，不是没搞懂；这些答案不建卡。
const CLEAR_UNCLEAR_ANSWERS = ['没有', '没了', '无', '都懂了', '没有不懂的', 'none', 'nothing', 'nope']

/**
 * @param {string} text
 * @returns {boolean} true when the answer only says "nothing is unclear"
 */
function isClearUnclearAnswer(text) {
  if (typeof text !== 'string') return false
  const normalized = text.trim().replace(/[。.!！?？]+$/u, '').trim().toLowerCase()
  return CLEAR_UNCLEAR_ANSWERS.includes(normalized)
}

const META_PREFIX = '<!-- study-explain: '

// ---------------------------------------------------------------------------
// 输入校验
// ---------------------------------------------------------------------------

/**
 * @param {unknown} value
 * @param {number} max
 * @param {string} label
 * @returns {string}
 */
function readText(value, max, label) {
  if (typeof value !== 'string') {
    fail(CODES.NOTE_INCOMPLETE, t('explain.text.required', { label }), t('explain.hint.write_one_line'))
  }
  const text = value.trim()
  if (text.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, t('explain.text.empty', { label }), t('explain.hint.write_one_line'))
  }
  if (text.length > max) {
    fail(CODES.NOTE_INCOMPLETE, t('explain.text.too_long', { label, max, length: text.length }), t('explain.hint.shorten'))
  }
  if (!/[\p{L}\p{N}]/u.test(text)) {
    fail(CODES.NOTE_INCOMPLETE, t('explain.text.punctuation_only', { label }), t('explain.hint.ask_like_a_person'))
  }
  return text
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeReaction(value) {
  if (typeof value !== 'string' || !REACTIONS.includes(value)) {
    fail(
      CODES.SECTION_UNKNOWN,
      t('explain.reaction.invalid', { allowed: REACTIONS.join(' / '), value: String(value) }),
      t('explain.reaction.hint'),
    )
  }
  return value
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function readMode(value) {
  const mode = value === undefined || value === null ? 'probe' : value
  if (!['probe', 'degrade', 'finish'].includes(mode)) {
    fail(CODES.SECTION_UNKNOWN, t('explain.mode.invalid', { value: String(mode) }), t('explain.mode.hint'))
  }
  return mode
}

/**
 * @param {string} unitTitle
 * @returns {string}
 */
function degradeInstruction(unitTitle) {
  return t('explain.degrade.instruction', { title: unitTitle })
}

/**
 * @param {number} probeCount
 * @returns {never}
 */
function maxProbes(probeCount) {
  const error = new StudyError(
    CODES.EXPLAIN_MAX_PROBES,
    t('explain.max_probes.message'),
    { hint: t('explain.max_probes.hint') },
  )
  error.data = {
    next: 'quiz',
    quizMode: 'degrade',
    probeCount,
    instruction: t('explain.max_probes.instruction'),
  }
  throw error
}

// ---------------------------------------------------------------------------
// 版本文件
// ---------------------------------------------------------------------------

/**
 * Read the HTML-comment meta line of an explain version file.
 * @param {unknown} text
 * @returns {object|null}
 */
export function readMeta(text) {
  if (typeof text !== 'string') return null
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  if (!firstLine.startsWith(META_PREFIX) || !firstLine.trimEnd().endsWith('-->')) return null
  const json = firstLine.slice(META_PREFIX.length, firstLine.trimEnd().length - 3).trim()
  try {
    const parsed = JSON.parse(json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * @param {import('./store.js').Store} store
 * @param {string} subject
 * @param {string} unit
 * @returns {number} the next unused version number
 */
export function nextVersion(store, subject, unit) {
  const dir = path.join(explainDir(store.root, subject), unit)
  let highest = 0
  try {
    for (const name of fs.readdirSync(dir)) {
      const match = /^v(\d+)\.md$/.exec(name)
      if (match) highest = Math.max(highest, Number(match[1]))
    }
  } catch {
    // 目录不存在 = 还没有版本，从 1 开始。
  }
  return highest + 1
}

/**
 * @param {import('./store.js').Store} store
 * @param {string} subjectId
 * @param {unknown} unitArg
 * @returns {Promise<{context: object, unit: object}>}
 */
async function loadUnit(store, subjectId, unitArg) {
  if (unitArg === undefined || unitArg === null || unitArg === '') {
    throw new StudyError(
      CODES.UNIT_NOT_FOUND,
      t('explain.unit.required'),
      { hint: t('explain.unit.required_hint') },
    )
  }
  const unitId = assertId(unitArg, t('core.label.unit_id'))
  const context = loadContext(store, subjectId)
  const unit = context.units.find(candidate => candidate.id === unitId) ?? null
  if (!unit) {
    throw new StudyError(
      CODES.UNIT_NOT_FOUND,
      t('explain.unit.missing', { subject: context.subject.title, unit: unitId }),
      { hint: t('explain.unit.missing_hint') },
    )
  }
  return { context, unit }
}

/**
 * @param {object} resume
 * @param {string} unitId
 * @param {string} at
 * @returns {object}
 */
function segmentFor(resume, unitId, at) {
  const current = resume.explain
  if (current && current.active === true && current.unit === unitId) return current
  return freshExplain(unitId, at)
}

/**
 * @param {import('./store.js').Store} store
 * @param {object} context
 * @param {object} resume
 * @param {object} segment
 * @returns {object} the written resume
 */
function saveSegment(store, context, resume, segment) {
  const nextResume = { ...bumpResume(resume), explain: segment }
  store.writeResume(context.id, nextResume)
  touchSubject(store, context.id, context.subject, nowIso())
  return nextResume
}

// ---------------------------------------------------------------------------
// probe
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function probe(store, args) {
  const subjectId = assertId(args.subject, t('core.label.subject_id'))
  const question = readText(args.question, TEXT_LIMITS.prompt, t('explain.label.question'))
  const reaction = normalizeReaction(args.reaction)

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, t('explain.subject.missing'), {
      hint: t('explain.subject.missing_hint'),
    })
  }

  return store.withLock(async () => {
    const { context, unit } = await loadUnit(store, subjectId, args.unit)
    const warnings = [...context.warnings]
    const { subject, resume } = context
    const at = nowIso()

    let segment = segmentFor(resume, unit.id, at)
    if (segment.probeCount >= PROBE_LIMIT) maxProbes(segment.probeCount)

    const probeCount = segment.probeCount + 1
    segment = {
      ...segment,
      unit: unit.id,
      probeCount,
      active: true,
      degraded: probeCount >= PROBE_LIMIT,
      mustRestate: probeCount < PROBE_LIMIT,
      lastReaction: reaction,
      pendingUnclear: false,
      updatedAt: at,
    }
    const nextResume = saveSegment(store, context, resume, segment)

    const ledger = safeLedger(store, {
      event: '讲',
      subject: subjectId,
      unit: unit.id,
      payload: { op: 'probe', probeCount, reaction },
    })
    warnings.push(...ledger.warnings)

    const done = probeCount >= PROBE_LIMIT
    const lines = done
      ? [t('explain.probe.maxed')]
      : [
        question,
        byTone(
          subject.tone,
          t('explain.probe.counter', { count: probeCount, limit: PROBE_LIMIT }),
          t('explain.probe.counter_gentle', { count: probeCount, limit: PROBE_LIMIT }),
          t('explain.probe.counter', { count: probeCount, limit: PROBE_LIMIT }),
        ),
      ]

    const data = {
      action: 'explain',
      probeCount,
      remaining: Math.max(0, PROBE_LIMIT - probeCount),
      mustRestate: segment.mustRestate,
      question,
      reaction,
      rev: nextResume.rev,
    }
    if (done) {
      data.next = 'quiz'
      data.quizMode = 'degrade'
      data.degraded = true
      data.instruction = t('explain.max_probes.instruction')
    }

    return {
      data,
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// degrade
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function degrade(store, args) {
  const subjectId = assertId(args.subject, t('core.label.subject_id'))

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, t('explain.subject.missing'), {
      hint: t('explain.subject.missing_hint'),
    })
  }

  return store.withLock(async () => {
    const { context, unit } = await loadUnit(store, subjectId, args.unit)
    const warnings = [...context.warnings]
    const { subject, resume } = context
    const at = nowIso()

    const segment = {
      ...segmentFor(resume, unit.id, at),
      unit: unit.id,
      active: true,
      degraded: true,
      mustRestate: false,
      updatedAt: at,
    }
    const nextResume = saveSegment(store, context, resume, segment)

    const ledger = safeLedger(store, {
      event: '讲',
      subject: subjectId,
      unit: unit.id,
      payload: { op: 'degrade', probeCount: segment.probeCount },
    })
    warnings.push(...ledger.warnings)

    const instruction = degradeInstruction(unit.title)
    return {
      data: {
        action: 'explain',
        degraded: true,
        probeCount: segment.probeCount,
        quizMode: 'degrade',
        instruction,
        rev: nextResume.rev,
      },
      body: [
        t('explain.degrade.lead'),
        instruction,
        t('explain.degrade.tail'),
      ].join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// finish
// ---------------------------------------------------------------------------

/**
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function finish(store, args) {
  const subjectId = assertId(args.subject, t('core.label.subject_id'))
  if (typeof args.verdict !== 'string' || !VERDICTS.includes(args.verdict)) {
    fail(
      CODES.NOTE_INCOMPLETE,
      t('explain.finish.verdict_required', { value: String(args.verdict) }),
      t('explain.finish.verdict_hint'),
    )
  }
  const verdict = args.verdict
  const audience = args.audience === undefined || args.audience === null ? 'lay' : args.audience
  if (!AUDIENCES.includes(audience)) {
    fail(CODES.SECTION_UNKNOWN, t('explain.finish.audience_invalid', { allowed: AUDIENCES.join(' / ') }), t('explain.finish.audience_hint'))
  }
  const unclearAnswer = typeof args.unclearAnswer === 'string' ? args.unclearAnswer.trim() : ''
  // 「没有」这类回答是讲通了，不是没搞懂：不建卡、不写 cards.json（S6）。
  const unclearClear = isClearUnclearAnswer(unclearAnswer)
  if (unclearAnswer.length > TEXT_LIMITS.answer) {
    fail(CODES.NOTE_INCOMPLETE, t('explain.finish.unclear_too_long', { max: TEXT_LIMITS.answer }), t('explain.hint.shorten'))
  }
  const transcript = typeof args.transcript === 'string' ? args.transcript.trim() : ''

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, t('explain.subject.missing'), {
      hint: t('explain.subject.missing_hint'),
    })
  }

  return store.withLock(async () => {
    const { context, unit } = await loadUnit(store, subjectId, args.unit)
    const warnings = [...context.warnings]
    const { subject, resume } = context
    const at = nowIso()

    const segment = resume.explain && resume.explain.unit === unit.id
      ? resume.explain
      : { ...freshExplain(unit.id, at), active: false }

    // 走了退化态却没答「还有没有不懂的地方」：只提示，不落版本、不动 rev。
    if (segment.degraded === true && unclearAnswer.length === 0) {
      const body = [
        t('explain.finish.pending_lead'),
        t('explain.finish.pending_tail'),
      ].join('\n')
      return {
        data: {
          action: 'explain',
          pendingUnclear: true,
          askUnclear: true,
          version: null,
          file: null,
          verdict,
          degraded: true,
          probes: segment.probeCount,
          rev: resume.rev,
        },
        body,
        stance: subject.stance,
        subject: subject.title,
        warnings,
      }
    }

    const version = nextVersion(store, subjectId, unit.id)
    const bodyText = transcript || resume.lastLine || t('explain.finish.empty_transcript')
    const meta = {
      version,
      audience,
      probes: segment.probeCount,
      verdict,
      degraded: segment.degraded === true,
      unclearAnswer: unclearAnswer || null,
      createdAt: at,
    }
    const relative = `explain/${unit.id}/v${version}.md`
    const content = `${META_PREFIX}${JSON.stringify(meta)} -->\n${bodyText}\n`

    const nextResume = {
      ...bumpResume(resume),
      explain: {
        unit: unit.id,
        probeCount: 0,
        active: false,
        mustRestate: false,
        degraded: false,
        lastReaction: null,
        pendingUnclear: false,
        updatedAt: at,
      },
    }
    // Review S5: advance the cursor first, then write the version file. If the
    // file fails, put the old cursor back — never "version saved, state stale".
    store.writeResume(subjectId, nextResume)
    try {
      store.writeTextFile(subjectId, relative, content)
    } catch (error) {
      try {
        store.writeResume(subjectId, resume)
      } catch (restoreError) {
        warnings.push(t('explain.finish.rollback_failed', { code: restoreError?.code ?? t('explain.common.unknown') }))
      }
      throw error
    }
    warnings.push(...touchSubject(store, subjectId, subject, at))

    // 没搞懂的地方自动成卡（ARCH §15.4.6）：版本文件已经落盘，卡只是附加物，
    // 写失败也只报 warning，不回滚这次讲解。
    const cardOutcome = { cards: [], mergedCards: [], skippedCards: 0, cardCap: null, cardsWriteFailed: false }
    if (unclearAnswer.length > 0 && !unclearClear) {
      const entry = {
        unitId: unit.id,
        concept: conceptFor(unit, unclearAnswer),
        prompt: t('cards.prompt.unclear', { text: unclearAnswer }),
        answer: '',
        source: 'unclear',
      }
      const cardsRead = store.readCards(subjectId)
      warnings.push(...cardsRead.warnings)
      const cardWarnings = []
      const merged = mergeCards(cardsRead.cards, subjectId, [entry], today(), cardWarnings, {
        unitLimit: UNIT_CARD_LIMIT,
        limitedSources: LIMITED_SOURCES,
      })
      // 用户没点选，超单元上限时不该有提示句；500 的硬上限仍要说。
      warnings.push(...cardWarnings.filter(message => message !== t('cards.cap.hint')))
      cardOutcome.cards = merged.created
      cardOutcome.mergedCards = merged.merged
      cardOutcome.skippedCards = merged.skipped.length
      if (merged.cap) cardOutcome.cardCap = merged.cap
      if (merged.changed) {
        try {
          await store.writeCards(subjectId, {
            ...cardsRead.cards,
            rev: (cardsRead.cards.rev ?? 0) + 1,
            cards: merged.cards,
          })
        } catch (error) {
          cardOutcome.cardsWriteFailed = true
          cardOutcome.cards = []
          warnings.push(t('cards.write.failed', { code: error?.code ?? 'STUDY_E_CONCURRENT_WRITE' }))
        }
      }
    }

    const ledger = safeLedger(store, {
      event: '讲',
      subject: subjectId,
      unit: unit.id,
      version,
      verdict,
      file: relative,
      payload: {
        op: 'finish',
        audience,
        degraded: segment.degraded === true,
        unclearAnswer: unclearAnswer || undefined,
        cardsCreated: cardOutcome.cards.length,
      },
    })
    warnings.push(...ledger.warnings)

    const reason = segment.degraded === true ? 'degraded' : (verdict === 'passed' ? 'confirm' : 'verdict')
    // F2: the learner already answered "还有没有不懂的地方" — asking again reads
    // like nobody listened. Record the answer instead of repeating the question.
    const answered = typeof unclearAnswer === 'string' && unclearAnswer.trim() !== ''
    const asked = byTone(
      subject.tone,
      t('explain.finish.ask_unclear'),
      t('explain.finish.ask_unclear_gentle'),
      t('explain.finish.ask_unclear'),
    )
    const lines = [
      verdict === 'passed'
        ? t('explain.finish.saved_passed', { version })
        : t('explain.finish.saved_unclear', { version }),
      answered ? t('explain.finish.noted', { quote: quoteLearner(unclearAnswer) }) : asked,
    ]
    if (segment.degraded === true) lines.push(t('explain.finish.degraded_note'))

    return {
      data: {
        action: 'explain',
        version,
        file: relative,
        verdict,
        audience,
        degraded: segment.degraded === true,
        probes: segment.probeCount,
        askUnclear: !answered,
        askUnclearReason: answered ? null : reason,
        unclearAnswer: unclearAnswer || null,
        rev: nextResume.rev,
        cards: cardOutcome.cards,
        mergedCards: cardOutcome.mergedCards,
        skippedCards: cardOutcome.skippedCards,
        ...(cardOutcome.cardCap ? { cardCap: cardOutcome.cardCap } : {}),
        ...(cardOutcome.cardsWriteFailed ? { cardsWriteFailed: true } : {}),
      },
      body: lines.join('\n'),
      stance: subject.stance,
      subject: subject.title,
      warnings,
    }
  })
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

/**
 * Dispatch `mode` to probe / degrade / finish.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function explainTool(store, args) {
  const mode = readMode(args.mode)
  if (mode === 'probe') return probe(store, args)
  if (mode === 'degrade') return degrade(store, args)
  return finish(store, args)
}

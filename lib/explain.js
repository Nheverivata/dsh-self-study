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
} from './schema.js'
import { explainDir } from './paths.js'
import { byTone, quoteLearner } from './render.js'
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
    fail(CODES.NOTE_INCOMPLETE, `${label} 要一段文字。`, '写一句就好。')
  }
  const text = value.trim()
  if (text.length === 0) {
    fail(CODES.NOTE_INCOMPLETE, `${label} 不能空着。`, '写一句就好。')
  }
  if (text.length > max) {
    fail(CODES.NOTE_INCOMPLETE, `${label} 太长了（最多 ${max} 字，这次 ${text.length} 字）。`, '压短一点。')
  }
  if (!/[\p{L}\p{N}]/u.test(text)) {
    fail(CODES.NOTE_INCOMPLETE, `${label} 只有标点，等于没问。`, '用一句人话问：复述、换词、或者要个反例。')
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
      `reaction 只能是 ${REACTIONS.join(' / ')}（这次是 ${String(value)}）。`,
      'jargon=术语没听懂；jump=跳步；counterexample=反例。',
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
    fail(CODES.SECTION_UNKNOWN, `mode 只能是 probe / degrade / finish（这次是 ${String(mode)}）。`, '不传就按 probe。')
  }
  return mode
}

/**
 * @param {string} unitTitle
 * @returns {string}
 */
function degradeInstruction(unitTitle) {
  return `用一句话说说「${unitTitle}」讲的是什么，不用术语。`
}

/**
 * @param {number} probeCount
 * @returns {never}
 */
function maxProbes(probeCount) {
  const error = new StudyError(
    CODES.EXPLAIN_MAX_PROBES,
    '连续三次追问都到这儿了，不再追问：换一道轻题，做完告诉我还有没有不懂的地方。',
    { hint: '调 study_quiz ask，mode=degrade。' },
  )
  error.data = {
    next: 'quiz',
    quizMode: 'degrade',
    probeCount,
    instruction: '连续三次没跟上，改出一道轻题；做完再问还有没有不懂的地方。',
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
      '要讲哪一单元？这次没带 unit。',
      { hint: '先 study_session open 选一节，或者直接给 unit。' },
    )
  }
  const unitId = assertId(unitArg, '单元 id')
  const context = loadContext(store, subjectId)
  const unit = context.units.find(candidate => candidate.id === unitId) ?? null
  if (!unit) {
    throw new StudyError(
      CODES.UNIT_NOT_FOUND,
      `「${context.subject.title}」里没有单元 ${unitId}。`,
      { hint: '先 study_curriculum show 看一眼单元 id。' },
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
  const subjectId = assertId(args.subject, '学科 id')
  const question = readText(args.question, TEXT_LIMITS.prompt, '追问的问题')
  const reaction = normalizeReaction(args.reaction)

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, '没有这个学科。', {
      hint: '先用 study_curriculum show 看看有哪些学科。',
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
      ? ['三次追问到这儿，不追了。换一道轻题，做完告诉我还有没有不懂的地方。']
      : [
        question,
        byTone(
          subject.tone,
          `（第 ${probeCount}/${PROBE_LIMIT} 次追问）`,
          `（第 ${probeCount}/${PROBE_LIMIT} 次追问，慢慢来）`,
          `（第 ${probeCount}/${PROBE_LIMIT} 次追问）`,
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
      data.instruction = '连续三次没跟上，改出一道轻题；做完再问还有没有不懂的地方。'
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
  const subjectId = assertId(args.subject, '学科 id')

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, '没有这个学科。', {
      hint: '先用 study_curriculum show 看看有哪些学科。',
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
        '这块先不追了，换一道轻题：',
        instruction,
        '做完告诉我，还有没有不懂的地方。',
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
  const subjectId = assertId(args.subject, '学科 id')
  if (typeof args.verdict !== 'string' || !VERDICTS.includes(args.verdict)) {
    fail(
      CODES.NOTE_INCOMPLETE,
      `finish 要给 verdict（passed / partial / failed 三选一；这次是 ${String(args.verdict)}）。`,
      '讲完自己判断一下：讲通了、讲了一半、还是没讲通。',
    )
  }
  const verdict = args.verdict
  const audience = args.audience === undefined || args.audience === null ? 'lay' : args.audience
  if (!AUDIENCES.includes(audience)) {
    fail(CODES.SECTION_UNKNOWN, `audience 只能是 ${AUDIENCES.join(' / ')}。`, '不讲就按外行。')
  }
  const unclearAnswer = typeof args.unclearAnswer === 'string' ? args.unclearAnswer.trim() : ''
  if (unclearAnswer.length > TEXT_LIMITS.answer) {
    fail(CODES.NOTE_INCOMPLETE, `unclearAnswer 太长了（最多 ${TEXT_LIMITS.answer} 字）。`, '压短一点。')
  }
  const transcript = typeof args.transcript === 'string' ? args.transcript.trim() : ''

  store.checkLegacy()
  if (!store.hasSubject(subjectId)) {
    throw new StudyError(CODES.SUBJECT_NOT_FOUND, '没有这个学科。', {
      hint: '先用 study_curriculum show 看看有哪些学科。',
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
        '先别急着收：还有没有不懂的地方？',
        '说一句我再存版本；这也算这一遍的收尾。',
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
    const bodyText = transcript || resume.lastLine || '（这次没留逐字稿，只有这一遍的判断。）'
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
        warnings.push(`版本文件没写成功，游标也没退回去（${restoreError?.code ?? '未知'}）。`)
      }
      throw error
    }
    warnings.push(...touchSubject(store, subjectId, subject, at))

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
      },
    })
    warnings.push(...ledger.warnings)

    const reason = segment.degraded === true ? 'degraded' : (verdict === 'passed' ? 'confirm' : 'verdict')
    // F2: the learner already answered "还有没有不懂的地方" — asking again reads
    // like nobody listened. Record the answer instead of repeating the question.
    const answered = typeof unclearAnswer === 'string' && unclearAnswer.trim() !== ''
    const asked = byTone(
      subject.tone,
      '还有没有不懂的地方？',
      '还有没有不懂的地方？说给我听。',
      '还有没有不懂的地方？',
    )
    const lines = [
      verdict === 'passed' ? `这遍讲通了，存到 v${version}。` : `存到 v${version} 了，这遍还没讲通。`,
      answered ? `记下了：${quoteLearner(unclearAnswer)}。` : asked,
    ]
    if (segment.degraded === true) lines.push('（这一遍走过退化，后面可以再补一次慢的。）')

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

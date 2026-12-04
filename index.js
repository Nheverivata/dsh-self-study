/**
 * dsh-self-study 学情台账.
 *
 * Host-only DSH bundle patch: it is a plain ESM module, not a Cordis plugin,
 * so nothing here imports `cordis` or `@deepseek-ai/dsh-tools` (the plugin
 * load path cannot resolve them). Registration is a plain object plus
 * `ctx.effect`, which also guarantees unregistration on disable/HMR.
 *
 * Stage 3 ships all seven tools: `study_curriculum`, `study_status`,
 * `study_session`, `study_quiz`, `study_review`, `study_materials` and
 * `study_map`. {@link PLANNED_TOOLS} stays empty — a half-built tool must never
 * be visible to the model.
 * @module dsh-self-study
 */

import { Store } from './lib/store.js'
import { resolveRoot } from './lib/paths.js'
import { curriculumTool } from './lib/curriculum.js'
import { statusTool } from './lib/status.js'
import { sessionTool } from './lib/session.js'
import { explainTool } from './lib/explain.js'
import { quizTool } from './lib/quiz.js'
import { reviewTool } from './lib/review.js'
import { materialsTool } from './lib/materials.js'
import { mapTool } from './lib/map.js'
import { buildSkillRegistration } from './lib/skill.js'
import { registerCardRoute } from './lib/card-route.js'
import { registerSettingsRoute } from './lib/settings-route.js'
import { ensureSchema } from './lib/migrations.js'
import { CODES, fail } from './lib/schema.js'
import { isLanguage, resolveLanguage, t, withLanguage } from './lib/i18n.js'

export const name = 'study'
// `skills` is optional: the bundle registers its tool surface first, then tries
// the skill through `ctx.get('skills')`. Declaring it here would make the whole
// plugin wait for (or fail on) a host service it does not actually need.
export const inject = ['tools']

/** The seven tool names from ARCH §2. All of them are live since stage 3. */
export const TOOL_NAMES = [
  'study_curriculum',
  'study_status',
  'study_session',
  'study_quiz',
  'study_review',
  'study_materials',
  'study_map',
]

/** Kept as an export for callers that used to check the backlog; now empty. */
export const PLANNED_TOOLS = []

/** Shared output schema, identical for every tool (ARCH §2.0). */
export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    action: { type: 'string' },
    text: { type: 'string' },
    next: { type: 'string', enum: ['read', 'explain', 'quiz', 'chat', 'note', 'wrap', 'review', 'map'] },
    warnings: { type: 'array', items: { type: 'string' } },
    data: { type: 'object', additionalProperties: true },
  },
}

/**
 * @param {number|undefined} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
function clampInt(value, min, max, fallback) {
  if (!Number.isFinite(value)) return fallback
  const rounded = Math.round(value)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

/**
 * @param {object} result
 * @returns {string} the rendered body the model reads
 */
function bodyOf(result) {
  return String(result?.body ?? '').trim()
}

/**
 * Assemble the tool value: body text plus data/warnings. A failed call throws
 * instead, so an empty `text` here always means an empty (not an error) state.
 * @param {object} result
 * @returns {object}
 */
function makeValue(result) {
  // ARCH §2.0: the forbidden-word guard is a test-time assertion, never a
  // runtime filter. Blocking here would turn a legitimate template (or a
  // learner's own sentence) into an error after the disk was already written.
  const body = bodyOf(result)
  const value = { text: body, data: result?.data ?? {} }
  const warnings = Array.isArray(result?.warnings) ? result.warnings.filter(item => typeof item === 'string' && item.length > 0) : []
  if (warnings.length > 0) value.warnings = warnings
  return value
}

/**
 * Wrap a handler into a tool definition (贫对象注册, ARCH §1.5 / D1).
 *
 * The host does not enforce `parameters`, so an unknown top-level key would
 * otherwise be dropped without a word (QA S4). `allowed` is the whitelist that
 * turns a typo into a clear `STUDY_E_SECTION_UNKNOWN` before anything runs.
 * @param {{name: string, description: string, parameters: object, allowed?: string[], kind: 'curriculum'|'status'|'session'|'materials'|'map', dispatch: (args: object, store: Store) => Promise<object>}} spec
 * @param {Store} store
 * @returns {object}
 */
function defineTool(spec, store) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: String(value?.text ?? '') }]
      },
    },
    async execute(args, exec) {
      if (exec && exec.signal && exec.signal.aborted) {
        const error = new Error('aborted')
        error.name = 'AbortError'
        throw error
      }
      const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      // The language is re-read here, on every call: switching it in
      // settings.json must take effect on the next tool call, not on restart.
      const resolved = resolveLanguage(store, store.config && store.config.language)
      if (Array.isArray(spec.allowed)) {
        const unknown = Object.keys(input).filter(key => !spec.allowed.includes(key))
        if (unknown.length > 0) {
          fail(
            CODES.SECTION_UNKNOWN,
            t('tool.unknown_param', { tool: spec.name, params: unknown.join(t('core.list_sep', undefined, resolved.language)) }, resolved.language),
            t('tool.unknown_param.hint', { allowed: spec.allowed.join(' / ') }, resolved.language),
          )
        }
      }
      // Which actions must not touch the schema: `validate` promises a
      // read-only pass, and `backup` must copy the bytes as they are — a v1
      // root is allowed to be backed up (ARCH §15.1.10).
      const skipSchema = (spec.name === 'study_curriculum' && input.action === 'validate')
        || (spec.name === 'study_map' && input.action === 'backup')
      const result = await withLanguage(resolved.language, async () => {
        if (!skipSchema) await ensureSchema(store)
        return spec.dispatch(input, store)
      })
      const value = makeValue(result)
      if (spec.kind !== 'status' && typeof input.action === 'string') {
        value.action = input.action
      }
      return value
    },
  }
}

/**
 * Parameter descriptions are built per store, at creation time: the host keeps
 * the tool definitions for the life of the process, so they speak whatever
 * language was current when the plugin loaded (DESIGN §17.7). Hot switching
 * changes tool *output*, not the tool surface.
 * @param {string} language
 * @param {string} key
 * @returns {string}
 */
function d(language, key) {
  return t(key, undefined, language)
}

/** `study_curriculum` (ARCH §2.1). */
function curriculumParameters(language) {
  return {
    type: 'object',
    additionalProperties: false,
    // ARCH §2.1: `subject` is declared required, but `validate` is the one action
    // that may run across every subject (the tool re-checks this at dispatch).
    required: ['action', 'subject'],
    properties: {
      action: { type: 'string', enum: ['scaffold', 'upsert', 'validate', 'show', 'promote', 'archive'], description: d(language, 'param.curriculum.action') },
      subject: { type: 'string', description: d(language, 'param.curriculum.subject') },
      deep: { type: 'boolean', default: false, description: d(language, 'param.curriculum.deep') },
      title: { type: 'string', description: d(language, 'param.curriculum.title') },
      goal: { type: 'string', description: d(language, 'param.curriculum.goal') },
      baseline: { type: 'string', description: d(language, 'param.curriculum.baseline') },
      evidence: { type: 'array', items: { type: 'string' }, description: d(language, 'param.curriculum.evidence') },
      stance: { type: 'string', enum: ['explore', 'build', 'sprint'], description: d(language, 'param.curriculum.stance') },
      tone: { type: 'string', enum: ['peer', 'mentor', 'neutral'], description: d(language, 'param.curriculum.tone') },
      deadline: { type: 'string', description: d(language, 'param.curriculum.deadline') },
      checkupAfterDays: { type: 'integer', description: d(language, 'param.curriculum.checkupAfterDays') },
      confirmed: { type: 'boolean', default: false, description: d(language, 'param.curriculum.confirmed') },
      reason: { type: 'string', description: d(language, 'param.curriculum.reason') },
      limit: { type: 'integer', default: 30, description: d(language, 'param.curriculum.limit') },
      freeze: { type: 'boolean', description: d(language, 'param.curriculum.freeze') },
      unfreeze: { type: 'boolean', description: d(language, 'param.curriculum.unfreeze') },
      removeUnits: {
        type: 'array',
        items: { type: 'string' },
        description: d(language, 'param.curriculum.removeUnits'),
      },
      materials: {
        type: 'array',
        description: d(language, 'param.curriculum.materials'),
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title'],
          properties: {
            id: { type: 'string', description: d(language, 'param.curriculum.material.id') },
            title: { type: 'string', description: d(language, 'param.curriculum.material.title') },
            kind: { type: 'string', enum: ['regulation', 'book', 'paper', 'course', 'article', 'other'] },
            where: { type: 'string', description: d(language, 'param.curriculum.material.where') },
            url: { type: 'string', description: d(language, 'param.curriculum.material.url') },
            note: { type: 'string', description: d(language, 'param.curriculum.material.note') },
            freshness: { type: 'string', enum: ['none', '6m', '5y'], description: d(language, 'param.curriculum.material.freshness') },
          },
        },
      },
      units: {
        type: 'array',
        description: d(language, 'param.curriculum.units'),
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'title'],
          properties: {
            id: { type: 'string', description: d(language, 'param.curriculum.unit.id') },
            title: { type: 'string', description: d(language, 'param.curriculum.unit.title') },
            kind: { type: 'string', description: d(language, 'param.curriculum.unit.kind') },
            block: { type: 'string', description: d(language, 'param.curriculum.unit.block') },
            minutes: { type: 'integer', description: d(language, 'param.curriculum.unit.minutes') },
            dependsOn: { type: 'array', items: { type: 'string' } },
            concepts: { type: 'array', items: { type: 'string' } },
            criteria: { type: 'string', description: d(language, 'param.curriculum.unit.criteria') },
            hasOutput: { type: 'boolean', description: d(language, 'param.curriculum.unit.hasOutput') },
            materials: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['todo', 'doing', 'done', 'skipped'] },
          },
        },
      },
    },
  }
}

/** `study_status` (ARCH §2.2) — `section`, not `action`. */
function statusParameters(language) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['section'],
    properties: {
      section: { type: 'string', enum: ['overview', 'subject', 'reviews', 'trail', 'language'], description: d(language, 'param.status.section') },
      subject: { type: 'string', description: d(language, 'param.status.subject') },
      limit: { type: 'integer', default: 30, description: d(language, 'param.status.limit') },
      view: { type: 'string', enum: ['today', 'span', 'milestones'], default: 'today', description: d(language, 'param.status.view') },
      days: { type: 'integer', default: 7, description: d(language, 'param.status.days') },
      // Deliberately not an enum: an invalid value must come back as
      // STUDY_E_INPUT_INVALID with the two allowed values, not as a host-side
      // schema rejection the model cannot learn from (DESIGN §17.4).
      value: { type: 'string', description: d(language, 'param.status.value') },
    },
  }
}

/**
 * `study_session` (ARCH §2.3) — open / note / explain / chat / close.
 *
 * `minutes` has no default on purpose: the first question of a session is how
 * long it is, and a stale default would answer for the learner.
 */
function sessionParameters(language) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'subject'],
    properties: {
      action: { type: 'string', enum: ['open', 'note', 'explain', 'chat', 'close'], description: d(language, 'param.session.action') },
      subject: { type: 'string', description: d(language, 'param.session.subject') },
      unit: { type: 'string', description: d(language, 'param.session.unit') },
      minutes: { type: 'integer', description: d(language, 'param.session.minutes') },
      continue: { type: 'boolean', default: true, description: d(language, 'param.session.continue') },
      positioning: { type: 'string', description: d(language, 'param.session.positioning') },
      points: { type: 'array', items: { type: 'string' }, description: d(language, 'param.session.points') },
      cardFromPoints: { type: 'array', items: { type: 'integer' }, description: d(language, 'param.session.cardFromPoints') },
      recallCue: { type: 'string', description: d(language, 'param.session.recallCue') },
      unclear: { type: 'array', items: { type: 'string' }, description: d(language, 'param.session.unclear') },
      skippedConcepts: { type: 'array', items: { type: 'string' }, description: d(language, 'param.session.skippedConcepts') },
      quote: { type: 'string', description: d(language, 'param.session.quote') },
      mode: { type: 'string', enum: ['probe', 'finish', 'degrade'], default: 'probe', description: d(language, 'param.session.mode') },
      reaction: { type: 'string', enum: ['jargon', 'jump', 'counterexample'], description: d(language, 'param.session.reaction') },
      question: { type: 'string', description: d(language, 'param.session.question') },
      transcript: { type: 'string', description: d(language, 'param.session.transcript') },
      audience: { type: 'string', enum: ['lay', 'semi', 'hostile'], default: 'lay', description: d(language, 'param.session.audience') },
      verdict: { type: 'string', enum: ['passed', 'partial', 'failed'], description: d(language, 'param.session.verdict') },
      unclearAnswer: { type: 'string', description: d(language, 'param.session.unclearAnswer') },
      sectionId: { type: 'string', description: d(language, 'param.session.sectionId') },
      sectionTitle: { type: 'string', description: d(language, 'param.session.sectionTitle') },
      thread: { type: 'string', description: d(language, 'param.session.thread') },
      connections: { type: 'array', items: { type: 'string' }, description: d(language, 'param.session.connections') },
      deepPoint: { type: 'string', description: d(language, 'param.session.deepPoint') },
      openQuestion: { type: 'string', description: d(language, 'param.session.openQuestion') },
      sessionId: { type: 'string', description: d(language, 'param.session.sessionId') },
      expectedRev: { type: 'integer', description: d(language, 'param.session.expectedRev') },
      unitVerdict: { type: 'string', enum: ['passed', 'partial', 'failed', 'none'], description: d(language, 'param.session.unitVerdict') },
      lastLine: { type: 'string', description: d(language, 'param.session.lastLine') },
      nextUnit: { type: 'string', description: d(language, 'param.session.nextUnit') },
      step: { type: 'string', enum: ['locate', 'read', 'explain', 'quiz', 'note', 'chat', 'close'], description: d(language, 'param.session.step') },
      summary: { type: 'string', description: d(language, 'param.session.summary') },
    },
  }
}

/**
 * `study_quiz` (ARCH §2.4) — ask / grade / checkup.
 *
 * The tool never writes a question; the model brings them. What it does own is
 * the day's round counter, the wrong-answer cards and the checkup cursor.
 */
function quizParameters(language) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'subject'],
    properties: {
      action: { type: 'string', enum: ['ask', 'grade', 'checkup'], description: d(language, 'param.quiz.action') },
      subject: { type: 'string', description: d(language, 'param.quiz.subject') },
      unit: { type: 'string', description: d(language, 'param.quiz.unit') },
      mode: { type: 'string', enum: ['normal', 'degrade', 'checkup'], default: 'normal', description: d(language, 'param.quiz.mode') },
      questions: {
        type: 'array',
        description: d(language, 'param.quiz.questions'),
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'prompt'],
          properties: {
            id: { type: 'string', description: d(language, 'param.quiz.question.id') },
            prompt: { type: 'string', description: d(language, 'param.quiz.question.prompt') },
            unit: { type: 'string', description: d(language, 'param.quiz.question.unit') },
            kind: { type: 'string', enum: ['recall', 'apply', 'explain'], description: d(language, 'param.quiz.question.kind') },
          },
        },
      },
      results: {
        type: 'array',
        description: d(language, 'param.quiz.results'),
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'correct'],
          properties: {
            id: { type: 'string', description: d(language, 'param.quiz.result.id') },
            correct: { type: 'boolean', description: d(language, 'param.quiz.result.correct') },
            note: { type: 'string', description: d(language, 'param.quiz.result.note') },
          },
        },
      },
      count: { type: 'integer', default: 3, description: d(language, 'param.quiz.count') },
      override: { type: 'boolean', default: false, description: d(language, 'param.quiz.override') },
    },
  }
}

/**
 * `study_review` (ARCH §2.5) — due / submit / skip.
 *
 * `minutes` is optional here on purpose: not giving it means "the usual batch",
 * not "ask again" (SPEC R7).
 */
function reviewParameters(language) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'subject'],
    properties: {
      action: { type: 'string', enum: ['due', 'submit', 'skip'], description: d(language, 'param.review.action') },
      subject: { type: 'string', description: d(language, 'param.review.subject') },
      minutes: { type: 'integer', description: d(language, 'param.review.minutes') },
      cardId: { type: 'string', description: d(language, 'param.review.cardId') },
      result: { type: 'string', enum: ['pass', 'fail'], description: d(language, 'param.review.result') },
    },
  }
}

/**
 * `study_materials` (ARCH §13.1) — add / cite / touch.
 *
 * The truth is `materials.json`. Listing is deliberately not an action: it
 * belongs to `study_status subject` and to the export.
 */
function materialsParameters(language) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['action', 'subject'],
    properties: {
      action: { type: 'string', enum: ['add', 'cite', 'touch'], description: d(language, 'param.materials.action') },
      subject: { type: 'string', description: d(language, 'param.materials.subject') },
      materialId: { type: 'string', description: d(language, 'param.materials.materialId') },
      title: { type: 'string', description: d(language, 'param.materials.title') },
      kind: { type: 'string', enum: ['book', 'paper', 'course', 'article', 'regulation', 'other'] },
      where: { type: 'string', description: d(language, 'param.materials.where') },
      url: { type: 'string', description: d(language, 'param.materials.url') },
      note: { type: 'string', description: d(language, 'param.materials.note') },
      freshness: { type: 'string', enum: ['none', '6m', '5y'], description: d(language, 'param.materials.freshness') },
      unitId: { type: 'string', description: d(language, 'param.materials.unitId') },
      readTo: { type: 'string', description: d(language, 'param.materials.readTo') },
      locator: { type: 'string', description: d(language, 'param.materials.locator') },
    },
  }
}

/**
 * `study_map` (ARCH §13.2) — graph / trail / export.
 *
 * `graph` is a pure derivation cached in `knowledge.json`; `trail` is the same
 * function `study_status` uses; `export` writes one readable file.
 */
function mapParameters(language) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: ['graph', 'trail', 'export', 'backup'], description: d(language, 'param.map.action') },
      subject: { type: 'string', description: d(language, 'param.map.subject') },
      format: { type: 'string', enum: ['tree', 'mermaid'], default: 'tree', description: d(language, 'param.map.format') },
      includeCross: { type: 'boolean', default: false, description: d(language, 'param.map.includeCross') },
      maxNodes: { type: 'integer', description: d(language, 'param.map.maxNodes') },
      view: { type: 'string', enum: ['today', 'span', 'milestones'], default: 'today', description: d(language, 'param.map.view') },
      days: { type: 'integer', default: 7, description: d(language, 'param.map.days') },
      force: { type: 'boolean', default: false, description: d(language, 'param.map.force') },
      share: { type: 'boolean', default: false, description: d(language, 'param.map.share') },
      includeTime: { type: 'boolean', default: false, description: d(language, 'param.map.includeTime') },
    },
  }
}

/**
 * Build every tool this stage registers.
 * @param {Store} store
 * @returns {object[]}
 */
﻿export function createStudyTools(store) {
  // Tool surfaces (descriptions and parameter docs) are fixed when the plugin
  // loads, so they use the language in force at that moment. Tool *output* is
  // resolved per call and follows a live switch (DESIGN 搂17.7).
  const language = resolveLanguage(store, store && store.config ? store.config.language : undefined).language
  const curriculumParams = curriculumParameters(language)
  const statusParams = statusParameters(language)
  const sessionParams = sessionParameters(language)
  const quizParams = quizParameters(language)
  const reviewParams = reviewParameters(language)
  const materialsParams = materialsParameters(language)
  const mapParams = mapParameters(language)
  return [
    defineTool({
      name: 'study_curriculum',
      description: d(language, 'tool.curriculum.description'),
      parameters: curriculumParams,
      allowed: Object.keys(curriculumParams.properties),
      kind: 'curriculum',
      dispatch: args => curriculumTool({ ...args, store }),
    }, store),
    defineTool({
      name: 'study_status',
      description: d(language, 'tool.status.description'),
      parameters: statusParams,
      allowed: Object.keys(statusParams.properties),
      kind: 'status',
      dispatch: args => statusTool(store, args),
    }, store),
    defineTool({
      name: 'study_session',
      description: d(language, 'tool.session.description'),
      parameters: sessionParams,
      allowed: Object.keys(sessionParams.properties),
      kind: 'session',
      dispatch: args => (args.action === 'explain' ? explainTool(store, args) : sessionTool(store, args)),
    }, store),
    defineTool({
      name: 'study_quiz',
      description: d(language, 'tool.quiz.description'),
      parameters: quizParams,
      allowed: Object.keys(quizParams.properties),
      kind: 'session',
      dispatch: args => quizTool(store, args),
    }, store),
    defineTool({
      name: 'study_review',
      description: d(language, 'tool.review.description'),
      parameters: reviewParams,
      allowed: Object.keys(reviewParams.properties),
      kind: 'session',
      dispatch: args => reviewTool(store, args),
    }, store),
    defineTool({
      name: 'study_materials',
      description: d(language, 'tool.materials.description'),
      parameters: materialsParams,
      allowed: Object.keys(materialsParams.properties),
      kind: 'materials',
      dispatch: args => materialsTool(store, args),
    }, store),
    defineTool({
      name: 'study_map',
      description: d(language, 'tool.map.description'),
      parameters: mapParams,
      allowed: Object.keys(mapParams.properties),
      kind: 'map',
      dispatch: args => mapTool(store, args),
    }, store),
  ]
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{root?: string, checkupAfterDays?: number, maxGraphNodes?: number, lockTimeoutMs?: number, lockStaleMs?: number, language?: string, enableSkill?: boolean, enableCard?: boolean, enableSettings?: boolean}} [config]
 */
export async function apply(ctx, config = {}) {
  const options = config && typeof config === 'object' ? config : {}
  // `config.language` is only a fallback below settings.json. A bad value here
  // is a configuration mistake, not a reason to refuse to load: warn once and
  // let settings.json (or zh) decide (DESIGN §17.2, lead ruling).
  if (options.language !== undefined && !isLanguage(options.language)) {
    console.warn(`[dsh-self-study] config.language="${String(options.language)}" 不是 zh/en，按没给处理；settings.json 或默认 zh 生效。`)
  }
  const store = new Store({
    root: resolveRoot(options),
    checkupAfterDays: clampInt(options.checkupAfterDays, 1, 365, 7),
    maxGraphNodes: clampInt(options.maxGraphNodes, 10, 80, 80),
    lockTimeoutMs: clampInt(options.lockTimeoutMs, 50, 10000, 800),
    lockStaleMs: clampInt(options.lockStaleMs, 5000, 300000, 30000),
    configLanguage: isLanguage(options.language) ? options.language : null,
  })
  for (const def of createStudyTools(store)) {
    ctx.effect(() => ctx.tools.register(def), `dsh-self-study: ${def.name}`)
  }
  // Both routes are optional: no webServer means neither ever appears.
  registerCardRoute(ctx, store, options)
  registerSettingsRoute(ctx, store, options)
  registerSkill(ctx, options)
}

/**
 * 把包内的 `skills/self-study/SKILL.md` 注册给宿主。
 *
 * 技能是锦上添花：宿主没装技能服务、或手里的包没有技能文件时，只打一条
 * warning，五个工具照常可用。注册失败也不该让整个插件装载失败。
 * @param {object} ctx
 * @param {{enableSkill?: boolean}} options
 */
function registerSkill(ctx, options) {
  if (options.enableSkill === false) return
  let skills = null
  try {
    if (typeof ctx.get === 'function') skills = ctx.get('skills')
    if (!skills && ctx.skills && typeof ctx.skills.register === 'function') skills = ctx.skills
  } catch {
    skills = null
  }
  if (!skills || typeof skills.register !== 'function') {
    if (process.env.DSH_STUDY_DEBUG === '1') {
      console.warn('[dsh-self-study] 宿主没有 skills 服务，技能没注册；工具照常可用。')
    }
    return
  }
  ctx.effect(() => {
    const registration = buildSkillRegistration()
    if (!registration) {
      console.warn('[dsh-self-study] 没找到 skills/self-study/SKILL.md，技能没注册；工具照常可用。')
      return () => {}
    }
    try {
      return skills.register(registration)
    } catch (error) {
      // 技能注册失败不该让整个插件装载失败：工具还能用。
      console.warn('[dsh-self-study] 技能注册失败，工具照常可用：', error instanceof Error ? error.message : error)
      return () => {}
    }
  }, 'dsh-self-study: skill self-study')
}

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
import { CODES, fail } from './lib/schema.js'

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
      if (Array.isArray(spec.allowed)) {
        const unknown = Object.keys(input).filter(key => !spec.allowed.includes(key))
        if (unknown.length > 0) {
          fail(
            CODES.SECTION_UNKNOWN,
            `${spec.name} 不认识参数 ${unknown.join('、')}（这次什么都没做）。`,
            `可用的：${spec.allowed.join(' / ')}。`,
          )
        }
      }
      const result = await spec.dispatch(input, store)
      const value = makeValue(result)
      if (spec.kind !== 'status' && typeof input.action === 'string') {
        value.action = input.action
      }
      return value
    },
  }
}

/** `study_curriculum` (ARCH §2.1). */
const CURRICULUM_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  // ARCH §2.1: `subject` is declared required, but `validate` is the one action
  // that may run across every subject (the tool re-checks this at dispatch).
  required: ['action', 'subject'],
  properties: {
    action: { type: 'string', enum: ['scaffold', 'upsert', 'validate', 'show', 'promote', 'archive'] },
    subject: { type: 'string', description: '学科 id：1–40 位小写字母、数字或连字符；除 validate（可全量校验）外必填' },
    title: { type: 'string', description: '学科标题，≤120 字' },
    goal: { type: 'string', description: '为什么学，≤500 字' },
    baseline: { type: 'string', description: '现在会什么，≤500 字' },
    evidence: { type: 'array', items: { type: 'string' }, description: '要交的东西（证据），≤8 条' },
    stance: { type: 'string', enum: ['explore', 'build', 'sprint'], description: '探/建/冲；不给就先按线索提一个' },
    tone: { type: 'string', enum: ['peer', 'mentor', 'neutral'], description: '必填：同伴式/导师式/中性；没给就先问，缺失会报 STUDY_E_TONE_UNKNOWN' },
    deadline: { type: 'string', description: 'YYYY-MM-DD，仅 sprint' },
    checkupAfterDays: { type: 'integer', description: '多少天没学先体检，1–365' },
    confirmed: { type: 'boolean', default: false, description: 'true 表示用户已确认，可以落盘' },
    reason: { type: 'string', description: '升格/归档/冻结变更的原因，≤200 字' },
    limit: { type: 'integer', default: 30 },
    freeze: { type: 'boolean', description: '把课纲冻住：之后改单元要先 unfreeze' },
    unfreeze: { type: 'boolean', description: '解冻课纲，允许再改单元' },
    removeUnits: {
      type: 'array',
      items: { type: 'string' },
      description: '要删掉的单元 id；被依赖的单元删不掉',
    },
    materials: {
      type: 'array',
      description: '学科材料（书/课/法规…），按 id 或标题合并',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title'],
        properties: {
          id: { type: 'string', description: '材料 id，mat- 开头；不给就生成' },
          title: { type: 'string', description: '材料标题，≤200 字' },
          kind: { type: 'string', enum: ['regulation', 'book', 'paper', 'course', 'article', 'other'] },
          where: { type: 'string', description: '在哪能找到，≤200 字' },
          url: { type: 'string', description: '链接，≤500 字' },
          note: { type: 'string', description: '备注，≤500 字' },
          freshness: { type: 'string', enum: ['none', '6m', '5y'], description: '材料新鲜度；不给就按 kind 推断' },
        },
      },
    },
    units: {
      type: 'array',
      description: 'upsert/promote 的单元列表；每项至少 id+title',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title'],
        properties: {
          id: { type: 'string', description: '单元 id：小写字母、数字或连字符' },
          title: { type: 'string', description: '单元标题，≤120 字' },
          kind: { type: 'string', description: '自由标签：概念/练习/项目…' },
          block: { type: 'string', description: '所属板块，≤60 字；空表示未分板块' },
          minutes: { type: 'integer', description: '这一单元的估算分钟数，10–60' },
          dependsOn: { type: 'array', items: { type: 'string' } },
          concepts: { type: 'array', items: { type: 'string' } },
          criteria: { type: 'string', description: '算学会了的样子，≤200 字' },
          hasOutput: { type: 'boolean', description: '是否有要交的产出' },
          materials: { type: 'array', items: { type: 'string' } },
          status: { type: 'string', enum: ['todo', 'doing', 'done', 'skipped'] },
        },
      },
    },
  },
}

/** `study_status` (ARCH §2.2) — `section`, not `action`. */
const STATUS_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['section'],
  properties: {
    section: { type: 'string', enum: ['overview', 'subject', 'reviews', 'trail'] },
    subject: { type: 'string', description: '学科 id；subject/reviews 必填，overview/trail 不需要' },
    limit: { type: 'integer', default: 30 },
    view: { type: 'string', enum: ['today', 'span', 'milestones'], default: 'today' },
    days: { type: 'integer', default: 7 },
  },
}

/**
 * `study_session` (ARCH §2.3) — open / note / explain / chat / close.
 *
 * `minutes` has no default on purpose: the first question of a session is how
 * long it is, and a stale default would answer for the learner.
 */
const SESSION_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'subject'],
  properties: {
    action: { type: 'string', enum: ['open', 'note', 'explain', 'chat', 'close'] },
    subject: { type: 'string', description: '学科 id；先 study_curriculum show 拿 id' },
    unit: { type: 'string', description: '单元 id；open 不传就用上次停的地方' },
    minutes: { type: 'integer', description: '这次学多久（5–120 分钟）。open 必填，没有默认值，也不沿用上次' },
    continue: { type: 'boolean', default: true, description: '上次停的单元已经学完时，是否自动往下走' },
    positioning: { type: 'string', description: '说明这节在整条线上站哪儿（一句）' },
    points: { type: 'array', items: { type: 'string' }, description: '要点，1–20 条，每条 ≤200 字' },
    recallCue: { type: 'string', description: '什么时候想起它' },
    unclear: { type: 'array', items: { type: 'string' }, description: '还没搞懂的点' },
    skippedConcepts: { type: 'array', items: { type: 'string' }, description: '这次跳过的概念' },
    quote: { type: 'string', description: '用户的原话（记原话用）' },
    mode: { type: 'string', enum: ['probe', 'finish', 'degrade'], default: 'probe', description: 'explain 的模式：追问 / 收尾存版本 / 放弃追问' },
    reaction: { type: 'string', enum: ['jargon', 'jump', 'counterexample'], description: 'probe 的反应：术语没听懂 / 跳步 / 要个反例' },
    question: { type: 'string', description: 'probe 的追问，≤300 字；只能复述、换词或要反例' },
    transcript: { type: 'string', description: '这次讲解的原文；不给就沿用 lastLine' },
    audience: { type: 'string', enum: ['lay', 'semi', 'hostile'], default: 'lay', description: '讲给谁听：外行 / 半懂 / 抬杠的人' },
    verdict: { type: 'string', enum: ['passed', 'partial', 'failed'], description: 'finish 的判断：讲通了 / 一半 / 没通' },
    unclearAnswer: { type: 'string', description: '对「还有没有不懂的地方」的回答；退化后收尾必须补' },
    sectionId: { type: 'string', description: 'chat 的板块 id' },
    sectionTitle: { type: 'string', description: 'chat 的板块标题' },
    thread: { type: 'string', description: '这一段的脉络' },
    connections: { type: 'array', items: { type: 'string' }, description: '和别处的连接' },
    deepPoint: { type: 'string', description: '深聊到的点' },
    openQuestion: { type: 'string', description: '留着的开放问题' },
    sessionId: { type: 'string', description: 'close 可省：默认收当前开着的那一节；给了就必须是它' },
    expectedRev: { type: 'integer', description: 'close 的下限 rev；只在别人确实改过之后才该变大' },
    unitVerdict: { type: 'string', enum: ['passed', 'partial', 'failed', 'none'], description: 'close 对当前单元的判断；none 表示不盖章' },
    lastLine: { type: 'string', description: '下次接着看的那一句' },
    nextUnit: { type: 'string', description: '下次从哪个单元开始；不给就按拓扑序选下一个' },
    step: { type: 'string', enum: ['locate', 'read', 'explain', 'quiz', 'note', 'chat', 'close'], description: '下次从哪一步开始' },
    summary: { type: 'string', description: '这节的收尾摘要，≤200 字' },
  },
}

/**
 * `study_quiz` (ARCH §2.4) — ask / grade / checkup.
 *
 * The tool never writes a question; the model brings them. What it does own is
 * the day's round counter, the wrong-answer cards and the checkup cursor.
 */
const QUIZ_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'subject'],
  properties: {
    action: { type: 'string', enum: ['ask', 'grade', 'checkup'] },
    subject: { type: 'string', description: '学科 id' },
    unit: { type: 'string', description: '单元 id；不给就用正在学的那个' },
    mode: { type: 'string', enum: ['normal', 'degrade', 'checkup'], default: 'normal', description: 'normal 会计轮次；degrade 是讲不动了换的轻题；checkup 是体检' },
    questions: {
      type: 'array',
      description: 'ask 用的题目，1–5 道',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'prompt'],
        properties: {
          id: { type: 'string', description: '这一轮内唯一的题号' },
          prompt: { type: 'string', description: '题面，≤500 字' },
          unit: { type: 'string', description: '这道题对应哪个单元' },
          kind: { type: 'string', enum: ['recall', 'apply', 'explain'] },
        },
      },
    },
    results: {
      type: 'array',
      description: 'grade 用的批改结果，1–5 条',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'correct'],
        properties: {
          id: { type: 'string', description: '对应 questions 里的 id' },
          correct: { type: 'boolean' },
          note: { type: 'string', description: '错在哪；也会用来给卡片起名' },
        },
      },
    },
    count: { type: 'integer', default: 3, description: 'checkup 抽几块（3–5），默认 3' },
    override: { type: 'boolean', default: false, description: '今天第三轮确实要出，就带这个；会记进台账' },
  },
}

/**
 * `study_review` (ARCH §2.5) — due / submit / skip.
 *
 * `minutes` is optional here on purpose: not giving it means "the usual batch",
 * not "ask again" (SPEC R7).
 */
const REVIEW_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'subject'],
  properties: {
    action: { type: 'string', enum: ['due', 'submit', 'skip'] },
    subject: { type: 'string', description: '学科 id' },
    minutes: { type: 'integer', description: '这次花几分钟（5–120）；不给就按 12 张一批' },
    cardId: { type: 'string', description: 'submit/skip 的卡片 id' },
    result: { type: 'string', enum: ['pass', 'fail'], description: 'submit 的结果' },
  },
}

/**
 * `study_materials` (ARCH §13.1) — add / cite / touch.
 *
 * The truth is `materials.json`. Listing is deliberately not an action: it
 * belongs to `study_status subject` and to the export.
 */
const MATERIALS_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'subject'],
  properties: {
    action: { type: 'string', enum: ['add', 'cite', 'touch'] },
    subject: { type: 'string', description: '学科 id' },
    materialId: { type: 'string', description: 'cite/touch 的材料 id（mat-…）' },
    title: { type: 'string', description: '材料标题，≤200 字；同名会合并成一份' },
    kind: { type: 'string', enum: ['book', 'paper', 'course', 'article', 'regulation', 'other'] },
    where: { type: 'string', description: '在哪能找到，≤200 字' },
    url: { type: 'string', description: '链接，≤500 字' },
    note: { type: 'string', description: '备注，≤500 字' },
    freshness: { type: 'string', enum: ['none', '6m', '5y'], description: '材料新鲜度；不给就按 kind 推断' },
    unitId: { type: 'string', description: 'cite 用：读到哪个单元' },
    readTo: { type: 'string', description: 'cite 用：读到哪，≤200 字' },
    locator: { type: 'string', description: 'readTo 的旧名，仍然接受' },
  },
}

/**
 * `study_map` (ARCH §13.2) — graph / trail / export.
 *
 * `graph` is a pure derivation cached in `knowledge.json`; `trail` is the same
 * function `study_status` uses; `export` writes one readable file.
 */
const MAP_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['graph', 'trail', 'export'] },
    subject: { type: 'string', description: '学科 id；graph 必填，trail 可选（不分学科就全看）' },
    format: { type: 'string', enum: ['tree', 'mermaid'], default: 'tree', description: 'graph 的输出形式' },
    includeCross: { type: 'boolean', default: false, description: '跨学科连接；阶段 3 只画单学科' },
    maxNodes: { type: 'integer', description: '节点上限（10–80），默认 80' },
    view: { type: 'string', enum: ['today', 'span', 'milestones'], default: 'today', description: 'trail 的视图' },
    days: { type: 'integer', default: 7, description: 'trail 的 span 用几天' },
    force: { type: 'boolean', default: false, description: 'export 覆盖别人改过的 export.md' },
  },
}

/**
 * Build every tool this stage registers.
 * @param {Store} store
 * @returns {object[]}
 */
export function createStudyTools(store) {
  return [
    defineTool({
      name: 'study_curriculum',
      description: '管理学科与课纲：scaffold 建学科（先提案、确认后落盘）；upsert 全或无地增改单元；validate 校验；show 展示；promote 升格；archive 归档。不排程、不记连续天数、不给掌握百分比。',
      parameters: CURRICULUM_PARAMETERS,
      allowed: Object.keys(CURRICULUM_PARAMETERS.properties),
      kind: 'curriculum',
      dispatch: args => curriculumTool({ ...args, store }),
    }, store),
    defineTool({
      name: 'study_status',
      description: '看板与轨迹：overview 三段（上次停在哪/现在可以做什么/别处还有什么）；subject 单科详情；reviews 今天到期的卡；trail 只陈述的轨迹。不报到期的总数、不给百分比（冲刺覆盖率除外）、不评价中断。',
      parameters: STATUS_PARAMETERS,
      allowed: Object.keys(STATUS_PARAMETERS.properties),
      kind: 'status',
      dispatch: args => statusTool(store, args),
    }, store),
    defineTool({
      name: 'study_session',
      description: '上一节课：open 定今天学多久并排好复习/单元/收尾；note 把定位/要点写进便签；explain 三遍内追问、讲通了存一版讲解；chat 把聊出来的脉络写进复盘；close 收尾并记住下次从哪接。不打分、不催交、不排日历。',
      parameters: SESSION_PARAMETERS,
      allowed: Object.keys(SESSION_PARAMETERS.properties),
      kind: 'session',
      dispatch: args => (args.action === 'explain' ? explainTool(store, args) : sessionTool(store, args)),
    }, store),
    defineTool({
      name: 'study_quiz',
      description: '出题与体检：ask 记下一轮题并管住一天两轮；grade 批改、错题落卡；checkup 抽三块先看看从哪儿接。不打分、不报正确率、不催。',
      parameters: QUIZ_PARAMETERS,
      allowed: Object.keys(QUIZ_PARAMETERS.properties),
      kind: 'session',
      dispatch: args => quizTool(store, args),
    }, store),
    defineTool({
      name: 'study_review',
      description: '复习到期卡：due 按今天的批次出卡；submit 记过或没过，排下次见面；skip 跳过、明天再来。只报这一批还剩几张，不报积压总数。',
      parameters: REVIEW_PARAMETERS,
      allowed: Object.keys(REVIEW_PARAMETERS.properties),
      kind: 'session',
      dispatch: args => reviewTool(store, args),
    }, store),
    defineTool({
      name: 'study_materials',
      description: '记材料：add 记一本书/一门课/一份法规；cite 标读到哪个单元、读到哪；touch 记下这次核对。同名只留一份。不催你读，只说「该核一下了」。',
      parameters: MATERIALS_PARAMETERS,
      allowed: Object.keys(MATERIALS_PARAMETERS.properties),
      kind: 'materials',
      dispatch: args => materialsTool(store, args),
    }, store),
    defineTool({
      name: 'study_map',
      description: '看全貌：graph 画单元与概念（默认树，可 mermaid）；trail 只看发生了什么；export 写一份可读的 export.md。只陈述，不评价。',
      parameters: MAP_PARAMETERS,
      allowed: Object.keys(MAP_PARAMETERS.properties),
      kind: 'map',
      dispatch: args => mapTool(store, args),
    }, store),
  ]
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{root?: string, checkupAfterDays?: number, maxGraphNodes?: number, lockTimeoutMs?: number, lockStaleMs?: number, enableSkill?: boolean, enableCard?: boolean}} [config]
 */
export async function apply(ctx, config = {}) {
  const options = config && typeof config === 'object' ? config : {}
  const store = new Store({
    root: resolveRoot(options),
    checkupAfterDays: clampInt(options.checkupAfterDays, 1, 365, 7),
    maxGraphNodes: clampInt(options.maxGraphNodes, 10, 80, 80),
    lockTimeoutMs: clampInt(options.lockTimeoutMs, 50, 10000, 800),
    lockStaleMs: clampInt(options.lockStaleMs, 5000, 300000, 30000),
  })
  for (const def of createStudyTools(store)) {
    ctx.effect(() => ctx.tools.register(def), `dsh-self-study: ${def.name}`)
  }
  // The web card is optional: no webServer means it simply never appears.
  registerCardRoute(ctx, store, options)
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

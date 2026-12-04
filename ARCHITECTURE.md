# dsh-study v5 架构契约（ARCHITECTURE）

> 状态：T01 冻结稿。读者是 backend（T02–T09）。本文是实现细节的唯一来源；验收口径以 `PLAN.md`「设计」段为准，产品定义以 `DESIGN.md` 为准，错误码/边界以 `SPEC.md` 为准。
> 本文不含插件实现代码；签名、Schema、伪代码是契约，不是成品。
> 三条硬约束贯穿全文：**不排程**（没有「今天该学」）、**不评分**（没有分数/正确率/排名/连续天数）、**不代做**（产出由用户写，插件只记账）。

---

## 1. 文件与模块布局

### 1.1 目录树（实现视角）

```text
dsh-study/
  package.json
  index.js
  cordis.patch.yml
  locale/zh.json
  locale/en.json
  icon.svg
  README.md
  skills/self-study/SKILL.md
  lib/
    paths.js
    atomic.js
    lock.js
    store.js
    journal.js
    schema.js
    stance.js
    render.js
    curriculum.js
    status.js
    session.js
    explain.js
    quiz.js
    checkup.js
    review.js
    schedule.js
    map.js
    export.js
  test/
    _fixture.js
    store.test.js
    curriculum.test.js
    status.test.js
    session.test.js
    explain.test.js
    quiz.test.js
    review.test.js
    map.test.js
    e2e.test.js
```

- `test/` 只在仓库内，不进 bundle 的 `files`（`files` 列 `index.js`、`lib/`、`skills/`、`locale/`、`icon.svg`、`cordis.patch.yml`、`README.md`）。
- 数据根不在包内；默认 `path.join(os.homedir(), '.dsh', 'study')`。
- 包内**不允许**出现 `.dsh`、`node_modules`、`*.tmp`、绝对路径常量。

### 1.2 文件职责与导出签名

> 所有导出都是 ESM 命名导出；`Store` 是 `lib/store.js` 的实例类型。`Promise<T>` 省略 `async` 说明。失败抛 `StudyError`（`lib/schema.js`）。

#### `lib/paths.js`

| 导出 | 签名 | 说明 |
|---|---|---|
| `resolveRoot` | `(configRoot?: string, env?: NodeJS.ProcessEnv) => string` | 优先级 `env.DSH_STUDY_ROOT > configRoot > ~/.dsh/study`；必须绝对路径；`path.resolve` 后不做 realpath（避免 UNC/符号链接歧义），但拼装后必须 `startsWith(root + sep)` |
| `assertSafeId` | `(value: unknown, label: string) => string` | `^[a-z0-9][a-z0-9-]{0,39}$`，禁 `.`/`..`/`/`/`\`/`:`；非法抛 `STUDY_E_PATH_TRAVERSAL`，message 带 `label` |
| `safeResolve` | `(root: string, ...segments: string[]) => string` | 逐段 `assertSafeId`（最后一段允许 `.md`/`.json` 文件名），`path.resolve` 后前缀校验 |
| `subjectDir` | `(root: string, id: string) => string` | `safeResolve(root,'subjects',id)` |
| `unitDocPath` | `(root, id, unit) => string` | `units/<unit>.md` |
| `explainPath` | `(root, id, unit, version: number) => string` | `explain/<unit>/v<version>.md`；`version` 必须正整数 |
| `reviewPath` | `(root, id, sectionId) => string` | `review/<sectionId>.md` |
| `isInside` | `(root: string, target: string) => boolean` | `target === root` 或 `target.startsWith(root + path.sep)`；Windows 大小写不敏感比较 |

#### `lib/atomic.js`

| 导出 | 签名 | 说明 |
|---|---|---|
| `readJson` | `<T>(path: string, fallback: T) => Promise<T>` | ENOENT 返回 `fallback`；其余读/parse 失败抛 `StudyError('STUDY_E_CORRUPT_JSON', '文件读不出来：<相对 path>', '先备份，再修复')`，**不返回 fallback** |
| `writeJsonAtomic` | `(path: string, value: unknown) => Promise<void>` | `mkdir(dirname,{recursive:true})` → 同目录 `.<basename>.<pid>.<seq>.<8hex>.tmp` → `writeFile(...,'utf8')` → `rename`；**catch/finally 删除本次 tmp**（错误 message 保留路径）；Windows `EPERM/EBUSY/EACCES` 重试 3 次（20/40/80ms），仍失败抛 `STUDY_E_CONCURRENT_WRITE`；进程被杀可能留 tmp，由 `cleanupStaleTmp` 按命名白名单回收 |
| `readText` | `(path: string, fallback: string) => Promise<string>` | 同上；不 trim，不改换行 |
| `writeTextAtomic` | `(path: string, text: string) => Promise<void>` | 同上；调用方负责末尾换行 |
| `appendLine` | `(path: string, line: string) => Promise<void>` | `mkdir` + `appendFile`；`line` 不含 `\n`，内部补一个；单行 ≤ 4 KiB |
| `canonicalJson` | `(value: unknown) => string` | 递归按 key 字典序排序、无空白；只用于幂等键/哈希，**不用于落盘** |
| `isOwnTmp` | `(name: string) => boolean` | 只认 `/^\..+\.[0-9]+\.[0-9]+\.[0-9a-f]{8}\.tmp$/`：前导点 + 原文件名 + 十进制 pid + 十进制 seq + 8 位小写 hex + `.tmp`；`writeJsonAtomic`/`writeTextAtomic` 生成的名字必须命中此式 |
| `cleanupStaleTmp` | `(root: string) => Promise<number>` | **持根锁时**递归扫；路径任一段为 `portfolio` 时整棵跳过；只 `unlink` `isOwnTmp(name)` 为真的文件；其他 `*.tmp` 一律不碰；返回清理数，失败只 warning |
| `exists` | `(path: string) => Promise<boolean>` | `fs.stat` |
| `listDir` | `(path: string) => Promise<string[]>` | ENOENT 返回 `[]`；排序稳定 |

> `readJson` 的错误 message 只放**相对路径**（相对数据根），由调用方传入 `rel`；绝对路径只进 stderr 调试日志。

#### `lib/lock.js`

| 导出 | 签名 | 说明 |
|---|---|---|
| `withRootLock` | `<T>(root: string, fn: () => Promise<T>, opts?: {timeoutMs?: number, staleMs?: number}) => Promise<T>` | 进程内 `Map<root, Promise>` 链 + 进程间 `<root>/.lock` |
| `LockTimeoutError` | `class extends Error { code = 'STUDY_E_CONCURRENT_WRITE' }` | 由 `withRootLock` 抛出，`execute` 不 catch |

进程间锁流程：

1. `mkdir(root,{recursive:true})`（首次写才建）。
2. `open(.lock, 'wx')` 成功 → 写 `{"pid":123,"at":"<ISO>"}`，执行 `fn`，`finally` 关闭并 `unlink`。
3. `EEXIST` → 读 `.lock`；若 `now - at > staleMs`（默认 30000）或 pid 不存在 → `unlink` 后重试一次；否则 25ms 退避，累计超过 `timeoutMs`（默认 800）→ `LockTimeoutError`。
4. 同进程先排队（promise 链），避免自己和自己抢文件锁。
5. `.lock` 是瞬时文件，正常退出不留；崩溃留下由 stale 判定清理。

#### `lib/store.js`

```js
export class Store {
  /** @param {{root: string, checkupAfterDays?: number, maxGraphNodes?: number, lockTimeoutMs?: number, lockStaleMs?: number}} opts */
  constructor(opts)

  root: string
  indexPath: string
  journalPath: string
  exportPath: string

  subjectDir(id: string): string
  subjectPath(id: string): string
  unitsPath(id: string): string
  resumePath(id: string): string
  cardsPath(id: string): string
  knowledgePath(id: string): string
  materialsPath(id: string): string
  notePath(id: string): string
  explainPath(id: string, unit: string, version: number): string
  unitDocPath(id: string, unit: string): string
  reviewPath(id: string, sectionId: string): string
  portfolioDir(id: string): string

  loadIndex(): Promise<IndexFile>            // ENOENT => {schemaVersion:2,rev:0,updatedAt,subjects:[]}
  saveIndex(index: IndexFile): Promise<void>
  loadSubject(id: string): Promise<SubjectFile | null>
  saveSubject(subject: SubjectFile): Promise<void>
  loadUnits(id: string): Promise<UnitsFile>
  saveUnits(id: string, value: UnitsFile): Promise<void>
  loadResume(id: string): Promise<ResumeFile>
  saveResume(id: string, value: ResumeFile): Promise<void>
  loadCards(id: string): Promise<CardsFile>
  saveCards(id: string, value: CardsFile): Promise<void>
  loadKnowledge(id: string): Promise<KnowledgeFile | null>
  saveKnowledge(id: string, value: KnowledgeFile): Promise<void>
  loadMaterials(id: string): Promise<MaterialsFile | null>
  saveMaterials(id: string, value: MaterialsFile): Promise<void>
  detectLegacy(): Promise<LegacyReport | null>
}
```

- `loadSubject` 必须过 `schema.validateSubject`；`loadUnits` 等同理。**读也校验**，坏数据不静默。
- 每次 `saveX` 前调用方必须在根锁内**重读**并检查 `rev`；`saveX` 自身再把 `rev+1`、`updatedAt=nowIso()`。
- `detectLegacy` 只读，不写；结果缓存到 `Store` 实例（`_legacy`），进程内只算一次，避免每个 action 扫盘。

#### `lib/journal.js`

| 导出 | 签名 |
|---|---|
| `JOURNAL_EVENTS` | `readonly ['开节','记原话','讲','聊','出题','批改','体检','复习','提交','跳过','便签','资料','升格','归档','收尾']` |
| `append` | `(store: Store, entry: {event: JournalEvent, subject: string, unit?: string, version?: number, verdict?: string, file?: string, payload?: object}) => Promise<void>` |
| `read` | `(store: Store, filter?: {subject?: string, event?: string, since?: string, limit?: number}) => Promise<JournalEntry[]>` |
| `tail` | `(store: Store, n: number) => Promise<JournalEntry[]>` |
| `todayView` | `(entries: JournalEntry[], on: string) => TrailView` |
| `spanView` | `(entries: JournalEntry[], days: number, on: string) => TrailView` |
| `milestoneView` | `(entries: JournalEntry[], subjects: SubjectFile[]) => TrailView` |
| `renderTrail` | `(view: TrailView, tone: Tone) => string[]` |

`append` 行为：补 `at`（本地偏移 ISO）、校验 event 在枚举内、`JSON.stringify` 单行、`appendLine`；**不做读改写**。坏行在 `read` 时 `try/catch` 跳过并在返回值外通过 `onWarn` 回调告知（`status` 转成 warning），不重写文件。

#### `lib/schema.js`

| 导出 | 签名 |
|---|---|
| `StudyError` | `class extends Error { code: StudyErrorCode; hint?: string; data?: object }` |
| `fail` | `(code: StudyErrorCode, message: string, hint?: string, data?: object) => never` |
| `validateIndex` | `(value: unknown) => IndexFile` |
| `validateSubject` | `(value: unknown) => SubjectFile` |
| `validateUnits` | `(value: unknown) => UnitsFile` |
| `validateResume` | `(value: unknown) => ResumeFile` |
| `validateCards` | `(value: unknown) => CardsFile` |
| `validateTone` | `(value: unknown) => Tone` |
| `validateStance` | `(value: unknown) => Stance` |
| `normalizeUnitPatch` | `(raw: object, previous?: Unit) => Unit` |
| `assertSubjectFields` | `(value: object) => void` |
| `assertUnitFields` | `(value: object) => void` |
| `isDate` | `(value: unknown) => value is string`（`YYYY-MM-DD` 且真实日期） |
| `nowIso` | `() => string`（本地时区带偏移，如 `2026-12-04T05:19:35+08:00`） |
| `today` | `() => string`（本地 `YYYY-MM-DD`，**不用** `toISOString().slice(0,10)`） |
| `addDays` | `(date: string, n: number) => string` |
| `daysBetween` | `(from: string, to: string) => number`（本地日历差，`to - from`） |

禁字段清单（持久化数据出现即 `STUDY_E_CORRUPT_JSON`，message 指出字段）：`user_id`、`userId`、`owner`、`role`、`roles`、`permission`、`permissions`、`score`、`scores`、`streak`、`streakDays`、`rank`、`leaderboard`、`defaultMinutes`、`minutesPerDay`、`daysPerWeek`、`dailyTarget`。

#### `lib/stance.js`

| 导出 | 签名 |
|---|---|
| `POSTURES` | `readonly ['explore','build','sprint']` |
| `TONES` | `readonly ['peer','mentor','neutral']` |
| `inferStance` | `(input: {goal?: string, evidence?: string[], deadline?: string}) => {stance: Stance, why: string, question: string}` |
| `canPromote` | `(from: Stance, to: Stance) => boolean` |
| `stanceRules` | `(p: Stance) => {outline: 'none'\|'grow'\|'frozen', progress: 'none'\|'stock'\|'coverage'}` |

`inferStance` 纯函数规则（确定性，顺序即优先级）：

1. `deadline` 是合法未来日期 → `sprint`，why=`有截止日期`。
2. `evidence` 非空，或 `goal` 命中 `/做|写|实现|产出|交付|项目|build|ship/i` → `build`，why=`有要交的东西`。
3. 其余 → `explore`，why=`先聊清楚再决定要不要课纲`。
`question` 固定句式：`我理解成「<title 或 goal 前 20 字>」按 <姿态中文> 走——对吗？`。

#### `lib/render.js`

```js
export function renderOverview(d: OverviewData, tone: Tone): string
export function renderSubjectView(d: SubjectViewData, tone: Tone): string
export function renderReviews(d: ReviewsData, tone: Tone): string
export function renderTrail(d: TrailData, tone: Tone): string
export function renderSessionOpen(d: SessionOpenData, tone: Tone): string
export function renderSessionClose(d: CloseData, tone: Tone): string
export function renderNote(d: NoteData, tone: Tone): string
export function renderExplainProbe(d: ExplainProbeData, tone: Tone): string
export function renderExplainFinish(d: ExplainFinishData, tone: Tone): string
export function renderQuizAsk(d: QuizAskData, tone: Tone): string
export function renderQuizGrade(d: QuizGradeData, tone: Tone): string
export function renderCheckup(d: CheckupStartData, tone: Tone): string
export function renderReview(d: ReviewDueData, tone: Tone): string
export function renderMap(d: GraphData, tone: Tone): string
export function renderExport(d: ExportData, tone: Tone): string
export function renderError(e: StudyError, tone: Tone): string
export function toneLine(tone: Tone, key: string): string
export function escapeMermaid(label: string): string
export function displayUnitTitle(units: Unit[], unitId: string): string
export function stripLearnerQuotes(text: string): string
export function assertNoForbidden(text: string, opts?: {allowPercent?: boolean; stripLearnerQuotes?: boolean}): string[]
```

- `toneLine` 只对固定几句做变体：开场、追问前缀、收尾、错误安慰；**不改变任何数据字段**。三档差异示例：peer=`你先讲，我听着`；mentor=`你先讲一遍，我看看哪里可以更清楚`；neutral=`请开始讲解`。
- `assertNoForbidden` 只在测试调用：先按需 `stripLearnerQuotes` 剔除带出处（`上次你说：`/`你的原话：`/`当时你说：`）的 `「…」` 引号内容，再返回禁词命中数组（`分数`、`得分`、`正确率`、`百分比`、`连续天数`、`连续`、`落后`、`逾期`、`到期总数`、`%` 除非 `allowPercent`）；生产路径不调用它做拦截（文案由模板保证）。`displayUnitTitle` 用标题渲染，重名按出现顺序加「（2）」「（3）」，绝不返回 `u1`/`p3` 这类 id。

#### `lib/curriculum.js`

```js
export async function scaffold(store: Store, args: CurriculumArgs): Promise<ScaffoldData>
export async function upsert(store: Store, args: CurriculumArgs): Promise<UpsertData>
export async function validate(store: Store, args: CurriculumArgs): Promise<ValidateData>
export async function show(store: Store, args: CurriculumArgs): Promise<ShowData>
export async function promote(store: Store, args: CurriculumArgs): Promise<PromoteData>
export async function archive(store: Store, args: CurriculumArgs): Promise<ArchiveData>
export async function addMaterial(store: Store, args: MaterialsArgs): Promise<MaterialData>
export async function citeMaterial(store: Store, args: MaterialsArgs): Promise<MaterialData>
export async function touchMaterial(store: Store, args: MaterialsArgs): Promise<MaterialData>

export function normalizeUnitPatch(raw: object, previous?: Unit): Unit
export function checkGraph(units: Unit[], extra?: Map<string, Unit>): {errors: Array<{code: string, message: string, unit?: string}>, warnings: string[]}
export function findCycles(units: Map<string, {id: string, dependsOn: string[]}>): string[][]
export function topoSort(units: Unit[]): Unit[]
export function readyUnits(units: Unit[]): Unit[]
export function firstReadyIncomplete(units: Unit[]): Unit | null
export function nextReadyAfter(units: Unit[], currentId: string): Unit | null
export function materialExpiry(kind: MaterialKind, touchedAt: string): string | null
```

- `scaffold` 的 `confirmed=false` 只返回 proposal，**不建任何目录/文件**（R1）；`confirmed=true` 才落盘。
- `upsert` 合并后调用 `checkGraph`，有任何 `errors` → 整体不写；`warnings` 照写。
- `findCycles` 用 DFS 三色 + 栈，返回环上的 id 数组（复刻 v1 写法，含自环）。
- `topoSort` 稳定排序：先按 `createdAt`，再按 `id`；只在依赖满足时出队。
- `readyUnits`：`status!=='done'` 且 `dependsOn.every(dep => dep.status==='done')`。
- `firstReadyIncomplete`：`readyUnits(units)[0]`，按 `topoSort` 顺序取拓扑上第一个 ready 且未完成单元；没有返回 `null`。`study_status` 的 ready 首项与 `close` 非 passed 分支必须调用同一个函数。
- `nextReadyAfter`：当前单元之后第一个 ready；没有则从拓扑头找第一个非 done；再没有返回 `null`。
- `materialExpiry`：`regulation` +6 月、`book` +60 月、`paper` `null`、`course`/`article`/`other` `null`。

#### `lib/status.js`

```js
export async function overview(store: Store, args: StatusArgs): Promise<OverviewData>
export async function subjectView(store: Store, args: StatusArgs): Promise<SubjectViewData>
export async function reviews(store: Store, args: StatusArgs): Promise<ReviewsData>
export async function trail(store: Store, args: StatusArgs): Promise<TrailData>
export function progressOf(subject: SubjectFile, units: Unit[], cards: Card[]): Progress
export function positionLine(subject: SubjectFile, units: Unit[], resume: ResumeFile): string
export function noteCoverage(noteText: string, unit: Unit): {covered: string[], missing: string[]}
```

- `overview` 是唯一拼三段的地方；`subject/reviews/trail` 不复用三段模板。
- `progressOf` 按姿态：explore `{kind:'none'}`；build `{kind:'stock',unitsDone,conceptsMet,outputs}`；sprint `{kind:'coverage',percent,label:'覆盖率（不是掌握度）'}`。`percent` 只允许在 sprint 出现。
- `positionLine` 只给「在哪儿」，不给「还差多少」：`第 2 节「论证」，刚讲完第一遍` / `还没开始`。

#### `lib/session.js`

```js
export async function open(store: Store, args: SessionArgs): Promise<SessionOpenData>
export async function note(store: Store, args: SessionArgs): Promise<NoteData>
export async function chat(store: Store, args: SessionArgs): Promise<ChatData>
export async function close(store: Store, args: SessionArgs): Promise<CloseData>
export function fitPlan(units: Unit[], minutes: number, resume: ResumeFile | null, cardsDue: Card[]): {items: PlanItem[], totalMinutes: number, truncated: boolean}
export function nextStep(resume: ResumeFile): Step
```

#### `lib/explain.js`

```js
export async function probe(store: Store, args: SessionArgs): Promise<ExplainProbeData>
export async function degrade(store: Store, args: SessionArgs): Promise<ExplainDegradeData>
export async function finish(store: Store, args: SessionArgs): Promise<ExplainFinishData>
export function readMeta(text: string): ExplainMeta | null
export async function nextVersion(store: Store, subject: string, unit: string): Promise<number>
export const REACTIONS = Object.freeze(['jargon', 'jump', 'counterexample'])
```

#### `lib/quiz.js` / `lib/checkup.js` / `lib/review.js` / `lib/schedule.js`

```js
// quiz.js
export async function ask(store: Store, args: QuizArgs): Promise<QuizAskData>
export async function grade(store: Store, args: QuizArgs): Promise<QuizGradeData>
export function assertRoundAllowed(subject: SubjectFile, on: string): void
export function bumpRound(subject: SubjectFile, on: string): void

// checkup.js
export async function start(store: Store, args: QuizArgs): Promise<CheckupStartData>
export function dispositionOf(correct: number, total: number): 'pass' | 'partial' | 'fail'
export const CHECKUP_TIERS = Object.freeze({ pass: 0.8, partial: 0.4 })

// review.js
export async function due(store: Store, args: ReviewArgs): Promise<ReviewDueData>
export async function submit(store: Store, args: ReviewArgs): Promise<ReviewSubmitData>
export async function skip(store: Store, args: ReviewArgs): Promise<ReviewSkipData>

// schedule.js（纯函数，无 IO）
export function cardLimit(minutes: number): number
export function selectToday(cards: Card[], limit: number, units: Unit[], on: string): string[]
export function nextDue(card: Card, result: 'pass' | 'fail', on: string): {due: string, intervalDays: number, lapses: number}
export function forgettingRisk(card: Card, on: string): number
export function dependentWeight(card: Card, units: Unit[]): number
export function addMonths(iso: string, months: number): string
```

#### `lib/map.js` / `lib/export.js`

```js
// map.js
export async function graph(store: Store, args: MapArgs): Promise<GraphData>
export function deriveGraph(subject: SubjectFile, units: Unit[], entries: JournalEntry[], opts: {includeCross: boolean, maxNodes: number, otherSubjects?: Array<{subject: SubjectFile, units: Unit[], entries: JournalEntry[]}>}): KnowledgeFile
export function stateOf(unit: Unit, entries: JournalEntry[]): ConceptState
export function renderTree(k: KnowledgeFile): string
export function renderMermaid(k: KnowledgeFile): string

// export.js
export async function exportMarkdown(store: Store, args: MapArgs): Promise<ExportData>
export async function buildMarkdown(store: Store): Promise<string>
```

### 1.3 类型词汇表（JSDoc 形状）

```js
/** @typedef {'explore'|'build'|'sprint'} Stance */
/** @typedef {'peer'|'mentor'|'neutral'} Tone */
/** @typedef {'todo'|'doing'|'done'|'skipped'} UnitStatus */
/** @typedef {'locate'|'read'|'explain'|'quiz'|'note'|'chat'|'close'|'closed'} Step */
/** @typedef {'solid'|'met'|'unseen'|'shaky'} ConceptState */
/** @typedef {'regulation'|'book'|'paper'|'course'|'article'|'other'} MaterialKind */
/** @typedef {'unread'|'read'|'used'} MaterialStatus */
/** @typedef {'passed'|'partial'|'failed'|'none'} UnitVerdict */
/** @typedef {'normal'|'degrade'|'checkup'} QuizMode */

/** @typedef {{action: string|null, data: object, warnings: string[], text: string}} ToolOk */
// 失败不设 ToolErr：StudyError 抛出，由宿主转成 {name, code, message, hint?}
```

### 1.4 依赖方向（硬约束，禁止循环）

```text
index.js
  ├─ curriculum.js ─┬─ store.js ─┬─ paths.js
  │                 │            ├─ atomic.js
  │                 │            ├─ lock.js
  │                 │            └─ schema.js ── paths.js
  │                 ├─ stance.js ── schema.js
  │                 ├─ journal.js ── store.js, atomic.js
  │                 └─ (no render)
  ├─ status.js ── store, journal, schema, render (render 不 import status)
  ├─ session.js ── store, journal, schema, stance, schedule, explain, render
  ├─ quiz.js ── store, journal, schema, schedule, checkup, render
  ├─ review.js ── store, journal, schema, schedule, render
  ├─ map.js ── store, journal, schema, render
  └─ material handlers: index.js 调 curriculum.addMaterial/citeMaterial/touchMaterial
```

- `render.js` 只依赖 `schema.js` 的类型/常量，**不 import 任何域模块**。
- `journal.js` 不 import `store` 的类（只用实例方法），不 import 域模块。
- `status.js` 不 import `map.js`；`map.js` 不 import `status.js`（`trail` 由 `journal.js` 统一，避免双向）。
- `explain.js` 不 import `session.js`（`session.explain` 分派到 explain），`session.js` import `explain.js`；单向。
- 任何 `lib/*` 不 import `index.js`。ESM 循环导入在 Node 下能跑但会拿到半初始化绑定，测试 `test/deps.test.js` 用正则扫描 `import` 列表做静态断言。

### 1.5 `index.js` 注册骨架（伪代码，不是成品）

```js
export const name = 'study'
export const inject = ['tools']

export async function apply(ctx, config = {}) {
  const store = new Store({
    root: resolveRoot(config.root, process.env),
    checkupAfterDays: clampInt(config.checkupAfterDays, 1, 365, 7),
    maxGraphNodes: clampInt(config.maxGraphNodes, 10, 80, 80),
    lockTimeoutMs: clampInt(config.lockTimeoutMs, 50, 10000, 800),
    lockStaleMs: clampInt(config.lockStaleMs, 5000, 300000, 30000),
  })
  for (const def of [curriculumTool, statusTool, sessionTool, quizTool, reviewTool, materialsTool, mapTool]) {
    ctx.effect(() => ctx.tools.register(def))
  }
}
```

- `def` 由 `makeTool({name, description, parameters, handler})` 生成，`output` 用共享的 `OUTPUT_SCHEMA`，`render` 用 `(args, value) => [{type:'text', text: value.text}]`。
- `handler(args, exec)`：`const action = args.action ?? null`；**直接** `const data = await route(action, store, args); return ok(action, data)`；不写 try/catch，`StudyError` 原样穿透（`err.code` 由宿主/测试读取）。
- `exec.signal` 在每个 `await` 前检查 `if (exec.signal.aborted) throw new DOMException('aborted','AbortError')`；不在写盘中途中断（写盘是原子的，允许完成当前文件）。
- 装载不读盘、不建目录；`scaffold` 才建。

---

## 2. 七个工具的冻结契约

### 2.0 通用约定

**共享 output schema**（七个工具完全一致；`study_status` 无 `action`）：

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": ["text"],
  "properties": {
    "action": { "type": "string" },
    "text": { "type": "string" },
    "next": { "type": "string", "enum": ["read", "explain", "quiz", "chat", "note", "wrap", "review", "map"] },
    "warnings": { "type": "array", "items": { "type": "string" } },
    "data": { "type": "object", "additionalProperties": true }
  }
}
```

**共享 render**：

```js
render(args, value) {
  return [{ type: 'text', text: String(value.text ?? '') }]
}
```

`ok(action, data)` 统一组装：`{...(action ? {action} : {}), text, next?, warnings?, data}`；`action` 为 `null`（status 的 section 分派）时**不写该键**，避免 `null` 撞 `type:'string'`。

**失败模型（定论，与 RESEARCH-tech §2.8 / SPEC T20 一致）**：

- 域函数失败 `throw new StudyError(code, message, {hint, data})`；`execute` **不 catch**，让异常穿透宿主，`err.code` 即 `STUDY_E_*`。
- 不返回 `{ok:false}`、不把错误塞进 `output.schema`（否则成功/失败两套形状会把 `required` 逼成全可选）、不在失败路径写盘。
- 宿主看到的错误形状（由 DSH executor 生成，不是本插件 output）：

```json
{
  "name": "study_session",
  "code": "STUDY_E_MINUTES_RANGE",
  "message": "单次时长要在 5–120 分钟之间，你给的是 0。",
  "hint": "说一个 5–120 的整数，这次你定。"
}
```

**参数校验三层**（与 RESEARCH-tech §1.5 一致）：

1. 加载期 `assertToolDefinition(def)`：根 `parameters` 不得写 `additionalProperties`；嵌套 object 必须显式 `additionalProperties:false`；只允许 `type/enum/const/required/properties/additionalProperties/items/oneOf/description/title/default/examples`；`output.render` 必须是函数。非法直接抛，工具不注册。
2. 宿主按 `parameters` 校验形状/类型/enum（只校验形状，不做业务范围）。DSL 不支持条件必填，因此 `required` 只列 `action`/`section` 和全 action 共用字段。
3. `execute` 内 `assertXxxArgs(args)`：按 action 校验业务必填、枚举、范围、互斥；失败抛 `StudyError`。**不要假设宿主会替你做这一步**。

**通用二次校验顺序**（所有写 action 相同）：

1. `args.subject` 缺失/空串 → `STUDY_E_SUBJECT_REQUIRED`（`study_status overview/trail` 除外）；再 `assertSafeId(args.subject,'subject')`，非法字符/`..` → `STUDY_E_PATH_TRAVERSAL`。
2. `store.detectLegacy()`；命中 → `STUDY_E_LEGACY_DATA`（带 `data.legacy`）。
3. 读 `index`；学科不存在 → `STUDY_E_SUBJECT_NOT_FOUND`。
4. 写 action 且 `subject.status==='archived'` → `STUDY_E_ARCHIVED`。
5. action 专属校验。
6. `withRootLock` 内重读、再校验 rev、落盘。

**错误码全集（SPEC 词表，2026-12-04 冻结；旧码已移除；共 24 个）**：`STUDY_E_LEGACY_DATA`、`STUDY_E_MINUTES_REQUIRED`、`STUDY_E_MINUTES_RANGE`、`STUDY_E_TONE_UNKNOWN`、`STUDY_E_DEP_MISSING`、`STUDY_E_DEP_CYCLE`、`STUDY_E_UNIT_NOT_FOUND`、`STUDY_E_SUBJECT_NOT_FOUND`、`STUDY_E_ARCHIVED`、`STUDY_E_TWO_ROUNDS_SAME_DAY`、`STUDY_E_EXPLAIN_MAX_PROBES`、`STUDY_E_PATH_TRAVERSAL`、`STUDY_E_CONCURRENT_WRITE`、`STUDY_E_SCHEDULE`、`STUDY_E_PERCENT_DISPLAY`、`STUDY_E_UNITS_LIMIT`、`STUDY_E_EXPORT_CONFLICT`、`STUDY_E_CORRUPT_JSON`、`STUDY_E_SCHEMA_VERSION`、`STUDY_E_NOTE_INCOMPLETE`、`STUDY_E_SUBJECT_REQUIRED`、`STUDY_E_SECTION_UNKNOWN`、`STUDY_E_INPUT_INVALID`、`STUDY_E_TOUCH_MATERIAL_MISSING`。其中 `STUDY_E_SCHEDULE`/`STUDY_E_PERCENT_DISPLAY` 只存在于开发期测试断言，运行时不抛；同日第三轮统一用 `STUDY_E_TWO_ROUNDS_SAME_DAY`（lead 裁定 D2，已入 SPEC 词表 SPEC.md:183），不是 architect 自造。同日第三轮的旧码已从契约与词表整行删除，运行时不抛、测试不再断言。`STUDY_E_INPUT_INVALID` 是 lead 2026-12-04 裁定的第 23 个码（SPEC 附录 D8），用于参数缺失/无当前会话等通用输入前置错误，首个场景是 close 省略 sessionId 且没有可解析的会话。`STUDY_E_TOUCH_MATERIAL_MISSING` 是第 24 个码（SPEC 附录 D9），只用于 `study_materials.cite/touch` 找不到材料。**注：冻住的课纲（`frozenOutline=true`）与已归档学科共用 `STUDY_E_ARCHIVED`，语义都是只读拒写，调用方靠 `message` 区分二者（「课纲已冻住」vs「学科已归档」）；不是漏了独立错误码。**

**B6 残余参数映射（不新增码；message 必须带字段名）**：

| 残余场景 | 使用码 | 理由 |
|---|---|---|
| 空/超长标题、空题干、空追问、空聊内容、便签要点为空/超长 | `STUDY_E_NOTE_INCOMPLETE` | 「输入不完整」的最近语义；message 指明字段 |
| `concepts>12`、`dependsOn>20`、`questions>5`、`points>20`、学科数>50、单元数>200 | `STUDY_E_UNITS_LIMIT` | 数量上限统一走 quantity-limit 码 |
| `reaction` 非规范值（含旧别名） | 不抛：`normalizeReaction` 归一为 `jargon/jump/counterexample`，warning `REACTION_NORMALIZED` | DESIGN §7「非法反应在技能层重写为三类之一」；`reaction` 不是拒绝码场景 |
| `kind`/`mode`/`format` 非规范值 | `STUDY_E_SECTION_UNKNOWN`（execute 内 `assertEnum`） | 这些字段没有「重写」依据，只能拒绝；宿主不保证拦截，故 execute 必须自检 |
| `close` 的 `sessionId` 显式给了但类型不对、`expectedRev` 类型错 | `STUDY_E_INPUT_INVALID` | 参数类型/前置条件不合法，不属于并发冲突 |
| `close` 未带 `sessionId` 且锁内既无 `resume.sessionId` 可解析、也无 `lastClose.sessionId` 可反推 | `STUDY_E_INPUT_INVALID` | 没有任何可收尾的会话；见 §4.1 close 第 1 步 |
| 持久化数据出现禁用字段（`user_id/role/score/streak` 等） | `STUDY_E_CORRUPT_JSON` | 源数据不合契约，绝不静默清洗 |
| journal 单行 >4 KiB | 不抛错，截断 `payload` 至 2 KiB 并 warning | 台账是旁路，不阻断主数据 |
| 取消（`exec.signal.aborted`） | 抛 `AbortError`（非 `STUDY_E_*`） | 这不是业务拒绝码，交给宿主 |

**禁止**：任何 SPEC 词表外的参数码都不再存在。任何分支只许用上表和 SPEC 词表；找不到码时回到本表归类，不得自造。

**enum 字段的宿主边界（B6，2026-12-04 实测）**：

- 宿主校验器 `assertSupportedJsonSchema` 对 `enum` 只检查两件事：非空数组、每个值匹配该 schema 的标量类型（`D:\DSH\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-tools\lib\shared-DGx6D7zk.js:312-315`）。**宿主没有固定的业务 enum 集合**，集合就是插件在 `parameters` 里声明的那一份；注册期只校验 `output.schema`（`lib/index.js:437`），`dispatchToolBody` 直接 `tool.execute`（`lib/pipeline.js:477`），**不在 execute 前校验参数**。模型/provider 可能按 schema 拒值，但 execute 不能依赖这一点。
- 因此契约只保留**一张表**：`parameters.enum` = 内部 `REACTIONS` = `ProbeKind` 的取值集合。三者由测试逐字比对（`T20b`），不再有第二套「自己的码表」。

| schema / 宿主 enum（逐字） | 内部 `ProbeKind` | 语义 | 归一别名（仅程序内直调） |
|---|---|---|---|
| `jargon` | `jargon` | 术语没懂 | `undefined_term`、`term`、`术语` |
| `jump` | `jump` | 跳步/略过推理 | `skipped_step`、`skip`、`跳步` |
| `counterexample` | `counterexample` | 反例/边界 | `counterexample`、`反例` |

- `Reaction = 'jargon' | 'jump' | 'counterexample'`；`ProbeKind` 与 `Reaction` **同集合**，`reactionToProbe(r: Reaction): ProbeKind` 是恒等映射（保留此函数只为让「映射」显式、可单测）。`normalizeReaction(raw: unknown): Reaction` 只处理上表「归一别名」，用于程序内直调/旧 fixture；命中别名返回规范值并加 warning `REACTION_NORMALIZED`，未知值按 DESIGN「非法反应在技能层重写为三类之一」归一为 `jargon`，**不抛 STUDY 码**。
- `kind`、`mode`、`format` 同理：schema enum 是唯一集合，内部只 `switch` 规范值，不另立别名；execute 入口仍 `assertEnum`，非法值抛 `STUDY_E_SECTION_UNKNOWN`（不能假设模型/provider 一定先拦）。
- 如果未来产品要求「任何非法 enum 都返回 STUDY 码」，唯一做法是删 `enum`、改 `type:string` 并在 execute 内 `assertOneOf`；代价是失去宿主前置校验，本契约不采用。

**错误消息模板**：中文、≤2 句、指明「哪个字段 + 允许范围」；只带相对路径；不评价用户；`hint` 给下一步可执行动作。

---

### 2.1 `study_curriculum`

```json
{
  "name": "study_curriculum",
  "description": "管理学科与课纲：scaffold 建学科（先提案、确认后落盘）、upsert 全或无地增改单元、validate 校验、show 展示、promote 升格、archive 归档。不排程、不记连续天数、不给掌握百分比。",
  "parameters": {
    "type": "object",
    "required": ["action", "subject"],
    "properties": {
      "action": { "type": "string", "enum": ["scaffold", "upsert", "validate", "show", "promote", "archive"] },
      "subject": { "type": "string", "description": "学科 id，1–40 位小写字母/数字/连字符" },
      "title": { "type": "string", "description": "学科标题，≤120 字" },
      "goal": { "type": "string", "description": "为什么学，≤500 字" },
      "baseline": { "type": "string", "description": "现在会什么，≤500 字" },
      "evidence": { "type": "array", "items": { "type": "string" }, "description": "要交的东西/证据，0–8 条" },
      "stance": { "type": "string", "enum": ["explore", "build", "sprint"] },
      "tone": { "type": "string", "enum": ["peer", "mentor", "neutral"], "default": "peer" },
      "deadline": { "type": "string", "description": "YYYY-MM-DD，仅 sprint" },
      "checkupAfterDays": { "type": "integer", "description": "多少天没学先体检，1–365" },
      "confirmed": { "type": "boolean", "default": false },
      "freeze": { "type": "boolean", "default": false },
      "unfreeze": { "type": "boolean", "default": false },
      "reason": { "type": "string", "description": "升格/归档/冻结变更的原因，≤200 字" },
      "limit": { "type": "integer", "default": 30 },
      "units": {
        "type": "array",
        "description": "upsert 的单元列表；每项至少 id+title；promote 不收 units",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["id", "title"],
          "properties": {
            "id": { "type": "string" },
            "title": { "type": "string" },
            "kind": { "type": "string" },
            "block": { "type": "string", "description": "所属板块，≤60 字；空表示未分板块" },
            "minutes": { "type": "integer" },
            "dependsOn": { "type": "array", "items": { "type": "string" } },
            "concepts": { "type": "array", "items": { "type": "string" } },
            "criteria": { "type": "string" },
            "hasOutput": { "type": "boolean" },
            "materials": { "type": "array", "items": { "type": "string" } },
            "status": { "type": "string", "enum": ["todo", "doing", "done", "skipped"] }
          }
        }
      }
    }
  }
}
```

**action 必填**：

| action | 必填 | 可选 |
|---|---|---|
| scaffold | subject | title, goal, baseline, evidence[], stance, tone, deadline, checkupAfterDays, confirmed |
| upsert | subject, units | freeze, unfreeze, title, goal, evidence[], tone, checkupAfterDays, reason |
| validate | subject | — |
| show | subject | limit |
| promote | subject | stance, goal, baseline, deadline（build→sprint 必填）, evidence[], reason（confirmed:true 才写） |
| archive | subject | reason（confirmed:true 才写） |

> **阶段 3 增量（以 §13.4 为准）**：`promote` 不收 `units`、不重生成单元树，保留全部 units/note/explain/cards/materials；explore→build 必须带非空 `goal`/`baseline`，建→冲必须带 `deadline`，缺则 `STUDY_E_INPUT_INVALID` 并先问；已是目标姿态返回 `unchanged` 幂等；`archive` 需 `confirmed:true` 才落盘；archive 与 frozen 共用 `STUDY_E_ARCHIVED`，但错误文案必须分别说「学科已归档」「课纲是冻住的，改单元之前先 unfreeze」。

**journal**：scaffold/upsert 成功后追加 `升格`（payload `{op:'scaffold'|'upsert', added, updated, total, files?}`；`files` 只在纯补建时出现），promote 追加 `升格`（`{op:'promote', from, to}`），archive 追加 `归档`（`{reason}`）；validate/show 只读不写 journal。

**返回 `data`**：

- scaffold：`{created: boolean, proposal?: {stance, why, question}, subject?: SubjectSummary, initialized?: {index: boolean, subject: boolean, units: boolean, resume: boolean, cards: boolean, knowledge: boolean, journal: boolean}}`
- upsert：`{added: string[], updated: string[], total: number, warnings: string[], frozen: boolean}`

**scaffold 落盘清单（B9-2：6 必建 + 1 可选派生）**：必建 `index.json`、`subjects/<id>/subject.json`、`subjects/<id>/units.json`、`subjects/<id>/resume.json`、`subjects/<id>/cards.json`、`journal.jsonl`（空文件也创建）；`subjects/<id>/knowledge.json` **可选、纯派生，scaffold 不创建**，`initialized.knowledge=false`，首次 `map` 惰性写（`checkup` 不写）。`initialized` 逐文件布尔；`dirs` 不再作为一项。`export.md`、`explain/`、`review/`、`portfolio/`、`materials/` 属阶段 2/3 按需创建，不计入本清单。**SPEC A1 只列七个文件名、不规定 knowledge 必须 scaffold 时创建；本条是 knowledge 形状/时机的唯一权威，SPEC 引用此节**。`knowledge.json` 的唯一形状见 §3.7；缺失按空缓存处理，不报错。
- validate：`{ok: boolean, errors: Array<{code, message, unit?}>, warnings: string[], total: number}`
- show：`{rendered: string, total: number, shown: number, limit: number, truncated: boolean}`；`limit` 缺省 30、`clamp(1,200)`，`shown` 是实际展示的单元数，`truncated = shown < total`（不再固定 `false`）。
- promote：`{from, to, kept: {notes, explains, cards, outputs}, added: string[]}`
- archive：`{status: 'archived', archivedAt: string}`

**返回 `text` 形态**：

- scaffold（已确认）：`已建学科「逻辑学」（build）。\n目标：……\n骨架：3 节，从「命题是什么」开始。`
- scaffold（proposal）：`我理解你想学的是「逻辑学」，按 build 走——先搭骨架，边学边加。\n对吗？确认后我再落盘。`
- scaffold（proposal，stance=`explore`）：在提案末尾追加边界句 `探模式只建个壳，不列单元；学通了想系统学，随时能升成建。`
- upsert：`改好了：新增 2 节，更新 1 节，共 5 节。` 有 warning 时追加 `\n提醒：……`
- validate：`校验通过：5 节，没有环。` 或 `有 2 处要改，没落盘：\n- ……`
- show：标题行 + 每行 `- [ ] 标题（25 分钟）→ 依赖` / `- [>]` / `- [x]`；不编号。
- promote：`「逻辑学」从 explore 升到 build。便签 1、讲解 2、卡片 4、产出 1 都带过来了。`
- archive：`「逻辑学」已归档。笔记、讲解、卡片、产出都还在。`

**错误码**：`SUBJECT_REQUIRED`、`SUBJECT_NOT_FOUND`、`ARCHIVED`、`DEP_MISSING`、`DEP_CYCLE`、`UNIT_NOT_FOUND`（promote 引用了不存在的单元）、`UNITS_LIMIT`、`TONE_UNKNOWN`、`LEGACY_DATA`、`CONCURRENT_WRITE`、`NOTE_INCOMPLETE`、`SECTION_UNKNOWN`、`PATH_TRAVERSAL`。

---

### 2.2 `study_status`

> **`study_status` 用 `section` 分派，不用 `action`**（与 RESEARCH-tech §2.1 一致）：它没有写动作，四段是同一看板的四个视图；用 `action` 会让「看」被误建模成「做」。

```json
{
  "name": "study_status",
  "description": "看板与轨迹：overview 三段（上次停在哪/现在可以做什么/别处还有什么）、subject 单科详情、reviews 今天到期的卡、trail 只陈述的轨迹。不报到期总数、不给百分比（冲刺覆盖率除外）、不评价中断。",
  "parameters": {
    "type": "object",
    "required": ["section"],
    "properties": {
      "section": { "type": "string", "enum": ["overview", "subject", "reviews", "trail"] },
      "subject": { "type": "string" },
      "limit": { "type": "integer", "default": 30 },
      "view": { "type": "string", "enum": ["today", "span", "milestones"], "default": "today" },
      "days": { "type": "integer", "default": 7 }
    }
  }
}
```

**section 必填语义**：overview 无；subject 需 `subject`（缺 → `STUDY_E_SUBJECT_REQUIRED`）；reviews 阶段 1–2 需 `subject`，阶段 3 起可省（省则跨活跃学科，见 §13.3）；trail 无（可选 subject）；非法段 → `STUDY_E_SECTION_UNKNOWN`。

> **阶段 3 增量（以 §13.3 为准）**：`reviews` 的 `subject` 改为可选（省略时跨活跃学科汇总）；只报本批 `remaining`，不报 backlog/总数；`subject` 增加 `materials` 时效列表，`trail` 与 `study_map.trail` 同源。

**返回 `data`**：

- overview：`{section:'overview', sections: {resume: ResumeLine[], ready: ReadyLine[], elsewhere: ElsewhereLine[]}, subjects: SubjectSummary[], warnings: string[]}`
- subject：`{section:'subject', subject, units: UnitLine[], progress: Progress, resume: ResumeLine|null, noteCoverage: {covered, missing}}`
- reviews：`{section:'reviews', today: CardLine[], queueDate: string|null, limit: number}`（**无 backlog 字段**）
- trail：`{section:'trail', view, groups: Array<{label: string, lines: string[]}>}`

`ResumeLine = {subject, title, unit, unitTitle, step, lastLine, rev, minutes, when}`；`when` 用 `今天/昨天/11-28`，**不出现「N 天没学」**。`ReadyLine = {subject, title, unit, unitTitle, minutes, reason}`。`ElsewhereLine = {subject, title, stance, lastTouchedAt}`。**overview 的 ready 首项与 subject 页的下一单元推荐（如有）必须调用 `firstReadyIncomplete(units)`，与 `session close` 非 passed 分支同源；正文只渲染 `unitTitle`，同名用 `displayUnitTitle`，不出现内部 id。**

**返回 `text` 形态**：overview 三段标题逐字如下（无内容也保留标题，写「（还没有）」）：

```text
上次停在哪
逻辑学 · 论证 · 停在「如果 P 那么 Q 的否定是……」

现在可以做什么
- 开一节 25 分钟：从「论证」接着讲
- 复习 4 张卡

别处还有什么
- 概率论 · explore · 上次 11-28
```

**错误码**：`SECTION_UNKNOWN`、`SUBJECT_REQUIRED`、`SUBJECT_NOT_FOUND`、`LEGACY_DATA`、`PATH_TRAVERSAL`。

---

### 2.3 `study_session`

```json
{
  "name": "study_session",
  "description": "一次学习的闭环：open 定落点与时长、note 写便签、explain 费曼讲解（追问≤3，退化出轻题，做完问还有没有不懂的）、chat 板块复盘、close 写游标并收尾。不排程；单次时长必须由用户现场给，缺了抛 STUDY_E_MINUTES_REQUIRED 并先问，绝不沿用上次。",
  "parameters": {
    "type": "object",
    "required": ["action", "subject"],
    "properties": {
      "action": { "type": "string", "enum": ["open", "note", "explain", "chat", "close"] },
      "subject": { "type": "string" },
      "unit": { "type": "string", "description": "本次便签归属单元；只用于 note.md 的 ## 分节" },
      "minutes": { "type": "integer" },
      "continue": { "type": "boolean", "default": true },
      "positioning": { "type": "string" },
      "points": { "type": "array", "items": { "type": "string" } },
      "recallCue": { "type": "string" },
      "unclear": { "type": "array", "items": { "type": "string" } },
      "skippedConcepts": { "type": "array", "items": { "type": "string" } },
      "quote": { "type": "string" },
      "mode": { "type": "string", "enum": ["probe", "finish", "degrade"], "default": "probe" },
      "reaction": { "type": "string", "enum": ["jargon", "jump", "counterexample"] },
      "question": { "type": "string" },
      "transcript": { "type": "string" },
      "audience": { "type": "string", "enum": ["lay", "semi", "hostile"], "default": "lay" },
      "verdict": { "type": "string", "enum": ["passed", "partial", "failed"] },
      "unclearAnswer": { "type": "string" },
      "sectionId": { "type": "string" },
      "sectionTitle": { "type": "string" },
      "thread": { "type": "string" },
      "connections": { "type": "array", "items": { "type": "string" } },
      "deepPoint": { "type": "string" },
      "openQuestion": { "type": "string" },
      "sessionId": { "type": "string", "description": "close 可省：缺省时锁内取 resume.sessionId，已收尾则用 lastClose.sessionId 反推；无会话则 STUDY_E_INPUT_INVALID" },
      "expectedRev": { "type": "integer" },
      "unitVerdict": { "type": "string", "enum": ["passed", "partial", "failed", "none"] },
      "lastLine": { "type": "string" },
      "nextUnit": { "type": "string" },
      "step": { "type": "string", "enum": ["locate", "read", "explain", "quiz", "note", "chat", "close"] },
      "summary": { "type": "string" }
    }
  }
}
```

**action 必填**：

| action | 必填 | 可选 |
|---|---|---|
| open | subject, minutes | unit, continue |
| note | subject, positioning, points≥1 | unit, recallCue, unclear, skippedConcepts, quote |
| explain | subject, unit, mode | reaction（probe 必填）, question（probe 必填）, transcript, audience, verdict（finish 必填）, unclearAnswer |
| chat | subject, sectionId, sectionTitle | thread, connections, deepPoint, openQuestion |
| close | subject | sessionId（可省；缺省取 `resume.sessionId`/`lastClose.sessionId`）, expectedRev, unitVerdict, lastLine, nextUnit, step, summary, minutes |

**返回 `data`**：

- open：`{sessionId, rev, minutes, resumeSource: 'checkup'|'pre-write', checkupRequired: boolean, resume: {unit, step, lastLine}|null, unit: {id,title,minutes,path}|null, plan: PlanItem[], cards: {count, minutes}, notePath, unitDocPath, content: string}`
  - `minutes` 缺失/非 5–120 整数 → 抛 `MINUTES_REQUIRED` / `MINUTES_RANGE`，不写任何文件。
  - `checkupRequired:true` 时：`sessionId:null`，不写 resume；`content` 是体检说明；`resumeSource:'checkup'`。正常开节 `resumeSource:'pre-write'`。
- note：`{file, written: boolean, missingConcepts: string[], covered: string[], rev}`
- explain probe：`{probeCount, remaining, mustRestate, question, reaction, rev}`
- explain degrade：`{degraded: true, probeCount, quizMode: 'degrade', instruction, rev}`
- explain finish：`{version, file, verdict, audience, degraded, probes, askUnclear, askUnclearReason: 'degraded'|'verdict'|'confirm'|null, unclearAnswer: string|null, recorded: boolean, rev}`
  - `unclearAnswer` 非空 → `askUnclear:false, askUnclearReason:null, recorded:true`，正文记下答案；为空 → `askUnclear:true, recorded:false`，正文才追问。
- chat：`{file, points: number, appended: boolean}`
- close：`{closed: true, idempotent: boolean, sessionId, rev, next: {unit, step}, nextUnitTitle, warnings: string[], journalLine: string|null, journalWriteFailed: boolean}`

**返回 `text` 形态**：

- open 正常：

```text
今天 25 分钟 · 逻辑学 · 从「论证」接着
上次停在：「如果 P 那么 Q 的否定是……」
今天这样安排：
1. 复习 3 张卡（2 分钟）
2. 论证（20 分钟）
3. 收尾（3 分钟）
先读这一节，还是先讲给我听？
```

- open 缺 minutes（错误消息，不返回 data）：`先定一下今天学多久：5–120 分钟，你说个数字。\n上次你是 25 分钟。`（没上次则第二行改为 `没有上次的记录，这次你定。`）
- open 时已有未收尾 session（`resume.status==='open'` 且 `resume.sessionId !== 新 sessionId`）：正文在首行后多一行 `上一节还没收尾，先接着来；要收尾就说「停」。`
- open `checkupRequired`：`有 8 天没碰了，先做体检题（有几个单元就出几道，最多 3 道），看看从哪儿接。\n做完不用怕错，旧笔记都留着。`
- note：`便签已写进 note.md（第 2 节）。\n「联结词」还没写进去——要现在补一句，还是先跳过？`
- explain probe：`你刚才说「蕴涵」，这个词我没跟上——能换成你自己的话再说一遍吗？\n（第 1/3 次追问）`
- explain 第 3 次：`三次追问到这儿，不追了。换一道轻题，做完告诉我还有没有不懂的地方。`
- explain degrade：`这块先不追了，换一道轻题：\n……\n做完告诉我，还有没有不懂的地方。`
- explain finish（有非空 `unclearAnswer`）：`这遍讲通了，存到 v2。\n记下了：<答案>。`
- explain finish（缺 `unclearAnswer`）：`这遍讲通了，存到 v2。\n还有没有不懂的地方？`
- chat：`复盘写进 review/论证.md 了。留了一个开放问题：……`
- close：`这节先到这儿。下次从「论证」的「讲给我听」接着。`
  - `「论证」`必须由 `displayUnitTitle` 生成，不出现 `u1`/`p3`；`unitVerdict!=='passed'` 且传入的 `nextUnit` 被忽略时，`warnings` 只含标题，不含 id。

**错误码**：`SUBJECT_NOT_FOUND`、`UNIT_NOT_FOUND`、`ARCHIVED`、`MINUTES_REQUIRED`、`MINUTES_RANGE`、`EXPLAIN_MAX_PROBES`、`NOTE_INCOMPLETE`、`CONCURRENT_WRITE`、`LEGACY_DATA`、`SECTION_UNKNOWN`、`PATH_TRAVERSAL`、`INPUT_INVALID`。

---

### 2.4 `study_quiz`

```json
{
  "name": "study_quiz",
  "description": "出题、批改、体检：ask 记录这一轮问题（题目由模型给，插件只验数量/单元/模式并记轮次）、grade 记录结果并落复习卡、checkup 抽样 3–5 个单元（候选不足按实际数量）。同一天同一学科最多两轮；第三轮需用户主动要并传 override:true，否则 STUDY_E_TWO_ROUNDS_SAME_DAY。不给分数/正确率。",
  "parameters": {
    "type": "object",
    "required": ["action", "subject"],
    "properties": {
      "action": { "type": "string", "enum": ["ask", "grade", "checkup"] },
      "subject": { "type": "string" },
      "unit": { "type": "string" },
      "mode": { "type": "string", "enum": ["normal", "degrade", "checkup"], "default": "normal" },
      "questions": {
        "type": "array",
        "description": "ask 必填；grade 可选：补题面与单元，用于错题落卡",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["id", "prompt"],
          "properties": {
            "id": { "type": "string" },
            "prompt": { "type": "string" },
            "kind": { "type": "string", "enum": ["recall", "apply", "explain"] },
            "unit": { "type": "string" }
          }
        }
      },
      "results": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["id", "correct"],
          "properties": {
            "id": { "type": "string" },
            "correct": { "type": "boolean" },
            "note": { "type": "string" }
          }
        }
      },
      "count": { "type": "integer", "default": 3 },
      "override": { "type": "boolean", "default": false }
    }
  }
}
```

**action 必填**：

| action | 必填 | 可选 |
|---|---|---|
| ask | subject, questions≥1 | unit, mode, override=false |
| grade | subject, results≥1 | unit, mode, questions[] |
| checkup | subject | count |

`override` 只在 `ask` 且同日已两轮时生效：`false`/缺省 → `STUDY_E_TWO_ROUNDS_SAME_DAY`（DESIGN §14.2「除非用户主动要」；同日第三轮的旧码已从 SPEC 词表整行删除，运行时不抛）；`true` → 放行并记 `payload.override=true`，`remainingRounds=0`。

`grade` 的 `questions[]` 可选：只带 `results` 时，错题落卡单元按 `questions[i].unit` → `args.unit` → `resume.unit` → `units[0].id` 兜底（题目单元优先，其次当前游标，最后第一节）；如果连题目都没带，就按 `results[i].note`/id 造题面。没有这条兜底，`grade` 会一张卡都落不下。

**返回 `data`**：

- ask：`{round, remainingRounds, mode, questions: [{id,prompt,unit}], mustSwitchTo: 'explain'|'chat'|null, overrideApplied: boolean}`
- grade：`{correct, total, mode, disposition: 'pass'|'partial'|'fail'|null, askUnclear: boolean, correctIds: string[], wrongIds: string[], cardsCreated: string[], suggestSwitchTo: 'explain'|null}`
- checkup：`{units: Array<{id,title,concepts}>, topics: string[], count}`（`count` 是实际抽样数；候选不足 3 时小于 3）

**返回 `text` 形态**：

- ask：`这轮记下了：2 道题（今天第 1 轮，还剩 1 轮）。`
- grade normal：`有两处要回头看。\n错的记下来了，下次开节先复习。`（**对/错题数都不报**，也不出现「正确率 50%」）
- grade degrade：`这道过了。\n做完这道，还有没有不懂的地方？`
- grade checkup：`体检结果：有一处还模糊。\n回「论证」把要点重讲 10 分钟，旧笔记都留着。`
- checkup：`先看这 N 块（N 为实际抽样数）：\n- 命题\n- 论证\n- 真值表\n每块我出一道，凭印象答。`

**错误码**：`SUBJECT_NOT_FOUND`、`UNIT_NOT_FOUND`、`ARCHIVED`、`TWO_ROUNDS_SAME_DAY`（已入 SPEC，见 SPEC.md:180）、`LEGACY_DATA`、`PATH_TRAVERSAL`。

---

### 2.5 `study_review`

```json
{
  "name": "study_review",
  "description": "复习：due 取今天到期的卡（调用方显式给 minutes 才按时间节流；没给只取上限 12 张，不追问、不猜时长）、submit 记通过/没过、skip 跳过（不追问、不评价、只写 journal）。",
  "parameters": {
    "type": "object",
    "required": ["action", "subject"],
    "properties": {
      "action": { "type": "string", "enum": ["due", "submit", "skip"] },
      "subject": { "type": "string" },
      "minutes": { "type": "integer" },
      "cardId": { "type": "string" },
      "result": { "type": "string", "enum": ["pass", "fail"] }
    }
  }
}
```

**action 必填**：due：subject（可选 minutes）；submit：subject, cardId, result；skip：subject, cardId。

**返回 `data`**：

- due：`{today: CardLine[], queueDate: string, limit: number, minutes: number|null, remaining: number, remainingMinutes: number}`（**无 backlog 计数**；`remaining` 是本批剩余张数，不是积压总数；`remainingMinutes = remaining===0 ? 0 : ceil(remaining * 1.2)`）
- submit：`{cardId, due, intervalDays, remaining, idempotent: boolean}`
- skip：`{cardId, skipped: true, nextDue, remaining}`

**返回 `text` 形态**：

- due：`今天 4 张卡：\n1. ……\n做完一张说一声。`（允许报「今天 N 张卡」；`N` 是本批张数，不是积压总数。未给 minutes 时取上限 12 张，**不追问时长**）
- submit：`这张过了，5 天后再见。\n还剩 2 张。`（`remaining` 是本批剩余张数，不是积压总数）
- skip：`跳过了。`

**错误码**：`SUBJECT_NOT_FOUND`、`ARCHIVED`、`UNIT_NOT_FOUND`（卡的单元已不存在时按学科处理，不单独报）、`MINUTES_RANGE`、`CONCURRENT_WRITE`、`LEGACY_DATA`。

---

### 2.6 `study_materials`

```json
{
  "name": "study_materials",
  "description": "材料与出处：add 记一条、cite 标已读并记位置、touch 重新核对时效。法规 6 个月、教材 5 年，过期只提示不拦。",
  "parameters": {
    "type": "object",
    "required": ["action", "subject"],
    "properties": {
      "action": { "type": "string", "enum": ["add", "cite", "touch"] },
      "subject": { "type": "string" },
      "materialId": { "type": "string" },
      "title": { "type": "string" },
      "kind": { "type": "string", "enum": ["regulation", "book", "paper", "course", "article", "other"] },
      "where": { "type": "string" },
      "url": { "type": "string" },
      "note": { "type": "string" },
      "freshness": { "type": "string", "enum": ["none", "6m", "5y"], "description": "缺省按 kind 推导：regulation→6m，book→5y，其余 none" },
      "unitId": { "type": "string", "description": "cite 必填；单元必须存在" },
      "readTo": { "type": "string", "description": "cite 必填；读到哪，≤200 字" },
      "locator": { "type": "string", "description": "兼容旧名；有 readTo 时忽略，无 readTo 时映射为 readTo" },
      "status": { "type": "string", "enum": ["unread", "read", "used"], "default": "read" }
    }
  }
}
```

**action 必填**：add：subject, title, kind（新建时必填；同 title 已存在可省；materialId 可选，自动生成）；cite：subject, materialId（可选 locator/status）；touch：subject, materialId。

> **阶段 3 增量（以 §13.1 为准）**：材料从 `subject.json.materials` 拆到独立 `subjects/<id>/materials.json`；工具仍只有 add/cite/touch，`list` 由 `study_status.subject` 输出；`touch` 材料不存在用 `STUDY_E_TOUCH_MATERIAL_MISSING`，不新增码；`locator` 映射 `readTo`，`status` 仅兼容读取。

**journal**：add/cite/touch 成功后各追加一条 `资料`，payload `{op:'add'|'cite'|'touch', materialId}`；写材料主数据后追加，追加失败按 §5.4 处理。

**返回 `data`**：`{material: Material, created: boolean, expired: boolean}`（阶段 3；`created` 仅 add 新建为 true）。

**返回 `text` 形态**：

- add：`记下了：《民法典》第 148 条（法规）。该核一下了。`
- cite：`已标为读过。这条法规该核一下了。`
- touch：`已更新核对时间。`

**错误码**：`SUBJECT_NOT_FOUND`、`ARCHIVED`、`NOTE_INCOMPLETE`、`SECTION_UNKNOWN`、`CONCURRENT_WRITE`、`LEGACY_DATA`、`PATH_TRAVERSAL`、`STUDY_E_TOUCH_MATERIAL_MISSING`（阶段 3，§13.1）、`STUDY_E_INPUT_INVALID`（阶段 3，缺 title/readTo 等）。

---

### 2.7 `study_map`

```json
{
  "name": "study_map",
  "description": "概念图与轨迹：graph 从课纲/便签/讲解/台账派生（节点是概念、容器是单元，四状态，80 节点上限，可出 tree/Mermaid），trail 与 study_status.trail 同源，export 汇总为 export.md（已存在需 force）。",
  "parameters": {
    "type": "object",
    "required": ["action"],
    "properties": {
      "action": { "type": "string", "enum": ["graph", "trail", "export"] },
      "subject": { "type": "string" },
      "format": { "type": "string", "enum": ["tree", "mermaid"], "default": "tree" },
      "includeCross": { "type": "boolean", "default": false },
      "maxNodes": { "type": "integer", "default": 80, "description": "10–80；>80 钳到 80 并 warning" },
      "view": { "type": "string", "enum": ["today", "span", "milestones"], "default": "today" },
      "days": { "type": "integer", "default": 7 },
      "force": { "type": "boolean", "default": false }
    }
  }
}
```

**action 必填**：graph：subject；trail：无；export：无。

> **阶段 3 增量（以 §13.2 为准）**：`graph` 首次/失配/损坏时重建并写回 `subjects/<id>/knowledge.json`（形状以 §2.1 为准），命中直接用；节点/边只在本学科内，`includeCross` 兼容保留但忽略；`path` 返回 `subjects/<id>/knowledge.json`（相对数据根）；`trail` 与 `status.trail` 同源；`export` 的用户原话按 QA-2 引语口径。

**返回 `data`**：

- graph：`{nodes: Node[], edges: Edge[], truncated: boolean, dropped: number, rendered: string, path: 'subjects/<id>/knowledge.json', cached: boolean}`
- trail：同 `status.trail`。
- export：`{written: true, path: 'export.md', bytes: number, subjects: number}`

**返回 `text` 形态**：

- tree：`逻辑学 · 概念图（12 个节点）\n- 命题 [没碰]\n  - 真值 [学过]\n- 论证 [已讲通]`
- mermaid：三反引号 `mermaid` 代码块 + 图；标签已转义。
- graph 超限：`逻辑学 · 概念图（80 个节点，还有 6 个没画）`。
- export：`已写到 export.md（12 KB，3 个学科）。`
- export 已存在但被手改（错误消息）：`export.md 被改过，没覆盖。\n确认要覆盖就带 force:true 再调一次。`

**错误码**：`SUBJECT_NOT_FOUND`、`LEGACY_DATA`、`EXPORT_CONFLICT`、`SECTION_UNKNOWN`（format 非法）、`CONCURRENT_WRITE`、`PATH_TRAVERSAL`。

---

## 3. 数据模型

### 3.1 通用规则

- 所有 JSON 文件 UTF-8、LF、末尾一个换行；2 空格缩进；`schemaVersion: 2` 存在于每个 JSON 根（journal 行不带）。
- 时间：`nowIso()` 本地偏移（`+08:00`）；日期字段 `YYYY-MM-DD` 本地日历。
- ID：`^[a-z0-9][a-z0-9-]{0,39}$`；单元 id 在学科内唯一；卡 id `card-<8hex>`；session id `s-<8hex>`。
- 所有数组保持插入序（不排序）；`topoSort` 只在读取时计算，不落盘。
- 未知字段：读时丢弃（白名单重建对象），并产生 warning；写时只写白名单。**不把未知字段原样回写**（避免旧字段复活）。

### 3.2 `index.json`（学科目录，唯一索引）

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `schemaVersion` | integer | 是 | 2 | — | 版本闸 |
| `rev` | integer | 是 | ≥0 | 0 | 每次保存 +1；用于并发期望 |
| `updatedAt` | string | 是 | ISO 本地偏移 | — | 最后写时间 |
| `subjects` | array | 是 | — | `[]` | 目录项，按创建序 |
| `subjects[].id` | string | 是 | ID | — | 主键 |
| `subjects[].title` | string | 是 | ≤120 | — | 改名时同步 |
| `subjects[].createdAt` | string | 是 | ISO | — | 创建时间 |
| `subjects[].lastTouchedAt` | string | 是 | ISO | `createdAt` | 最近一次写该学科（open/note/explain/close 都更新）；overview 用 |
| `exportHash` | string\|null | 否 | sha256 hex | `null` | 上次 `export.md` 的内容哈希；用于区分「自己写的」与「用户手改」 |

> **设计说明**：`stance/status` 不复制进 index（读 subject.json），但 `lastTouchedAt` 为 B10 要求的看板字段保留在 index，并与 subject 在同一根锁事务内更新；`title` 改名时两处同步。index 不存 goal/进度。
>
> **B10 兼容读取**：`schemaVersion:2` 但缺 `lastTouchedAt` 的旧 index（B10 之前的半成品），`readIndex` 用 `subjects[i].lastTouchedAt ?? subjects[i].createdAt` 补齐并给 `INDEX_FIELD_DEFAULTED` warning；下一次任何写事务把补齐值原子写回。该回退只针对 index 的展示字段，不放宽 `schemaVersion` 闸门。

最小样例：

```json
{
  "schemaVersion": 2,
  "rev": 3,
  "updatedAt": "2026-12-04T05:19:35+08:00",
  "subjects": [
    { "id": "logic", "title": "逻辑学", "createdAt": "2026-12-01T20:10:00+08:00", "lastTouchedAt": "2026-12-04T20:36:00+08:00" }
  ]
}
```

### 3.3 `subjects/<id>/subject.json`

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `schemaVersion` | integer | 是 | 2 | — | |
| `id` | string | 是 | ID | — | 与目录名一致 |
| `title` | string | 是 | 1–120 | — | |
| `stance` | string | 是 | explore/build/sprint | build | scaffold 推断或显式 |
| `status` | string | 是 | active/archived | active | 归档只改这里 |
| `goal` | string | 是 | ≤500 | `''` | 为什么学 |
| `baseline` | string | 是 | ≤500 | `''` | 现在会什么 |
| `evidence` | string[] | 是 | 0–8 条，每条 ≤200 | `[]` | 要交的东西/证据 |
| `deadline` | string\|null | 是 | 日期 | `null` | sprint 必填（校验时） |
| `frozen` | boolean | 是 | — | `false` | sprint 列全后 true |
| `tone` | string | 是 | peer/mentor/neutral | `peer` | 只影响措辞 |
| `checkupAfterDays` | integer | 是 | 1–365 | 7 | 学科级覆盖 |
| `materials` | array | 是 | — | `[]` | Material 内嵌 |
| `quiz` | object | 是 | `{date,rounds}` | `{date:'',rounds:0}` | 当天轮次 |
| `lastStudiedAt` | string\|null | 是 | ISO | `null` | 最近一次真正学（open/close/note/explain 更新）；体检 7 天闸门用 |
| `createdAt` | string | 是 | ISO | — | |
| `updatedAt` | string | 是 | ISO | — | |
| `rev` | integer | 是 | ≥0 | 0 | CAS |

`Material`：

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `id` | string | 是 | ID | `mat-<8hex>` | 学科内唯一 |
| `title` | string | 是 | 1–200 | — | |
| `kind` | string | 是 | regulation/book/paper/course/article/other | — | 决定时效 |
| `where` | string | 是 | ≤200 | `''` | 书/课/第几章 |
| `url` | string | 是 | ≤500 | `''` | 可空；不校验可达性 |
| `note` | string | 是 | ≤500 | `''` | |
| `addedAt` | string | 是 | ISO | — | |
| `touchedAt` | string | 是 | ISO | — | 最近核对 |
| `status` | string | 是 | unread/read/used | `unread` | |
| `freshness` | string | 是 | none/6m/5y | 按 kind | regulation→6m，book→5y，其余 none |
| `locator` | string | 是 | ≤200 | `''` | 页码/条文 |
| `expiresAt` | string\|null | 是 | 日期 | 按 kind | 过期只提示 |

最小样例：

```json
{
  "schemaVersion": 2,
  "id": "logic",
  "title": "逻辑学",
  "stance": "build",
  "status": "active",
  "goal": "能看懂论证结构，写出不跳步的证明",
  "baseline": "知道命题、真假，没系统学过",
  "evidence": [],
  "deadline": null,
  "frozen": false,
  "tone": "peer",
  "checkupAfterDays": 7,
  "materials": [
    { "id": "mat-a1b2c3d4", "title": "逻辑学导论", "kind": "book", "where": "第 2 章", "url": "", "note": "", "addedAt": "2026-12-01T20:12:00+08:00", "touchedAt": "2026-12-01T20:12:00+08:00", "status": "read", "freshness": "5y", "locator": "pp. 31–48", "expiresAt": "2031-12-01" }
  ],
  "quiz": { "date": "", "rounds": 0 },
  "lastStudiedAt": "2026-12-04T20:36:00+08:00",
  "createdAt": "2026-12-01T20:10:00+08:00",
  "updatedAt": "2026-12-04T05:19:35+08:00",
  "rev": 5
}
```

### 3.4 `subjects/<id>/units.json`

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `schemaVersion` | integer | 是 | 2 | — | |
| `rev` | integer | 是 | ≥0 | — | 每次保存 +1 |
| `updatedAt` | string | 是 | ISO | — | |
| `units` | array | 是 | — | `[]` | 顺序=创建序 |
| `units[].id` | string | 是 | ID | — | 学科内唯一 |
| `units[].title` | string | 是 | 1–120 | — | |
| `units[].kind` | string | 是 | 1–20 字 | `learn` | 自由标签（讲/读/练/记/做…） |
| `units[].block` | string | 是 | ≤60 | `''` | 所属板块；空=未分板块 |
| `units[].minutes` | integer | 是 | 10–60 | 25 | 只是估算，不是排程 |
| `units[].dependsOn` | string[] | 是 | 单元 id | `[]` | 缺失→DEP_MISSING；环→DEP_CYCLE |
| `units[].concepts` | string[] | 是 | ≤12，去重 | `[]` | 概念节点来源 |
| `units[].criteria` | string | 是 | ≤200 | `''` | 怎么算过；空→warning |
| `units[].hasOutput` | boolean | 是 | — | `false` | 产出单元 |
| `units[].materials` | string[] | 是 | 材料 id | `[]` | 引用 subject.materials |
| `units[].status` | string | 是 | todo/doing/done/skipped | `todo` | |
| `units[].createdAt` | string | 是 | ISO | — | |
| `units[].updatedAt` | string | 是 | ISO | — | |

最小样例：

```json
{
  "schemaVersion": 2,
  "rev": 4,
  "updatedAt": "2026-12-04T05:19:35+08:00",
  "units": [
    {
      "id": "proposition",
      "title": "命题是什么",
      "kind": "讲",
      "block": "基础",
      "minutes": 20,
      "dependsOn": [],
      "concepts": ["命题", "真值"],
      "criteria": "能用自己的话区分命题与句子",
      "hasOutput": false,
      "materials": ["mat-a1b2c3d4"],
      "status": "done",
      "createdAt": "2026-12-01T20:15:00+08:00",
      "updatedAt": "2026-12-02T21:00:00+08:00"
    }
  ]
}
```

### 3.5 `subjects/<id>/resume.json`（游标 + 开节状态）

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `schemaVersion` | integer | 是 | 2 | — | |
| `rev` | integer | 是 | ≥0 | 0 | close 的 CAS 依据 |
| `sessionId` | string\|null | 是 | `s-<8hex>` | `null` | |
| `unit` | string\|null | 是 | 单元 id | `null` | 下次从哪节接 |
| `step` | string | 是 | locate/read/explain/quiz/note/chat/close/closed | `locate` | 下次从哪步接 |
| `lastLine` | string | 是 | ≤500 | `''` | 用户原话卡点 |
| `minutes` | integer | 是 | 5–120 | `0` | 上次实际时长；0=没有 |
| `status` | string | 是 | open/closed | `closed` | |
| `plan` | array | 是 | PlanItem | `[]` | 本次计划快照 |
| `openedAt` | string\|null | 是 | ISO | `null` | |
| `closedAt` | string\|null | 是 | ISO | `null` | |
| `lastClose` | object\|null | 是 | 见下 | `null` | 幂等依据 |
| `explain` | object\|null | 是 | 见下 | `null` | 费曼状态机 |
| `checkup` | object\|null | 是 | `{date,required,disposition:'pass'\|'partial'\|'fail'\|null}` | `null` | 最近体检 |

`PlanItem = {unitId: string|null, title: string, minutes: integer, partial: boolean, kind: 'review'|'unit'|'close'}`。
`lastClose = {sessionId, key, at, resultRev, summary, unitVerdict, nextUnit, nextUnitTitle, next: {unit, step}, warnings: string[], journalLine: string|null}`。
`explain = {unit, probeCount: 0–3, active: boolean, mustRestate: boolean, degraded: boolean, lastReaction: string|null, pendingUnclear: boolean, updatedAt}`。

最小样例：

```json
{
  "schemaVersion": 2,
  "rev": 8,
  "sessionId": "s-7f3a1c2e",
  "unit": "argument",
  "step": "explain",
  "lastLine": "如果 P 那么 Q 的否定是……",
  "minutes": 25,
  "status": "closed",
  "plan": [
    { "unitId": null, "title": "复习 3 张卡", "minutes": 2, "partial": false, "kind": "review" },
    { "unitId": "argument", "title": "论证", "minutes": 20, "partial": false, "kind": "unit" },
    { "unitId": null, "title": "收尾", "minutes": 0, "partial": false, "kind": "close" }
  ],
  "openedAt": "2026-12-04T20:10:00+08:00",
  "closedAt": "2026-12-04T20:36:00+08:00",
  "lastClose": { "sessionId": "s-7f3a1c2e", "key": "close:s-7f3a1c2e:9f2c…", "at": "2026-12-04T20:36:00+08:00", "resultRev": 8, "summary": "讲了一遍论证", "unitVerdict": "partial", "nextUnit": "argument", "nextUnitTitle": "论证", "next": { "unit": "argument", "step": "explain" }, "warnings": [], "journalLine": "这节先到这儿。下次从「论证」的「讲给我听」接着。" },
  "explain": { "unit": "argument", "probeCount": 2, "active": false, "mustRestate": false, "degraded": false, "lastReaction": "jump", "pendingUnclear": false, "updatedAt": "2026-12-04T20:30:00+08:00" },
  "checkup": { "date": "2026-11-30", "required": true, "disposition": "partial" }
}
```

### 3.6 `subjects/<id>/cards.json`

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `schemaVersion` | integer | 是 | 2 | — | |
| `rev` | integer | 是 | ≥0 | — | |
| `cards` | array | 是 | — | `[]` | |
| `cards[].id` | string | 是 | `card-<8hex>` | — | 主键 |
| `cards[].unitId` | string | 是 | 单元 id | — | 单元删了也保留，展示时降级 |
| `cards[].concept` | string | 是 | ≤80 | — | 去重键（unitId+concept） |
| `cards[].prompt` | string | 是 | ≤300 | — | 正面 |
| `cards[].answer` | string | 是 | ≤500 | — | 背面 |
| `cards[].source` | string | 是 | quiz/explain/checkup/manual | — | |
| `cards[].due` | string | 是 | 日期 | — | |
| `cards[].intervalDays` | integer | 是 | 1–180 | 1 | |
| `cards[].lapses` | integer | 是 | ≥0 | 0 | |
| `cards[].createdAt` | string | 是 | ISO | — | |
| `cards[].lastReviewedAt` | string\|null | 是 | 日期 | `null` | |
| `cards[].lastResult` | string\|null | 是 | pass/fail/skip/null | `null` | 同日同结果幂等键的一半 |
| `cards[].skippedOn` | string\|null | 是 | 日期 | `null` | 当天跳过不再出 |
| `cards[].retired` | boolean | 是 | — | `false` | 不再出 |
| `queue` | object\|null | 是 | 见下 | `null` | 今天挑卡结果 |

`queue = {date: string, minutes: integer|null, today: string[], backlog: string[]}`；`today`/`backlog` 只存卡 id；`backlog` 只用于下次同日重算，**不通过工具返回总数**；`minutes:null` 表示本次 due 未给时长（只取 12 张）。

最小样例：

```json
{
  "schemaVersion": 2,
  "rev": 2,
  "cards": [
    {
      "id": "card-1a2b3c4d",
      "unitId": "argument",
      "concept": "蕴涵",
      "prompt": "「如果 P 那么 Q」在 P 假时是真还是假？",
      "answer": "真。蕴涵只在 P 真 Q 假时为假。",
      "source": "quiz",
      "due": "2026-12-05",
      "intervalDays": 1,
      "lapses": 1,
      "createdAt": "2026-12-04T20:30:00+08:00",
      "lastReviewedAt": null,
      "lastResult": null,
      "skippedOn": null,
      "retired": false
    }
  ],
  "queue": { "date": "2026-12-04", "minutes": 25, "today": ["card-1a2b3c4d"], "backlog": [] }
}
```

### 3.7 `subjects/<id>/knowledge.json`（纯派生缓存，唯一形状）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schemaVersion` | integer | 是 | 2 |
| `generatedAt` | string\|null | 是 | ISO 时间；未生成/缺失时为 `null` |
| `subject` | string | 是 | 学科 id |
| `sourceRev` | object | 是 | `{units:number, noteMtime:string\|null, explainCount:number, journalLines:number}`；`units` 取 `units.rev`，`noteMtime` 取 `note.md` mtime（无文件 null），`explainCount` 取该科 `explain/**/v*.md` 数，`journalLines` 取台账行数 |
| `nodes` | array | 是 | `{id,label,unit,state,subject?}`；`subject` 仅跨学科层；`state` 为 `solid\|shaky\|met\|unseen` |
| `edges` | array | 是 | `{from,to,kind:'within'\|'cross'}` |
| `truncated` | boolean | 是 | 是否超 80 节点上限 |
| `dropped` | integer | 是 | 被截断节点数，`0` 起 |

最小空缓存（scaffold 不写；首次读缺失时按此值内存初始化，首次 `map` 再落盘）：

```json
{
  "schemaVersion": 2,
  "generatedAt": null,
  "subject": "logic",
  "sourceRev": { "units": 0, "noteMtime": null, "explainCount": 0, "journalLines": 0 },
  "nodes": [],
  "edges": [],
  "truncated": false,
  "dropped": 0
}
```

删掉可重建；`sourceRev` 全等时 `graph` 可直接读缓存（缓存命中就直接用；journal 新增会改变 `journalLines`，从而失效）。**本节是 knowledge 形状的唯一权威；SPEC 只要求该文件存在，内部字段引用本节。**

### 3.8 `journal.jsonl`（追加台账）

**行信封**：

```json
{
  "at": "2026-12-04T20:36:00+08:00",
  "subject": "logic",
  "event": "收尾",
  "unit": "argument",
  "version": 2,
  "verdict": "partial",
  "file": "subjects/logic/explain/argument/v2.md",
  "payload": { "minutes": 25, "nextUnit": "argument" }
}
```

- `at/subject/event` 必填；`unit/version/verdict/file` 按事件可选；`payload` 必填（可为 `{}`）。
- 单行 ≤ 4 KiB；不写用户全文（只写摘要/路径）。
- 读取容错：坏行跳过，warning 计数；不重写、不截断（达到 5000 行只影响读取上限，不自动清理）。

**15 种事件（中文，唯一词表；SPEC R15 / TASKS 引用本表）**：

| event | 触发 | 顶层字段 | payload 关键字段 |
|---|---|---|---|
| `开节` | session open | subject, unit | `{minutes, plan:[{unitId,minutes}]}` |
| `记原话` | note 带 `quote` / close 带 `lastLine` 时另记一条 | subject, unit | `{quote, source:'note'\|'close'}` |
| `讲` | explain probe / degrade / finish | subject, unit, version?, verdict?, file? | `{op:'probe'\|'degrade'\|'finish', probeCount, reaction?, audience?, degraded?, unclearAnswer?}` |
| `聊` | chat | subject, unit | `{sectionId, points, hasOpenQuestion}` |
| `出题` | quiz ask | subject, unit | `{round, mode, questionIds, override:boolean}` |
| `批改` | quiz grade | subject, unit | `{correct, total, mode, disposition, wrongIds, cardsCreated}` |
| `体检` | quiz checkup | subject | `{count, units}` |
| `复习` | review due | subject | `{limit, minutes:number\|null, today:string[]}` |
| `提交` | review submit | subject | `{cardId, result:'pass'\|'fail', due, intervalDays}` |
| `跳过` | review skip | subject | `{cardId}`（**无 verdict**） |
| `便签` | session note | subject, unit, file | `{points, missingConcepts, skippedConcepts, covered}` |
| `资料` | materials add/cite/touch | subject | `{op:'add'\|'cite'\|'touch', materialId, kind?, freshness?}` |
| `升格` | curriculum scaffold / upsert / promote | subject | `{op:'scaffold'\|'upsert'\|'promote', from?, to?, added, updated, total, files?}` |
| `归档` | curriculum archive | subject | `{reason}` |
| `收尾` | session close | subject, unit | `{verdict, nextUnit, minutes, summary, idempotent}` |

- `study_map graph` / `export` 是**派生只读/导出**，不追加 journal（例外，见 §8 U3；SPEC R15 需同步这一例外）。
- 只有以上 15 个字符串可写入 `event`；`assertJournalEvent` 在追加前白名单校验，非法值抛 `STUDY_E_SECTION_UNKNOWN`（B6 映射，见 §2.0）。
- **payload 字段名以本表为唯一权威**：`复习` 用 `today: string[]`（与 `cards.queue.today` 同名同型），不用 `todayCount`；SPEC R15 的 payload 引用本表，pm 只需同步文字。
- `升格` 的 `files?: string[]` **只在纯补建时出现**（只缺文件、内容无变化，免确认但必须留痕补了哪些文件）；正常 scaffold/upsert/promote 不带此键。
- `出题` 的 `override:boolean` 必须每次出现（`false` 也写），用于留痕「用户坚持第三轮」；不能只写 `true` 时才带。
- 同一动作最多写两行：`note` 带 `quote` → `记原话` + `便签`；`close` 带 `lastLine` → `记原话` + `收尾`。

### 3.9 `note.md` / `units/<unit>.md` / `explain/<unit>/vN.md` / `review/<section>.md`

**`note.md`**（按单元/板块 `##` 分节，节内固定四个 `###` 标题；允许用户手改；解析只看 `##`/`###` 标题与 `- ` 行）：

```markdown
# 逻辑学 · 便签

## 论证

### 定位
在「论证」这一节，讲的是前提怎么推到结论。

### 要点
- 蕴涵只在 P 真 Q 假时为假。
- 否定的是整个「如果…那么…」。

### 什么时候想起它
写证明卡住的时候。

### 还没搞懂
- 充分条件和必要条件还是会绕。
```

**`units/<unit>.md`**（upsert 时生成骨架；只写「讲解稿 / 我的原话 / 练习 / 产出说明」，**不写便签**；便签统一在 `subject/note.md` 的 `## <单元>` 分节）。首行标题固定 `# <title>`，**不带 id/kind 前缀**；id 只出现在文件名与 frontmatter 字段里。

```markdown
# 论证

- 类型：讲
- 估算：20 分钟
- 算过：能用自己的话讲清前提与结论
- 概念：论证、前提、结论
- 依赖：proposition

## 讲解稿

## 我的原话

## 练习

## 产出说明
```

**`explain/<unit>/vN.md`**（首行 HTML 注释，正文原文，只增不改）：

```markdown
<!-- study-explain: {"version":2,"audience":"lay","probes":2,"verdict":"partial","degraded":false,"unclearAnswer":null,"createdAt":"2026-12-04T20:30:00+08:00"} -->
今天讲的是论证。前提是……
```

**`review/<section>.md`**（一板块一份；再次聊追加 `## YYYY-MM-DD` 小节）：

```markdown
# 论证 · 复盘

## 脉络
前提 → 结论；蕴涵是连接词。

## 连接
和「命题」那节的 truth table 是一回事。

## 深聊
反例：P 真 Q 假时整句为假。

## 开放问题
必要条件能不能反过来推？
```

### 3.10 `export.md`

由 `study_map export` 生成，覆盖用户可见文件；结构固定：

```markdown
# 学习台账
生成于 2026-12-04

## 逻辑学（build）
### 概况
为什么学：……
现在会：……
### 单元树
- 命题 [已讲通]
- 论证 [学过]
### 便签
> 你的原话：「……」
### 讲解与复盘
讲解 3 版；复盘 2 段。
### 材料
- 你的资料：「逻辑学导论」（book）
### 最近轨迹（最近 50 条）
- 12-04 学了 25 分钟
- 12-04 过了 4 张卡
```

每个学科固定 6 节（`概况`、`单元树`、`便签`、`讲解与复盘`、`材料`、`最近轨迹（最近 50 条）`）；空节写 `（还没有）`。阶段 3 以 §13.2.3 为准。

无百分比（sprint 除外）、无分数、无到期总数。

### 3.11 四状态派生伪代码（`knowledge.json`）

```text
stateOf(unit, entries):
  ex = entries where event == '讲' and unit == unit.id and payload.op == 'finish'
  lastPass = 最后一个 ex 且 verdict == 'passed' 的行号
  lastFail = 最后一个满足以下任一的行号：
      ex 且 verdict in {partial, failed}
      event == '批改' 且 unit 匹配 且 correct < total
      event == '提交' 且 unit 匹配 且 result == 'fail'
  if lastPass exists and (lastFail 不存在 or lastFail < lastPass): return 'solid'
  if lastFail exists and (lastPass 不存在 or lastPass < lastFail): return 'shaky'
  if unit.status in {doing, done}: return 'met'
  if entries has any of {便签, 讲, 出题, 批改, 提交} on unit: return 'met'
  return 'unseen'
```

优先级：`solid > shaky > met > unseen`（同一概念出现在多个单元时取最高，节点归第一个出现的单元）。`shaky` 是「讲通过但后来露出不稳，或复习/批改没过」，不是评分；`提交 fail` 与 `批改 correct<total` 都进 shaky，补上 S3 的缺口。

`deriveGraph`：

```text
1. nodes = []
2. for unit in topoSort(units):
     for concept in unit.concepts:
        nodes.push({id:'<subject>:<slug(concept)>', label:concept, unit:unit.id, state:stateOf(unit,entries)})
3. edges = 每个单元内相邻概念链：c[i] -> c[i+1]，kind='within'
4. if includeCross:
     对每个其他 active 学科，取 solid/met 节点；与当前学科 label 相同的节点连边 kind='cross'
     其他学科节点 id 加 `<subject>:` 前缀，并带 subject 字段；渲染为独立 subgraph
5. 去重（id 相同合并 state 取强）；自环丢弃
6. while nodes.length > maxNodes:
     优先删 state=='unseen' 且度数最小的节点；没有 unseen 再删 met；仍超则按拓扑序从尾部截断
     被删节点的边一并删；truncated=true
7. 返回 {nodes,edges,truncated}
```

### 3.12 数据规模上限（防御）

| 对象 | 上限 | 超限行为 |
|---|---|---|
| 学科数 | 50 | `scaffold` 拒绝（`UNITS_LIMIT`，提示先归档） |
| 单元/学科 | 200 | `upsert` 拒绝 |
| 概念/单元 | 12 | `UNITS_LIMIT` |
| 依赖/单元 | 20 | `UNITS_LIMIT` |
| 卡片/学科 | 500 | 新卡不再建，warning |
| 讲解版本/单元 | 200 | `finish` 拒绝并提示开新单元 |
| 图谱节点 | 80 | 截断 |
| journal 读取 | 5000 行 | 只读最近 5000 行，warning |
| 单行 journal | 4 KiB | 截断 `payload` 至 2 KiB + warning，不抛错 |

---

## 4. 三条核心流程

### 4.1 `study_session`：开场 → 定位 → 读/讲 → 检验 → 收尾

**open**

1. `assertSafeId(subject)`；`detectLegacy()`；读 `index.json`；学科不存在 → `SUBJECT_NOT_FOUND`；`status==='archived'` → `ARCHIVED`。
2. `withRootLock`：重读 `subject/units/resume/cards`。
3. 定 minutes（**必须由用户显式给，无默认、不沿用上次**）：
   - `args.minutes` 缺失/null → 抛 `MINUTES_REQUIRED`，message 带「先定一下今天学多久：5–120 分钟」；不建 session、不写任何文件。
   - 非整数或不在 5–120 → 抛 `MINUTES_RANGE`。
   - `resume.minutes` 仅用于 message 里提示「上次你是 25 分钟」，**绝不自动采用**。
   - 若已有未收尾 session（`resume.status==='open'` 且新 `sessionId` 与 `resume.sessionId` 不同）：正文首行后加一行 `上一节还没收尾，先接着来；要收尾就说「停」。`，`resumeSource` 仍为 `'pre-write'`。
4. 体检闸门：
   - `last = subject.lastStudiedAt ?? resume.closedAt`；`daysBetween(last, today) > subject.checkupAfterDays`。
   - 且 `resume.unit` 非空、该单元 `stateOf !== 'solid'`、`resume.checkup?.date !== today`。
   - 满足 → 返回成功 data `{checkupRequired:true, sessionId:null, resumeSource:'checkup', content:'先做体检题（有几个单元就出几道，最多 3 道）'}`；不写 resume。模型接着调 `study_quiz checkup`，再重新 `open`。
5. 选单元：`args.unit`（存在且有效）→ 用它；否则 `resume.unit` 未 done 且 `resume.step !== 'closed'` → 用它；否则 `readyUnits(units)[0]`；都没有 → `unit:null`，plan 只有复习/收尾，text 说「这一科都过了，要不要加一节？」。
6. 复习块：`dueCards = cards.cards.filter(due<=today && !retired && skippedOn!==today)`；`limit=cardLimit(minutes)`；`count=min(limit,dueCards.length)`；`reviewMinutes = count ? min(5, max(1, round(count*0.5))) : 0`。
7. `fitPlan(units, minutes, resume, dueCards)`：

   ```text
   remaining = minutes
   items = []
   if count > 0: items.push(review, reviewMinutes); remaining -= reviewMinutes
   if current unit and remaining >= 5:
       take = min(unit.minutes, remaining)
       items.push({unit, minutes: take, partial: take < unit.minutes})
       remaining -= take
   for next in topo order after current:
       if next.status == 'done' or remaining < 5: continue/stop
       take = min(next.minutes, remaining)
       items.push({unit: next, minutes: take, partial: take < next.minutes})
       remaining -= take
       if take < next.minutes: break
   items.push({kind:'close', minutes: remaining})  // 收尾不单独占时，remaining 并入最后一块？见下
   ```

   **收尾规则**：不单独扣时间；`close` 计划项只作提示，`minutes=0`，不参与总和。若剩余 ≥5 且没有下一单元，把剩余给当前单元（`partial=false` 但 minutes 加长）或留白；`totalMinutes = sum(items where kind!=='close') ≤ minutes`。
8. 写 `resume`：`status:'open'`、`sessionId`、`unit`、`step:'locate'`、`minutes`、`plan`、`openedAt`、`rev+1`；**重置 `explain:{unit,probeCount:0,active:true,mustRestate:false,degraded:false,lastReaction:null,pendingUnclear:false,updatedAt:now}`**（新 session 不继承上一节追问次数）；`journal.append('开节', ...)`。
9. 读内容：`units/<unit>.md`（不存在则用 `units.json` 字段现拼）、`note.md` 该单元段落；返回 `content`（原文，不截断超过 8 KiB 则截断并 warning）。
10. 返回 `rev`（新值）、`resumeSource:'pre-write'`、`plan`、`cards`、`notePath`、`unitDocPath`。

**note**

1. 校验 `unit`；`positioning` 非空、`points` 1–20 条且每条 ≤200 字，否则 `NOTE_INCOMPLETE`（B6 映射：输入不完整）。
2. 锁内读 subject/units/note.md（B7：便签只有一个落点，不读 unit doc 的便签段）。
3. 生成 Markdown：只写 `note.md`，按 `unit` 归入 `## <单元标题>` 分节；省略 unit 归 `## 未分单元`。分节内四段标题固定；`positioning` 覆盖「定位」段（保留其他段）；`points` 追加到「要点」（去重、每条一行）；`recallCue` 追加「什么时候想起它」；`unclear` 追加「还没搞懂」；`skippedConcepts` 从 missing 里排除。**不写 `units/<unit>.md`，不建 `notes/`**（DESIGN §13 只有 `subject/note.md`）。
4. 覆盖度：`concepts` 中每个概念，若在 `points + positioning` 文本中出现（大小写不敏感、整词/中文子串）→ covered；否则 missing，去掉 `skippedConcepts`。
5. 写 `resume`：`quote` 非空则 `lastLine=quote`；无论 quote 是否为空，`resume.rev+1`（B2：note 推进 rev，close 不能再用 open 时的 rev）。
6. `journal.append('便签', {file, payload:{points, missingConcepts, skippedConcepts, covered}})`；若 `quote` 非空，先追加 `记原话`（payload `{quote, source:'note'}`）；返回 `file` 相对路径、coverage、`rev`（新值）。
7. **不评价**：不写「你漏了 3 个」，只列「还没写进去：……」并给「现在补 / 先跳过」。

**explain**（状态机，B5 生命周期）

1. 读 `resume.explain`；若为 `null`、`active===false` 或 `explain.unit !== args.unit` → 开新段：`{unit: args.unit, probeCount:0, active:true, mustRestate:false, degraded:false, lastReaction:null, pendingUnclear:false, updatedAt: now}`。**追问上限只在一个 active 段内累计**，跨段/跨单元不继承。
2. `mode='probe'`：
   - `question` 非空（≤300）否则 `STUDY_E_NOTE_INCOMPLETE`；`reaction` 由宿主按 schema enum 保证，程序内直调先 `normalizeReaction`（B6 表，§2.0）。
   - 若当前段 `probeCount >= 3`（这是第 4 次追问请求）→ 抛 `EXPLAIN_MAX_PROBES`，`data` 必须带 `{next:'quiz', quizMode:'degrade', probeCount:3, instruction:'连续三次没跟上，改出一道轻题；做完再问还有没有不懂的地方。'}`；不增加 probeCount、不写 vN。
   - `probeCount++`；写 `resume.explain`（`active:true`）且 `resume.rev+1`；`journal.append('讲', {payload:{op:'probe', probeCount, reaction}})`。
   - 第 3 次（`probeCount` 变为 3）返回 `{probeCount:3, remaining:0, mustRestate:false, next:'quiz', quizMode:'degrade', degraded:true, instruction}`，同时置 `resume.explain.degraded=true`；**不再要求复述、不再追问**。
3. `mode='degrade'`：
   - 允许在任意 `probeCount` 调用（模型可提前放弃）；把 `degraded=true`、`mustRestate=false`；**不清零 probeCount**（本段仍处于退化态）。
   - 写 `resume.explain` 且 `resume.rev+1`；`journal.append('讲', {payload:{op:'degrade', probeCount}})`；返回 `quizMode:'degrade'` 与「出一道轻题」的指令；**不报错**。
4. `mode='finish'`：
   - `verdict` 必填；`transcript` 建议给，空则用 `resume.lastLine`。
   - 先算 `answered = (typeof unclearAnswer==='string' && unclearAnswer.trim()!=='')`。
   - `nextVersion` 扫描 `explain/<unit>/v*.md` 取最大 N+1；写 `vN.md`（首行 meta + 正文）；**不覆盖**。
   - `degraded===true` 且 `answered===false` → **不报错、不写版本、不推进 rev**：返回 `{pendingUnclear:true, askUnclear:true, askUnclearReason:'degraded', version:null, file:null, recorded:false}`，并保持 `active:true, probeCount:3`，提示先问「还有没有不懂的地方」；补答后再 finish。
   - 写版本后更新 `resume.explain`：`probeCount=0, active=false, degraded=false, mustRestate=false, pendingUnclear=false, lastReaction=null, updatedAt=now`；`resume.rev+1`；`journal.append('讲', {payload:{op:'finish', verdict, version, file, recorded:answered}})`。
   - `answered===true` → `askUnclear:false`、`askUnclearReason:null`、`recorded:true`，正文固定「这遍讲通了，存到 vN。\n记下了：<unclearAnswer>。」，**不再追问**。
   - `answered===false` → `askUnclear:true`、`askUnclearReason`: `verdict`（未通过）> `confirm`（已通过再确认），正文「这遍讲通了，存到 vN。\n还有没有不懂的地方？」；`recorded:false`。
5. **复位点（写死）**：
   - `session open`：新 session 恒重置 `explain` 为 `active:true, probeCount:0, degraded:false`（同单元也不继承上一节次数）。
   - `probe`：仅当 `active===false` 或 `unit` 变化时重置；同一 active 段内只增不减。
   - `finish` 成功：`probeCount=0, active=false`（下一次 probe 自动开新段）。
   - `close`：清 `active=false, probeCount=0, degraded=false, mustRestate=false, pendingUnclear=false`；若关闭时仍有 active 段，附 warning `unfinishedExplain`（不阻断收尾）。
   - `quiz` 出轻题/答题**不重置** `probeCount`，否则「做完轻题再追问」会绕过上限。
6. **禁止空追问**：`question` 只允许「复述/换词/反例」问法；`render` 不生成评价句；空字符串/纯标点 → `NOTE_INCOMPLETE`（B6 映射）。

**chat**

1. 校验 `sectionId`（ID 规则）、`sectionTitle` 非空；`thread/connections/deepPoint/openQuestion` 至少一项非空，否则 `NOTE_INCOMPLETE`。
2. 文件 `review/<sectionId>.md`：不存在 → 写四个固定小节；存在 → 追加 `## YYYY-MM-DD` + 本次四段（不覆盖旧内容）。
3. `journal.append('聊', {payload:{sectionId, points, hasOpenQuestion}})`；返回 `file`、`points`。

**close**

1. `sessionId` **可选**：显式给则必须非空字符串，否则锁内按序解析——`resume.status==='open' && resume.sessionId` → 用它；否则 `resume.lastClose?.sessionId` → 用它（已收尾重试，反推幂等键）；都没有 → `STUDY_E_INPUT_INVALID`。`expectedRev` 可选，给则必须整数 ≥0；类型/范围错 → `STUDY_E_INPUT_INVALID`。
2. 锁内重读 `resume`，先算幂等键（用解析后的 sessionId）：
   ```text
   digest = sha256(canonicalJson({unitVerdict??'none', lastLine??null, nextUnit??null, step??null, summary??null, minutes??null}))
   key = `close:${sessionId}:${digest}`
   ```
3. 幂等：
   - `resume.lastClose?.key === key` → **幂等成功**，返回首次结果（`rev=lastClose.resultRev`、同 `next`、`nextUnitTitle`、`warnings`、同 `journalLine`、`idempotent:true`），**不写盘、不追加 journal**；即使本次省略 `sessionId`、由 `lastClose.sessionId` 反推，也一样命中。
   - `resume.status==='closed'` 且 key 不同 → `CONCURRENT_WRITE`（message：这节已经被另一次收尾改过，先 `status` 看一眼）。
4. 会话/版本：
   - `resume.status==='open'` 且 `resume.sessionId !== sessionId` → `CONCURRENT_WRITE`。
   - `resume.status!=='open'` 且 `resume.lastClose?.sessionId !== sessionId` → `STUDY_E_INPUT_INVALID`（没有开着的节，也没有可反推的最近收尾）。
   - 若给了 `expectedRev`：`resume.rev < expectedRev` → `CONCURRENT_WRITE`（状态倒退）；`resume.rev >= expectedRev` **接受**——同一 session 链上 `note`/`explain` 已推进 rev，`expectedRev` 只是调用方见过的下限，不是精确值。
5. 计算：
   - `unitVerdict` 默认 `none`；`passed` → 单元 `status:'done'`；`partial/failed` → `doing`；`none` 不改。
   - `warnings: string[] = []`。
   - `nextUnit` 分两支：
     - `unitVerdict==='passed'`：`args.nextUnit ?? nextReadyAfter(units, unit)`；没有则 `unit` 原值。
     - `unitVerdict!=='passed'`：**不采用** `args.nextUnit`；`nextUnit = firstReadyIncomplete(units)?.id ?? unit`（与 `study_status` 推荐同源）。若传了 `args.nextUnit` 且不等于该值，`warnings.push('已忽略传入的下一步；按当前课纲接到「' + displayUnitTitle(units, nextUnit) + '」。')`；warning 只出现标题，不出现 id。
   - `step = args.step ?? (unitVerdict==='passed' ? 'read' : 'explain')`；若 `nextUnit !== unit` 则 `step='read'`。
   - `lastLine = args.lastLine ?? resume.lastLine`。
6. 若 `resume.explain?.active===true` → 在 `text` 末尾追加「上一段讲解还没收尾」；只提示，不阻断（下一次 `open` 仍会重置）。
7. 写顺序：先由 `renderCloseLine(result)` **预算** `journalLine`（纯函数，不依赖 append 返回值）→ `units.json`（若状态变）→ `resume.json`（closed、`rev = resume.rev+1`、`lastClose{sessionId,key,resultRev:rev,summary,unitVerdict,nextUnit,nextUnitTitle:displayUnitTitle(units,nextUnit),next,warnings,journalLine,at}`、`unit=nextUnit`、`step`、`lastLine`、`minutes`、**`explain:{unit:nextUnit,probeCount:0,active:false,mustRestate:false,degraded:false,lastReaction:null,pendingUnclear:false,updatedAt:at}`**）→ `journal.append('收尾', {line: journalLine, ...})`；append 必须使用同一 `journalLine`，保证幂等重放返回同一行。
8. journal 失败：不回滚，`warnings.push('台账没写成，数据已经保存')`、返回 `journalWriteFailed:true`；`resume` 是提交点。
9. 返回 `{closed:true, idempotent:false, sessionId, rev, next, nextUnitTitle: displayUnitTitle(units, nextUnit), warnings, journalLine, journalWriteFailed}`；`warnings` 在幂等重放时返回首次结果里的同一数组。
10. **自检**：`open` 返回 rev=5；`note` 写 resume rev=6；`explain` 写 rev=7；`close` 带 expectedRev=5、同 sessionId → 接受（7>=5），写 rev=8；再调同 payload close（省略 sessionId）→ 由 `lastClose.sessionId` 反推同一 key，返回 rev=8、零写盘；若第二次 close 改 summary → 新 key、resume.status=closed → `CONCURRENT_WRITE`；若从无 open、也无 lastClose 的数据根调 close（省略或显式 sessionId）→ `INPUT_INVALID`。另：partial close 故意传一个不同的 `nextUnit` → 返回的 `nextUnit` 必须等于 `firstReadyIncomplete(units).id`，`nextUnitTitle` 等于 `study_status` overview 的 `ready[0].unitTitle`，warning 只含该标题、不含 id。

### 4.2 `study_quiz`

**ask**

1. 校验 subject/unit/mode；`detectLegacy`；archived 拒。
2. `mode==='normal'`：`assertRoundAllowed(subject, today, args.override)`——`subject.quiz.date===today && rounds>=2` 且未 override → `TWO_ROUNDS_SAME_DAY`（data `{rounds:2, resetAt:'明天', hint:'用户主动要就传 override:true'}`）；override=true 放行。
3. `questions` 1–5 条、id 唯一、prompt 非空 ≤500；每条 `unit` 存在或落 `args.unit`；否则 `UNIT_NOT_FOUND` 或 `NOTE_INCOMPLETE`（B6 映射）。
4. 锁内：`bumpRound`（`quiz.date=today`，`rounds+1`；跨天重置为 1）；当前单元 `status` 若 todo → doing；保存 subject。
5. `journal.append('出题', ...)`；payload 必须带 `override:boolean`（本轮是否用了用户主动要的第三轮），返回 `round`、`remainingRounds=2-rounds`、`mustSwitchTo`（若 `resume.explain?.probeCount>=2` 且 mode normal → `'explain'`）。
6. **语义**：`ask` 记的是「这一轮已出」，即使模型没调 `grade`，轮次也消耗；text 明确「这轮已经记下」。

**grade**

1. `results` 1–5 条、id 非空、correct 布尔；`mode` 默认 normal。
2. 锁内重读 cards/subject/resume。
3. `correct/total`；`wrongIds`。
4. 错题落卡：单元取 `questions[].unit` → `args.unit` → `resume.unit` → `units[0].id`（题目自带优先，其次当前游标，最后第一节）；按 `(unitId, concept)` 去重；没有 concept 时用 `prompt` 前 40 字做 concept；`source=mode==='checkup'?'checkup':'quiz'`；新卡 `due=tomorrow, intervalDays=1, lapses=1, lastResult=null`；已有卡 `lapses+1, due=tomorrow, intervalDays=1`；卡数 ≥500 → 不建，warning。
5. 对题：若已有同 `(unitId,concept)` 卡，`intervalDays=min(180, max(1, round(intervalDays*2.5)))`，`due=today+interval`；`lastReviewedAt=today`。
6. `mode==='checkup'`：`disposition=dispositionOf(correct,total)`（`pass|partial|fail`）；写 `resume.checkup={date:today,required:true,disposition}`；`partial` → `resume.unit=上一单元`、`step:'explain'`；`fail` → `resume.unit=拓扑首单元`、`step:'explain'`；`pass` 不动游标；`journal.append('批改', {payload:{mode:'checkup'}})`；`体检` 已在 start 记。
7. `mode==='degrade'`：`askUnclear:true`；`resume.explain.degraded=true`；写 resume；text 固定「做完这道，还有没有不懂的地方？」。
8. `mode==='normal'`：`suggestSwitchTo = (total>0 && correct/total<0.6) ? 'explain' : null`；不写 resume（除非单元状态）。
9. 保存 cards；`journal.append('批改', {payload:{cardIds, correct, total}})`；返回。

**checkup**

1. `count` clamp 3–5，默认 3；学科 archived 拒。
2. 候选：`units.filter(status in {done,doing})`；若不足，补 `todo` 中依赖已满足的。按 `unit.updatedAt` 升序（最久没动优先），同序按拓扑；取 `min(count, 候选数)`。**候选不足 3 个时按实际数量出题**，不报错、不补空题。
3. 记录 `resume.checkup={date:today, required:true, disposition:null}`；`journal.append('体检', {payload:{count: picked.length, units: picked.map(u => u.id)}})`；**不生成题目**，返回实际 `count`、单元+概念供模型出题。
4. 体检轮次不计入 `subject.quiz.rounds`（由 `mode='checkup'` 分流）。
5. 结果处置由随后 `grade(mode='checkup')` 落。

### 4.3 `study_map`

**graph**

1. 校验 subject；`format` tree/mermaid 非法 → `SECTION_UNKNOWN`；`maxNodes` 为整数，`<10` 钳到 10、`>80` 钳到 80，均 warning、不报错。2. `detectLegacy`；读 subject/units/journal/note/explain 目录。
3. `deriveGraph`（§3.11）：节点=概念、容器=单元、四状态、单元内链式边；`includeCross` 时加其他 active 学科层。
4. 写 `knowledge.json`（派生缓存，失败不阻断渲染，warning）；**map 是派生视图，不写 journal**（U3）。
5. `renderTree` 或 `renderMermaid`；Mermaid 标签转义：`"`→`&quot;`、`<`→`&lt;`、`>`→`&gt;`、`|`→`&#124;`、反引号→`&#96;`、换行→空格；节点 id 只保留 `[A-Za-z0-9_]`。
6. tree 按单元分组（不是全图缩进）；每行 `- 概念 [状态中文]`；单元标题行 `### 单元`。
7. 超出 80：先删 `unseen` 中度数最小；仍超删 `met`；仍超按拓扑尾部截断；`dropped` 计数；text 写「还有 N 个没画」。
8. 返回 `nodes/edges/truncated/dropped/rendered/path:'subjects/<id>/knowledge.json'`。

**trail**

与 `study_status.trail` 同一函数（`status.trail` 内部调用 `journal` 的三视图；`map` 直接调 `journal` 的同名函数，输出同构）。`today` 按学科分组、`span` 按日期分组（空缺不标注）、`milestones` 只列第一次（第一次讲通/第一件产出/第一次归档），不发奖章、不计算连续。

**export**

1. `buildMarkdown`：遍历 index → 每科 subject/units/note 前 20 行/explain 版本列表/materials/最近 30 条 journal；sprint 才放覆盖率。
2. 目标 `export.md` 已存在且 `force!==true`：
   - 算当前文件 sha256；若 `index.exportHash === hash`（是上次自己写的）→ 允许覆盖。
   - 否则 → 抛 `STUDY_E_EXPORT_CONFLICT`，message `export.md 被改过，没覆盖。`，hint `确认要覆盖就带 force:true 再调一次。`；**不写**。
3. 写 `export.md`（原子写）；更新 `index.exportHash` 与 `rev`；**export 是派生文件，不写 journal**。
4. 不导出绝对路径、不导出内部文件（`.lock`/`.tmp`/`.backup`）。

### 4.4 `study_review`（due / submit / skip）

**due**

1. 校验 `subject`、`detectLegacy`、archived 拒绝；`minutes` 若给，必须是 5–120 整数，否则 `MINUTES_RANGE`；**不许有默认值**。
2. `withRootLock` 重读 `cards.json`；`today` = 本地日期。
3. 候选：`cards.filter(c => c.due <= today && !c.retired && c.skippedOn !== today)`。
4. 张数：
   ```text
   limit = (minutes == null) ? 12 : clamp(round(minutes / 1.2), 3, 12)
   ```
   未给 `minutes` 时**只按上限 12 取**，不做时间节流、不追问；给了才按 1.2 分钟/张节流。
5. 排序：`dependentWeight(card, units) * forgettingRisk(card, today)` 降序；同分按 `due` 升序、`id` 升序。排序只用于选择，**不展示、不解释**。
   ```text
   dependentWeight = 1 + 0.5 * count(units where card.unitId in units[].dependsOn)
   overdueDays     = max(0, daysBetween(card.due, today))
   forgettingRisk  = 1 + min(1, overdueDays / 7)
   ```
   即「被依赖越多、逾期越久」越先出；权重只影响顺序，不改变 `limit`。
6. `todayIds = sorted.slice(0, limit)`；`backlogIds = sorted.slice(limit)`（只存 id）。
7. 若 `queue.date === today && queue.minutes === (minutes ?? null)` → 复用已有 `today`，不重写；否则写 `queue = {date: today, minutes: minutes ?? null, today: todayIds, backlog: backlogIds}`，`cards.rev+1`。
8. `journal.append('复习', {subject, payload:{limit, minutes: minutes ?? null, today: todayIds}})`；返回 `today` 卡面（prompt/answer 不返回 answer，防偷看）。
9. `remaining = todayIds.length`，`remainingMinutes = remaining===0 ? 0 : ceil(remaining * 1.2)`；**本批剩余，不是积压总数**。`submit`/`skip` 后的 `remaining` 递减，同口径。

**submit**

1. 校验 `cardId`、`result`（pass/fail）；锁内读 cards。
2. 卡不存在/已 retired → `UNIT_NOT_FOUND`（按 SPEC 边界：卡所属单元已不存在时按学科处理，不单独报；此处只对卡 id 不存在报）。
3. **同日同卡幂等**：若 `card.lastReviewedAt === today && card.lastResult === result` → 返回首次结果（同 `due/intervalDays/remaining`），`idempotent:true`，不写盘、不追加 journal。
4. 计算：
   ```text
   if result == 'pass':
       nextInterval = card.intervalDays <= 1 ? 3 : min(180, round(card.intervalDays * 2.5))
       lapses = card.lapses
   else:
       nextInterval = 1
       lapses = card.lapses + 1
   due = addDays(today, nextInterval)
   ```
5. 写 `card.intervalDays=nextInterval`、`due`、`lapses`、`lastReviewedAt=today`、`lastResult=result`、`skippedOn=null`；`cards.rev+1`；从 `queue.today` 移除该 id（若存在），同步 `queue.backlog`。
6. `journal.append('提交', {subject, payload:{cardId, result, due, intervalDays: nextInterval}})`；返回 `remaining = queue.today.length`。
7. 并发：`cards.rev` 在锁内重读后不匹配 → 重读重试一次；仍冲突 → `CONCURRENT_WRITE`。

**skip**

1. 校验 `cardId`；锁内读 cards；卡不存在 → `UNIT_NOT_FOUND`。
2. 同日重复 skip → 幂等成功，不重复写。
3. 只写 `skippedOn=today`（幂等标记）与 `cards.rev+1`；**不动** `intervalDays/due/lapses`，也不写 `lastReviewedAt/lastResult`、不重算下次到期日；从 `queue.today` 移除。
4. `journal.append('跳过', {subject, payload:{cardId}})`；**只记 journal，无 verdict、无评价字段**；返回 `{skipped:true, cardId, nextDue: card.due, remaining}`（`nextDue` 是原到期日，不是明天）。
5. 次日 `due` 过滤器不再排除该卡（`skippedOn !== tomorrow`），照常到期。

**queue 与不变量**

- `queue` 是同日选择快照，不是真相；卡实体才是真相。删掉 `queue` 后 `due` 重算结果必须一致（同日同 minutes）。
- `today ∩ backlog = ∅`、`today ∪ backlog = 当日到期集合`（按过滤条件）；`today`/`backlog` 只存 id。
- `skippedOn` 只在 `submit` 时清空；不后台清理，跨日自然失效。
- `retired` 只由未来显式动作设置；本契约不自动 retired。

---

## 5. 并发与一致性

### 5.1 写入路径（唯一）

```text
tool.execute
  → 二次校验（无锁）
  → withRootLock(root)
      → detectLegacy()
      → 重读主文件（fresh）
      → 业务校验 + rev 检查
      → 计算新值（纯函数）
      → writeJsonAtomic(主文件)
      → writeJsonAtomic(次文件)   // 仅 close: units → resume
      → journal.append
  → 释放锁
  → render
```

- **禁止**在锁外读旧值再进锁写（会丢更新）。
- **禁止**在锁内调用另一个 `withRootLock`（同进程会自锁）；需要跨模块写时，由外层 action 统一持锁，域函数只做纯计算 + `store.saveX`。
- 每个 action 只持一次根锁；`close` 的 units+resume 在同一锁内完成。
- **B10 触碰点**：`open/note/explain/close` 写主数据后，同一锁内执行 `touchSubject(root, id, now)`：`subject.lastStudiedAt=now`、`subject.updatedAt=now`、`subject.rev++`、`index.subjects[id].lastTouchedAt=now`、`index.rev++`；两文件任一失败则整体抛 `CONCURRENT_WRITE`，下次重试从新 rev 开始（幂等键仍可兜 close）。`status/review/map` 只读，不触碰。

### 5.2 锁与版本号

| 机制 | 作用 | 失败表现 |
|---|---|---|
| 进程内 promise 链 | 同进程串行 | 排队，不报错 |
| `.lock`（`wx` + pid/at） | 跨进程互斥 | 800ms 超时 → `CONCURRENT_WRITE` |
| `index.rev` | 目录结构 CAS（scaffold/upsert） | 不匹配 → `CONCURRENT_WRITE` |
| `resume.rev` + `expectedRev` | 收尾一成一败（A 验收） | 同 session 且 `rev>=expectedRev` 接受；payload 相同幂等成功；payload 不同/旧 session → `CONCURRENT_WRITE` |
| `cards.rev` | 复习卡并发 | 重读重试一次，仍冲突 → `CONCURRENT_WRITE` |

- `open` 返回 `resume.rev`；`close` 的 `expectedRev` **可选**（给了只作下限，同 session 且 `resume.rev>=expectedRev` 接受；不给则靠 `sessionId` + 幂等键）；`submit` 不要求 rev（单卡操作幂等：同日同卡重复提交返回同结果）。
- 锁只保护写；读不加锁，可能读到旧值，允许（下次读新）。

### 5.3 崩溃矩阵（进程在任意点被杀）

| 崩溃点 | 磁盘状态 | 下次行为 | 用户可见影响 |
|---|---|---|---|
| 写 tmp 中 | 旧文件完整，本次异常路径会删 tmp | 捕获异常即删；仅 SIGKILL/断电可能残留 | 下次**写** `execute` 持根锁时只清 `isOwnTmp` 命名的孤儿（不碰用户 `portfolio/*.tmp`） |
| rename 前 | 旧文件完整 | 同上 | 无 |
| rename 后、journal 前 | 新文件已生效，少一条台账 | 正常读；trail 少一行 | 无（台账不是真相） |
| units 写后、resume 前（close） | 单元 done，游标仍旧 | 下次 open 按 units 实际选下一个；不补写 close | 可能重复一次收尾提示，不丢内容 |
| resume 写后、journal 前 | 游标已前进 | 下次从新游标接；trail 少一行 | 无 |
| journal 半行（append 被截断） | 最后一行坏 | `read` 跳过坏行，warning；后续 append 从文件尾继续（可能紧贴坏行 → 先补 `\n`） | trail 少一条 |
| knowledge 写一半 | 旧缓存或坏缓存 | `sourceRev` 不匹配 → 重建；坏 JSON → 重建 | 无 |
| 多文件（index+subject）scaffold 中 | index 有、subject 无 | `loadSubject` 返回 null → `SUBJECT_NOT_FOUND`；`scaffold` 发现目录存在但无 subject 时，允许补建（幂等） | 重跑 scaffold 即可 |

### 5.4 journal 追加失败

- **主数据已写成功**：不回滚。返回成功，`warnings:['台账没写成，数据已经保存']`，`data.journalWriteFailed:true`。
- **主数据未写**：抛 `StudyError`，不 append。
- **scaffold**：journal 文件创建是初始化的一部分；创建失败 → 抛 `StudyError`，已建的目录保留（可重跑），index 不写。
- journal 文件缺失：`append` 自动创建（`mkdir` + 空文件），不算失败。
- **tmp 清理边界**：每个进程第一次**写** `execute`（模块级 `cleaned=false`）在**拿到根锁之后**调用 `cleanupStaleTmp(root)`：递归扫描，但**路径任一段为 `portfolio` 时整棵跳过**，且只 `unlink` 满足 `isOwnTmp(name)` 的文件；其他 `*.tmp`（含用户手放的）一律不碰，失败只 warning。正常写入路径的 tmp 已在 `finally` 删除；持锁时不存在活跃写者，因此不需要按年龄筛选。

### 5.5 损坏与恢复

| 文件 | 损坏处理 |
|---|---|
| `index.json` | 抛 `STUDY_E_CORRUPT_JSON`（message 相对路径 + 「先备份再修」）；不自动重建（避免把学科列表弄丢） |
| `subject/units/resume/cards` | 抛 `STUDY_E_CORRUPT_JSON`；不重置、不 backup 覆盖 |
| 任一源 JSON `schemaVersion` 不认识 | 抛 `STUDY_E_SCHEMA_VERSION`，不迁移、不猜 |
| `journal.jsonl` | 跳过坏行，warning；**不重写** |
| `knowledge.json` | 静默重建（纯派生） |
| `note.md` / `review/*.md` | 当纯文本，不解析失败；覆盖度解析失败 → 全部 missing + warning，不阻断 |
| `export.md` | 不读，只写；损坏无影响 |
| `.tmp` 残留 | 写入 catch/finally 删本次 tmp；每个进程首次**写** execute 持根锁后只清 `isOwnTmp` 命名的孤儿；`portfolio/` 整棵跳过，用户 `*.tmp` 一律不碰 |

---

## 6. 技术决策表（实现层）

| # | 决策 | 备选 | 理由（为什么不是备选） |
|---|---|---|---|
| D1 | **贫对象注册 + `ctx.effect`** | `defineTool` / v1 的 `localDefine` 动态 import | `@deepseek-ai/dsh-tools` 在插件路径不可解析；`register` 只校验形状；`ctx.effect` 保证 HMR/禁用后注销，v1 没包导致残留 |
| D2 | **文件存储（JSON/JSONL/MD）** | SQLite / 单一大 JSON | 单机单用户、数据量小；用户可读可手改；无 native 依赖；原子 rename 已满足 A2 |
| D3 | **便签/复盘/讲解用 Markdown** | 结构化 JSON | 便签要能直接读、直接改、贴走；覆盖度用标题/行解析足够；JSON 会牺牲「底片」价值 || D4 | **journal 追加 JSONL，不重写** | 数组 JSON / SQLite 表 | 只追加满足 A13；单行小、坏行可跳过；数组 JSON 每次全量重写，崩溃面大 |
| D5 | **单根锁 + rev CAS** | 每学科锁 / 无锁 / 只用队列 | 单人使用，根锁最简单；`expectedRev` 只作下限+同 session 判据，避免 note/explain 推进 rev 后 close 误报；纯排队会让两个 close 都成功 |
| D6 | **`resume.json` 作 close 提交点** | 跨文件事务 / WAL | 不引入额外协议；最坏是「单元前进、游标未动」，下次 open 自愈，不丢用户内容 |
| D7 | **`knowledge.json` 纯派生缓存** | 手工维护 / 每次重算不落盘 | A14 要求删了可重建；缓存 `sourceRev` 命中省扫描；损坏直接重建 |
| D8 | **本地时间 + 偏移 & 本地日期** | UTC / 纯时间戳 | 复习「今天到期」按用户日历；v1 的 `toISOString().slice(0,10)` 凌晨会错一天 |
| D9 | **插件只做闸门/账本，题目与讲解反应由模型生成** | 插件内置题库/自动判分 | DESIGN §16 明确费曼质量取决于模型；硬编码题库会变成学校感；插件负责上限、落盘、状态 |
| D10 | **index 只存目录 + 渲染必需的 `lastTouchedAt`**，其余可变状态只存 subject | index 冗余 stance/status/goal | 避免双写不一致；`lastTouchedAt` 是 B10 要求看板不再逐科读盘的最小冗余字段，与 subject 同事务更新 |
| D11 | **JSON Schema 只用宿主支持的子集** | 条件 `oneOf`/`if-then` | RESEARCH 实测深层 union 会注册失败；条件必填放 `execute` 二次校验，错误码按 §2.0 B6 映射表（不新增码） |
| D12 | **读也校验，坏 JSON 显式失败** | 读时 fallback 空对象 | fallback 会让下一次写把坏文件覆盖成空，等于静默丢数据；SPEC 明确禁止 |
| D13 | **journal 事件名统一中文 15 事件**（`开节`/`记原话`/`讲`/`聊`/`出题`/`批改`/`体检`/`复习`/`提交`/`跳过`/`便签`/`资料`/`升格`/`归档`/`收尾`） | 英文长名或 ASCII 短名 | 2026-12-04 用户裁定 B3：全项目单一中文词表，SPEC/TASKS 引用同表；中文与用户可见文案一致，避免三套名字 |
| D14 | **cards 用单 `cards` + `queue{date,minutes,today,backlog}`** | RESEARCH-tech 的三队列 `due/today/backlog` 分存 | 单数组是卡实体唯一真相，三个队列只存 id；提交一张卡只改一处，不会三处不同步；三队列对象要维护 `due=today∪backlog` 不变量，反而更容易写坏 |
| D15 | **讲解对象枚举用 `lay/semi/hostile`** | RESEARCH-tech 的 `outsider/semi/hostile` | DESIGN 中文是「外行/半懂/故意误解」，`lay` 比 `outsider` 更贴「外行」且短；枚举只影响讲解措辞，不影响数据结构 |
| D16 | **单次时长 5–120，单元估算 10–60** | 统一 10–60 | 用户可能只学 5 分钟，也可能冲刺 90 分钟；单元估算 10–60 是内容粒度，二者不是同一约束。SPEC A6 只规定「非正整数/超实现上限」，5–120 为实现上限 |
| D17 | **便签只写 `note.md`，按单元/板块 `##` 分节** | RESEARCH-tech 的 `note.md` + `notes/<unit>.md` 并存 | DESIGN §13 数据树只列 `note.md`，没有 `notes/`；B7 要求删除按 unit 追加到 `units/<unit>.md` 的分支；一张便签一个落点，用户永远只找 `note.md` |

### 6.1 用户可见输出的禁词与内部 id 校验（QA-2）

> QA-REPORT-2 F1/F3 的产品口径；实现、测试、文档共用这一节，不再各自解释。

- **禁词归属**：`分数`、`得分`、`正确率`、`百分比`、`连续天数`、`连续`、`落后`、`逾期`这类词，**产品自己的话一个都不许出现**（模板、提示、错误、看板、推荐、warning 都算）；用户逐字原话豁免，但必须整句放进 `「…」`，紧邻标明出处（只允许`上次你说：`/`你的原话：`/`当时你说：`），并原文照录，**不允许脱敏/替换/截断**。
- **测试口径**：先用 `stripLearnerQuotes(text)` 只剔除「出处标记 + `「…」`」的整段引号内容（未标出处的引号不剔），再调 `assertNoForbidden`；剔除后必须 0 命中。不能靠删除用户原话来过测试。
- **内部 id**：所有 `render*` 的正文用 `displayUnitTitle(units, unitId)` 输出标题；重名按出现顺序加「（2）」「（3）」。正文、warning、journal 的 `line` 均不得出现 `u1`/`p3`/`s-...` 这类 id；数据字段可以保留 id，渲染层不许透出。
- **close 推荐**：`unitVerdict!=='passed'` 时忽略传入 `nextUnit`，用 `firstReadyIncomplete(units)`（与 `study_status` 的 ready 首项同一个函数）；warning 只含标题；`nextUnitTitle` 由 `displayUnitTitle` 生成，A19 用它和 status 推荐做逐字比较。

---

## 7. 实施顺序（§15 四阶段 → 可派单步骤）

> 每步都写「完成即可验证」的证据；证据是命令/断言，不是主观判断。步骤与 `TASKS.json` 的 T02–T12 对应；T01 为本契约。

### 阶段 1：骨架（数据层 + 课纲 + 看板）

| 步 | 任务 | 交付 | 完成即可验证 |
|---|---|---|---|
| 1.1 | T00 骨架 + T02 数据层 | `package.json/index.js/cordis.patch.yml/locale/icon/README`；`paths/atomic/lock/store/journal` | `node --test test/store.test.js`：临时根上写读一致；kill 在 tmp/rename 前后旧文件完整且无残留 tmp；`.lock` 超时；`detectLegacy` 对 v1 fixture 返回 older；journal 坏行不炸 |
| 1.2 | T03 课纲 | `schema/stance/curriculum` | `node --test test/curriculum.test.js`：scaffold 未确认零落盘；确认后 6 个必建文件全建且 `knowledge.json` 不存在；upsert 环/缺依赖整体不写；topo/ready 正确；tone 落 subject 且不改行为 |
| 1.3 | T04 看板 | `status/render`（overview/subject/reviews/trail） | `node --test test/status.test.js`：三段标题逐字；30 天中断 fixture 无「天/落后/逾期」；非 sprint 无 `%`；`assertNoForbidden` 为空；`lastTouchedAt` 来自 index |
| 1.4 | 阶段门 | 7 工具可装载，3 工具真机可调 | `/reload` 后 `scaffold confirmed=true` 在空根建 6 个必建文件、`knowledge.json` 待首次 map；`/plugins` 禁用后工具消失、重启用不重复 |

### 阶段 2：闭环（开节/讲解/出题/复习/技能）

| 步 | 任务 | 交付 | 完成即可验证 |
|---|---|---|---|
| 2.1 | T05 开节与讲解 | `session/explain` | `node --test test/session.test.js test/explain.test.js`：缺 minutes 抛 `MINUTES_REQUIRED` 且零落盘；0/999 抛 `MINUTES_RANGE`；checkupRequired 不建 session；fitPlan 总和 ≤ minutes；open(rev5)→note(rev6)→explain(rev7)→close(expectedRev5) 得 rev8；同 payload 再 close 返回 rev8 零写盘；不同 payload 抛 `CONCURRENT_WRITE`；第 3 次 probe 返回轻题、第 4 次 `EXPLAIN_MAX_PROBES` 且 next=quiz；degrade 后 finish 缺 unclearAnswer 成功且 `pendingUnclear:true`；vN 不覆盖 |
| 2.2 | T06 出题与体检 | `quiz/checkup` | `node --test test/quiz.test.js`：同日第三轮未 `override` 抛 `TWO_ROUNDS_SAME_DAY`，`override:true` 放行；checkup 3–5；disposition 三档；错题落卡 |
| 2.3 | T07 复习 | `review/schedule` | `node --test test/review.test.js`：`minutes` 缺省取 12 张、不追问；显式 5/15/25/60 分别 4/12/12/12 张；due 不返回 backlog 总数；同卡同日 submit 幂等；skip 只写 journal 且次日重排 |
| 2.4 | T08 技能 | `skills/self-study/SKILL.md` | 五类入口各跑一遍话术脚本；确认技能不直接读写文件、只调 7 工具；`wc -c` 在预算内 |
| 2.5 | 阶段门 | 端到端 25 分钟一节 | 空根 → scaffold → open(25) → 读 → explain 3 问 → degrade → 轻题 → grade → finish(带 unclearAnswer) → close → status 显示游标；全程无分数/百分比 |

### 阶段 3：回看（图谱 + 导出 + 轨迹）

| 步 | 任务 | 交付 | 完成即可验证 |
|---|---|---|---|
| 3.1 | T09 图谱 | `map/export` | `node --test test/map.test.js`：四状态 fixture；81 节点截断到 80 且先删 unseen；Mermaid 标签转义；删 knowledge 后重建一致；export 已存在需 force |
| 3.2 | 轨迹 | `journal` 三视图 + `status.trail` | 今日/7 天/里程碑输出只陈述；中断 30 天不出「落后」；空档不标红 |
| 3.3 | 阶段门 | 导出可读 | 3 学科 fixture 导出 `export.md`，人工读一遍无绝对路径、无内部文件、无到期总数 |

### 阶段 4：可选侧栏（不阻塞交付）

| 步 | 任务 | 交付 | 完成即可验证 |
|---|---|---|---|
| 4.1 | 查 slot API | 结论记录 | 查不到就明确「不做」，不猜 API |
| 4.2 | T12 侧栏 | `lib/slot.js` + patch 一条 | 装上不崩；卸下不影响 7 工具；无 slot 时静默跳过 |
| 4.3 | 真机验收 | A16 逻辑学三节 7 天中断 | 按 SPEC A16 脚本走一遍，记录「体检→退一单元→旧笔记仍在」 |

---

## 8. 风险与未决（契约里仍不确定的，明确列出，不编造）

| # | 未决/风险 | 现状 | 需要谁 |
|---|---|---|---|
| U1 | **已消解**：SPEC A6 已改为「minutes 必须显式给，缺则 `STUDY_E_MINUTES_REQUIRED` 先问」 | 本契约与 SPEC 一致：无 `defaultMinutes`、不沿用上次、range 5–120 | 无需 pm；测试按 `MINUTES_REQUIRED` 写 |
| U2 | **残余参数非法无专属码** | **已按 §2.0 B6 映射表落到现有码**：输入不完整→NOTE_INCOMPLETE、数量→UNITS_LIMIT、枚举→SECTION_UNKNOWN、持久化脏字段→CORRUPT_JSON；旧自造参数码已删除 | 无需 pm；若 pm 愿增补通用码，可后续替换，不影响本契约 |
| U3 | **`chat` 写不写 journal** | 已定：写 `聊`（payload `{sectionId,points,hasOpenQuestion}`），与 §3.8 词表一致；`map graph/export` 是派生动作，不写 journal | 无 |
| U4 | **跨学科图谱边的规则**：DESIGN 只说「跨学科单独层」，没定义边 | 本契约暂定「同 label 概念连 cross 边」，可配置 `includeCross` 默认关 | 用户/ pm 确认；若不要边，只做分层并列 |
| U5 | **`study_quiz ask` 消耗轮次但未 grade**：模型可能只出题不批改 | 已定：ask 即计数；text 明说 | 产品确认是否要「grade 才计数」 |
| U6 | **`archive` 无反向操作**（DESIGN 未定义 unarchive） | 本版不提供；数据全留，`show/export` 可读 | 用户/ pm 决定是否加 `restore` |
| U7 | **tone 是软约束**：测试只能快照固定句，不能证明「不居高临下」 | 三档只覆盖固定 6 句；其余模板不分叉 | 走查时人工判断；不引入数值 |
| U8 | **Mermaid 在 DSH Web 的渲染保真度**：未实测 | 已做转义与纯 ASCII id；仍可能有字体/换行差异 | T09 真机截图确认；不行就降级 tree |
| U9 | **slot API 未查**（T12） | 阶段 4 才查；查不到就不做 | T12 执行者；查不到记录「不做」 |
| U10 | **Windows rename EPERM/杀软占用** | 已定 3 次退避；仍失败报 `CONCURRENT_WRITE` | QA 在 Windows 真机压测 |
| U11 | **便签覆盖度是字符串匹配**：同义改写会误报 missing | 已定：只提醒、可 `skippedConcepts` 排除、不做 NLP | 产品接受即可；不接受需引入模型判断（越界，不做） |
| U12 | **`study_status overview` 逐科读 subject**：学科多时变慢 | 学科上限 50，实测应 <50ms；未压测 | T04 加一个 50 科 fixture 的耗时断言（<200ms） |
| U13 | **`session open` 的 checkup 闸门会打断「只想听」**：用户可能不想体检 | 已定：体检可跳过（`grade` 前可先 `close`），但 open 会提示；不做强制 | 用户试用后决定是否允许 `skipCheckup` |
| U14 | **`note` 四段标题用户手改后解析失败** | 已定：解析失败 → 全部 missing + warning，不阻断；不自动修复 | 用户接受「手改后覆盖度不准」 |
| U15 | **`study_status` 参数名与其余工具不一致**：status 用 `section`，其余用 `action` | 已定：照 RESEARCH-tech §2.1 用 `section`（status 无写动作，四段是视图）；schema 只列 section，不留 action 别名 | 若验收脚本坚持 `action`，需在 T04 前统一，成本一次改名 |
| U16 | ~~`STUDY_E_TWO_ROUNDS_SAME_DAY` 尚未入 SPEC 词表~~ **已解决** | lead 第三轮确认已入 SPEC（SPEC.md:180），同日第三轮的旧码已整行删除；运行时只抛 `TWO_ROUNDS_SAME_DAY` | 无；SPEC 由 pm 维护，本契约不再标未决 |

---

## 9. 对 TASKS/PLAN 的修订建议（lead 落 TASKS.json，不自行改）

### 9.1 实施前置：旧插件卸载与旧数据归档（B12）

SPEC R-2 要求实施前完成，TASKS 当前无任务。建议新增 **T00（bootstrap，所有人前置）**：

1. **停用/卸载旧插件**：在 DSH `/plugins` 禁用并卸载 `dsh-study` v1；确认工具列表不再出现旧 7 工具。
2. **改名归档，不删不移**：`Rename-Item -LiteralPath 'C:\Users\37685\.dsh\study' 'study.v1-backup-YYYYMMDD'`（把 `YYYYMMDD` 换成当天日期，如 `study.v1-backup-20261204`；尖括号不是字面量）；若目标已存在则加 `-2`、`-3` 后缀，绝不覆盖。
3. **哈希清单**：改名前后对 16 个已知文件（`index.json`、`subjects/*/{subject,units,resume,cards,knowledge}.json`、`journal.jsonl`、`note.md`、`units/*.md`、`export.md`）做 `SHA256` 清单，存 `study.v1-backup-20261204/MANIFEST.sha256`，证明只改名未改内容。
4. **新实现路径**：只认 `~/.dsh/study`（`$DSH_HOME/study`），启动不自动迁移；若在**新根**发现 v1 结构（有 `streak`/`sources`/`defaultMinutes` 或全局无 `schemaVersion`）→ `STUDY_E_LEGACY_DATA` 并提示「旧数据已归档到 …，如需导入请另开迁移」。
5. **回滚**：卸载新插件、把备份目录改回 `study` 即恢复 v1；新实现不写备份目录。

### 9.2 TASKS 派单修订（B11）

| # | 现状 | 建议 | 理由 |
|---|---|---|---|
| R1 | T09 `inScope` 含 `dsh-study/lib/journal.js` | T02 拥有 `journal.js`；T09 只留 `map.js/export.js` | `status.trail`（T04）与 `map.trail`（T09）必须同源，journal 属数据层；否则 T04 要等 T09 |
| R2 | T02 `inScope` 无 `index.js/package.json/locale` | 明确归 **T00**（骨架），T02 只写 `lib/*` | 入口/清单是全员前置，不应由数据层兼职；T12 只改 patch 一行 |
| R3 | T03 `inScope` 无 materials | 材料三 action 并入 `curriculum.js`（T03） | 材料存在 `subject.json`，与课纲同文件，拆出去会双写 |
| R4 | T01 acceptance 断言「T02–T12 无同文件共写」 | 按 R1–R3 调整后重跑 | 现在 T09/T02 对 journal 有重叠 |
| R5 | T03 文案 `posture.js` | 统一 `stance.js`（字段/函数 `stance`/`inferStance`） | 契约已全局改名，避免实现按旧名建文件 |
| R6 | T04 trail 只依赖 T02/T03 | trail 改为依赖 **T02 + T09**；或把 `status.trail` 移到 T09 | 轨迹渲染逻辑与 map.trail 同源，避免两份实现 |
| R7 | M1 阶段门无明确 owner | M1 归 **T00**；T02–T04 各自跑单测，T00 汇总 | 阶段门需要能装载 7 工具，只有 T00 拥有入口 |
| R8 | 测试文件归属未写 | `test/{store,schema,journal,curriculum,session,quiz,review,map,export,status,e2e}.test.js` 分别归 T02/T03/T02/T05/T06/T07/T09/T09/T04/T00 | 防止两个任务共写同一测试文件 |
| R9 | T00 无验收 | T00 验收：空根 `node --test test/store.test.js` 绿；`/reload` 后 7 工具可 `get`；旧数据改名清单哈希一致 | B12 与骨架可独立验证 |
| R10 | T05/T06 对 `quiz` 字段共写 | `subject.quiz` 只归 T06；T05 只读 `resume.explain` | 同日轮次与费曼状态是两套状态，不交叉写 |
| R11 | T07 依赖 T05/T06 未标 | T07 `dependsOn: [T02,T03]`，运行时可缺 T05/T06 的 demo 数据 | 复习只依赖 cards/store，不应被会话阻塞 |
| R12 | T09 导出依赖 T04 | T09 `dependsOn: [T02,T03,T04]` | export 要汇总 status/看板字段 |

---

## 10. 修订记录（2026-12-04 返工）

| B# | 原问题 | 改法 | 依据 |
|---|---|---|---|
| B1 | `review.due` 有 15 分钟默认，违反「单次时长由用户给」 | 删 `default:15`；未给 `minutes` 只按上限 12 张、不节流、不追问；返回 `minutes:null` | DESIGN §2/§9「单次时长现场给」；2026-12-04 lead 裁定 B1 |
| B2 | `close` 用 open 时 rev，note/explain 推进后必冲突 | close 以 `sessionId` 为主判据、`expectedRev` 可选；同 session 且 `resume.rev>=expectedRev` 接受，写 `rev=resume.rev+1`；幂等键 `close:<sessionId>:<digest>` 命中返回首次结果 | DESIGN §11 游标；2026-12-04 lead 裁定 D1 |
| B3 | 事件名中文/英文长名/短名三套 | 冻结中文 15 事件单一枚举；常量/§3.8/stateOf/所有 append 同步；map/export 派生动作不记账 | 2026-12-04 lead 裁定 B3；SPEC R15 |
| B4 | 无 `study_review` 流程与调度公式 | 新增 §4.4：due/submit/skip 编号步骤、`clamp(round(minutes/1.2),3,12)`、`nextDue`、queue、同日幂等、skip 次日 | DESIGN §9 复习；SPEC A10–A12 |
| B5 | 退化阈值 2/3 不一致；第 4 次永久报错；`probeCount` 无复位点 | `probeCount>=3` 第 4 次抛 `EXPLAIN_MAX_PROBES` 且 `data.next='quiz'`；第 3 次返回轻题；`explain.active` + 复位表：open 重置、inactive/换单元新段、finish 成功归零、close 清空；题后必问 unclear | DESIGN §7 费曼；2026-12-04 lead 裁定 J5/第三轮 B5 |
| B6 | 自造参数码；`reaction` 内部码与 schema 两套 | 删旧自造参数码；残余按 §2.0 表映射；`reaction`/schema/`ProbeKind` 同一集合 `jargon\|jump\|counterexample`，`reactionToProbe` 恒等、`normalizeReaction` 只处理别名；宿主 enum 边界写实 | SPEC 错误码词表；宿主 `shared-DGx6D7zk.js:312-315`；2026-12-04 lead 裁定 B6/D2 |
| B7 | 便签可写 `units/<unit>.md`、暗示 notes/ | 只写 `subject/note.md`，按单元/板块 `##` 分节；删 target=unit 分支 | DESIGN §13 数据树；SPEC D4 |
| B8 | 失败保留 tmp，与 A2「无临时文件」冲突；清理会误删用户 tmp | catch/finally 删本次 tmp；仅 SIGKILL/断电可能残留；`cleanupStaleTmp` 跳过 `portfolio/`、只删 `isOwnTmp` 命名的孤儿 | SPEC A2；REVIEW B8/第三轮 B8 |
| B9 | A1 七文件 vs initialized 3 项；knowledge 两套形状 | 6 必建 + `knowledge.json` 可选惰性；`initialized.knowledge=false`；knowledge 唯一形状见 §3.7（`generatedAt/sourceRev/nodes[]/edges[]/truncated/dropped`） | SPEC A1；REVIEW B9/第三轮 B9 |
| B10 | `lastStudiedAt`/`lastTouchedAt` 无定义 | subject 加 `lastStudiedAt`；index SubjectRef 加 `lastTouchedAt`；open/note/explain/close 同事务更新；checkup/overview 使用 | SPEC A14/A15；REVIEW B10 |
| B11 | TASKS 派单无主/共写/依赖断点 | §9.2 R1–R12：T00 骨架、journal 归 T02、trail 依赖 T09、stance 改名、测试归属 | TASKS 结构；REVIEW B11 |
| B12 | 旧插件卸载/旧数据归档无任务 | §9.1 T00 前置：卸载、改名 `study.v1-backup-YYYYMMDD`、哈希清单、新根只认 `~/.dsh/study`、回滚 | SPEC R-2；用户裁定 J2 |

### 阶段 2 实现偏离记录（2026-12-04）

阶段 2 代码交付（154/154）后确认 9 处实现偏离；**以下 9 条均经 lead 裁定接受**，本文档按实现口径回写。2026-12-04 另追加第 10、11 条（同属 lead 裁定），共 11 条。

| # | 偏离/确认 | 文档落点 | 裁定 |
|---|---|---|---|
| 1 | `出题` journal 缺 `override` 留痕，无法证明「用户坚持第三轮」 | §3.8 `出题` payload 加 `override:boolean`；§4.2 ask 每次写 | lead 已裁定接受（SPEC A17） |
| 2 | `review.due` 只返回张数，没有本批剩余与剩余分钟；正文不敢报「今天 N 张」 | §2.5 due 加 `remaining`/`remainingMinutes`（本批，不是积压）；§4.4 公式 `ceil(remaining*1.2)`；正文允许本批计数 | lead 已裁定接受 |
| 3 | `quiz.grade` 只带 `results` 时一张卡都落不下 | §2.4 grade 可选 `questions[]`；单元按「题目 → `args.unit` → 当前游标 → 第一节」兜底；§4.2 grade 第 4 步 | lead 已裁定接受 |
| 4 | `ask`/`grade` 正文报对错题数，违反「不报分」 | §2.4 正文改「这轮记下了：N 道题（今天第 K 轮…）」「有两处要回头看」；对/错题数不报 | lead 已裁定接受 |
| 5 | checkup 持久化用 `continue/step_back/restart`，与实现词表不一 | §1.2 `dispositionOf(...) -> pass\|partial\|fail`；§2.4/§3.5/§4.2 统一；候选不足 3 按实际出题 | lead 已裁定接受 |
| 6 | `skip` 文档像在改调度；`nextDue` 语义不明 | §2.5/§4.4：只写 journal + `skippedOn=today`，不动 `intervalDays/due/lapses`；`nextDue` 回报原到期日 | lead 已裁定接受 |
| 7 | `open` 不说明是体检后重开还是正常写前检查；已有未收尾 session 无提示 | §2.3/§4.1 data 加 `resumeSource:'checkup'\|'pre-write'`；正文加「上一节还没收尾…」一行 | lead 已裁定接受 |
| 8 | explore 提案没说清「只建壳」边界 | §2.1 scaffold proposal 追加「探模式只建个壳，不列单元；学通了想系统学，随时能升成建。」 | lead 已裁定接受 |
| 9 | `units/<unit>.md` 首行标题带 id 前缀 | §3.9 固定 `# <title>`，不带 id/kind 前缀；id 只在文件名/frontmatter | lead 已裁定接受 |
| 10 | 缺少「参数缺失/无当前会话」的通用码；close 强制 sessionId，收尾后省略 id 无法幂等重试 | SPEC 拒绝码表加第 23 码 `STUDY_E_INPUT_INVALID` + 附录 D8；§2.0 词表/§2.3 action 表/§4.1 close 改为 sessionId 可选、锁内解析、无会话 `INPUT_INVALID`、同 payload 无 id 仍幂等（`lastClose.key` 反推） | 2026-12-04 lead 裁定 |
| 11 | finish 有 `unclearAnswer` 仍追问；缺答案与有答案共用同一文案 | §2.3 finish data/text + §4.1 finish 步骤：有非空答案 → 正文「这遍讲通了，存到 vN。记下了：<答案>。」、`askUnclear:false`、`recorded:true`；缺答案才追问、`askUnclear:true` | 2026-12-04 lead 裁定 |

---

## 13. 阶段 3 增量（材料 / 图谱 / 看板 / 升格归档）

> 本节是**追加契约**，不重写 §1–§12。与 §2/§3 旧描述冲突处，以本节为准；旧描述保留为阶段 1–2 契约。阶段 3 **不新增工具名、不新增 action**：`study_materials` 仍 add/cite/touch，`study_map` 仍 graph/trail/export，`study_status` 仍 overview/subject/reviews/trail，`study_curriculum` 仍 scaffold/upsert/validate/show/promote/archive。

### 13.1 `materials.json` 与 `study_materials`

#### 13.1.1 文件与唯一形状

路径：`subjects/<id>/materials.json`。材料从 `subject.json.materials` 拆出后，**本文件是唯一真相**；`subject.json.materials` 只作阶段 1–2 兼容读取，阶段 3 不再写它。

```json
{
  "schemaVersion": 2,
  "materials": []
}
```

`Material`（阶段 3 形状；§3.3 旧形状仅作迁移输入，`status/locator/expiresAt/touchedAt` 不再写入）：

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `id` | string | 是 | `mat-` + 8 位小写十六进制 | — | 学科内唯一；add 自动生成 |
| `title` | string | 是 | 1–200 字 | — | 用户资料标题，原样保存 |
| `kind` | string | 是 | `book`/`paper`/`course`/`article`/`regulation`/`other` | — | 决定 freshness 默认 |
| `where` | string | 是 | ≤200 字 | `''` | 书/课/章节/条文位置 |
| `url` | string | 是 | ≤500 字 | `''` | 可空；不校验可达性 |
| `note` | string | 是 | ≤500 字 | `''` | 用户备注，原样保存 |
| `freshness` | string | 是 | `none`/`6m`/`5y` | 按 kind | regulation→6m；book→5y；其余→none |
| `addedAt` | string | 是 | ISO 8601 | — | 首次入库 |
| `lastCheckedAt` | string | 是 | ISO 8601 | `addedAt` | touch 更新；cite 不改 |
| `cited` | array | 是 | `Cite[]` | `[]` | 按 unitId 去重 |

`Cite`：

| 字段 | 类型 | 必填 | 范围 | 说明 |
|---|---|---|---|---|
| `unitId` | string | 是 | 已存在单元 | 同一 unitId 只保留一条 |
| `readTo` | string | 是 | 1–200 字 | 读到哪：页码/章节/条文；旧 `locator` 映射到此 |
| `at` | string | 是 | ISO 8601 | 本次 cite 时间 |

最小样例：

```json
{
  "schemaVersion": 2,
  "materials": [
    {
      "id": "mat-a1b2c3d4",
      "title": "民法典",
      "kind": "regulation",
      "where": "第 148 条",
      "url": "",
      "note": "欺诈可撤销",
      "freshness": "6m",
      "addedAt": "2026-12-04T10:00:00+08:00",
      "lastCheckedAt": "2026-12-04T10:00:00+08:00",
      "cited": [
        { "unitId": "fraud", "readTo": "第 148 条", "at": "2026-12-04T10:05:00+08:00" }
      ]
    }
  ]
}
```

不变量：

1. `id`/`title` 学科内唯一；`id` 不以 `mat-` 开头或长度不对 → `STUDY_E_INPUT_INVALID`。
2. `cited[].unitId` 必须能在 `units.json` 找到；找不到 → `STUDY_E_UNIT_NOT_FOUND`。
3. `expiresAt` **不落盘**，由 `materialExpiryFor(freshness,lastCheckedAt)` 派生；旧文件的 `expiresAt/status/locator` 不迁移为真相。
4. 文件缺失等价于 `{schemaVersion:2,materials:[]}`；不因缺失报错。

#### 13.1.2 兼容迁移

`loadMaterials(id)`：

1. 有 `materials.json` → 校验 `schemaVersion===2`、`materials` 数组，返回。
2. 无文件、`subject.json.materials` 为空/缺 → 返回空文件（不写盘）。
3. 无文件、`subject.json.materials` 非空 → 返回**内存迁移视图**：`touchedAt→lastCheckedAt`、`addedAt` 保留、`cited:[]`、丢弃 `status/locator/expiresAt`；**读不写盘**。
4. 首次 add/cite/touch 在根锁内重读；若仍无文件，先 `saveMaterials` 写迁移视图，再执行本次动作；写成功后 `subject.materials` 不再作为读源（保留旧值，不回写、不清空，避免破坏旧数据）。
5. `show/status/export` 只读走同一 `loadMaterials`，因此迁移前也能看到旧材料。

**不新建 `materials.json` 的时机**：`scaffold`、`show`、`status`、`validate`、`map` 都不创建；只有第一次材料写动作创建。`scaffold` 的 6 必建清单不变，`materials.json` 是第 7 个可选文件。

#### 13.1.3 add / cite / touch

`add`：

1. 校验 `subject` 存在且非 archived；`title` 非空、≤200；`kind` 在枚举内（**新建时必填；同 title 已存在时可省**）；`where/url/note` 长度合规；`freshness` 若给必须在枚举内。
2. `titleKey = title.trim().replace(/\s+/g,' ').toLowerCase()`；在现有材料中找 `title.trim().replace(/\s+/g,' ').toLowerCase()===titleKey`（SPEC A20：大小写不敏感、trim 后去重）。
3. 命中 → **不新建**：只更新传入的 `where/url/note`（未传的保持原值）；`kind/freshness/addedAt/lastCheckedAt/cited` 不变；`kind` 与旧值不同则 warning `kind 以首次为准，没有改`，不报错。返回 `{created:false,material}`。
4. 未命中 → 生成 `mat-<8hex>`；`addedAt=lastCheckedAt=now`；`cited=[]`；`freshness` 未给按 kind 推导；返回 `{created:true,material}`。
5. 写 `materials.json` 后追加 journal `资料`，payload `{op:'add',materialId,created}`；写失败按 §5.4。
6. 正文：新建 `记下了（你的资料）：「<title>」（<kind 中文>）。`；已存在 `这份之前记过，更新了出处。`

`cite`：

1. 校验 subject/archived；`materialId` 必填；材料不存在 → `STUDY_E_TOUCH_MATERIAL_MISSING`（复用同一码，不新造）；`unitId` 必填且单元存在，否则 `STUDY_E_UNIT_NOT_FOUND`；`readTo` 必填、1–200。
2. 在 `cited` 中按 `unitId` 找：有则替换 `readTo/at`，无则 push `{unitId,readTo,at:now}`；`lastCheckedAt` **不变**。
3. 写文件 + journal `资料` `{op:'cite',materialId,unitId}`；返回 `{material,created:false}`。
4. 正文：`标为读过了：<单元标题>，读到「<readTo>」。`（单元标题不带 id）。

`touch`：

1. 校验 subject/archived；`materialId` 必填；不存在 → `STUDY_E_TOUCH_MATERIAL_MISSING`；不要求 `unitId`。
2. `lastCheckedAt=now`；不改 `cited/addedAt/freshness`。
3. 写文件 + journal `资料` `{op:'touch',materialId}`；返回 `{material,created:false}`。
4. 正文：`已记下这次核对。`；若 `freshness:'none'` 追加 `这份不设时效。`

**幂等**：同一 `add` 同 title 重复调用不重复建；同一 `cite` 同 unitId 重复调用只保留最后一次 `readTo/at`；同一 `touch` 重复调用只刷新 `lastCheckedAt`。三者都不因重复报错。

#### 13.1.4 时效与 list 输出

`materialExpiryFor(freshness,lastCheckedAt)`：

- `none` → `null`；
- `6m` → `lastCheckedAt` 加 6 个日历月；
- `5y` → 加 60 个日历月。

`expired = expiresAt!==null && today >= expiresAt`（按本地日期比较，不用“天数差”）。

`list` **不是** `study_materials` 的新 action：材料列表由 `study_status.subject` 的 `materials` 字段输出。`MaterialLine`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id/title/kind/freshness` | string | 原样 |
| `lastCheckedAt` | string | ISO |
| `expiresAt` | string\|null | 派生 |
| `expired` | boolean | 派生 |
| `citedUnits` | string[] | 去重 unitId，**不显示 id**，只给 `unitTitle[]` 也行；text 只用标题 |

`subject` 的 text 在材料区只写：

- 无过期：`材料 3 份。`
- 有过期：`材料 3 份，其中 1 份该核一下了。`
- 禁止：`逾期`、`超过 N 天`、`已过期 N 天`、`落后`、`未完成`。

#### 13.1.5 禁词与引语（材料标题/备注）

材料标题/备注是**用户资料**，不是产品口吻，也不冒充用户“原话”。规则只取一条，不两头都算通过：

1. 入库**不因禁词拒绝**（否则《分数》这类书名无法记）；只做长度/类型/枚举校验。
2. 所有产品输出引用材料标题/备注时，必须走 `renderMaterialQuote(text)` → `你的资料：「<text>」`；整段在 `「…」` 内，前缀可被 `stripLearnerQuotes` 剥掉。
3. `stripLearnerQuotes` 增加第四类来源 `你的资料：`，只用于材料引用；不改变 `上次你说：`/`你的原话：`/`当时你说：` 三类用户原话的语义。
4. **材料入库不拒**：add 不在写盘前调用会抛的 `assertNoForbidden`；该函数只用于输出侧断言/测试，生产写入不调用。输出引用材料标题/备注时必须先 `renderMaterialQuote`，再允许测试用 `assertNoForbidden(stripLearnerQuotes(...))` 断言（此时整段是引语）。
5. `export.md` 的材料段同规则；`where`/`url` 是出处字段，原样输出、不加引号，但不得拼接产品评价。

#### 13.1.6 返回与错误码

`study_materials` 成功 output 沿用 §2.0 `{text,data}`；`data` 统一 `{material:Material,created:boolean,expired:boolean}`（cite/touch `created:false`）。

错误码（不新增）：

`STUDY_E_SUBJECT_NOT_FOUND`、`STUDY_E_ARCHIVED`、`STUDY_E_INPUT_INVALID`（缺 title/materialId/readTo、长度/类型错）、`STUDY_E_SECTION_UNKNOWN`（kind/freshness 非法）、`STUDY_E_TOUCH_MATERIAL_MISSING`（materialId 不存在；复用现有实现名，见 §13.6）、`STUDY_E_UNIT_NOT_FOUND`、`STUDY_E_CONCURRENT_WRITE`、`STUDY_E_CORRUPT_JSON`、`STUDY_E_SCHEMA_VERSION`、`STUDY_E_PATH_TRAVERSAL`。

---

### 13.2 `study_map`：graph / trail / export

#### 13.2.1 graph 派生与惰性缓存

`graph` 无缓存 / `sourceRev` 不匹配 / 缓存损坏 → 从源数据（`units.json`、`subject/note.md`、`explain/*.md` 元数据、`journal.jsonl`）重建并写回 `knowledge.json`；缓存命中则直接用。形状与时机以 §2.1 为唯一权威；绝不写任何源数据。`deriveGraph` 返回 `KnowledgeFile`。

节点：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | `u:<unitId>:c:<index>`（concept）/`:n:<index>`（note point）/`:x:<index>`（unclear） |
| `label` | string | 概念原文/要点/未懂点，≤120 字，超出截断加 `…` |
| `unit` | string | 单元 id（内部） |
| `unitTitle` | string | 单元标题（显示用） |
| `kind` | string | `concept`/`note`/`unclear` |
| `state` | string | `solid`/`met`/`unseen`/`shaky` |
| `weight` | number | 1–3；shaky=3、solid=2、met=1、unseen=1，仅排序用 |

边：

| 字段 | 类型 | 说明 |
|---|---|---|
| `from` | string | 依赖方单元 id |
| `to` | string | 被依赖单元 id |
| `kind` | string | 固定 `within`；不生成 cooccur/cross |

**四状态判定（按顺序取第一条命中）**：

```text
stateOf(unit):
  if note.unclear[unit] 非空
     or 最近一次 explain.verdict === 'fail'
     or 最近一次 quiz.grade 有 fail:
       return 'shaky'
  if unit.status === 'done'
     or 存在 explain.verdict === 'pass' 且其后无 fail:
       return 'solid'
  if 该单元有任意 journal 事件
     or note.points[unit] 非空
     or explain 有记录:
       return 'met'
  return 'unseen'
```

概念节点继承单元状态；`unclear` 节点恒 `shaky`；单元无概念时也要有一个 `u:<id>:c:0` 锚点，label=单元标题，避免整单元消失。

**80 节点上限**：`cap = clamp(maxNodes ?? 80, 10, 80)`；超限按**固定顺序**裁剪，不许实现者自选：`unseen → met → solid → shaky`（`shaky` 最后砍）。同一状态内先砍非锚点 concept/note，再砍单元锚点；同层按度数升序、`id` 升序。`shaky` 只在其他状态都砍完仍超时才动。节点被裁后，**边只要任一端不在 `nodes` 中一并删除**。`dropped` 只统计节点，`truncated = dropped>0`。

**单学科**：`subject` 必填；只画该学科。`includeCross` 保留参数但忽略（warning `阶段 3 只画单学科`），不生成跨学科边，不做全局宇宙图。

**返回 data**：`{nodes:Node[],edges:Edge[],truncated:boolean,dropped:number,rendered:string,path:'subjects/<id>/knowledge.json',cached:boolean}`。

**text**：

- tree：`<title> · 概念图（N 个节点）` + `- <label> [已讲通|学过|没碰|待补]`；子节点按 unit 缩进。
- mermaid：三反引号 `mermaid` + `graph TD`；label 转义 `"`/`<`/`>`/`&`；不输出 HTML。
- 超限：`…（80 个节点，还有 N 个没画）`。

#### 13.2.2 trail

与 `study_status.trail` 同一函数、同一数据源 `journal.jsonl`；只陈述，不评价：

- 允许：`12-04 建了学科`、`12-04 学了 25 分钟`、`12-04 过了 4 张卡`、`12-05 讲了「命题」`。
- 禁止：`连续 N 天`、`中断`、`落后`、`逾期`、`还差`、`应该`、`建议你`、`排名`。
- 空档不补“你已 N 天没学”；只输出有事件的日子。
- `view` 仍 today/span/milestones；`days` 1–365；跨学科按 `subject` 可选过滤。

#### 13.2.3 export

写数据根 `export.md`（`Store.exportPath`），不是学科目录；覆盖前读 `index.exportHash`：

1. 文件不存在 → 写；成功后 `index.exportHash=sha256(bytes)`。
2. 存在且 hash 与 `index.exportHash` 相同（上次自己写的）→ 直接覆盖。
3. 存在且 hash 不同（用户手改）→ `STUDY_E_EXPORT_CONFLICT`，text 提示带 `force:true`；`force:true` 才覆盖。
4. 写入用 `writeJsonAtomic` 同款临时文件+rename；失败不留 tmp。

`export.md` 结构（按学科）：

```markdown
# 学习台账
生成于 2026-12-04

## 逻辑学（build）
### 概况
为什么学：…
现在会：…
### 单元树
- 命题 [已讲通]
- 论证 [学过]
### 便签
> 你的原话：「…」
### 讲解与复盘
讲解 3 版；复盘 2 段。
### 材料
- 你的资料：「逻辑学导论」（book）
### 最近轨迹（最近 50 条）
- 12-04 学了 25 分钟
- 12-04 过了 4 张卡
```

每个学科固定 6 节，标题逐字为：`概况`、`单元树`、`便签`、`讲解与复盘`、`材料`、`最近轨迹（最近 50 条）`；`最近轨迹` 只取最近 50 条；空节写 `（还没有）`。单元只出现标题，不出现 `u1` 等内部 id。用户原话/便签/材料引用都必须走 `「…」` + 来源前缀；`stripLearnerQuotes` 可剥。`data` 沿用 `{written:true,path:'export.md',bytes,subjects}`。

**错误码**：`STUDY_E_SUBJECT_NOT_FOUND`、`STUDY_E_LEGACY_DATA`、`STUDY_E_EXPORT_CONFLICT`、`STUDY_E_SECTION_UNKNOWN`（format 非法）、`STUDY_E_CONCURRENT_WRITE`、`STUDY_E_PATH_TRAVERSAL`、`STUDY_E_CORRUPT_JSON`。

---

### 13.3 `study_status` 的 reviews / trail

#### 13.3.1 reviews

`section:'reviews'` 的 `subject` 改为**可选**：

- 给了 `subject`：只取该学科本批到期卡。
- 未给：跨所有 `status==='active'` 学科汇总，按 `due` 升序、同学科按 `unitId`。
- 只返回**本批**：`remaining = today.length`；`remainingMinutes = remaining===0?0:ceil(remaining*1.2)`。
- **绝不**返回 backlog、到期总数、逾期数、未来到期数；不得用“还剩 N 张（共 M 张）”句式。

`data`：`{section:'reviews',today:CardLine[],queueDate:string,limit:number,remaining:number,remainingMinutes:number}`；`CardLine` 沿用 §2.5，不新增 backlog 字段。

`text`：

- `这一批还剩 3 张。`
- `这一批做完了。`
- 禁止 `共`、`积压`、`逾期`、`还有 N 天`、`落后`。

#### 13.3.2 trail 与 subject 材料

- `trail` 与 `study_map.trail` 同源同口径；`overview` 仍三段，不改。
- `subject` 的 `data` 增加可选 `materials:MaterialLine[]`；`text` 材料区按 §13.1.4，只写“该核一下了”，不写天数。
- `subject` 的 `intro/next` 不因材料过期改变推荐；材料不是排程。

---

### 13.4 `study_curriculum` 的 promote / archive

#### 13.4.1 状态机

| 当前 | 目标 | 允许 | 前置 |
|---|---|---|---|
| explore | build | 是 | `goal`/`baseline` 非空；`confirmed:true` |
| build | sprint | 是 | `deadline` 合法；`confirmed:true` |
| 同姿态 | 同姿态 | 是（幂等） | 返回 `unchanged:true`，不写盘、不写 journal |
| build | explore | 否 | `STUDY_E_INPUT_INVALID`（不降级） |
| 任意 | 任意 | 否 | archived/frozen 按 §13.4.3 |

#### 13.4.2 promote 步骤

1. `assertSafeId(subject)`；`detectLegacy`；学科不存在 → `SUBJECT_NOT_FOUND`；`status==='archived'` → `STUDY_E_ARCHIVED`（文案“学科已归档”）；`frozen===true` → `STUDY_E_ARCHIVED`（文案“课纲是冻住的，改单元之前先 unfreeze”）。
2. `stance` 必须是 `build`/`sprint`；缺/非法 → `STUDY_E_INPUT_INVALID`。
3. 当前 `subject.stance===target` → `{unchanged:true,from,to,kept,added:[]}`；不写盘、不写 journal。
4. `explore→build`：`goal`、`baseline` 均非空（trim 后）；缺任一 → `STUDY_E_INPUT_INVALID`，`data.missing` 列出缺项，**不写盘**；text 先问「这科你为什么要学、现在会什么？」，不得硬写空串。
5. `build→sprint`：`deadline` 必填且 `YYYY-MM-DD` 合法；缺/非法 → `STUDY_E_INPUT_INVALID`，不写盘。
6. `confirmed!==true` → 返回提案 `{proposal:true,from,to,missing:[],kept:{...}}`，不写盘；text 一句确认。
7. `confirmed===true` → 锁内重读；保留 `units/note/explain/cards/materials` 全部（promote 不接收 `units`、不重生成单元树）；写 `stance`（及 sprint 的 `deadline`）、`goal`/`baseline`（传入非空时）、`updatedAt`、`rev+1`；写 `subject.json`；journal `升格` payload `{op:'promote',from,to,kept:{notes,explains,cards,outputs},added:[]}`。
8. 返回 `{from,to,kept:{notes,explains,cards,outputs},added:[],unchanged:false}`。

**幂等**：已是目标姿态重复调用 → `unchanged:true`、同 rev、无 journal；不同 `goal/baseline` 但同目标 → 仍 unchanged（姿态没变），只提示“目标没改，只更新了目标描述”需要走 `upsert`/后续修改，不在 promote 里静默改。

#### 13.4.3 archive 步骤与只读态

1. `assertSafeId(subject)`；不存在 → `SUBJECT_NOT_FOUND`；`status==='archived'` → 幂等 `{unchanged:true,status:'archived',archivedAt}`，不写盘、不写 journal。
2. `frozen===true` → `STUDY_E_ARCHIVED`（文案“课纲是冻住的，改单元之前先 unfreeze”；归档是破坏性动作，不允许绕过冻结）。
3. `confirmed!==true` → 提案 `{proposal:true,status:'active',archivedAt:null}`，不写盘。
4. `confirmed===true` → 锁内重读；`status='archived'`、`archivedAt=now`；写 `subject.json`；`index.subjects[].status='archived'`、`archivedAt=now`；journal `归档` payload `{reason:args.reason??''}`。
5. 文件全留：`units/resume/cards/note/explain/portfolio/materials` 不删、不改；`overview` 不再列该科；`show/export/status.subject` 仍可读。
6. 返回 `{status:'archived',archivedAt,unchanged:false}`。

**只读态区分**（同一个错误码，文案必须不同）：

| 状态 | 拒绝的写 | 错误码 | 文案 |
|---|---|---|---|
| `frozen:true` | 仅课纲写：upsert 增删改单元（`unfreeze` 除外）、promote、archive；session/quiz/review/materials 照常 | `STUDY_E_ARCHIVED` | `课纲是冻住的，改单元之前先 unfreeze` |
| `status:'archived'` | 所有写（含便签/材料/讲解/卡） | `STUDY_E_ARCHIVED` | `学科已归档，只读。` |

`show/export/status` 读不拦；`unfreeze` 只解冻课纲，不解归档；归档无反向操作（U6）。

---

### 13.5 阶段 3 验证点（给测试/审查用）

1. `add` 同 title 两次：文件只有 1 条，`created` 分别 true/false；`where/url/note` 更新，`kind` 不变。
2. `touch` 不存在 materialId → `STUDY_E_TOUCH_MATERIAL_MISSING`；`cite` 单元不存在 → `STUDY_E_UNIT_NOT_FOUND`；两者都不写盘。
3. `materials.json` 缺失、`subject.materials` 有旧数据 → `status.subject` 能显示；首次 add 后文件生成、旧 `subject.materials` 不变。
4. `freshness:'6m'` 的 `lastCheckedAt` 加 6 个月后 `expired=true`；text 只说“该核一下了”，无天数/逾期。
5. graph 首次/失配/损坏时重建并写回 `subjects/<id>/knowledge.json`，命中直接用；只写该缓存，源数据字节不变、`journal.jsonl` 行数不变；删缓存可重建且结果一致；节点 >80 时 `truncated=true`、`dropped>0`；无跨学科边。
6. 同单元有 unclear → 该单元所有概念节点 `shaky`；单元 done 且无 unclear → `solid`。
7. `trail` 空档 30 天：输出无“30 天没学/落后/中断”。
8. export 手改后无 force → `EXPORT_CONFLICT`；force 覆盖；自己写的不冲突。
9. reviews 只返回本批 `remaining`，无 subject 时跨学科；text 不含“共/积压/逾期”。
10. promote explore→build 缺 goal → `STUDY_E_INPUT_INVALID` 且 `data.missing` 含 `goal`；补全后 confirmed 写盘；promote 前后 units/note/explain/cards/materials 不变（不重生成单元树）；重复 promote 同目标 unchanged 且 rev 不变。
11. archive 后 overview 不列、写操作 `STUDY_E_ARCHIVED` 文案“学科已归档”；frozen 仅课纲写（upsert 增删改单元、promote、archive）报 `STUDY_E_ARCHIVED`、文案「课纲是冻住的，改单元之前先 unfreeze」；session/quiz/review/materials 照常可写。

### 13.6 新增/变更签名与错误码（回执用）

**签名（§1.2 追加）**：

```ts
type Freshness = 'none' | '6m' | '5y'
interface MaterialsFile { schemaVersion: 2; materials: Material[] }
```

```text
materialsPath(id: string): string
loadMaterials(id: string): Promise<MaterialsFile | null>
saveMaterials(id: string, value: MaterialsFile): Promise<void>
migrateMaterials(subject: SubjectFile): MaterialsFile
materialLine(m: Material, today: string): MaterialLine
materialExpiryFor(freshness: Freshness, lastCheckedAt: string): string | null
materialExpired(freshness: Freshness, lastCheckedAt: string, today: string): boolean
renderMaterialQuote(text: string): string
deriveGraph(subject: SubjectFile, units: Unit[], entries: JournalEntry[], opts: { includeCross?: boolean, maxNodes?: number }): KnowledgeFile
renderTree(k: KnowledgeFile): string
renderMermaid(k: KnowledgeFile): string
```

**不新增工具/action**；`graph(store,args)`、`trail(store,args)`、`exportMarkdown(store,args)`、`promote(store,args)`、`archive(store,args)` 沿用既有签名，仅行为按本节。`graph(store,args).data.path` 恒为 `subjects/<id>/knowledge.json`（相对数据根，`<id>` 为学科 id）；`cached` 命中为 `true`、重建为 `false`。

**新错误码**：无。`STUDY_E_INPUT_INVALID` 复用 SPEC 第 23 码；`STUDY_E_TOUCH_MATERIAL_MISSING` 复用 SPEC 第 24 码（D9），阶段 3 不新造码。

---

## 14. v0.6.0 增量（语言）

> 本节是**追加契约**，不重写 §1–§13、不推翻 DESIGN §1–§16。冻结面（七工具名、`OUTPUT_SCHEMA`、24 个错误码）除下文点名的两处窄化外全部不动。语言是**界面**，不是**内容**：用户原话、学科/单元标题、材料标题与引语、导出文件里的用户内容一律不进 i18n。

### 14.1 数据 schema：`settings.json`

位置：`<root>/settings.json`，`root` 走 `lib/paths.js:44-51` 的 `resolveRoot(config)`（`DSH_STUDY_ROOT` > `config.root` > `~/.dsh/study`）。与 `index.json` 同级，不进 `subjects/<id>/`。

```json
{
  "schemaVersion": 1,
  "language": "zh",
  "updatedAt": "2026-12-04T00:00:00.000Z",
  "rev": 3
}
```

| 字段 | 类型 | 必填 | 枚举/范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `schemaVersion` | number | 是 | 恒 `1` | `1` | **独立于** `lib/schema.js:16` 的 `SCHEMA_VERSION = 2`；两者互不驱动 |
| `language` | string | 是 | `zh` \| `en` | `zh` | 唯一真值源 |
| `updatedAt` | string | 是 | ISO-8601 | 写入时刻 | 只作审计与"问过没"的佐证 |
| `rev` | number | 是 | ≥1 整数 | `1` | 每次写 +1，CAS 用；与学科 `rev` 无关系 |

- **路径登记**：`lib/paths.js:32-37` 的 `ROOT_FILES` 增 `settings: 'settings.json'`。`FILES`（每学科文件）不动。
- **写入**：`lib/lock.js` 加锁 → `lib/atomic.js` 原子写 → `rev+1`。**不写 `journal.jsonl`**（语言不是学习行动，写进台账会污染轨迹）。
- **首次生成**：不预建。文件不存在即「没问过语言」；`setLanguage` 是唯一创建点。
- **损坏**：JSON 解析失败 / `schemaVersion` 不是 1 / `language` 不在枚举 → **读路径**降级并附 warning（`source:'default'`），**写路径**抛 `STUDY_E_CORRUPT_JSON` 且不覆盖。这是对「失败必抛错」的窄化例外，作用域仅限本文件的读。
- **优先级**（唯一权威表述，DESIGN §17.1 / SPEC A38 引用此条）：`settings.json.language` → `config.language` → `'zh'`。`config.language` 只在安装/重载时作初始值被读一次，之后永不回写。

### 14.2 Config 声明：**不声明 `export const Config`**

`index.js` 保持现状（无 `Config` 导出），`apply(ctx, config)` 照常收到行配置对象，新增读取 `config.language`（不合法值按 `zh` 处理并 warn，不抛——装配期抛错会让整个插件加载失败）。

理由（均带证据）：

1. **开发态解析不到 schemastery**。`node --input-type=module -e "import.meta.resolve('@deepseek-ai/schemastery')"` 在 `E:\DSHdesign\Plugins\learning\dsh-study` 下报 `ERR_MODULE_NOT_FOUND`；在 `C:\Users\37685\.dsh\profiles\desktop\node_modules\dsh-plugin-zotero` 下解析到 `…/@deepseek-ai/schemastery/lib/index.mjs`。profile 里的 `dsh-self-study` 是 Junction → 仓库路径，Node 按 realpath 解析，声明了反而先把开发态加载搞挂。
2. **宿主不会自动画表单**。`dsh-settings/README.md:39`：「Each form reports `autoGenerate`, enabled by default, for clients that build pages from the schema; **no shipped client does so yet**.」四个官方配置页（`dsh-client-ui-settings-shell` 等）都是手写 companion 客户端。
3. **不满足热切**。`references/configuration.md`：普通字段改动**重启插件**令 `apply` 重建；只有 `.volatile()` 原地更新。语言要求随时改。

若日后要补 `Config`，前置条件是：`peerDependencies` 加 `@deepseek-ai/schemastery`（版本对齐宿主，本机实测 `3.20.0-alpha.2`），且开发态改用「profile 安装的副本」而非 Junction 加载。不在 v0.6.0 范围。

### 14.3 i18n API（`lib/i18n.js` 新文件）

```ts
type Language = 'zh' | 'en'
interface LocaleTable { zh: string; en: string }

export function t(key: string, params?: Record<string, string | number>, lang?: Language): string
export function tOr(key: string, params: Record<string, string | number> | undefined, lang: Language, warnings: string[]): string
export function hasKey(key: string, lang: Language): boolean
export function localeKeys(lang: Language): string[]
export function resolveLanguage(store: Store, explicit?: Language): Promise<{ language: Language; source: 'settings' | 'config' | 'default'; warning?: string }>
export function setLanguage(store: Store, value: unknown): Promise<{ language: Language; source: 'settings'; changed: boolean; rev: number }>
```

- `MESSAGES: Record<string, LocaleTable>`，key 用点分命名空间：`tool.<tool>.<action>.<句>`、`err.<CODE>`、`status.<section>.<句>`、`card.<块>.<句>`、`skill.<步>.<句>`。
- **占位符**：`{name}`，`t('status.subject.rev', { rev })`；只做字符串替换，不转义、不做复数。中英占位符集合必须相同（14.7 第 2 条）。
- **取词顺序**：显式 `lang` 入参（测试用）→ `resolveLanguage` 的优先级（14.1）→ `'zh'`。
- **缺 key**：`tOr` 回退 `zh` 并向 `warnings` 追加 `missing i18n key: <key>`（英文固定串，不进翻译）；`t` 直调同样回退 `zh` 但不报。**不抛错**。理由：运行期抛错会把"少翻一句"升级成"工具挂掉"。回归测试保证键集一致，回退只作保险。
- **全角标点禁令**：`en` 值里不许出现 `，。；：、`；`zh` 值里的英文单词两侧留半角空格。
- **不翻译清单**（写进 `lib/i18n.js` 顶部注释，测试也验）：`quote`、`lastLine`、学科 `title`、单元 `title`/`criteria`/`concepts`、材料 `title`/`quote`/`where`、journal 的 `payload.quote`、`export.md` 的用户段落。

### 14.4 工具增量：`study_status` 加 `section:'language'`

`index.js:224` 的 `STATUS_PARAMETERS` 变更两处（`allowed` 同步）：

| 参数 | 变更 | 说明 |
|---|---|---|
| `section` | `enum` 追加 `'language'` | `['overview','subject','reviews','trail','language']` |
| `value` | 新增，可选，`string`，`enum:['zh','en']` | 仅 `section==='language'` 时有意义；其他 section 带了 → `STUDY_E_INPUT_INVALID` |

行为：

| 调用 | 行为 | 返回 `data` |
|---|---|---|
| `{section:'language'}` | 只读，**不写盘** | `{language, source, changed:false, options:['zh','en']}` |
| `{section:'language', value:'en'}` | 校验 → 锁内读改写 `settings.json`（`rev+1`）→ 用**新语言**回 `text` | `{language:'en', source:'settings', changed:true, rev}` |
| `{section:'language', value:'xx'}` | `StudyError(STUDY_E_INPUT_INVALID)`，不写盘，`data.allowed=['zh','en']` | — |
| `{section:'reviews', value:'en'}` | `STUDY_E_INPUT_INVALID`（`value` 只服务 language） | — |

**为什么不是第八个工具**：`TOOL_NAMES`（`index.js:37-45`）是导出常量、测试断言七件套；加工具要连带改 `OUTPUT_SCHEMA.action` 枚举、技能路由与一批断言，收益为零。`study_status` 本就是"问状态"的入口。**只读性**：仅在带 `value` 时写；A30 的只读约束只点名 `reviews` / `trail`，语言不在此列（SPEC A38 落字）。

**工具描述不热切**：`description` 在 `apply` 的 `ctx.effect` 里注册，按**启动时**的 `resolveLanguage` 取值；运行期改语言不会 dispose/re-register（避免重复注册与在途会话认不出工具）。输出层每次都重读 `settings.json`，所以"说完就变的是话，不是工具面板"。写进 README 已知限制。

### 14.5 路由与客户端

- **路由**：新增 `GET` / `POST /plugins/dsh-self-study/settings`（与现有卡片路由 `/plugins/dsh-self-study/card` 同族）。GET 返回 `{ok:true, data:{language, source, options:['zh','en']}}`；POST body 仅接受 `{"language":"zh|en"}`（多余键 → 400）。沿用 `lib/card-route.js:36-46` 的同源校验与 `no-store`；失败一律 `{ok:false, error}`，**永不 500**。
  - POST 必须走 `handler` 形态（原生 `req`/`res`）：`dsh-host-webserver/README.md` 明确 `resource` 形态在 HTTP 下只放行 GET/HEAD，其余方法 405 且不读 body。现有 `lib/card-route.js:104-120` 是 `resource` 形态，需并列一个 handler 路由。
- **设置面板**：`lib/client.js` 注册 `plugins.bundle.config` 槽位（`key:'dsh-self-study'`，`view:'page'`），渲染一个 `<select>`；数据来自 `GET .../settings`，改动走 `POST`，成功后本地重取一次。槽位规则见 `dsh-client-ui-plugin-manager/src/client/config-ledger.ts`（`keysOf()` 读注册项 `options.key`）。
- **卡片**：`lib/card-data.js` 的 payload 增两个字段——`language: 'zh'|'en'`、`strings: Record<string,string>`（卡片用到的约 20 个 key 的当期译文）。`lib/client.js` 里的 ZH 表扩成 ZH/EN 两张，取值优先级：`data.strings` → 本地表（按 `data.language` 选）→ key 本身。刷新沿用 90 秒轮询 + 聚焦重取；面板 POST 成功后立即重取。

### 14.6 错误行为

| 场景 | 结果 | 写盘 |
|---|---|---|
| `value` 非 `zh`/`en` | `StudyError(STUDY_E_INPUT_INVALID)`，`data.allowed=['zh','en']` | 否 |
| `settings.json` 不存在 | 正常，`source:'config'` 或 `'default'` | 否（读） |
| `settings.json` JSON 坏 / 版本不对 / 值非法 | 读：warn + 降级；写：`StudyError(STUDY_E_CORRUPT_JSON)` | 读否 / 写否 |
| 并发写 | 锁超时 → `STUDY_E_CONCURRENT_WRITE`（既有码） | 否 |
| i18n 缺 key | 回退 `zh` + `warnings` 追加 `missing i18n key: <key>` | 否 |
| `config.language` 非法 | 装配期 warn，按 `zh`；不抛（抛了整个插件加载失败） | 否 |

**新错误码**：无。全部复用 `STUDY_E_INPUT_INVALID`（第 23 码）、`STUDY_E_CORRUPT_JSON`（第 17 码）、`STUDY_E_CONCURRENT_WRITE`（第 13 码）。

### 14.7 测试点

1. `t(key)` 在 `zh` 下逐字等于旧硬编码串（抽样 ≥20 条高频输出），210 例原断言不改。
2. 键集一致：`localeKeys('zh')` 与 `localeKeys('en')` 集合相同；每条两语言值非空；两语言的 `{name}` 占位符集合相同。
3. `en` 输出不含 CJK：夹具用纯 ASCII 学科/单元名，剥掉 `quote`/`lastLine` 等不翻译字段后断言 `!/[\u4e00-\u9fff]/`。覆盖 `status.overview`、`status.subject`、`curriculum.show`、`session.open`、`review.due`、`map.trail` 六个高频出口。
4. `en` 值不含全角标点 `，。；：、`。
5. `study_status {section:'language'}` 只读：文件不变、`rev` 不变、`journal` 行数不变。
6. `study_status {section:'language', value:'en'}`：`settings.json` 生成、`language:'en'`、`rev` 从 0→1；返回文案为英文；`journal` 未增行。
7. 非法 `value` → `STUDY_E_INPUT_INVALID` 且不写盘；`{section:'reviews', value:'en'}` 同码。
8. 优先级：`settings.json` 有 `en` 而 `config.language='zh'` → 生效 `en`；settings 缺、config 有 `en` → 生效 `en`；都没有 → `zh`。
9. 坏 `settings.json`（截断/`schemaVersion:99`/`language:'fr'`）：读降级 `zh` + warning；写抛 `CORRUPT_JSON`；原文件字节不变。
10. 切换语言后同一会话下一次工具调用输出语言变化（`en`→`zh` 与 `zh`→`en` 各一例）。
11. 卡片：`card-data` payload 带 `language` 与 `strings`；`strings` 语言随 `settings.json`；客户端在 `strings` 缺失时按 `data.language` 用本地表。
12. 路由：`GET .../settings` 200 且 `no-store`；`POST` 非白名单键 400；跨源 403；`PUT` 405；任何失败都不 500。

### 14.8 新增/变更签名与错误码（回执用）

**签名（§1.2 追加）**：

```ts
type Language = 'zh' | 'en'
interface SettingsFile { schemaVersion: 1; language: Language; updatedAt: string; rev: number }
interface CardStrings { language: Language; strings: Record<string, string> }
```

```text
settingsPath(root?: string): string
loadSettings(store: Store): Promise<SettingsFile | null>
saveSettings(store: Store, next: SettingsFile): Promise<void>
resolveLanguage(store: Store, explicit?: Language): Promise<{ language: Language; source: 'settings'|'config'|'default'; warning?: string }>
setLanguage(store: Store, value: unknown): Promise<{ language: Language; source: 'settings'; changed: boolean; rev: number }>
t(key: string, params?: Record<string, string|number>, lang?: Language): string
tOr(key: string, params: Record<string, string|number>|undefined, lang: Language, warnings: string[]): string
hasKey(key: string, lang: Language): boolean
localeKeys(lang: Language): string[]
```

**变更而非新增的工具面**：`STATUS_PARAMETERS.section` 枚举追加 `'language'`，新增可选 `value`；`TOOL_NAMES`、`OUTPUT_SCHEMA`、其余六个工具签名**不变**。

**新错误码**：无。`STUDY_E_INPUT_INVALID` 复用 SPEC 第 23 码，`STUDY_E_CORRUPT_JSON` 复用第 17 码，`STUDY_E_CONCURRENT_WRITE` 复用第 13 码。

---

## 15. 阶段 5 增量（数据安全 / 卡片来源 / 分享）

> 本节是**追加契约**，不重写 §1–§14。与 §2、§3、§5、§6 旧描述冲突处，以本节为准；旧描述保留为阶段 1–4 契约。
> 阶段 5 发一版 **v0.7.0**，按 **B 数据安全 → A 卡片质量 → C 分享** 落地。**不新增工具名**：`study_map` 加一个 action（`backup`），`study_curriculum.validate` 加 `deep`，`study_session.note` / `close` 加 `cardFromPoints`，`study_map.export` 加 `share` / `includeTime`。
> 三条硬约束不变：不排程、不评分、不代做。备份 / 体检 / 迁移属于**运维面**，不进学习语义：不写便签、不动 status、不参与图谱与复习计数。

### 15.0 决策表（先决策，后细节）

| # | 决策 | 理由 |
|---|---|---|
| D1 | 备份在**根锁内**做整根快照，成功后才删旧备份 | 快照必须落在一个一致点；先删后备份一旦中途失败就没有退路 |
| D2 | `backups/` 是根下唯一的第二类目录：不进 `index.json`、不算学科、备份不复制自身；分享报告是根下**单文件** `report.html` | 学科枚举只读 `subjects/`（`lib/paths.js:283 listSubjectIds`），根下多一个目录、一个文件都不会变成学科 |
| D3 | 迁移在 **dispatch 入口** `ensureSchema()` 跑；它只跑「裸读探版本」这一段，不先 `checkVersion`、不先 `detectLegacy`。`validate` 与 `backup` 不过 `ensureSchema`；两者取锁时传 `skipLegacyCheck:true` | 只读动作承诺不写盘；备份必须拿到「迁移前」的原样；v1 根只有 `checkLegacy` 能认，不能让它抢在 `SCHEMA_NEWER` 前面改变报错 |
| D4 | 数据版本**分两向**：低于当前 → 先备份再逐级迁移；高于当前 → 新增第 25 码 `STUDY_E_SCHEMA_NEWER`，拒绝写入且不改文件 | 「该升级插件」和「文件坏了」是两件不同的事，一句「版本不对」给不出下一步 |
| D5 | `source` 取**并集** `quiz\|explain\|checkup\|manual\|unclear\|points`；缺失/旧卡一律读成 `manual`；不迁移、不回填 | 与 `lib/schema.js:1108` 现行默认完全一致，已发布数据零改动 |
| D6 | 去重升到**学科级**，键 = `normalize(concept)`；命中则更新既有卡（`lapses+1`、重置 due），`unitId` 保留首次值，写回保留卡上原写法 | 同一概念换个单元、换个写法就不该再背一遍；学科级才能真正挡住重复卡 |
| D7 | 每单元活跃卡 6 张是**软上限**：只拦 `unclear`/`points` 的新卡，超限给提示句 + `skippedCards` 计数，不抛错 | 卡多不是错误；`quiz`/`explain` 卡对应一次真实失败或讲不通，不能被上限挡掉 |
| D8 | `cardFromPoints` 的下标问题（越界/重复/非整数）**逐项忽略 + warning**，其余条目照常建卡，绝不整单拒绝 | 一条下标写错不该让整次便签或收尾失败；用户在收尾时最不想看到的是「全部重来」 |
| D9 | 分享报告写根下 `report.html`（单文件、整根一份），hash 存 `index.reportHash`；跨学科覆盖前把旧档改名 `report.<旧学科id>.html` 保留一份。与 `export.md` 的 `exportHash` 各自独立、算法相同 | DESIGN §18.3 写明「单文件 `report.html`」；覆盖即丢数据不可接受；两种产物的冲突判定不该互相牵连 |
| D10 | 报告按**白名单**渲染；时长默认不出现，只有 `includeTime:true` 才出现 | 分享文件会离开本机；少写一句比多写一句安全 |

### 15.1 备份：`study_map {action:'backup'}`

#### 15.1.1 参数与返回

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `action` | `'backup'` | 是 | — | 枚举值追加在 `graph/trail/export` 之后 |
| `subject` | — | — | — | 备份是整根操作；带了也不缩范围（不校验，按 §2.0 多余的参数由宿主 schema 丢弃） |

返回 `data`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `action` | `'backup'` | |
| `path` | `string` | **相对**路径 `backups/<stamp>`；绝不返回绝对路径（§2.0） |
| `fileCount` | `number` | 复制进快照的文件个数 |
| `bytes` | `number` | 复制进快照的字节数（`stat.size` 累加） |
| `kept` | `number` | 保留份数（含本次，恒 ≤5） |
| `dropped` | `string[]` | 本次删掉的旧备份目录名（按删除顺序） |
| `journalWriteFailed` | `true`（可选） | 台账没写成；备份本身成功（§5.4 口径） |

正文（zh）：「备份好了：`backups/20261205-031207`（128 个文件，4.2 MiB）。留了最近 5 份，删了 1 份旧的。」
正文（en）：`Backed up to backups/20261205-031207 (128 files, 4.2 MiB). Kept the latest 5, removed 1 old one.`
i18n：`map.backup.done`、`map.backup.done.dropped`、`map.backup.done.kept`。

#### 15.1.2 目录与命名

- 最终目录：`<root>/backups/<YYYYMMDD-HHmmss>/`，**本地时区**（与 `lib/paths.js` 的 `today()` 同源，不引入 UTC），`YYYYMMDD` 8 位、`HHmmss` 24 小时制 6 位。
- 同秒冲突：目标已存在 → `<stamp>-2`、`<stamp>-3`…；后缀超过 `-99` → `STUDY_E_CONCURRENT_WRITE`（「同一秒备份 100 次」不现实，遇到即异常）。
- 构建目录：`<root>/backups/.tmp-<stamp>-<pid>-<seq>/`；复制完 `fs.renameSync` 到最终名（同盘原子，不做跨盘回退）。
- `backups/` 不存在则 `mkdir -p`（`lib/atomic.js:93 ensureDir`）；不写 `index.json`、不写学科。

#### 15.1.3 复制清单

| 复制 | 不复制 |
|---|---|
| `index.json`、`journal.jsonl`、`export.md`、`report.html`、`report.<学科id>.html`（旧报告保留档）、`settings.json` | `backups/`（自身，避免无限增长） |
| `subjects/<id>/` 整棵（`subject.json`/`units.json`/`resume.json`/`cards.json`/`materials.json`/`note.md`/`knowledge.json`/`explain/**`） | `.lock`（锁不是数据） |
| 用户自己放在根下的普通文件（有就复制，不改不删） | 任何 `isOwnTmp()` 命中的临时文件（`lib/atomic.js:41`） |
| | 符号链接：**跳过**，不跟随（避免把根外内容卷进快照） |

#### 15.1.4 步骤（一次调用，一把根锁）

1. **先查根在不在**（必须在取锁前）：`<root>` 目录不存在 → `STUDY_E_INPUT_INVALID`（第 **23** 码，**不是**第 8 码 `SUBJECT_NOT_FOUND`），message「数据根还没建立，先开一门学科再来备份。」。放取锁之前是因为取锁要写 `<root>/.lock`、`ensureDir` 会把根建出来——先取锁再报错，等于「备份顺手造了个空根」，还把第 23 码该说的「你还没有数据」变成了「文件系统错误」。
2. **不做 legacy 检查**：`backup()` 是纯复制，v1 根也允许备份（取锁传 `{skipLegacyCheck:true}`，见 §15.1.10）。理由：迁移前的那份备份很可能正是 v1 根，拦掉它等于让用户没有退路。
3. 进 `store.withLock()`（根锁，§5.1）：整个复制与保留策略都在锁内，别的工具调用排队，不会读到「复制了一半」的根。**备份期间不调用 `cleanupStaleTmp`**（§15.1.11）。
4. 读 `index.json`：不存在 = 空根（根目录在、只是还没开学科），允许备份（只备份实际存在的文件）；损坏 → `STUDY_E_CORRUPT_JSON`，一个字节都不写。
5. 建 `.tmp-…`，按 §15.1.3 递归复制，边复制边累计 `fileCount` / `bytes`。
6. `rename` 到最终名；`EEXIST` / `ENOTEMPTY` → 换 `-2`… 重试。
7. 保留策略：列 `backups/` 下匹配 `^\d{8}-\d{6}(-\d+)?$` 的**目录**，按目录名降序（= 时间降序，同秒的 `-2` 自然排在 `-1` 之后），保留前 5 个，其余递归删除，删掉的进 `dropped`。
8. 追加 journal `备份`（§15.1.8）；失败只记 warning，备份仍算成功。
9. 返回；释放锁。

#### 15.1.5 保留策略的边界

- 只数**符合命名**的目录：`.tmp-*`、用户手动放进去的 `my-notes/` 一律不动、不删、不计数。
- 删除只在**本次备份成功之后**执行；删到一半失败 → 该目录留在原地，`dropped` 只列真正删掉的，warning 说明「有 1 份旧的没删掉」。
- 保留 5 份是**含本次**的 5 份，不是「再加 5 份」。

#### 15.1.6 失败语义（不得影响学习数据）

- 任何一步抛错：`finally` 里删 `.tmp-…`，**不写 journal、不删旧备份、不动 index / 学科 / 台账**。
- 抛出码分两类，顺序即判定优先级：
  - **根目录不存在** → `STUDY_E_INPUT_INVALID`（第 23 码，§15.1.4 第 1 步），message「数据根还没建立，先开一门学科再来备份。」；**不创建 `backups/`、不取锁、不写 journal**。
  - 其余失败（复制出错、`rename` 失败、同秒后缀用尽、锁超时）→ `STUDY_E_CONCURRENT_WRITE`（第 13 码，沿用 `store.writeFailure` 映射，`lib/store.js:676`），message「备份没写成（<code>），学习数据没动。」**`<code>` 里给具体原因**（`EACCES` / `ENOSPC` / `ENOTEMPTY` 用尽等），hint「再试一次；还不行就看看数据目录的磁盘和权限。」
- 已成功的旧备份保持原样；「备份失败」永远不会让根变成半新半旧。

#### 15.1.7 并发

- 进程内：`createLockGate()` 的 promise 链（既有）。
- 跨进程：`.lock`（`wx` 打开 + pid/at）。**备份持根锁时把超时抬到 `max(lockTimeoutMs, 30000)`**——复制大根可能远超 800ms，用 800ms 会把别人的正常写误判成冲突。
- 两个进程同时备份：先拿到锁的写 `<stamp>`，后拿到的同秒写 `<stamp>-2`，不互相覆盖。
- 备份期间另一次 `study_session.close` 会排队等备份结束（最多 30s）。**A47 的语义**：备份让并发写**最多等 30s**，期间不得丢写、不得写坏；只有等满 30s 仍拿不到锁才是 `STUDY_E_CONCURRENT_WRITE`。所以「备份慢」本身不产生错误码，只会让并发调用变慢；取 `max()` 而不是硬编码 30s，是为了尊重用户配的更长超时。

#### 15.1.8 journal `备份` 事件（根级）

```json
{"at":"2026-12-05T03:12:07+08:00","subject":null,"event":"备份","payload":{"path":"backups/20261205-031207","fileCount":128,"bytes":4404019,"kept":5,"dropped":1}}
```

- payload 白名单：`['path','fileCount','bytes','kept','dropped']`（`dropped` 是**数字**，不是数组；单行 ≤4KiB 不变）。
- **根级事件**：`subject` 允许 `null`（见 §15.8.2 的校验放行），不再用占位字符串。

#### 15.1.9 签名

```text
backup(store: Store): Promise<{
  action: 'backup',
  path: string,          // 'backups/20261205-031207'
  fileCount: number,
  bytes: number,
  kept: number,
  dropped: string[],
  journalWriteFailed?: true
}>
```

#### 15.1.10 入口集合：哪些 action 过 `ensureSchema`

迁移只在**写动作的入口**发生；两个例外是 `validate` 与 `backup`。

| 工具 / action | 过 `ensureSchema` | 说明 |
|---|---|---|
| `study_session` open/note/explain/chat/close | 是 | 写动作，写前数据必须是当前版本 |
| `study_quiz` ask/grade | 是 | 同上 |
| `study_review` due/submit/skip | 是 | 同上 |
| `study_materials` add/cite/touch | 是 | 同上 |
| `study_curriculum` scaffold/upsert/show/promote/archive | 是 | **`show` 也过**：它先确保 schema 再渲染——用户看不见这个副作用，但测试必须按此断言（否则 `show` 会把 v1 根留在原地） |
| `study_status` overview/subject/reviews/trail/language | 是（只探测） | v2 下只读 `schemaVersion`，无写盘 |
| `study_map` graph/trail/export | 是（只探测 / 写前） | 同上；`export` 的 `share:true` 也在此列 |
| `study_curriculum validate` | **不过** | 只读承诺优先；旧版本只在 `counts.schemaOutdated` 报数（§15.2.4） |
| `study_map backup` | **不过** | 备份必须拿到迁移前原样；**v1 根也允许备份**（纯复制，不改任何文件） |

**三段顺序（写死在 `ensureSchema` 里，不许调换）**：

1. **裸读探版本**：`fs.readFileSync` + `JSON.parse` 直接读 `schemaVersion`，**不经** `checkVersion`、**不经** `detectLegacy`。经 `checkVersion` 会把「版本不认识」提前炸成 `SCHEMA_VERSION`，经 `detectLegacy` 会把 v1 根提前炸成 `LEGACY_DATA`——两者都会挡住 `SCHEMA_NEWER` 的正确报法。
2. **认 v1**：`checkLegacy()` 只在「像 v1 的根」上抛 `LEGACY_DATA`，判定条件收窄为**存在 `subjects/<id>/curriculum.json` 或根 `curriculum.json`**（`lib/paths.js:318 detectLegacy` 现有 v1 标记的子集）。`version > 2` 一律不在 `checkLegacy` 处拦，交给第 3 段按 §15.3.5 报第 25 码。
3. **分两向**：低 → 备份 + 逐级迁移（§15.3.4）；高 → `STUDY_E_SCHEMA_NEWER`（`data.file` 指第一个太新的文件；同条件同码）。

**`store.withLock` 扩选项**：`withLock(fn, {skipLegacyCheck?: boolean, skipCleanupTmp?: boolean, timeoutMs?: number})`，三者缺省 `false/false/原值`（既有行为不变）。
- `ensureSchema` 传 `{skipLegacyCheck:true}`；`backup` 传 `{skipLegacyCheck:true, skipCleanupTmp:true, timeoutMs: Math.max(lockTimeoutMs, 30000)}`。
- 现有 `withLock` 实现（`lib/store.js:640`）在锁内先调 `cleanupStaleTmp`、再调 `checkLegacy`，三个开关必须同时管住这两步，否则文档承诺的「备份不清理 tmp、不建 `.lock` 之外的任何东西」做不到。

#### 15.1.11 与既有 `.tmp` 清理的关系

- `lib/atomic.js:185 cleanupStaleTmp(root)` 现状**递归遍历整根**。阶段 5 修一处：遍历时**跳过 `backups/`**（与现状跳过 `portfolio/` 同一处判断）。否则一次清理会走进快照目录，可能删掉「正好还在用」的 `backups/.tmp-…`。
- `backup()` 全程**不调用** `cleanupStaleTmp`；自己的 `.tmp-…` 由 `finally` 精确删除（§15.1.6）。
- 测试夹具造根时排除 `*.tmp`：比对快照前先按 `isOwnTmp()`（`lib/atomic.js:41`）过滤，避免把别的用例留下的临时文件算进 `fileCount`。

### 15.2 只读体检：`study_curriculum {action:'validate', deep:true}`

#### 15.2.1 参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `deep` | `boolean` | 否 | `false` | 深查三类跨文件一致性。**只接受 `true`**：`deep:false` 等同省略；其它非布尔值（`'yes'`、`1`、`{}`）→ `STUDY_E_INPUT_INVALID`（第 23 码）。`subject` 仍声明 required，`validate` 是唯一允许省略它的 action（§2.1 既有） |

- 不给 `subject` 且 `deep:true` → **扫全根**（所有活跃学科；archived 跳过，与浅查一致）。
- 给了 `subject` → 只查该学科，但互缺检查仍扫全 index——互缺是全局事实，只查单学科会漏掉「目录未登记」。

#### 15.2.2 三类检查的精确判定

| 类别 | 判定 | `issue.code` | `issue.data` |
|---|---|---|---|
| index ↔ `subjects/` 互缺 | (a) index 登记了 `id`，但 `subjects/<id>/subject.json` 不存在 → `missing`；(b) `subjects/<id>`（合法 id 目录）存在，但 index 未登记 → `unregistered` | `STUDY_E_SUBJECT_NOT_FOUND` | `{id, kind:'missing'\|'unregistered'}` |
| cards 引用不存在的学科 / 单元 | (a) 某卡 `unitId` 不在该学科 `units.json` 的 id 集合里；(b) `cards.json` 属于不在 index 的学科（互缺检查已记，这里**不重复记**）；(c) 同一学科内卡 `id` 重复（`CARD_KEYS` 现状不查重，深查补上） | `STUDY_E_UNIT_NOT_FOUND`（a）/ `STUDY_E_CORRUPT_JSON`（c） | `{id, card, unitId}` / `{id, cardIds:[...]}` |
| journal 坏行 | `journal.jsonl` 逐行 `JSON.parse` 失败，或解析出来不是对象 | 不进 `errors`（坏行不致命），进 `counts.journalBadLines` + 一条 warning | `{badLines, total}` 在 `data.counts` |

仍属只读报告、**不算错误**：
- `concept: null` 的卡（阶段 5 起允许）不报错；
- 每单元活跃卡 >6 不报错（软上限，§15.4.4），只在 `counts.overCapUnits` 给个数；
- `explain/**` 版本号断档（v1、v3 缺 v2）只在 `deep` 下报 warning。

#### 15.2.3 输出结构

`data`（`deep:true`）：

```json
{
  "ok": false,
  "deep": true,
  "errors": [
    {"code":"STUDY_E_SUBJECT_NOT_FOUND","message":"index 里登记了「逻辑学」，但目录不在。","data":{"id":"logic","kind":"missing"}},
    {"code":"STUDY_E_UNIT_NOT_FOUND","message":"「逻辑学」有 1 张卡指向不存在的单元 u9。","data":{"id":"logic","card":"card-1a2b3c4d","unitId":"u9"}}
  ],
  "counts": {
    "subjects": 3, "units": 42, "cards": 87, "materials": 6,
    "journalLines": 219, "journalBadLines": 2,
    "missingSubjects": 1, "unregisteredSubjects": 0,
    "orphanCards": 1, "duplicateCardIds": 0, "overCapUnits": 2,
    "schemaOutdated": 0
  },
  "ids": ["logic", "physics"],
  "total": 42
}
```

- 浅查（`deep` 省略/false）返回的 `data` 与 v0.6.1 逐字段相同，**只多一个 `counts.schemaOutdated`**（数字，0 = 全部是最新版本）；不出现 `deep`、不出现其它新增 `counts` 键。深查在此之上再加 §15.2.2 的键。
- 文本：沿用 `curriculum.validate.ok` / `issues` / `line` / `counts`；deep 时末尾追加 `curriculum.validate.deep_counts`（「坏行 2 条，越界卡 1 张，超 6 张的单元 2 个。」）。
- 每条 issue 的 `message` **不带绝对路径**（§2.0）；`data` 里只用学科 id / 卡 id，不用文件路径。

#### 15.2.4 「绝不写盘」的保证

- 不调 `store.withLock`（不取根锁）、不调 `ensureSchema()`（D3）。
- 不写 journal、不写 index、不写 cards、不重建 `knowledge.json`、不写 `export.md` / `report.html`、不创建 `backups/`。
- 只允许 `readFileSync` / `readdirSync` / `statSync` / `existsSync`。
- 硬验收：调用前后对整根算 `sha256((relpath, size, sha256(file))…)` 拼成的指纹，两次必须完全相等。**不用 mtime**：同秒写、时钟回拨都会让 mtime 骗人。`.lock` 也不许出现。
- `counts.schemaOutdated` 用**裸读**统计（`JSON.parse` 后读 `schemaVersion`，不经 `checkVersion`）：`schemaVersion !== TARGETS[file]` 的文件个数——**低于和高于当前版本都算**（高于当前即第 25 码的情形，这里只报数不拦）；**不迁移、不备份、不写回**，只报数。
- `validate` 整个动作全程裸读：任何文件的版本不匹配都只进 `counts.schemaOutdated` 或 issues，**绝不抛 `STUDY_E_SCHEMA_VERSION`**（第 19 码）；v1/v3 根上跑 validate 必须正常返回。

#### 15.2.5 与既有 `validate` 的关系

- 浅查四项（index 互缺、依赖、孤儿卡、resume 单元）原样保留；deep 只补 `kind`、补学科维度、新增重复卡 id 与坏行计数。
- 给了 `subject` 只查该学科（互缺检查仍扫全 index，因为互缺是全局事实）；不给则扫全部活跃学科（archived 跳过，与浅查一致）。

### 15.3 迁移：`lib/migrations.js`

#### 15.3.1 注册表形状

```js
/**
 * @typedef {{file:string, from:number, to:number,
 *            migrate:(raw:object, ctx:{root:string, file:string}) => object}} Migration
 */
export const MIGRATIONS = [] // 阶段 5 上线时为空表：现网全是 v2，机制先落地

/** 每个文件的当前目标版本；settings.json 走自己的 v1（DESIGN §17.3） */
export const TARGETS = {
  'index.json': 2, 'subject.json': 2, 'units.json': 2, 'cards.json': 2,
  'resume.json': 2, 'materials.json': 2, 'knowledge.json': 2, 'settings.json': 1,
}

export function planFor(file, from)          // → Migration[]；断链返回 null
export function migrateDocument(file, raw)   // → {doc, applied:[{from,to}], warnings:string[]}
export async function ensureSchema(store)    // → {migrated:[{file,from,to}], backup:string|null}
```

- **链必须连续**：`from=n` 的 `to` 必须是下一条的 `from`；断链 → `STUDY_E_SCHEMA_VERSION`（「不认识这一段，不猜」）。
- 一条 `migrate` 只做一版的事，纯函数：进 `raw`、出 `doc`，不碰磁盘；需要跨文件信息时经 `ctx` 传，不在函数里 `readFileSync`。
- 空注册表是**有意的**：`planFor(file, from)` 在 `from === TARGETS[file]` 时返回 `[]`，`ensureSchema` 退化为一次只读版本探测；机制正确性由 `test/migration.test.js` 的注入夹具证明（注册 `1→2`、`2→3` 两条假迁移，验证逐级、原子、失败不动原文件）。

#### 15.3.2 触发时机

- **入口集合见 §15.1.10**（含 `validate` / `backup` 两个例外，以及「`curriculum show` 也会触发」这个副作用）——此处不重复列表，避免两处表格打架。
- **三段顺序也见 §15.1.10**：裸读探版本 → 认 v1 → 分两向。`ensureSchema` 只做第 1 段与第 3 段，`checkLegacy` 留在 `withLock` 的既有位置（传 `skipLegacyCheck:true` 时跳过）。
- 进程内幂等：`store.schemaChecked` 标记 + 文件级再判 `schemaVersion`（防外部进程写回旧版）。
- 幂等键不是缓存：每次都真读版本号，标记只用来跳过「已确认全 v2」的重复扫描。

#### 15.3.3 版本两向（`checkVersion` 的拆分）

`lib/schema.js:343` 现状是「不等于 `SCHEMA_VERSION` 就抛 `STUDY_E_SCHEMA_VERSION`」。阶段 5 拆成两向，只在**迁移入口**生效，其余读取路径继续用既有 `checkVersion` 的严格相等：

| 方向 | 判定 | 行为 | 码 |
|---|---|---|---|
| 低于当前 | `version < TARGETS[file]` | 入迁移队列 → 先备份 → 逐级迁移 → 原子写回 | 无（成功时不抛） |
| 等于当前 | `version === TARGETS[file]` | 跳过 | 无 |
| 高于当前 | `version > TARGETS[file]` | **拒绝写入，不改任何文件**；先扫完全部文件再决定，连备份都不做 | `STUDY_E_SCHEMA_NEWER`（第 25 码） |
| 缺失 / 非数字 | 无 `schemaVersion` 或不是整数 | 沿用 `STUDY_E_CORRUPT_JSON`（`schema.version.missing`） | `STUDY_E_CORRUPT_JSON` |

#### 15.3.4 步骤（先备份，再迁移）

1. 读 `index.json`（不存在 = 空根，无迁移，直接返回）。
2. **扫描**：`index.json`、`settings.json`（存在才扫）+ 每个 `subjects/<id>/` 的 5 个 json。`knowledge.json` 是可重建缓存（§3.7），**不迁移**：`generatedAt/sourceRev` 不匹配时下一次 `graph` 自动重建。
3. 逐个比版本（§15.3.3）：先扫完全部再动手，保证「有一个文件太新」时连备份都不做、一个字节都不写。
4. 队列非空 → **先备份**（复用 §15.1 的 `backup()`；它是独立的一次根锁调用，`ensureSchema` 不嵌套锁，见 §15.3.6）。
5. 取根锁，**重读**每个待迁移文件（锁外读到的值一律作废，§5.1），用 `planFor` 逐级跑 `migrate`。
6. 用现网校验器校验新 doc（`validateIndex` / `validateSubject` / `validateUnits` / `validateCards` / `validateResume` / `validateMaterials`）：失败 = 迁移写错，抛 `STUDY_E_CORRUPT_JSON`，**不写**。
7. `writeJson(file, doc)`（`writeAtomic`：tmp + rename；`rev+1`、`updatedAt` 由 writer 更新）。一个文件失败 → 后续文件不写，已成功的不回滚（它们已是新版本且校验通过）。
8. 每个文件成功后追加 journal `迁移`（§15.3.7）。
9. 释放锁，返回。

#### 15.3.5 版本高于当前：第 25 码

| 项 | 值 |
|---|---|
| 码 | `STUDY_E_SCHEMA_NEWER` |
| 触发 | 任一被扫描文件的 `schemaVersion > TARGETS[file]` |
| message(zh) | 「数据文件 `{file}` 是更新的版本（v{found}），这个插件只认到 v{supported}；这次什么都没写。」——`{file}` 取**第一个**太新的文件的相对路径（如 `subjects/logic/cards.json`），不写绝对路径 |
| hint(zh) | 「升级 dsh-self-study 再试；或者从 `backups/` 里恢复一份旧版本的数据。」 |
| message(en) | `cards.json is a newer version (v3) than this plugin understands (v2). Nothing was written.` |
| data | `{file, found, supported}` |
| 副作用 | **零**：不备份、不迁移、不写 journal、不动任何文件 |

为什么不复用 `STUDY_E_SCHEMA_VERSION`：那个码现在的语义是「这个文件我看不懂/不认识的版本」（断链、非法版本号），用户要做的是**换数据**；`SCHEMA_NEWER` 说的是「数据比我新」，用户要做的是**升级插件**。两者混用会让唯一可执行的下一步消失。

#### 15.3.6 失败语义与锁

- 锁顺序：`ensureSchema` 的备份步骤持一把锁、迁移步骤再持一把，**先后两次、互不嵌套**（§5.1 禁止锁内再 `withLock`）。两次之间若别人写入，第 5 步的重读会看到新值并按新版本重新判断。
- 备份失败 → 不迁移，原文件不动（用户拿到 `CONCURRENT_WRITE` + 备份失败文案）。
- 某文件迁移抛错 → 该文件原子写保护，**内容不变**；后续文件不写；错误带 `data.migrated`（已迁移清单）与 `data.backup`（备份目录名），hint 指向「可以从备份恢复」。
- 进程在 rename 之间崩溃 → 文件要么旧要么新，不会半截（`writeAtomic` 既有保证）。

#### 15.3.7 journal `迁移` 事件（根级）

```json
{"at":"2026-12-05T03:20:11+08:00","subject":null,"event":"迁移","payload":{"file":"subjects/logic/cards.json","from":1,"to":2,"backup":"backups/20261205-031955"}}
```

payload 白名单：`['file','from','to','backup']`（`file` 为相对路径、≤200 字符；一个文件一条事件；同一批迁移共用同一个 `backup`）。根级事件，`subject` 为 `null`。

#### 15.3.8 签名

```text
ensureSchema(store: Store): Promise<{
  migrated: {file: string, from: number, to: number}[],
  backup: string | null
}>
```

### 15.4 卡片

#### 15.4.1 字段增量（`cards.json`）

| 字段 | 旧形状 | 新形状 | 必填 | 读取默认 | 说明 |
|---|---|---|---|---|---|
| `source` | `quiz\|explain\|checkup\|manual` | **并集**：`quiz\|explain\|checkup\|manual\|unclear\|points` | 是 | `manual` | 值域常量 `CARD_SOURCES`（`lib/schema.js:143`）**追加在后**，旧 4 值位置不动；未知值仍落 `manual` + warning，不判坏 |
| `concept` | `string`（≤80，非空必填） | `string\|null` | 是（键必须在） | 必有值 | `null` 只允许 `unclear` / `points` **写入**；读取时任何来源都接受 `null`，不为一字段判坏整个文件 |

- **旧卡不迁移、不回填**：`source` 缺失 → 读成 `manual`（`lib/schema.js:1108` 现状）；`concept` 非空是旧数据的常态。`schemaVersion` **不升**（没有不兼容结构变化）。
- **读取器只对 cards 放宽**：在 `lib/schema.js` 新增 `readCardSource(value)`（未知值 → `'manual'` + 一次 warning，不判坏）与 `readNullableString(value)`（**只**给 `cards.concept` 用，允许 `null`）。**不许动 `readEnum` / `readString` 的全局严格语义**——`unit.status`、`session.step` 等字段读到未知值仍按 `STUDY_E_CORRUPT_JSON` 判坏（§15.10 有专门用例）。
- 写卡硬约束：`source ∈ {quiz, explain, checkup, manual}` 时 `concept` 必须是非空字符串（这四类都来自单元的 `concepts`），违反是内部 bug，写前断言。

#### 15.4.2 去重键：学科级 `normalize(concept)`

```js
/** 阶段 5 的唯一去重键：学科级 + 归一化概念；返回 null = 不参与去重 */
export function dedupeKey(subjectId, card) {
  if (typeof card.concept !== 'string' || card.concept.trim() === '') return null
  return `${subjectId}\u0000c:${normalize(card.concept)}`
}

/** NFKC → trim → 合并空白 → 小写 */
export function normalize(text) {
  return String(text).normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
}
```

- `normalize` 的四个动作对应任务书要求的三类差异：**NFKC 管全半角**（`ＤＩＦＦ` ↔ `diff`），`trim` 管首尾空白，`\s+ → ' '` 管中间空白，`toLowerCase` 管大小写。
- 保留 NFKC 是**定论**：`ＤＩＦＦ 算法` 与 `Diff 算法` 在人的判断里就是同一个概念，重复成卡比「错合并」更糟；归一化**只用于匹配**，写回仍保留卡上的原写法（§15.4.2 命中条、§15.4.5 卡面）。
- 键的组成：`subjectId` + `concept` 归一值。**不带 `unitId`**——同一个概念换了单元仍是同一条知识，不该再背一遍。
- 不删空格：`SQL注入` 与 `SQL 注入` 归一后仍不同（`sql注入` / `sql 注入`）；删光空格会把 `a b` 与 `ab` 并成一张卡，属于过度归一。
- 对照表：

| 新卡写法 | 既有卡写法 | 归一后 | 判定 |
|---|---|---|---|
| `Diff 算法` | `Diff 算法` | `diff 算法` | 同键，更新既有卡 |
| `ＤＩＦＦ  算法` | `Diff 算法` | `diff 算法` | 同键（NFKC + 空白折叠） |
| `  diff 算法 ` | `Diff 算法` | `diff 算法` | 同键（trim） |
| `diff算法` | `Diff 算法` | `diff算法` / `diff 算法` | **不同键**，新建 |

- **命中后更新既有卡**：`lapses += 1`、`due = 明天`、`intervalDays = 1`（回到「刚学」的间隔）、`lastReviewedAt = null`（回到未复习态）；`concept`、`prompt`、`answer`、`unitId`（**保留首次出现的值**）、`createdAt`、`id` 全部不动。写回时保留卡上原写法，不把新写法覆盖上去。
- **合并留首张卡**：命中不新建，返回 `data.mergedCards: [{keptId, droppedPrompt}]`——`keptId` 是留下的那张卡的 id，`droppedPrompt` 是本次没写进卡的那句 prompt（调用方可以据此在对话里说「并进已有的那张卡了」）。
- 命中的卡若 `retired:true` → 复活（`retired=false`）并同样 `lapses+1`：概念又出现了，说明还没学会。
- **`concept === null` 的卡不参与任何去重**：`dedupeKey` 返回 `null` → 跳过匹配、直接新建、不报错，同一单元可以有多张 `concept:null` 卡共存。不按题干兜底——题干是用户刚写的句子，撞题不代表撞概念。
- 键只在 `concept` 是**非空字符串**时成立；`concept:''` 等同 `null`，同样不参与去重、也不判坏（写侧对 quiz/explain/checkup/manual 四类仍按 §15.4.1 断言非空）。

#### 15.4.3 `concept` 为空的来源匹配

- 新建 `points` / `unclear` 卡时：在 `unit.concepts`（≤12 个）里做 `normalize` **完全匹配**；恰好命中 1 个 → 用该概念原文；命中 0 个或 ≥2 个 → `null`（歧义不猜）。
- `concept` 存的是**匹配到的原文**（不是归一值），保证写回可读。

#### 15.4.4 每单元活跃卡上限 6

| 项 | 定义 |
|---|---|
| 活跃 | `retired !== true` |
| 计数范围 | 该 `unitId` 下**所有来源**的活跃卡（不是只数 unclear/points） |
| 受限对象 | **只限新建**、且 `source ∈ {unclear, points}` 的卡 |
| 不受限 | `quiz` / `explain` / `checkup` / `manual` 的新卡（可推到 7、8…）；更新/合并既有卡；`retired:true` 的卡不占额 |
| 超限行为 | **不抛错**：跳过该卡，`data.cardCap = {unit, active, limit:6}`，`data.skippedCards` 计数 +1，warning 一句「这个单元的卡已经 6 张了，先过几张再变卡。」（`cards.cap.hint`，同一调用只报一次） |
| 与 500 的关系 | 6 是单元软上限，500（`LIMITS.cardsPerSubject`）是学科硬上限；6 先判、500 后判。quiz/explain 不受 6 限，但**仍受 500**（现状 `lib/quiz.js:232` 的 warning 不变）。**500 的计数含 `retired`**：现状按 `cards.length` 判、不按活跃数，这条照旧不改——退役卡仍占序号文件的位置 |

#### 15.4.5 `note.cardFromPoints`

| 项 | 规定 |
|---|---|
| 类型 | `integer[]`，长度 0–20 |
| `note` 的下标空间 | **本次调用 `args.points` 的顺序**：`0` = 本次第一条要点 |
| `close` 的下标空间 | **本 session 最近一次 `note` 的 `points` 快照**（`resume.notePoints`，≤20 条，0 基）；快照为空 → 全部按下标越界忽略 |
| 空数组 `[]` | 合法：不建卡、不写 `cards.json`、`rev` 不变、`skippedCards:0`、无 warning |
| 越界 / 负数 / 非整数 | **逐项忽略 + warning**，其余下标照常建卡；越界项不建卡。不抛 `STUDY_E_*` |
| 重复下标 | 同一张卡只建一次，后续重复**逐项忽略 + warning**（`reason:'duplicate'`），不报错 |
| 全部被忽略 | 不写 `cards.json`；`note` / `close` 本身照常完成；warning 汇总一句「这些下标都没用上，卡没变。」（`cards.index.none`） |
| 卡面 | `prompt = 用自己的话说说：<要点>`（截 300）；`answer = <要点原文>`（截 500）；`concept` 按 §15.4.3；`source='points'`；`due=明天`；`intervalDays=1`；**`lapses=1`**（与现网 `lib/quiz.js` 新建卡一致，阶段 5 不改这个初值）；`retired=false` |
| 顺序 | 先算键去重（命中 → 更新既有卡、**不新建**）→ 再判单元上限 6 → 再判学科上限 500 → 建卡 |
| 返回 | `data.cards: string[]`（新建卡的 id）；`data.mergedCards: {keptId:string, droppedPrompt:string}[]`（命中既有卡、没新建的条目；实现于 §15.4.7 的 `mergeCards`）；`data.skippedCards: number`（本次没建成的条数，含越界/重复/超限）；`data.cardCap?`；`data.cardsWriteFailed?: true` |
| warning 文案 | 越界：「第 3 个下标（=5）不在 0–4 里，跳过了。」（`cards.index.out_of_range`）；重复：「下标 0 重复，只算一次。」（`cards.index.duplicate`）；非整数：「下标必须是整数，跳过了 `abc`。」（`cards.index.not_integer`） |
| 写盘 | `cards.rev+1` + `updatedAt`，用 `store.writeCards`（原子写）。失败 → 便签/收尾**已经完成**，`cardsWriteFailed:true` + warning「卡没存上（<code>），便签已经写了。」，**不抛错** |
| `close` 幂等 | `cardFromPoints` **排序后**进 `digest`（§4.1）；首次结果写进 `resume.lastClose.cards`（`string[]`，进 `CLOSE_KEYS` 白名单并校验元素类型，坏值丢弃 + warning）；同 payload 重放**回放** `lastClose.cards`，不重读快照（快照已被 `close` 清空） |

- 宿主 schema 已声明 `items:{type:'integer'}`，类型层面的非整数宿主会先拦；execute 内仍按「忽略 + warning」处理程序内直调（夹具、单测）传入的脏值——**不整单拒绝**是硬规定。

**`resume.notePoints` 快照（`close` 的下标空间来源）**：

- 形状：`string[]`，**≤20**（与 `note` 的 `points` 上限一致）；内容是最近一次 `note` 的 `args.points.slice(0, 20)`。
- 落盘三处（缺一不可）：
  1. `RESUME_KEYS` 加 `notePoints`（`lib/schema.js`），否则 `validateResume` 重建对象时会把它丢掉；
  2. `validateResume` **显式搬运并校验**：不是数组 → 读成 `[]` + warning；元素不是字符串 → 丢弃该元素 + warning（不判坏整个文件）；
  3. `open` / `close` 展开旧 resume（`{...resume}`）时自然保留该键，不重建对象、不手写字段。
- 写入时机：`note` 成功后**覆盖写**（不合并、不追加）；`close` **成功**后清空为 `[]`；**`open` 也清空**（新 session 与上一次的要点无关）；`close` 失败或幂等重放时不动。
- 读取：缺省读成 `[]`；旧 resume 直接可读，**不迁移**、不在读路径写回。
- 下标语义：`close.cardFromPoints` 的 `i` 取 `notePoints[i]` 原文；`i ≥ notePoints.length` 或 `i ≥ 20` → 逐项忽略 + warning `cards.index.out_of_range`（hint 的上界用快照长度，不用单元概念数）。
- 为什么不用 `note.md` 的黑点序：`note.md` 是渲染产物（`addBullet` 会去重、占位行会变化），下标与用户当时写的 `points` 数组对不上；快照是调用方视角的原文，可重放、可对账。

#### 15.4.6 `unclear` 自动成卡

- 时机：`explain.finish` 写完版本文件之后（同一把锁内），`args.unclearAnswer` 非空才建。
- 卡面：`prompt = 还没搞懂：<unclearAnswer>`（截 300）、`answer = ''`（`readString` 的 `allowEmpty` 默认 `true`，`answer` 键仍必填）、`concept` 按 §15.4.3、`source='unclear'`。
- 去重 + 单元上限 + 500 的顺序同 §15.4.5；命中走 `mergeCards`（`lapses+1`、`intervalDays=1`，并计入 `data.mergedCards`）；超限**静默跳过**（用户没点选，不该有提示句），只计 `data.skippedCards`。
- 卡面其余字段同 §15.4.5（`lapses=1`、`intervalDays=1`、`due=明天`、`retired=false`）。
- 台账：并入既有 `讲` 事件 payload 新键 `cardsCreated`（数字），不新增事件。
- 复习正文（§15.5）对空答案的卡只给来源标签，不显示答案内容。

#### 15.4.7 签名

```text
normalize(text: string): string
dedupeKey(subjectId: string, card: {concept: string|null}): string | null   // null = 不参与去重
mergeCards(doc: CardsDoc, subjectId: string, entries: CardEntry[], on: string, warnings: string[],
           opts: {unitLimit: number, limitedSources: string[]}):
  {cards: object[], created: string[], updated: string[],
   merged: {keptId:string, droppedPrompt:string}[],
   skipped: {entry:CardEntry, reason:'unit_limit'|'subject_limit'}[], changed: boolean}
mergeWrongCards(subjectId: string, note: NoteRef, unit: UnitDoc, wrongs: WrongEntry[]): MergeResult
```

- `mergeCards` 从 `quiz.mergeWrongCards`（`lib/quiz.js:218`）抽出到新模块 `lib/cards.js`；旧函数保留为转发，签名固定为 `mergeWrongCards(subjectId, note, unit, wrongs)`（S4）——参数顺序照旧，返回值仍是 `MergeResult`。旧行为不变：命中 `lapses+1`、due 重置、500 warning。
- `data.mergedCards` 由 `mergeCards` 的 `merged` 直接映射（`{keptId, droppedPrompt}`），`note` / `close` / `explain.finish` 都一并返回；`quiz` 的既有返回形状不变（不追加 `mergedCards`）。
- 去重键升为学科级后，`quiz` / `explain` 的错题卡也走 `mergeCards`：同一概念在别的单元被判错，更新的是**原来那张卡**，`unitId` 留在首次出现的单元。
- `unitLimit` 与 `limitedSources` 由调用方给：`note` / `close` / `explain` 传 `6` 与 `['unclear','points']`；`quiz` 传 `Infinity`（只受 500）。

### 15.5 复习看板：`study_status {section:'reviews'}` 的来源计数

- `data.bySource`（**本批**，不是积压）：`{quiz, explain, unclear, points, checkup, manual}`，六键恒在（无则 0）。
- 正文追加一句（有卡时）：中文「这一批 12 张：错题 7、讲解 3、没搞懂 2。」；英文 `This batch has 12 cards: 7 wrong answers, 3 from explanations, 2 unclear.`
- 只列**非零**来源，固定顺序 `quiz → explain → unclear → points → checkup → manual`。
- i18n key：

| key | zh | en |
|---|---|---|
| `status.reviews.sources` | `这一批 {count} 张：{parts}。` | `This batch has {count} cards: {parts}.` |
| `status.reviews.sources.part` | `{label} {count}` | `{label} {count}` |
| `status.reviews.sources.join` | `、` | `, ` |
| `status.reviews.source.quiz` | `错题` | `wrong answers` |
| `status.reviews.source.explain` | `讲解` | `explanations` |
| `status.reviews.source.unclear` | `没搞懂` | `unclear` |
| `status.reviews.source.points` | `要点` | `points` |
| `status.reviews.source.checkup` | `体检` | `checkups` |
| `status.reviews.source.manual` | `手动` | `manual` |

- 仍然**不报**：总积压、正确率、百分比、连续天数；`remainingMinutes` 保持既有估算（不改）。
- 兼容：`bySource` 是新增键；`today` / `remaining` / `limit` / `queueDate` 的既有形状不变。
- **模板权威性**：本节句子模板是唯一权威（A54 只作示例，随本节同步）。单学科时的行格式与学科标题取法见 **§3.2 / §3.3**（`subject.title`），单学科不出跨学科行 `status.reviews.row`。

### 15.6 分享报告：`study_map {action:'export', subject, share:true, includeTime?:boolean}`

#### 15.6.1 参数

| 参数 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `subject` | `string` | `share:true` 时必填 | — | `assertSafeId`；缺失 → `STUDY_E_SUBJECT_REQUIRED`（§2.0 既有） |
| `share` | `boolean` | 否 | `false` | `false` 时保持 v0.6.1 的 `export.md` 行为，一个字节不变 |
| `includeTime` | `boolean` | 否 | `false` | 只有 `true` 才写时长；「已问过用户」由 SKILL 流程保证，工具不验证 |
| `force` | `boolean` | 否 | `false` | 报告被人改过时的覆盖开关（与 `export.md` 同义） |

#### 15.6.2 路径、hash 与冲突

- 写 `<root>/report.html`（根下**单文件**，整根一份快照；多学科时后生成的覆盖先生成的——DESIGN §18.3「单文件 `report.html`」）。**不引入 `reports/` 目录**。
- 记录：`index.reportHash`（`string|null`，上次生成的 sha256）+ `index.reportSubject`（`string|null`，上次报告的学科 id），缺省均 `null`。
- 冲突：`report.html` 存在且 `fileHash(report.html) !== index.reportHash` 且 `!force` → `STUDY_E_EXPORT_CONFLICT`（复用第 17 码），message「这份报告被人改过了，这次不覆盖（你的改动还在）。」hint「确认要覆盖就带 force:true 再调一次。」
- 覆盖提示（跨学科）：`reportHash` 非空、`reportSubject` 存在且 ≠ 本次 `subject`、且文件仍在 → **先把上一份改名保留**为 `<root>/report.<oldSubjectId>.html`（同根、只留最近一份旧报告），**再**写新的 `report.html`；仍返回 `warnings:['已覆盖上一份分享报告（原先是「<旧学科标题>」）。']`（`map.report.overwrote`）+ `data.replacedSubject`（旧学科 id）+ `data.keptAs`（`report.<oldSubjectId>.html`）。同一学科重新生成不提示、不改名（覆盖的就是自己那份）。
- 无 hash（第一次）或文件不存在 → 直接写，无提示。
- 写成功 → `index.reportHash = fileHash(report)`、`index.reportSubject = subject`，`index.rev+1`（复用 `lib/map.js:637 fileHash`）。
- `INDEX_KEYS`（`lib/schema.js:663`）追加可选键 `reportHash`、`reportSubject`：旧 index 读到缺省补 `null`，**不在读路径写回**；下次写 index 时才带上。
- `emptyIndex()`（`lib/schema.js`）的初值同步加 `reportHash:null`、`reportSubject:null`——否则新根的第一次导出会缺键。
- 与 `export.md` 的关系：**同一套冲突算法，各自的 hash 字段**——`export.md` 用 `index.exportHash`、`report.html` 用 `index.reportHash`；都是「存在且 `fileHash(file) !== 记录值` 且非 `force` → `EXPORT_CONFLICT`」，两条线互不阻塞。`share:false` 永不触碰 `report.html`；`share:true` 也不写 `export.md`。

#### 15.6.3 章节结构

| # | 章节 | 内容 | 数据来源 |
|---|---|---|---|
| 1 | 标题 | 学科名 + 姿态（探/建/冲） | `subject.json` |
| 2 | 概览 | 「N 个单元，M 个学完了；K 份材料」 | `units.json`、`materials.json` |
| 3 | 单元树 | 单元标题 + 状态（已讲通/学过/待补/没碰），不列计划分钟 | `units.json` |
| 4 | 便签 | 只给「P 条要点 · U 条没搞懂」（数字，不给原文） | `note.md` 分节计数 |
| 5 | 讲解 | 「讲过 K 个单元，共 V 版」 | `explain/**` 目录计数 |
| 6 | 材料 | 标题 + 类型（不带 URL） | `materials.json` |
| 7 | 轨迹 | 最近 20 条：日期 + 事件名 | `journal.jsonl` |
| 8 | 页脚 | 生成日期 + 「不含原话、要点与没搞懂的原文」+ 一句「纯文本，注意别随手发人」 | — |

- HTML：`<!DOCTYPE html>`、`<html lang="zh">`、`<meta charset="utf-8">`、CSP meta、`<style>` 一段内联、`<main>` 下每章一个 `<section>`；不用表格布局、不引外部字体；状态用文字徽标，不用颜色单独承载信息（打印成黑白也可读）。

#### 15.6.4 逐字段白名单（“原文”剥离清单）

| 字段 | 报告里 | 说明 |
|---|---|---|
| `subject.title` / `stance` / `status` | 保留 | 学科身份，不含理由 |
| `subject.goal`（为什么学） | **剔除** | 写给自己的一句话，可能很私人 |
| `subject.baseline`（现在会） | **剔除** | 同上 |
| `subject.evidence[]` | **剔除** | 逐条文本 |
| `units[].title` / `status` / `minutes` | 保留 | 结构信息 |
| `units[].concepts[]` | **剔除** | 概念名会暴露学习内容；只给个数（默认不写） |
| `note.md` 的「定位」段 | **剔除** | 含 `- 你的原话：…` |
| `note.md` 的「要点」黑点文本 | **剔除**（只给条数） | 便签原文 |
| `note.md` 的「还没搞懂」文本 | **剔除**（只给条数） | 同上 |
| `resume.recallCue`（什么时候想起它） | **剔除** | 用户自己写的提醒句 |
| `subject.deadline` | **剔除** | 冲刺截止日属于个人安排 |
| `units[].criteria`（怎么算学会了） | **剔除** | 用户写的验收标准，逐条文本 |
| `materials[].readTo` / `locator`（读到哪） | **剔除** | 记录的是个人进度位置 |
| `resume.lastLine` / `lastClose.summary` | **剔除** | 用户的句子 |
| 讲解版本 `v*.md` 正文（transcript） | **剔除**（只给版本数） | 讲稿是学习痕迹 |
| `explain[].unclearAnswer` | **剔除** | 同上 |
| `journal` 的 `payload`（quote、summary、材料备注…） | **剔除**（只给 `event` + `at`） | 台账里全是原文 |
| `materials[].title` / `kind` | 保留 | 书名/课程名不算隐私，且是报告价值所在 |
| `materials[].url` / `where` / `note` | **剔除** | URL 可能带私人 query；备注是用户的话 |
| 绝对路径、`sessionId`、`rev`、文件字节数 | **剔除** | 内部实现 |

- 实现方式：白名单渲染函数逐字段取值，**不用「取全量再删」**——后者在字段新增时会默认泄露。

#### 15.6.5 `includeTime` 的取整与文案

- 取数：`journal` 里 `收尾` 事件的 `payload.minutes` 求和（一次收尾一条，重放不重复计数；缺失/非数字跳过）。
- 取整：`halfHours = Math.round(total / 30)`（30 分钟粒度）。
- 文案：`0` → 不出现（给了 `includeTime:true` 也不写）；`1` → 「大约半小时」；偶数 → 「大约 2 小时」；奇数 → 「大约 1.5 小时」。
- 位置：概览章节末尾一行；`data.timeText` 同时返回（`null` = 没写）。
- 英：`About half an hour` / `About {hours} hours`。
- i18n：`map.report.time.half`、`map.report.time.hours`。
- 全文其余位置不出现「分钟」「小时」：轨迹章只渲染日期 + 事件名（`map.report.event.*`），单元章只列标题与状态、不列计划分钟；`includeTime:true` 时也只允许概览里这一句汇总。

#### 15.6.6 硬约束（无脚本、无外部请求）

- 禁止出现：`<script`、`<link`、`src=`、`@import`、`url(`、`http://`、`https://`、`javascript:`、`data:`。
- 必须有：`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'">`。
- 测试用正则逐条断言（大小写不敏感），并按「拷到没有网络的机器也能看」写验收说明。

#### 15.6.7 返回与正文

`data`：`{action:'export', written:true, path:'report.html', subjects:1, bytes, hash, share:true, includeTime:boolean, timeText:string|null, replacedSubject?:string, keptAs?:string}`。
正文：「报告写好了：`report.html`（12.4 KiB，不含原话和要点原文）。纯文本，注意别随手发人。」i18n `map.report.done` / `map.report.done.time` / `map.report.overwrote` / `map.report.done.private`。

#### 15.6.8 签名

```text
exportReport(store, args: {subject: string, share: true, includeTime?: boolean, force?: boolean}):
  Promise<{path: 'report.html', bytes: number, hash: string, timeText: string | null,
           replacedSubject?: string | null, keptAs?: string | null}>
renderReport(subjectDoc, unitsDoc, materialsDoc, noteCounts, explainCounts, trail,
             opts: {includeTime:boolean, totalMinutes:number}): string
```

### 15.7 工具面参数增量

| 工具 | 参数 | 类型 | 默认 | 校验 |
|---|---|---|---|---|
| `study_map` | `action` 追加 `backup` | `string` | — | 非法值仍 `STUDY_E_SECTION_UNKNOWN` |
| `study_map` | `share` | `boolean` | `false` | 只在 `export` 有意义；其它 action 忽略 |
| `study_map` | `includeTime` | `boolean` | `false` | 只在 `share:true` 时生效 |
| `study_curriculum` | `deep` | `boolean` | `false` | 只在 `validate` 时生效 |
| `study_session` | `cardFromPoints` | `integer[]` | — | 长度 ≤20；元素 0 基整数；越界/重复逐项忽略 + warning（§15.4.5） |

- 宿主 schema 的 `additionalProperties:false` 不动；新参数逐条进 `…Parameters(language)` 工厂并补 `param.*` 文案（中英各一）。
- `allowed` 列表随 `Object.keys(parameters.properties)` 自动扩张，dispatch 白名单机制不改。

### 15.8 journal 增量

#### 15.8.1 事件与 payload

| 项 | 值 |
|---|---|
| 事件表 | 15 → **17**：`备份`、`迁移` 追加在 `收尾` 之后（`lib/journal.js:23 EVENTS`） |
| `备份` payload | `['path','fileCount','bytes','kept','dropped']`（根级，`subject:null`） |
| `迁移` payload | `['file','from','to','backup']`（根级，`subject:null`） |
| `便签` payload | 追加 `cardsCreated`、`skippedCards`（数字） |
| `讲` payload | 追加 `cardsCreated`（数字，§15.4.6） |

- 事件词仍是中文单词、仍由 `EVENTS` 冻结；未知词照旧被 `assertJournalEvent` 拒绝。
- 轨迹渲染（`study_map trail`、`export.md`、`report.html` 三处走同一 `describeEntry`）：
  - `备份` → `备份 → <name>（N 个文件，M 字节）`。`name` 是备份目录名（不含 `backups/` 前缀），N/M 取 payload 的 `fileCount`/`bytes`（带单位格式化，如 `4.2 MiB`）；payload 缺这两个键则只显示 `备份 → <name>`。
  - `迁移` → `迁移 → <file>`（payload 的 `file`，相对路径）；缺 `file` 则只显示事件词。
  - 根级事件（`subject:null`）统一加前缀 **`（根）`**：`（根）备份 → 20261205-031207（128 个文件，4.2 MiB）`、`（根）迁移 → subjects/logic/cards.json`。
  - **`subject:null` 绝不渲染成字符串 `null`**：`describeEntry` 里 subject 段为空就整段不输出；旧的 `"-"` 占位同样按空处理。
  - 英文：`map.event.backup` = `Backup`、`map.event.migrate` = `Migration`、`map.event.root` = `(root) `；未补时回落原词（i18n 既有回落规则）。
- 单行 ≤4KiB 不变；payload 超限截断到 2KiB + warning 不变。

#### 15.8.2 根级事件：`subject` 允许 `null`（校验放行）

- `备份`、`迁移` 是**根级事件**：它们不属于任何学科，信封的 `subject` 写 `null`（不再用 `"-"` 占位）。
- 校验放行三处：
  1. `makeEntry` 现状就是 `subject: input.subject` 原样透传（`lib/journal.js`），不改；
  2. 写入侧：这两类事件传 `null`；其余 15 类仍要求非空字符串 `subject`，由内部断言保证（不是 schema 层）；
  3. 读取侧：`readLines` / `validateEntry` 不得因为 `subject` 为 `null` 判坏行，也不得在 `describeEntry` 里把它渲染成 `"null"`——`subject` 缺失时该段留空。
- `entry.subject` 类型注释改为 `string | null`；**旧的 `"-"` 占位写法仍然可读**（历史台账不动，`"-"` 当普通字符串处理，显示时同样留空）。

### 15.9 错误码全表增量

| 码 | 状态 | 触发 | 用户可见文案（zh） |
|---|---|---|---|
| `STUDY_E_SCHEMA_NEWER`（**第 25 码**） | 新增 | 数据文件 `schemaVersion` 高于本插件目标版本（§15.3.5） | 「数据文件 `{file}` 是更新的版本（v{found}），这个插件只认到 v{supported}；这次什么都没写。」（例：`subjects/logic/cards.json`、v3 / v2）hint：「升级 dsh-self-study 再试；或者从 `backups/` 里恢复一份旧版本的数据。」 |
| `STUDY_E_SCHEMA_VERSION`（第 19 码） | 复用 | 迁移链断档（找不到 `from→to` 的一段） | 「不认识这个版本怎么升：不迁移、不猜。」 |
| `STUDY_E_CONCURRENT_WRITE`（第 13 码） | 复用 | 备份/迁移写失败、锁超时、同秒后缀用尽 | 「备份没写成（<code>），学习数据没动。」 |
| `STUDY_E_CORRUPT_JSON`（第 18 码） | 复用 | 迁移产物校验失败、deep 查出重复卡 id、缺 `schemaVersion`、备份读 index 失败 | 「`cards.json` 读不出来，这次什么都没写。」 |
| `STUDY_E_SUBJECT_NOT_FOUND`（第 8 码） | 复用 | deep：index 登记但目录缺失 / 目录未登记 | 沿用 `curriculum.validate.*` 文案 |
| `STUDY_E_UNIT_NOT_FOUND`（第 7 码） | 复用 | deep：卡的 `unitId` 不存在 | 沿用 `curriculum.validate.orphan_card` |
| `STUDY_E_EXPORT_CONFLICT`（第 17 码） | 复用 | `report.html` 被改过且 `!force` | 「这份报告被人改过了，这次不覆盖（你的改动还在）。」hint：「确认要覆盖就带 force:true 再调一次。」 |
| `STUDY_E_SUBJECT_REQUIRED`（第 21 码） | 复用 | `share:true` 缺 `subject` | 沿用 §2.0 既有 |
| `STUDY_E_LEGACY_DATA`（第 1 码） | 复用 | 迁移入口遇到 v1 根（`subjects/<id>/curriculum.json` 或根 `curriculum.json`）；**`backup` 不拦**（§15.1.10，纯复制） | 沿用 `store.legacy.message` |
| `STUDY_E_INPUT_INVALID`（第 23 码） | 复用（新增用法） | **`backup` 时数据根不存在**（根目录本身缺，§15.1.4 第 1 步）；`deep` 不是布尔值（`'yes'` / `1` / `{}`） | 「数据根还没建立，先开一门学科再来备份。」（backup）；`deep` 沿用 `param.invalid` 既有文案。`cardFromPoints` 的下标问题**不用**这个码（D8：逐项忽略 + warning） |

**编号口径提醒**：本节编号按 §2.0 词表**列表顺序**（第 17 = `EXPORT_CONFLICT`、第 18 = `CORRUPT_JSON`、第 19 = `SCHEMA_VERSION`）。§14 末尾把 `CORRUPT_JSON` 记作「第 17 码」，与 §2.0 顺序差一位；码本身与语义不受影响，实施时以**码名**为准，编号只用来指路。

**明确不是错误码的**：每单元活跃卡 >6（软上限，跳过 + 提示句 + `skippedCards`）；学科卡到 500（跳过 + warning）；`cardFromPoints` 越界/重复/非整数（忽略 + warning）；报告算不出时长（写空）；`validate` 查出问题（`data.ok:false`，正文报数）。

### 15.10 测试点（每条含正反例）

| 文件 | 用例名 | 正例 | 反例 |
|---|---|---|---|
| `test/backup.test.js` | `backup writes a stamped snapshot and leaves the root alone` | 造 3 学科 + journal + export.md → `backup` 后 `backups/<stamp>/` 与源逐字节相同，`fileCount`/`bytes` 对得上 | 根里放一个 `backups/` 子项，断言快照里**没有** `backups/` 自身 |
| 同上 | `backup keeps five and drops by name` | 预置 6 个 `<stamp>` 目录 → 跑一次备份（共 7 份）→ `kept===5`、`dropped.length===2`、最旧的两份真的没了 | 预置 `my-notes/` 目录：不删、不计数、不在 `dropped` |
| 同上 | `backup accepts a v1 root without migrating (A45)` | 根下有 `subjects/x/curriculum.json` → `backup` 成功、快照里含该文件、`journal` 无 `迁移` | 同样根的写动作（`session.open`）→ `LEGACY_DATA`（证明拦的是迁移入口不是备份） |
| 同上 | `backup raises the lock timeout to 30 s (A47)` | 先让另一进程持 `.lock` 5s，再 `backup` → 成功（不是 `CONCURRENT_WRITE`） | 持锁 40s → 抛 `CONCURRENT_WRITE`；断言备份期间的并发 `note` 没丢写、没写坏 |
| 同上 | `cleanupStaleTmp skips backups (A51)` | `backups/.tmp-x/` 放一个文件 → 调 `cleanupStaleTmp(root)` → 该目录仍在 | 根下 `subjects/a/.tmp-y`（非本进程）→ 仍被清掉，行为不变 |
| 同上 | `backup in the same second gets a -2 suffix` | 冻结时钟连跑两次，第二次路径以 `-2` 结尾，两份都在 | 第三次断言 `-3`，三份互不覆盖 |
| 同上 | `backup failure leaves data untouched` | 注入 `copyFile` 抛 `EACCES` → 抛 `CONCURRENT_WRITE`、`backups/` 里没有 `.tmp-*`、`journal.jsonl` 字节不变 | 注入 `rename` 抛 `ENOTEMPTY` → 自动换后缀重试成功（不报错） |
| 同上 | `backup with no data root reports code 23` | 整个 `<root>` 不存在 → `STUDY_E_INPUT_INVALID`（第 **23** 码）、message 含「数据根还没建立」，根目录**没有被创建**、没有 `backups/`、没有 `.lock` | 只删 `index.json`（根还在）→ 备份成功、`fileCount===0`（空根允许备份，不报错，**不**用第 8 码） |
| 同上 | `backup journal event is root level with subject null` | journal 里最后一行 `event==='备份'`、`subject===null`、payload 五键且 `dropped` 是数字 | 读回时该行不被当成坏行 |
| `test/validate-deep.test.js` | `deep reports missing and unregistered subjects` | index 少一个目录、多一个空目录 → 两条 issue，`data.kind` 分别为 `missing`/`unregistered` | 浅查（不传 `deep`）→ `data` 里**没有** `deep` 键、没有 `journalBadLines` |
| 同上 | `deep counts journal bad lines without rewriting` | journal 末尾塞两行 `{{{` → `counts.journalBadLines===2`、`total` 不变、文件字节不变 | 坏行不进 `errors`；`data.ok` 仍 `true`（坏行不致命） |
| 同上 | `deep is read-only` | 调用前后整根 `sha256((relpath,size,sha256(file))…)` 指纹完全相等（**不用 mtime**） | 断言根下没有新出现 `.lock` / `backups/` / `report.html`；`schemaOutdated` 用裸读版本号算出，且**没有**留下 `备份`/`迁移` 事件 |
| 同上 | `deep finds orphan and duplicate card ids` | 卡 `unitId='u9'` 不存在 → 一条 `UNIT_NOT_FOUND`；两张同 id → 一条 `CORRUPT_JSON` | `concept:null` 的卡**不**报错 |
| `test/migration.test.js` | `migrates one step at a time after a backup` | 注入 `1→2` 夹具 + 一个 v1 `cards.json` → 迁移后 `schemaVersion===2`、`backups/` 多一份、journal 有一条 `迁移`（payload 键 `file/from/to/backup`） | 迁移函数抛错 → 原文件字节不变、没有 `迁移` 事件、错误带 `data.backup`（同一键名，不叫 `backupPath`） |
| 同上 | `refuses a newer schema and writes nothing` | `schemaVersion:3` → `SCHEMA_NEWER`、`data.found===3`、整根快照不变 | 同一次里另有一个 v1 文件：断言**连备份都没做**（先扫后动） |
| 同上 | `ensureSchema reads versions raw before anything else (B2)` | 根里同时有 v1 文件与 v3 文件 → `SCHEMA_NEWER`、`data.file` 指 v3 那个、**连备份都没做** | 去掉 v3 → 先备份再迁移；v1 根上的写动作 → `LEGACY_DATA`，而同一根的 `backup` 仍成功（A45） |
| 同上 | `broken chain is not guessed` | 只有 `2→3` 注册表时 `planFor('cards.json',1)` 返回 `null` → `SCHEMA_VERSION` | `planFor(file,2)` 返回 `[]`（已最新，不算错） |
| `test/cards-points.test.js` | `close reads the notePoints snapshot, open clears it` | `note` 写 20 条 → `resume.notePoints.length===20`；`close` 后 `notePoints===[]`、`lastClose.cards` 全为卡 id | `open` 之后 `notePoints===[]`；旧 resume（无该键）读成 `[]` 且不写回 |
| 同上 | `lastClose.cards is whitelisted and validated` | 正常 `close` → `lastClose.cards` 全为 string，写盘落进 `CLOSE_KEYS` | 手写 `lastClose.cards:[1,'card-aa']` → 读成 `['card-aa']`、坏元素丢弃 + warning，不判坏文件 |
| 同上 | `points become cards in call order` | `points:['甲','乙']` + `cardFromPoints:[1]` → 只有「乙」成卡、`prompt` 含「用自己的话说说」、`source==='points'`、`data.cards.length===1` | `cardFromPoints:[9]` → 不抛错、`data.cards.length===0`、`skippedCards===1`、warning 含「不在 0–1」 |
| 同上 | `bad indices are skipped one by one` | `[0, 0, 9, 1]` → 建 2 张卡、`skippedCards===2`、两条 warning，`note.md` 照常写入 | `[]` → 不写 `cards.json`（`rev` 不变）、`skippedCards===0` |
| 同上 | `dedupe is subject level` | 学科 A 单元 u1 已有卡 `concept:'Diff 算法'`；在 u2 建 `concept:'diff  算法'` → 命中既有卡：`lapses` +1、`due` 重置、`unitId` 仍是 `u1`、`concept` 仍是 `Diff 算法` | 不同学科（B）同名概念 → 不命中，新建 |
| 同上 | `null concept is never deduped` | 两张 `concept:null`、`prompt` 相同 → 两张都建（不合并、不报错） | 把其中一张 `concept` 填成 `'Diff 算法'` 后第三张 `'diff 算法'` → 命中那张，`mergedCards[0].keptId` 等于它（A53） |
| 同上 | `unit cap six blocks only points and unclear` | 单元已有 6 张活跃卡 → `points` 新卡被跳过、`cardCap` 出现、`skippedCards` +1；`quiz` 新卡仍建成 | 6 张里有 1 张 `retired:true` → 仅 5 张活跃，`points` 卡建成 |
| 同上 | `card write failure does not fail the note` | 注入 `writeCards` 抛错 → `cardsWriteFailed===true`、`note.md` 已更新、不抛错 | 正常路径 `cards.rev` 恰好 +1 |
| `test/share.test.js` | `share writes one self-contained html` | `share:true` → 根下 `report.html` 存在、含 8 章标题、默认不出现「小时」、页脚含「纯文本，注意别随手发人」 | 正则断言无 `<script`/`<link`/`http://`/`https://`/`@import`/`url(` |
| 同上 | `report never prints the learner's words` | 便签写 quote/要点/没搞懂，材料带 url/readTo，`resume.recallCue`、`units[].criteria`、`subject.deadline` 都填上 → 报告里全搜不到 | 同一份数据的 `export.md` 仍含 quote（证明只剥报告）；**逐字断言排除台账行**（`journal.jsonl` 每轮都变，只断言 `report.html` 正文） |
| 同上 | `report conflict needs force` | 生成后手改一个字节 → 再导出得 `EXPORT_CONFLICT`；`force:true` 覆盖成功、`reportHash` 更新 | 未改过时重复导出**不**报冲突（hash 相同）；同一轮 `export.md` 的 `exportHash` 不受影响 |
| 同上 | `a report from another subject is kept as a backup (A55)` | 先给 A 导报告，再给 B 导 → `report.html` 是 B 的、`report.a.html` 存在且等于 A 的旧内容、warning 含「已覆盖」、`data.replacedSubject==='a'`、`data.keptAs==='report.a.html'` | 同一学科重生成 → 不产生 `report.<id>.html`、无 warning |
| 同上 | `includeTime rounds to half hours` | 两条收尾 45+40 分钟 → `timeText==='大约 1.5 小时'` | `includeTime:false` → `timeText===null`，正文无时长；`includeTime:'yes'` → 第 23 码、不写 `report.html` |
| 同上 | `report trail is capped at 20` | 记 30 条轨迹后导出 → 报告「最近」章最多 20 条，最新的在前 | 只记 5 条 → 只列 5 条，不出现「（还没有）」 |
| `test/migration.test.js` | `backup round trip on an isolated copy (A45)` | 建两学科 → `backup` → 把快照复制进另一个空目录 → 对该副本 `validate` 零 issues、`study_status overview` 与源根逐字一致；旧根与 `backups/` 都还在 | 用 `--delete`/镜像删一次的快照 → `validate` 必须报出缺文件（证明禁止镜像删除是硬要求） |
| 同上 | `old card without source reads manual and is not rewritten (A51)` | 手写旧卡（无 `source`、`concept` 为字符串）→ 读成 `manual`、warning 一次；读后整文件 sha256 不变 | 旧卡 `source:'legacy-weird'` → 读成 `manual` + warning，不判坏文件 |
| 同上 | `cardFromPoints must be an array (A53)` | `cardFromPoints:'0'` → 第 23 码 `INPUT_INVALID`、不写 `cards.json`、`note`/`close` 都不落盘 | `cardFromPoints:null` → 同第 23 码（不当作空数组） |
| 同上 | `unknown unit status is still corrupt (B5)` | 手写 `units.json` 某单元 `status:'paused'` → `validate` 报 `STUDY_E_CORRUPT_JSON`（全局 `readEnum` 未被放宽） | 把同一处换成卡片 `source:'paused'` → **不**报 corrupt，读成 `manual` + warning |
| 同上 | `show reports the offending file name (B8)` | 手写 `index.json` 的 `schemaVersion:3` → `study_curriculum {action:'show'}` 报第 25 码，message 含 `index.json` | 把版本改回 2 → 正常展示，无第 25 码 |
| 同上 | `validate counts outdated schemas without throwing (B2)` | `index.json` `schemaVersion:3` → `validate` 正常返回、`counts.schemaOutdated>=1`、不抛第 19/25 码 | 全 v2 根 → `counts.schemaOutdated===0` |
| 同上 | `trail renders root events (S18)` | 跑一次 `backup` 与一次迁移 → `study_map {action:'trail'}` 出现「备份 → …（N 个文件，M 字节）」与「迁移 → …」，根级事件前缀「（根）」，`subject:null` 不出现字面 `null` | 只跑普通 session → trail 里不出现根级前缀 |
| `test/reviews-sources.test.js` | `reviews counts the batch by source` | 批里 2 张 `unclear`、1 张 `points` → 正文含「没搞懂 2、要点 1」，`bySource` 六键齐全 | 无卡 → 正文仍是 `status.reviews.none`，不出现来源句 |
| `test/journal-events.test.js` | `two new events are whitelisted` | `appendJournal({event:'备份',subject:null,payload:{...}})` 成功且未知键被丢 | `event:'导出'` → `SECTION_UNKNOWN`（词表未扩） |
| `test/i18n.test.js` | `new keys exist in both languages` | §15.5 / §15.6 / §15.9 的新 key 中英齐全 | 缺一个英文 key → 既有 key 集合比对测试失败 |

**新增 warning / 提示句文案全集（测试逐字断言用）**：

| 场景 | 文案（zh） | i18n key |
|---|---|---|
| 单元软上限 6 | 「这个单元的卡已经 6 张了，先过几张再变卡。」 | `cards.cap.hint` |
| 下标越界 | 「第 {i} 个下标（={n}）不在 0–{max} 里，跳过了。」 | `cards.index.out_of_range` |
| 下标重复 | 「下标 {i} 重复，只算一次。」 | `cards.index.duplicate` |
| 下标非整数 | 「下标必须是整数，跳过了 `{value}`。」 | `cards.index.not_integer` |
| 全部被忽略 | 「这些下标都没用上，卡没变。」 | `cards.index.none` |
| 卡写盘失败 | 「卡没存上（{code}），便签已经写了。」 | `cards.write.failed` |
| 快照坏元素 | 「`resume.notePoints` 里有 1 项不是文字，读的时候丢了。」 | `cards.note_points.dropped` |
| 跨学科覆盖报告 | 「已覆盖上一份分享报告（原先是「{title}」）。」 | `map.report.overwrote` |
| 旧备份没删掉 | 「有 {n} 份旧的没删掉。」 | `map.backup.dropped_failed` |
| 台账没写成 | 「台账没写成，数据已经保存。」（§5.4 既有） | 既有 key |

### 15.11 与冻结契约的差异清单

| # | 冻结契约位置 | 改了什么 | 为什么 | 旧数据 / 旧调用怎么办 |
|---|---|---|---|---|
| 1 | §2 工具清单 | `study_map` 增 `backup`；`export` 增 `share`/`includeTime`；`validate` 增 `deep`；`note`/`close` 增 `cardFromPoints` | 阶段 5 的能力都需要入口，不值得新增工具名 | 不传新参数 → 行为与 v0.6.1 逐字节相同 |
| 2 | §2.0 错误码 24 个 | 加第 25 码 `STUDY_E_SCHEMA_NEWER` | 「数据比我新」与「文件看不懂」是两种用户动作 | 24 码语义不变 |
| 3 | §3.6 卡 | `source` 4→6（并集，`manual` 兜底）；`concept` 可空；单元软上限 6 | 阶段 5 A 的核心 | 不迁移不回填；旧卡读成 `manual`、`concept` 非空照旧 |
| 4 | §3.6 去重（原「逐字 `unitId+concept`」） | 升为**学科级** `normalize(concept)`；命中更新既有卡（`lapses+1`、`intervalDays=1`、重置 due）、`unitId` 保留首次值、写回保留原写法；**`concept:null` 不参与去重**（跳过、直接新建） | 同概念换单元/换写法不该背两遍；`concept:null` 没有可归一的键，硬凑题干会误合并 | 存量卡不重写，键对旧卡现算 |
| 5 | §3.8 journal 15 事件 | 17 事件（`备份`、`迁移`）；`便签`/`讲` payload 追加计数键 | 运维动作也留痕，但 payload 只放数字 | 旧行不动；旧 `"-"` 占位仍可读 |
| 6 | §3.8 journal 信封 | `subject` 类型 `string → string\|null`，仅 `备份`/`迁移` 允许 `null` | 根级事件不属于任何学科 | `readLines` 不得因 `null` 判坏行 |
| 7 | §1.1 目录树 | 新增 `lib/backup.js`、`lib/migrations.js`、`lib/cards.js`；根下新增 `backups/` 目录与 `report.html` 文件 | 一个文件一件事 | 均惰性创建/生成 |
| 8 | §3.2 index | 追加可选键 `reportHash`、`reportSubject`（缺省 `null`） | 报告冲突检测与跨学科覆盖提示，需要记住上次的 hash 与学科 | 旧 index 读时补 `null`，不在读路径写回 |
| 9 | §5 并发 | `ensureSchema` 的备份与迁移**先后两次锁、不嵌套** | 迁移必须先备份，而备份本身要锁 | 无 |
| 10 | §5.5 损坏语义 | 「版本 ≠ 当前」拆两向：低于 → 先备份再逐级迁移；高于 → `SCHEMA_NEWER` 拒写 | DESIGN §18.1 的迁移纪律 | 首次写动作触发一次迁移；有备份可回滚 |
| 11 | §7 实施顺序 | 阶段 5 顺序固定 B→A→C，一版交付 v0.7.0 | 用户已拍板 | 无 |
| 12 | §15.2 只读承诺 | `validate` 与 `backup` 都**不跑** `ensureSchema`：前者只读（只报 `schemaOutdated`、不锁不迁移），后者要拿迁移前原样（v1 根也允许备份，取锁传 `skipLegacyCheck:true`） | 只读压力测试会跑 `validate`；迁移前的那份备份必须早于迁移 | 无；`validate` 的返回与 v0.6.1 逐字段相同（`deep` 才多键） |
| 13 | §3.5 resume | 追加可选键 `notePoints: string[]`（≤20；`note` 覆盖写、`close` 成功后清空、**`open` 也清空**、缺省 `[]`）；`lastClose.cards` 进 `CLOSE_KEYS` 并校验元素类型 | `close.cardFromPoints` 的下标要有稳定、可重放的快照，而 `note.md` 是会去重的渲染产物 | 旧 resume 读成 `[]`，不迁移；空快照只让 `close` 造卡全部「越界忽略 + warning」；`validateResume` 必须显式搬运该键，否则重建对象时会被丢掉 |
| 14 | §5.1 `withLock` / §5.5 版本语义 | `withLock` 增 `{skipLegacyCheck?:boolean}`；`ensureSchema` **裸读**探版本，`checkLegacy` 只认 `subjects/*/curriculum.json` 或根 `curriculum.json`；`version>2` 只由 `ensureSchema` 报第 25 码 | 三段顺序不能调换：先 `checkVersion` 会挡掉 `SCHEMA_NEWER`，先 `detectLegacy` 会挡掉 v1 根的备份 | 无（既有 `withLock` 行为不变，缺省 `false`） |
| 15 | §5.1 `withLock` 超时 | 备份持根锁时超时抬到 `max(lockTimeoutMs, 30000)` | 复制大根可能远超 800ms，默认值会把「别人正常写」误判成冲突 | 无；用户配的更长超时优先 |
| 16 | §5.6 `cleanupStaleTmp` | 遍历时跳过 `backups/`；`backup()` 期间不调用它 | 否则会删掉正在用的 `backups/.tmp-…` | 无；其余清理行为不变 |
| 17 | §3.6 卡初值 | 新卡 `lapses=1`（与现网 `lib/quiz.js` 一致，不改） | 阶段 5 不动既有数值语义，避免复习排程漂移 | 无 |
| 18 | §15.6 报告落点 | 跨学科覆盖时把旧报告改名保留为 `report.<oldSubjectId>.html`，再写新档 | 覆盖即丢数据不可接受；根下多留一个文件比多一个目录轻 | 旧 `report.html` 首次被跨学科覆盖时自动变成保留档，不迁移 |

### 15.12 修订记录（阶段 5）

| 日期 | 版本 | 章节 | 说明 |
|---|---|---|---|
| 2026-12-05 | 阶段 5 / v0.7.0 | §15 | 阶段 5 增量：备份、只读体检 `deep`、版本两向迁移、卡片来源并集与学科级去重、单元软上限 6、`cardFromPoints` 逐项忽略、复习来源计数、分享 `report.html`；新增第 25 码 `STUDY_E_SCHEMA_NEWER`；journal 17 事件与根级 `subject:null` |
| 2026-12-05 | 阶段 5 / v0.7.0（评审 A 轮） | §15.1、§15.2、§15.3、§15.4、§15.6、§15.8、§15.9、§15.10、§15.11 | 按评审定稿：迁移入口三段顺序与**裸读**探版本（`withLock` 增 `skipLegacyCheck`、`backup` 不拦 v1）；`resume.notePoints` 上限 20 且 `validateResume` 显式搬运、`open` 也清空；备份锁超时抬到 `max(lockTimeoutMs, 30000)`；`validate` 的 `schemaOutdated` 用裸读、整根指纹改用 `sha256`；`concept:null` 不参与去重、命中更新 `intervalDays=1`、新卡 `lapses=1`；`mergedCards`；报告跨学科覆盖前把旧档改名保留；隐私白名单补齐；trail 渲染补 `（根）` 前缀与计数；`deep` 非布尔 → 第 23 码；测试文件名统一为 `migration.test.js` / `share.test.js`；`backup` 根缺失的码号以 §15.1.4 / §15.1.6 / §15.9 为准（第 **23** 码 `STUDY_E_INPUT_INVALID`），不用第 8 码 |

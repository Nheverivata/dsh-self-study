/**
 * `study_map` — the derived view of a subject (ARCH §13.2).
 *
 * `graph` is a pure derivation of `units.json`, `note.md`, `explain/*.md` and
 * `journal.jsonl`. `knowledge.json` is only a cache: when its `sourceRev`
 * matches the sources it is reused, otherwise it is rebuilt and rewritten. The
 * cache is never a source of truth — deleting it costs one rebuild.
 *
 * `trail` is the same function `study_status trail` renders, so the two can
 * never drift apart. `export` writes one readable markdown file at the data
 * root; it refuses to clobber a file the learner edited unless `force` is set.
 * @module dsh-self-study/map
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { CODES, LIMITS, SCHEMA_VERSION, assertId, fail, isDate, materialLine, nowIso, today } from './schema.js'
import { FILES, exportPath, explainDir } from './paths.js'
import { writeAtomic } from './atomic.js'
import { countExplainVersions, knowledgeFresh, stateOf } from './knowledge.js'
import { sortUnits } from './store.js'
import { KIND_LABELS, loadMaterials } from './materials.js'
import { POSTURE_LABELS } from './stance.js'
import { renderMaterialQuote, quoteLearner, unitLabels } from './render.js'
import { readMeta } from './explain.js'
import { STEP_LABELS } from './session.js'

/** Fixed vocabulary of the four states, in the order of the contract. */
const STATE_LABEL = Object.freeze({ solid: '已讲通', met: '学过', unseen: '没碰', shaky: '待补' })

/** Trimming priority: unseen goes first, shaky is protected to the last. */
const TRIM_ORDER = Object.freeze(['unseen', 'met', 'solid', 'shaky'])

/**
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function clip(value, max) {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * Read the note sections keyed by unit title. `note.md` is learner-editable,
 * so a missing or odd file simply means "no notes", never an error.
 *
 * A bullet that starts with `- 你的原话：` (or `- 原话：`) is kept as a quote,
 * not as a point: it is the learner's sentence, and export must print it whole
 * inside quotation marks with attribution.
 * @param {string|undefined} content
 * @param {object[]} units
 * @returns {Map<string, {points: string[], unclear: string[], quotes: string[]}>}
 */
export function parseNoteByUnit(content, units) {
  /** @type {Map<string, {points: string[], unclear: string[], quotes: string[]}>} */
  const result = new Map()
  for (const unit of units) result.set(unit.id, { points: [], unclear: [], quotes: [] })
  if (typeof content !== 'string' || content.trim() === '') return result
  const byTitle = new Map(units.map(unit => [unit.title.trim(), unit.id]))
  let currentUnit = null
  let block = null
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trimEnd()
    if (line.startsWith('## ')) {
      const title = line.slice(3).trim()
      currentUnit = byTitle.get(title) ?? null
      block = null
      continue
    }
    if (line.startsWith('### ')) {
      block = line.slice(4).trim()
      continue
    }
    if (currentUnit === null || block === null) continue
    if (!line.startsWith('- ')) continue
    const value = line.slice(2).trim()
    if (value === '' || value === '（待补）') continue
    const box = result.get(currentUnit)
    const quote = /^(?:你的)?原话：(.*)$/s.exec(value)
    if (quote) {
      const text = quote[1].trim().replace(/^「/, '').replace(/」$/, '')
      if (text !== '') box.quotes.push(text)
      continue
    }
    if (block === '要点') box.points.push(value)
    if (block === '还没搞懂') box.unclear.push(value)
  }
  return result
}

/**
 * Latest explain metadata of one unit, if any.
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @param {string} unitId
 * @returns {{versions: number, verdict: string|null}}
 */
function explainSummary(store, id, unitId) {
  const dir = path.join(explainDir(store.root, id), unitId)
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return { versions: 0, verdict: null }
  }
  const versions = names
    .map(name => /^v(\d+)\.md$/.exec(name))
    .filter(Boolean)
    .map(match => Number(match[1]))
    .sort((left, right) => left - right)
  if (versions.length === 0) return { versions: 0, verdict: null }
  const latest = versions[versions.length - 1]
  try {
    const text = fs.readFileSync(path.join(dir, `v${latest}.md`), 'utf8')
    const meta = readMeta(text)
    return { versions: versions.length, verdict: meta?.verdict ?? null }
  } catch {
    return { versions: versions.length, verdict: null }
  }
}

/**
 * Derive the graph of one subject from source data only (no cache involved).
 * @param {{subject: object, units: object[], entries: object[], note: Map<string, {points: string[], unclear: string[]}>, explains: Map<string, {versions: number, verdict: string|null}>, maxNodes?: number}} input
 * @returns {{nodes: object[], edges: object[], truncated: boolean, dropped: number}}
 */
export function deriveGraph(input) {
  const { subject, units, entries, note, explains } = input
  const cap = Number.isInteger(input.maxNodes) ? Math.min(LIMITS.graphNodes, Math.max(10, input.maxNodes)) : LIMITS.graphNodes
  const labels = unitLabels(units)
  const { order } = sortUnits(units)
  const byId = new Map(units.map(unit => [unit.id, unit]))
  const ordered = order.map(id => byId.get(id)).filter(Boolean)

  /** @type {object[]} */
  const nodes = []
  for (const unit of ordered) {
    const notes = note.get(unit.id) ?? { points: [], unclear: [] }
    // ARCH §13.2.1 / review M1: an unresolved "还没搞懂" makes the whole unit
    // shaky — the concepts it sits on are exactly what is not solid yet.
    const explain = explains.get(unit.id) ?? { versions: 0, verdict: null }
    let state = stateOf(unit, entries, { unclear: notes.unclear.length > 0 })
    // ARCH §13.2.1: a finished explain that passed is as good as a done unit,
    // and having explained/noted anything at all means the unit was met.
    if (state === 'shaky') {
      // keep shaky; nothing below may soften it
    } else {
      if (explain.verdict === 'passed') state = 'solid'
      if (state === 'unseen' && (explain.versions > 0 || notes.points.length > 0)) state = 'met'
    }
    const weight = state === 'shaky' ? 3 : state === 'solid' ? 2 : 1
    const concepts = Array.isArray(unit.concepts) ? unit.concepts : []
    const list = concepts.length > 0 ? concepts : [unit.title]
    list.forEach((concept, index) => {
      nodes.push({
        id: `u:${unit.id}:c:${index}`,
        label: clip(concept, 120),
        unit: unit.id,
        unitTitle: labels.get(unit.id) ?? unit.title,
        kind: 'concept',
        state,
        weight,
      })
    })
    notes.points.forEach((point, index) => {
      nodes.push({
        id: `u:${unit.id}:n:${index}`,
        label: clip(point, 120),
        unit: unit.id,
        unitTitle: labels.get(unit.id) ?? unit.title,
        kind: 'note',
        state: state === 'unseen' ? 'met' : state,
        weight: state === 'shaky' ? 3 : state === 'solid' ? 2 : 1,
      })
    })
    notes.unclear.forEach((item, index) => {
      nodes.push({
        id: `u:${unit.id}:x:${index}`,
        label: clip(item, 120),
        unit: unit.id,
        unitTitle: labels.get(unit.id) ?? unit.title,
        kind: 'unclear',
        state: 'shaky',
        weight: 3,
      })
    })
  }

  const edges = []
  const edgeKeys = new Set()
  for (const unit of ordered) {
    for (const dependency of Array.isArray(unit.dependsOn) ? unit.dependsOn : []) {
      if (!byId.has(dependency)) continue
      const key = `${unit.id}->${dependency}`
      if (edgeKeys.has(key)) continue
      edgeKeys.add(key)
      // ARCH §13.2.1: `from` is the dependent unit, `to` the prerequisite.
      edges.push({ from: unit.id, to: dependency, kind: 'within' })
    }
  }

  let dropped = 0
  if (nodes.length > cap) {
    const alive = new Set(nodes.map(node => node.id))
    const degree = new Map()
    for (const edge of edges) {
      degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1)
      degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1)
    }
    const isAnchor = node => node.kind === 'concept' && node.id.endsWith(':c:0')
    for (const state of TRIM_ORDER) {
      if (alive.size <= cap) break
      const bucket = nodes.filter(node => alive.has(node.id) && node.state === state)
      if (bucket.length === 0) continue
      const rank = node => (degree.get(node.unit) ?? 0) * 1000 + (isAnchor(node) ? 1 : 0)
      bucket.sort((left, right) => rank(left) - rank(right))
      for (const node of bucket) {
        if (alive.size <= cap) break
        alive.delete(node.id)
        dropped += 1
      }
    }
    // Drop empty-unit edges too: an edge whose ends no longer have nodes is noise.
    const unitsAlive = new Set(nodes.filter(node => alive.has(node.id)).map(node => node.unit))
    for (let index = edges.length - 1; index >= 0; index -= 1) {
      if (!unitsAlive.has(edges[index].from) || !unitsAlive.has(edges[index].to)) edges.splice(index, 1)
    }
    const kept = nodes.filter(node => alive.has(node.id))
    nodes.length = 0
    nodes.push(...kept)
  }

  // Stable order for rendering: unit order, then concept / note / unclear.
  const position = new Map(ordered.map((unit, index) => [unit.id, index]))
  const kindOrder = { concept: 0, note: 1, unclear: 2 }
  nodes.sort((left, right) => (position.get(left.unit) ?? 0) - (position.get(right.unit) ?? 0)
    || kindOrder[left.kind] - kindOrder[right.kind]
    || left.id.localeCompare(right.id))

  return { nodes, edges, truncated: dropped > 0, dropped }
}

/**
 * Render the tree form. Unit ids never appear — only titles and states.
 * @param {object} subject
 * @param {object[]} nodes
 * @param {{truncated: boolean, dropped: number, cap: number}} meta
 * @returns {string}
 */
export function renderTree(subject, nodes, meta) {
  const lines = [`${subject.title} · 概念图（${nodes.length} 个节点）`]
  let current = null
  for (const node of nodes) {
    if (node.unit !== current) {
      current = node.unit
      lines.push(`- ${node.unitTitle}`)
    }
    lines.push(`  - ${node.label} [${STATE_LABEL[node.state] ?? '没碰'}]`)
  }
  if (nodes.length === 0) lines.push('- 还没有概念：先加单元，或者在便签里写两句。')
  if (meta.truncated) lines.push(`…（${meta.cap} 个节点，还有 ${meta.dropped} 个没画）`)
  return lines.join('\n')
}

/**
 * Render the mermaid form. Labels are escaped; no HTML is emitted.
 * @param {object} subject
 * @param {object[]} nodes
 * @param {object[]} edges
 * @returns {string}
 */
export function renderMermaid(subject, nodes, edges) {
  const escape = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const lines = ['```mermaid', 'graph TD']
  const unitsSeen = []
  for (const node of nodes) {
    if (!unitsSeen.includes(node.unit)) unitsSeen.push(node.unit)
  }
  const byUnit = new Map()
  for (const node of nodes) {
    if (!byUnit.has(node.unit)) byUnit.set(node.unit, [])
    byUnit.get(node.unit).push(node)
  }
  for (const unitId of unitsSeen) {
    const group = byUnit.get(unitId)
    lines.push(`  subgraph u_${unitId}["${escape(group[0].unitTitle)}"]`)
    for (const node of group) {
      lines.push(`    ${node.id.replace(/:/g, '_')}["${escape(node.label)}"]`)
    }
    lines.push('  end')
  }
  for (const edge of edges) {
    lines.push(`  u_${edge.from} --> u_${edge.to}`)
  }
  lines.push('```')
  void subject
  return lines.join('\n')
}

/**
 * Rebuild or reuse the cache, then render the graph.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function graph(store, args) {
  const id = args.subject
  if (typeof id !== 'string' || id.length === 0) {
    fail(CODES.SUBJECT_REQUIRED, '要画哪个学科？', '带 subject 再调一次。')
  }
  assertId(id, 'subject')
  const format = args.format ?? 'tree'
  if (format !== 'tree' && format !== 'mermaid') {
    fail(CODES.SECTION_UNKNOWN, `format=${JSON.stringify(format)} 不认识。`, '可用的：tree / mermaid。')
  }
  const warnings = []
  if (args.includeCross === true) warnings.push('阶段 3 只画单学科。')
  const maxNodes = Number.isInteger(args.maxNodes) ? Math.min(LIMITS.graphNodes, Math.max(10, args.maxNodes)) : store.config.maxGraphNodes
  if (Number.isInteger(args.maxNodes) && args.maxNodes > LIMITS.graphNodes) {
    warnings.push(`maxNodes 最多 ${LIMITS.graphNodes}，已经按 ${LIMITS.graphNodes} 算。`)
  }

  const { subject, warnings: subjectWarnings } = store.readSubject(id)
  warnings.push(...subjectWarnings)
  const { units, warnings: unitWarnings } = store.readUnits(id)
  warnings.push(...unitWarnings)
  const journal = store.readJournal(LIMITS.journalKeep)
  warnings.push(...journal.warnings)
  const sourceRev = {
    units: units.units.length,
    noteMtime: store.textFileMtime(id, FILES.note),
    explainCount: countExplainVersions(store.root, id),
    journalLines: journal.total,
  }

  const cached = store.readKnowledge(id)
  let graphData
  let usedCache = false
  if (cached && knowledgeFresh(cached, sourceRev) && Array.isArray(cached.nodes)) {
    graphData = { nodes: cached.nodes, edges: cached.edges ?? [], truncated: cached.truncated === true, dropped: cached.dropped ?? 0 }
    usedCache = true
  } else {
    const note = parseNoteByUnit(store.readTextFile(id, FILES.note), units.units)
    const explains = new Map()
    for (const unit of units.units) explains.set(unit.id, explainSummary(store, id, unit.id))
    graphData = deriveGraph({ subject, units: units.units, entries: journal.entries, note, explains, maxNodes })
    store.writeKnowledge(id, {
      schemaVersion: SCHEMA_VERSION,
      generatedAt: nowIso(),
      subject: id,
      sourceRev,
      nodes: graphData.nodes,
      edges: graphData.edges,
      truncated: graphData.truncated,
      dropped: graphData.dropped,
    })
  }

  const rendered = format === 'mermaid'
    ? renderMermaid(subject, graphData.nodes, graphData.edges)
    : renderTree(subject, graphData.nodes, { truncated: graphData.truncated, dropped: graphData.dropped, cap: maxNodes })

  return {
    data: {
      nodes: graphData.nodes,
      edges: graphData.edges,
      truncated: graphData.truncated,
      dropped: graphData.dropped,
      rendered,
      path: `subjects/${id}/${FILES.knowledge}`,
      cached: usedCache,
    },
    body: rendered,
    subject: subject.title,
    warnings,
  }
}

/**
 * One journal entry as a statement of fact. No evaluation, no day counting.
 * @param {object} entry
 * @param {Map<string, string>} labels unit id → title of the same subject
 * @returns {string|null}
 */
function describeEntry(entry, labelOf) {
  const payload = entry.payload ?? {}
  const unit = entry.unit ? labelOf(entry.unit) : null
  switch (entry.event) {
    case '升格':
      if (payload.op === 'promote') return '升格了'
      if (payload.op === 'upsert') return '加了单元'
      return '建了学科'
    case '归档':
      return '归档了'
    case '开节':
      return Number.isFinite(payload.minutes) ? `开了 ${payload.minutes} 分钟的一节` : '开了一节'
    case '记原话':
      return '记了一句原话'
    case '讲':
      if (payload.op === 'probe') return unit ? `追问了「${unit}」` : '追问了一次'
      if (payload.op === 'degrade') return unit ? `「${unit}」换成了轻题` : '换成了轻题'
      return unit ? `讲了「${unit}」` : '讲了一遍'
    case '聊':
      return '聊了一段'
    case '出题':
      return Number.isFinite(payload.round) ? `出了第 ${payload.round} 轮题` : '出了题'
    case '批改':
      return Number.isFinite(payload.total) ? `批改了一轮（${payload.total} 道）` : '批改了一轮'
    case '体检':
      return '做了体检'
    case '复习':
      return Number.isFinite(payload.limit) ? `复习了 ${payload.limit} 张卡` : '复习了卡'
    case '提交':
      return payload.result === 'pass' ? '过了一张卡' : '回头又看了一张卡'
    case '跳过':
      return '跳过了一张卡'
    case '便签':
      return '记了便签'
    case '资料':
      if (payload.op === 'add') return '记了材料'
      if (payload.op === 'cite') return '标了读到哪'
      return '核对了材料'
    case '收尾':
      return '收了尾'
    default:
      return null
  }
}

/**
 * The trail view shared by `study_map trail` and `study_status trail`.
 * @param {import('./store.js').Store} store
 * @param {{view?: string, days?: number, subject?: string}} input
 * @returns {{data: object, body: string, warnings: string[]}}
 */
export function trailView(store, input = {}) {
  const view = input.view ?? 'today'
  if (!['today', 'span', 'milestones'].includes(view)) {
    fail(CODES.SECTION_UNKNOWN, `view=${JSON.stringify(view)} 不认识。`, '可用的：today / span / milestones。')
  }
  const days = Number.isInteger(input.days) && input.days >= 1 && input.days <= 365 ? input.days : 7
  const filterSubject = typeof input.subject === 'string' && input.subject !== '' ? input.subject : null
  if (filterSubject) assertId(filterSubject, 'subject')
  const journal = store.readJournal(LIMITS.journalKeep)
  const warnings = [...journal.warnings]
  const entries = journal.entries.filter(entry => !filterSubject || entry.subject === filterSubject)

  const labelsBySubject = new Map()
  const labelFor = (subjectId, unitId) => {
    if (!unitId) return null
    if (!labelsBySubject.has(subjectId)) {
      try {
        const { units } = store.readUnits(subjectId)
        labelsBySubject.set(subjectId, unitLabels(units.units))
      } catch {
        labelsBySubject.set(subjectId, new Map())
      }
    }
    return labelsBySubject.get(subjectId).get(unitId) ?? null
  }
  const titles = new Map()
  const titleFor = (subjectId) => {
    if (!titles.has(subjectId)) {
      try {
        titles.set(subjectId, store.readSubject(subjectId).subject.title)
      } catch {
        titles.set(subjectId, subjectId)
      }
    }
    return titles.get(subjectId)
  }

  const todayDate = today()
  const from = (() => {
    const [year, month, day] = todayDate.split('-').map(Number)
    const probe = new Date(year, month - 1, day - (days - 1))
    const pad = value => String(value).padStart(2, '0')
    return `${probe.getFullYear()}-${pad(probe.getMonth() + 1)}-${pad(probe.getDate())}`
  })()

  const listLines = []
  let shown = 0
  for (const entry of entries) {
    const at = typeof entry.at === 'string' ? entry.at.slice(0, 10) : ''
    if (!isDate(at)) continue
    if (view === 'today' && at !== todayDate) continue
    if (view === 'span' && (at < from || at > todayDate)) continue
    const description = describeEntry(entry, unitId => labelFor(entry.subject, unitId))
    if (!description) continue
    const prefix = filterSubject ? '' : `${titleFor(entry.subject)} · `
    listLines.push(`- ${at.slice(5)} ${prefix}${description}`)
    shown += 1
  }

  if (view === 'milestones') {
    const milestones = []
    const seen = new Set()
    for (const entry of entries) {
      if (entry.event === '升格' && entry.payload?.op === 'scaffold' && !seen.has(`build:${entry.subject}`)) {
        seen.add(`build:${entry.subject}`)
        milestones.push(`- ${String(entry.at).slice(5, 10)} 建了学科「${titleFor(entry.subject)}」`)
      }
      if (entry.event === '讲' && entry.payload?.op === 'finish' && entry.verdict === 'passed' && !seen.has(`pass:${entry.subject}`)) {
        seen.add(`pass:${entry.subject}`)
        milestones.push(`- ${String(entry.at).slice(5, 10)} 讲通了「${titleFor(entry.subject)}」的第一段`)
      }
      if (entry.event === '资料' && entry.payload?.op === 'add' && !seen.has(`mat:${entry.subject}`)) {
        seen.add(`mat:${entry.subject}`)
        milestones.push(`- ${String(entry.at).slice(5, 10)} 记了第一份材料`)
      }
    }
    listLines.length = 0
    listLines.push(...milestones)
    shown = milestones.length
  }

  const heading = view === 'today'
    ? '今天'
    : view === 'span'
      ? `最近 ${days} 天`
      : '几个节点'
  const body = listLines.length === 0
    ? [heading, '', '- 这里还没有记录。'].join('\n')
    : [heading, '', ...listLines].join('\n')
  return {
    data: { section: 'trail', view, days, subject: filterSubject, count: shown, lines: listLines.map(line => line.slice(2)) },
    body,
    warnings,
  }
}

/**
 * Read every explain version name of one unit, e.g. `v1 … v3`.
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @returns {Map<string, number[]>} unit id → sorted version numbers
 */
function explainVersions(store, id) {
  const dir = explainDir(store.root, id)
  const result = new Map()
  let dirs
  try {
    dirs = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return result
  }
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue
    try {
      const versions = fs.readdirSync(path.join(dir, entry.name))
        .map(name => /^v(\d+)\.md$/.exec(name))
        .filter(Boolean)
        .map(match => Number(match[1]))
        .sort((left, right) => left - right)
      if (versions.length > 0) result.set(entry.name, versions)
    } catch {
      // unreadable unit folder = no versions
    }
  }
  return result
}

/**
 * @param {string} file
 * @returns {string|null} sha256 of the current bytes, or null when absent
 */
function fileHash(file) {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

/**
 * Build one subject's block of the export (six fixed sections).
 * @param {import('./store.js').Store} store
 * @param {object} subject
 * @param {{statements: string[]}} options
 * @returns {{lines: string[], materialCount: number}}
 */
function exportSubject(store, subject, options) {
  const id = subject.id
  const { units } = store.readUnits(id)
  const labels = unitLabels(units.units)
  const { order } = sortUnits(units.units)
  const byId = new Map(units.units.map(unit => [unit.id, unit]))
  const ordered = order.map(unitId => byId.get(unitId)).filter(Boolean)
  const journal = store.readJournal(LIMITS.journalKeep)
  const entries = journal.entries.filter(entry => entry.subject === id)
  const note = parseNoteByUnit(store.readTextFile(id, FILES.note), units.units)

  // ARCH §13.2.3 / reviewer S2: per-subject heading carries the stance, and the
  // six sections below are the frozen outline (`###` under the subject).
  const stanceLabel = POSTURE_LABELS[subject.stance] ?? String(subject.stance)
  const toneLabel = subject.tone === 'peer' ? '同伴式' : subject.tone === 'mentor' ? '导师式' : '中性'
  const lines = [`## ${subject.title}（${stanceLabel}）`, '']

  lines.push('### 概况', '')
  lines.push(`姿态：${stanceLabel}`)
  lines.push(`语气：${toneLabel}`)
  lines.push(subject.goal ? `为什么学：${clip(subject.goal, 500)}` : '为什么学：（还没有）')
  lines.push(subject.baseline ? `现在会：${clip(subject.baseline, 500)}` : '现在会：（还没有）')
  // The learner's own words travel with the export (A35/A37): where we stopped,
  // then the sentence they actually said, quoted and attributed — never clipped.
  const { resume } = store.readResume(id)
  if (resume.unit) {
    const stopped = byId.get(resume.unit)
    if (stopped) {
      lines.push(`上次停在：「${labels.get(stopped.id) ?? stopped.title}」的「${STEP_LABELS[resume.step] ?? '读'}」`)
    }
  }
  if (resume.lastLine) lines.push(`上次你说：${quoteLearner(resume.lastLine)}`)
  lines.push('')

  lines.push('### 单元树', '')
  if (ordered.length === 0) lines.push('（还没有）')
  for (const unit of ordered) {
    const state = stateOf(unit, entries, { unclear: (note.get(unit.id)?.unclear ?? []).length > 0 })
    lines.push(`- ${labels.get(unit.id) ?? unit.title} [${STATE_LABEL[state]}]`)
  }
  lines.push('')

  lines.push('### 便签', '')
  let noteCount = 0
  for (const unit of ordered) {
    const box = note.get(unit.id)
    if (!box || (box.points.length === 0 && box.unclear.length === 0 && box.quotes.length === 0)) continue
    noteCount += 1
    lines.push(`**${labels.get(unit.id) ?? unit.title}**`, '')
    // ARCH:2175 — the learner's sentence is a block quote, verbatim, attributed.
    for (const quote of box.quotes) lines.push(`> 你的原话：${quoteLearner(quote)}`, '')
    for (const point of box.points) lines.push(`- ${point}`)
    for (const item of box.unclear) lines.push(`- 还没搞懂：${item}`)
    lines.push('')
  }
  if (noteCount === 0) {
    lines.push('（还没有）', '')
  }

  lines.push('### 讲解与复盘', '')
  const versions = explainVersions(store, id)
  const reviews = listReviewTitles(store, id)
  if (versions.size === 0 && reviews.length === 0) lines.push('（还没有）')
  let versionCount = 0
  for (const list of versions.values()) versionCount += list.length
  if (versionCount > 0 || reviews.length > 0) {
    lines.push(`讲解 ${versionCount} 版；复盘 ${reviews.length} 段。`)
  }
  for (const unit of ordered) {
    const list = versions.get(unit.id)
    if (!list || list.length === 0) continue
    const rendered = list.map(number => `v${number}`).join('、')
    lines.push(`- ${labels.get(unit.id) ?? unit.title}：${rendered}`)
  }
  for (const review of reviews) lines.push(`- 复盘：${review}`)
  lines.push('')

  lines.push('### 材料', '')
  const loaded = loadMaterials(store, id)
  const materials = loaded.file.materials
  if (materials.length === 0) lines.push('（还没有）')
  for (const material of materials) {
    const line = materialLine(material)
    const kind = KIND_LABELS[material.kind] ?? material.kind
    // Reviewer S6: one wording only — the Chinese kind, no freshness suffix.
    lines.push(`- ${renderMaterialQuote(material.title)}（${kind}）${line.expired ? ' 该核一下了。' : ''}`)
  }
  lines.push('')

  lines.push('### 最近轨迹（最近 50 条）', '')
  const recent = entries.slice(-50)
  if (recent.length === 0) lines.push('（还没有）')
  for (const entry of recent) {
    const at = typeof entry.at === 'string' ? entry.at.slice(5, 10) : ''
    const description = describeEntry(entry, unitId => labels.get(unitId) ?? null)
    if (description) lines.push(`- ${at} ${description}`)
  }
  if (options && Array.isArray(options.statements)) lines.push(...options.statements)
  return { lines, materialCount: materials.length }
}

/**
 * @param {import('./store.js').Store} store
 * @param {string} id
 * @returns {string[]} review section titles, from `review/*.md` headings
 */
function listReviewTitles(store, id) {
  const dir = path.join(store.root, 'subjects', id, 'review')
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const titles = []
  for (const name of names) {
    if (!name.endsWith('.md')) continue
    try {
      const first = fs.readFileSync(path.join(dir, name), 'utf8').split('\n')[0] ?? ''
      const match = /^#\s+(.+?)\s+·\s+复盘\s*$/.exec(first.trim())
      titles.push(match ? match[1] : name.replace(/\.md$/, ''))
    } catch {
      titles.push(name.replace(/\.md$/, ''))
    }
  }
  return titles
}

/**
 * Write `export.md` at the data root, refusing to clobber a hand-edited file.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} args
 * @returns {Promise<object>}
 */
export async function exportMarkdown(store, args) {
  const force = args.force === true
  return store.withLock(async () => {
    const { index, warnings } = store.readIndex({ required: true })
    const file = exportPath(store.root)
    const existingHash = fileHash(file)
    if (existingHash !== null) {
      const known = index.exportHash ?? null
      if (existingHash !== known && !force) {
        fail(
          CODES.EXPORT_CONFLICT,
          'export.md 被人改过了，这次不覆盖（你的改动还在）。',
          '确认要覆盖就带 force:true 再调一次。',
        )
      }
    }
    const lines = ['# 学习台账', `生成于 ${today()}`, '']
    let subjectCount = 0
    for (const ref of index.subjects) {
      let subject
      try {
        subject = store.readSubject(ref.id).subject
      } catch {
        warnings.push(`「${ref.title}」读不出来，导出时跳过了。`)
        continue
      }
      const block = exportSubject(store, subject)
      lines.push(...block.lines, '')
      subjectCount += 1
    }
    if (subjectCount === 0) lines.push('# 还没有学科', '')
    const content = `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`
    const bytes = Buffer.byteLength(content, 'utf8')
    try {
      writeAtomic(file, content)
    } catch (error) {
      fail(CODES.CONCURRENT_WRITE, `export.md 没写成（${error?.code ?? '未知'}），这次什么都没改。`, '再试一次；还不行就看看数据目录权限。')
    }
    const hash = createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex')
    const nextIndex = { ...index, exportHash: hash, rev: (index.rev ?? 0) + 1 }
    store.writeIndex(nextIndex)
    return {
      data: { written: true, path: ROOT_EXPORT, bytes, subjects: subjectCount, hash },
      body: `导出写好了：export.md（${bytes} 字节，${subjectCount} 个学科）。`,
      warnings,
    }
  })
}

/** The path reported in `data` is relative to the data root (ARCH §13.2.3). */
const ROOT_EXPORT = 'export.md'

/**
 * `study_map` dispatch.
 * @param {import('./store.js').Store} store
 * @param {Record<string, any>} input
 * @returns {Promise<object>}
 */
export async function mapTool(store, input) {
  const action = input.action
  if (action === 'graph') return graph(store, input)
  if (action === 'trail') {
    const result = trailView(store, input)
    return { data: result.data, body: result.body, warnings: result.warnings }
  }
  if (action === 'export') return exportMarkdown(store, input)
  fail(
    CODES.SECTION_UNKNOWN,
    `study_map 没有 action=${JSON.stringify(action)}。`,
    '可用的：graph / trail / export。',
  )
  return { data: {}, body: '' }
}

/** Path reported in `data.path` (relative to the data root). */

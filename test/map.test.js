/**
 * `study_map` (ARCH §13.2, SPEC A24–A27) and the shared trail renderer.
 *
 * The graph is derived, cached, and never authoritative: the sources keep their
 * bytes, `knowledge.json` may be deleted at any time, and `trail` is the same
 * function `study_status` renders.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt, stripLearnerQuotes } from './_fixture.js'
import { mapTool } from '../lib/map.js'
import { statusTool } from '../lib/status.js'
import { materialsTool } from '../lib/materials.js'
import { sessionTool } from '../lib/session.js'
import { findForbidden } from '../lib/render.js'

const UNITS = [
  { id: 'prop', title: '命题', minutes: 20, concepts: ['命题', '真值'] },
  { id: 'arg', title: '论证', minutes: 25, dependsOn: ['prop'], concepts: ['论证', '前提'] },
]

/**
 * @param {import('../lib/store.js').Store} store
 * @param {string} id
 * @returns {Record<string,string>} bytes of every source `graph` reads
 */
function snapshotSources(store, id) {
  const base = path.join(store.root, 'subjects', id)
  const files = ['subject.json', 'units.json', 'resume.json', 'cards.json', 'note.md']
  const out = {}
  for (const name of files) {
    const file = path.join(base, name)
    if (fs.existsSync(file)) out[name] = fs.readFileSync(file, 'utf8')
  }
  return out
}

test('graph derives a cache without touching any source file or the ledger', async t => {
  const root = freshRoot('map-graph')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  store.writeTextFile('logic', 'note.md', '# 逻辑学 · 便签\n\n## 命题\n\n### 要点\n\n- 命题能判断真假\n')

  const before = snapshotSources(store, 'logic')
  const journalBefore = store.readJournal(5000).entries.length
  const first = await mapTool(store, { action: 'graph', subject: 'logic' })
  const second = await mapTool(store, { action: 'graph', subject: 'logic' })

  assert.equal(first.data.cached, false)
  assert.equal(second.data.cached, true)
  assert.deepEqual(snapshotSources(store, 'logic'), before)
  assert.equal(store.readJournal(5000).entries.length, journalBefore)
  assert.equal(first.data.path, 'subjects/logic/knowledge.json')
  assert.ok(fs.existsSync(path.join(root, 'subjects/logic/knowledge.json')))
  assert.equal(first.data.nodes.length, 5, 'four concepts plus one note point')
  assert.equal(first.data.nodes.filter(node => node.kind === 'note').length, 1)
  assert.equal(first.data.edges.length, 1, 'one dependency edge')
  assert.equal(first.data.edges[0].kind, 'within')
  assert.ok(first.body.includes('命题'))
})

test('a damaged knowledge cache is rebuilt, not trusted', async t => {
  const root = freshRoot('map-cache')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  fs.mkdirSync(path.join(root, 'subjects/logic'), { recursive: true })
  fs.writeFileSync(path.join(root, 'subjects/logic/knowledge.json'), '{ broken', 'utf8')

  const result = await mapTool(store, { action: 'graph', subject: 'logic' })

  assert.equal(result.data.cached, false)
  const rebuilt = JSON.parse(fs.readFileSync(path.join(root, 'subjects/logic/knowledge.json'), 'utf8'))
  assert.equal(rebuilt.schemaVersion, 2)
  assert.ok(Array.isArray(rebuilt.nodes))
})

test('states come from units and learner signals: done is solid, 还没搞懂 makes the unit shaky', async t => {
  const root = freshRoot('map-states')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  const { units } = store.readUnits('logic')
  store.writeUnits('logic', { ...units, units: units.units.map(unit => (unit.id === 'prop' ? { ...unit, status: 'done' } : unit)) })
  store.writeTextFile('logic', 'note.md', '# 逻辑学 · 便签\n\n## 命题\n\n### 还没搞懂\n\n- 真值表\n')

  const result = await mapTool(store, { action: 'graph', subject: 'logic' })
  const byLabel = new Map(result.data.nodes.map(node => [node.label, node.state]))
  // ARCH §13.2.1 / review M1: while anything in the unit is unclear, its
  // concepts are shaky — a done unit does not stay solid behind an open question.
  assert.equal(byLabel.get('命题'), 'shaky')
  assert.equal(byLabel.get('真值表'), 'shaky', 'an unclear point stays shaky on its own')
  assert.equal(byLabel.get('论证'), 'unseen')

  // Clear the question and the same done unit becomes solid again.
  store.writeTextFile('logic', 'note.md', '# 逻辑学 · 便签\n\n## 命题\n\n### 要点\n\n- 命题能判断真假\n')
  const clean = await mapTool(store, { action: 'graph', subject: 'logic' })
  const cleanByLabel = new Map(clean.data.nodes.map(node => [node.label, node.state]))
  assert.equal(cleanByLabel.get('命题'), 'solid', 'without an open question a done unit is solid')
  assert.equal(cleanByLabel.get('真值表'), undefined)
})

test('over the node cap the graph trims unseen first, then met, then solid, and keeps shaky', async t => {
  const root = freshRoot('map-trim')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const units = []
  for (let index = 0; index < 30; index += 1) {
    units.push({
      id: `u${String(index).padStart(2, '0')}`,
      title: `单元 ${index}`,
      minutes: 10,
      concepts: [`概念${index}a`, `概念${index}b`, `概念${index}c`],
      status: index < 10 ? 'done' : 'todo',
    })
  }
  await scaffoldSubject(store, { units })
  store.writeTextFile('logic', 'note.md', ['# 逻辑学 · 便签', '', '## 单元 0', '', '### 还没搞懂', '', ...Array.from({ length: 5 }, (_, i) => `- 疑点${i}`)].join('\n'))

  const result = await mapTool(store, { action: 'graph', subject: 'logic', maxNodes: 80 })

  assert.equal(result.data.nodes.length <= 80, true, 'stays under the cap')
  assert.equal(result.data.truncated, true)
  assert.equal(result.data.dropped, 90 + 5 - result.data.nodes.length, 'dropped counts what was left out')
  const states = result.data.nodes.map(node => node.state)
  // 5 unclear points + the 3 concepts of that unit (the whole unit turns shaky) = 8.
  assert.equal(states.filter(state => state === 'shaky').length, 8, 'every shaky point survives, and the unit’s concepts go with it')
  assert.equal(result.data.edges.every(edge => edge.kind === 'within'), true)
})

test('trail has three views, only states what happened, and matches study_status', async t => {
  const root = freshRoot('map-trail')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  await sessionTool(store, { action: 'open', subject: 'logic', minutes: 20 })
  await materialsTool(store, { action: 'add', subject: 'logic', title: '逻辑学导论', kind: 'book' })

  const todayView = await mapTool(store, { action: 'trail', subject: 'logic' })
  const spanView = await mapTool(store, { action: 'trail', subject: 'logic', view: 'span', days: 30 })
  const milestones = await mapTool(store, { action: 'trail', subject: 'logic', view: 'milestones' })
  const statusView = await statusTool(store, { section: 'trail', subject: 'logic' })

  assert.equal(todayView.body, statusView.body, 'one renderer, one text')
  assert.match(todayView.body, /建了学科/)
  assert.match(todayView.body, /开了 20 分钟的一节/)
  assert.match(spanView.body, /最近 30 天/)
  assert.match(milestones.body, /建了学科/)
  for (const pattern of [/连续/, /打卡/, /落后/, /逾期/, /\d+\s*天/]) {
    assert.equal(pattern.test(todayView.body), false, `trail must not say ${pattern}`)
  }
})

test('export writes six sections in order, without internal ids, and refuses to clobber edits', async t => {
  const root = freshRoot('map-export')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS, goal: '看懂论证', tone: 'peer' })
  await materialsTool(store, { action: 'add', subject: 'logic', title: '逻辑学导论', kind: 'book' })

  const first = await mapTool(store, { action: 'export' })
  assert.equal(first.data.written, true)
  const text = fs.readFileSync(path.join(root, 'export.md'), 'utf8')
  const headings = text.split('\n').filter(line => line.startsWith('### '))
  assert.deepEqual(headings, ['### 概况', '### 单元树', '### 便签', '### 讲解与复盘', '### 材料', '### 最近轨迹（最近 50 条）'])
  assert.match(text, /^# 学习台账$/m)
  assert.match(text, /^## 逻辑学（建）$/m, 'the subject heading carries the stance')
  assert.match(text, /你的资料：「逻辑学导论」/)
  assert.match(text, /（书）/, 'the material kind is Chinese, never a raw enum')
  assert.equal(text.includes('（book'), false)
  for (const id of ['prop', 'arg', 'u:prop']) {
    assert.equal(text.includes(id), false, `export must not leak the internal id ${id}`)
  }

  const second = await mapTool(store, { action: 'export' })
  assert.equal(second.data.hash, first.data.hash, 'a clean rewrite is allowed')

  fs.appendFileSync(path.join(root, 'export.md'), '\n手改的\n', 'utf8')
  await assert.rejects(() => mapTool(store, { action: 'export' }), error => error.code === 'STUDY_E_EXPORT_CONFLICT')
  const forced = await mapTool(store, { action: 'export', force: true })
  assert.equal(forced.data.written, true)
  assert.equal(fs.readFileSync(path.join(root, 'export.md'), 'utf8').includes('手改的'), false)
})

test('mermaid output is a fenced graph with escaped labels', async t => {
  const root = freshRoot('map-mermaid')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题 "引号"', minutes: 20, concepts: ['真 & 假'] }] })

  const result = await mapTool(store, { action: 'graph', subject: 'logic', format: 'mermaid' })

  assert.match(result.body, /```mermaid/)
  assert.match(result.body, /graph TD/)
  assert.match(result.body, /&amp;/)
  assert.match(result.body, /#quot;|&quot;/)
})

test('export keeps the learner’s words: where we stopped, and the sentence verbatim', async t => {
  const root = freshRoot('map-export-words')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: UNITS })
  await sessionTool(store, { action: 'open', subject: 'logic', minutes: 25 })
  const dirty = '我连续三天没学了，昨天得分很低'
  await sessionTool(store, {
    action: 'note',
    subject: 'logic',
    positioning: '先分清句子和命题',
    points: ['命题能判断真假'],
    quote: dirty,
  })

  await mapTool(store, { action: 'export' })
  const text = fs.readFileSync(path.join(root, 'export.md'), 'utf8')

  assert.match(text, /上次停在：「命题」的「定位」/)
  assert.match(text, /上次你说：「我连续三天没学了，昨天得分很低」/)
  assert.match(text, /> 你的原话：「我连续三天没学了，昨天得分很低」/, 'the note section keeps the sentence whole')
  assert.equal(findForbidden(stripLearnerQuotes(text)).length, 0, 'outside the quotes the product voice is clean')
  assert.equal(text.includes('「」'), false, 'no empty quotation marks')

  // A hand-written quote line survives export too (note.md is learner-editable).
  store.writeTextFile('logic', 'note.md', [
    '# 逻辑学 · 便签',
    '',
    '## 命题',
    '',
    '### 定位',
    '',
    '先分清句子和命题',
    '',
    '### 要点',
    '',
    '- 命题能判断真假',
    '',
    '- 你的原话：我原来以为问句也是命题',
    '',
    '### 还没搞懂',
    '',
    '- 联结词',
    '',
  ].join('\n'))
  await mapTool(store, { action: 'export', force: true })
  const rewritten = fs.readFileSync(path.join(root, 'export.md'), 'utf8')
  assert.match(rewritten, /> 你的原话：「我原来以为问句也是命题」/)
  assert.equal(rewritten.includes('「」'), false)
})

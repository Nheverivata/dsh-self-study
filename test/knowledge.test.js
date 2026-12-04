/**
 * The knowledge cache (ARCH §13.2, lead ruling 2026-12-04).
 *
 * `knowledge.json` stays a cache: `study_map graph` creates it on first use,
 * rebuilds it when `sourceRev` moved or the file is damaged, and never treats it
 * as a source. This file tests the pieces `map.js` builds on.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'
import { mapTool } from '../lib/map.js'
import { countExplainVersions, knowledgeFresh, stateOf } from '../lib/knowledge.js'

test('scaffold never creates knowledge.json', async t => {
  const root = freshRoot('know-absent')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  assert.equal(fs.existsSync(path.join(root, 'subjects/logic/knowledge.json')), false)
})

test('stateOf derives solid/shaky/met/unseen in that order of confidence', () => {
  const done = { id: 'prop', title: '命题', status: 'done' }
  const doing = { id: 'neg', title: '否定', status: 'doing' }
  const todo = { id: 'and', title: '合取', status: 'todo' }
  const passed = [{ at: '2026-12-01T20:00:00+08:00', subject: 'logic', event: '讲', unit: 'prop', verdict: 'passed', payload: { op: 'finish' } }]
  const failedLater = { at: '2026-12-02T20:00:00+08:00', subject: 'logic', event: '批改', unit: 'neg', payload: { correct: 0, total: 1 } }

  assert.equal(stateOf(done, passed), 'solid')
  assert.equal(stateOf(doing, [failedLater]), 'shaky', 'a recent failure beats "doing"')
  assert.equal(stateOf(doing, []), 'met')
  assert.equal(stateOf(todo, []), 'unseen')
  assert.equal(stateOf(todo, [], { unclear: true }), 'shaky', 'an unclear point is shaky, even untouched')
})

test('the cache is written on the first graph and refreshed when sources move', async t => {
  const root = freshRoot('know-write')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: [
      { id: 'prop', title: '命题', concepts: ['命题', '真值'] },
      { id: 'neg', title: '否定', concepts: ['否定'], dependsOn: ['prop'] },
    ],
  })
  const file = path.join(root, 'subjects/logic/knowledge.json')

  const first = await mapTool(store, { action: 'graph', subject: 'logic' })
  assert.equal(first.data.cached, false)
  assert.ok(fs.existsSync(file), 'graph is what makes the cache appear')
  const cached = readJsonFile(file)
  assert.equal(cached.schemaVersion, 2)
  assert.equal(cached.subject, 'logic')
  assert.equal(cached.sourceRev.units, 2)
  assert.equal(knowledgeFresh(cached, cached.sourceRev), true)

  const second = await mapTool(store, { action: 'graph', subject: 'logic' })
  assert.equal(second.data.cached, true)
  const bytes = fs.readFileSync(file, 'utf8')

  await (await import('../lib/curriculum.js')).curriculumTool({
    store,
    action: 'upsert',
    subject: 'logic',
    units: [{ id: 'and', title: '合取', concepts: ['合取'] }],
  })
  const third = await mapTool(store, { action: 'graph', subject: 'logic' })
  assert.equal(third.data.cached, false, 'moving units invalidates the cache')
  assert.notEqual(fs.readFileSync(file, 'utf8'), bytes)
})

test('countExplainVersions numbers versions from one and ignores other files', async t => {
  const root = freshRoot('know-versions')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 20 }] })
  store.writeTextFile('logic', 'explain/prop/v1.md', '<!-- study-explain: {"version":1,"verdict":"partial"} -->\n')
  store.writeTextFile('logic', 'explain/prop/v3.md', '<!-- study-explain: {"version":3,"verdict":"passed"} -->\n')
  store.writeTextFile('logic', 'explain/prop/notes.txt', 'ignored')

  assert.equal(countExplainVersions(store.root, 'logic'), 2)
})

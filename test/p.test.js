/**
 * P1–P3: presentation polish requested after the first real run.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { curriculumTool } from '../lib/curriculum.js'
import { statusTool } from '../lib/status.js'
import { cleanup, freshRoot, readJsonFile, scaffoldSubject, storeAt } from './_fixture.js'

/**
 * @param {string} text
 * @param {string} needle
 * @returns {number}
 */
function count(text, needle) {
  return text.split(needle).length - 1
}

/** P1 — progress lives on the "where was I" line only. */
test('P1: the subject view states progress exactly once', async t => {
  const root = freshRoot('p1-once')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const units = Array.from({ length: 6 }, (_, index) => ({ id: `u${index + 1}`, title: `单元${index + 1}` }))
  await scaffoldSubject(store, { units })

  const view = await statusTool(store, { section: 'subject', subject: 'logic' })
  assert.equal(count(view.body, '学完'), 1)
  assert.match(view.body, /- 还没开始 · 学完 0 \/ 6/)
  const next = view.body.split('现在可以做什么')[1].split('别处还有什么')[0]
  assert.doesNotMatch(next, /学完|共 \d/)
})

test('P1: explore states no progress at all', async t => {
  const root = freshRoot('p1-explore')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, { subject: 'ex', title: '聊聊', stance: 'explore' })

  const view = await statusTool(store, { section: 'subject', subject: 'ex' })
  assert.equal(count(view.body, '学完'), 0)
  assert.equal(count(view.body, '共 '), 0)
  assert.equal(view.body.includes('%'), false)
})

test('P1: sprint states coverage, never 学完', async t => {
  const root = freshRoot('p1-sprint')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    subject: 'sp', title: '冲刺', stance: 'sprint', deadline: '2026-12-31',
    units: [{ id: 'u1', title: '一' }, { id: 'u2', title: '二' }],
  })

  const view = await statusTool(store, { section: 'subject', subject: 'sp' })
  assert.equal(count(view.body, '学完'), 0)
  assert.match(view.body, /- 还没开始 · 覆盖 0\/2 单元（0%）/)
})

/** P2 — the proposal says the stance wording once. */
test('P2: the proposal does not repeat the outline sentence', async t => {
  const root = freshRoot('p2-proposal')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  const proposal = await curriculumTool({
    store, action: 'scaffold', subject: 'logic', title: '逻辑学', tone: 'peer', stance: 'build',
  })
  assert.equal(proposal.data.confirmed, false)
  assert.equal(count(proposal.body, '先搭骨架，边学边加'), 1)
  assert.match(proposal.body, /什么都没写/)
  assert.doesNotMatch(proposal.body, /我理解成/)
  assert.equal(fs.existsSync(root), false)
})

/** P3 — show rows use one space and `·`-joined meta. */
test('P3: show rows are flat: one space, dot-joined meta, no stacked parens', async t => {
  const root = freshRoot('p3-show')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    units: [
      { id: 'prop', title: '命题是什么', minutes: 30 },
      { id: 'use', title: '用命题推理', minutes: 20, dependsOn: ['prop'] },
    ],
  })

  const shown = await curriculumTool({ store, action: 'show', subject: 'logic' })
  assert.doesNotMatch(shown.body, / {3,}/)
  for (const line of shown.body.split('\n')) {
    assert.ok(count(line, '（') <= 2, `too many parentheses in: ${line}`)
  }
  assert.match(shown.body, /- 命题是什么 · 30 分钟 · 可以先开/)
  assert.match(shown.body, /- 用命题推理 · 20 分钟 · 需先学「命题是什么」/)
  assert.equal(shown.body.includes('（可以先开）'), false)
  assert.equal(readJsonFile(path.join(root, 'subjects/logic/units.json')).units.length, 2)
})

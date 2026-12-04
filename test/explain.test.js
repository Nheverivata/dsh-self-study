import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'
import { degrade, finish, nextVersion, probe, readMeta } from '../lib/explain.js'
import { open } from '../lib/session.js'
import { CODES } from '../lib/schema.js'

/**
 * @param {import('../lib/store.js').Store} store
 * @param {string} id
 * @returns {object}
 */
function resumeOf(store, id = 'logic') {
  return store.readResume(id).resume
}

/**
 * @param {import('../lib/store.js').Store} store
 * @param {string} [id]
 * @returns {string}
 */
function resumeBytes(store, id = 'logic') {
  return fs.readFileSync(path.join(store.root, 'subjects', id, 'resume.json'), 'utf8')
}

/**
 * @param {Promise<unknown>} promise
 * @param {string} code
 */
async function rejects(promise, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`)
    return true
  })
}

/**
 * @param {object[]} [units]
 * @returns {Promise<{root: string, store: any}>}
 */
async function opened(units = [{ id: 'prop', title: '命题', minutes: 30, concepts: ['命题', '真值'] }]) {
  const root = freshRoot('explain')
  const store = storeAt(root)
  await scaffoldSubject(store, { units })
  await open(store, { subject: 'logic', minutes: 25 })
  return { root, store }
}

test('probe counts up to three and then hands the learner a light quiz', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))

  const first = await probe(store, {
    subject: 'logic',
    unit: 'prop',
    question: '「命题」能不能换成你自己的话？',
    reaction: 'jargon',
  })
  assert.equal(first.data.probeCount, 1)
  assert.equal(first.data.remaining, 2)
  assert.equal(first.data.mustRestate, true)
  assert.match(first.body, /（第 1\/3 次追问）/)

  const second = await probe(store, {
    subject: 'logic',
    unit: 'prop',
    question: '「真值」是什么意思？',
    reaction: 'jump',
  })
  assert.equal(second.data.probeCount, 2)

  const third = await probe(store, {
    subject: 'logic',
    unit: 'prop',
    question: '能举个反例吗？',
    reaction: 'counterexample',
  })
  assert.equal(third.data.probeCount, 3)
  assert.equal(third.data.remaining, 0)
  assert.equal(third.data.next, 'quiz')
  assert.equal(third.data.quizMode, 'degrade')
  assert.equal(third.data.degraded, true)
  assert.match(third.body, /三次追问到这儿，不追了。/)
  assert.equal(resumeOf(store).explain.degraded, true)
})

test('a fourth probe is refused with a handoff instead of a counter', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))

  for (const question of ['一', '二', '三']) {
    await probe(store, { subject: 'logic', unit: 'prop', question, reaction: 'jump' })
  }
  const bytes = resumeBytes(store)

  await assert.rejects(
    probe(store, { subject: 'logic', unit: 'prop', question: '再来一次', reaction: 'jump' }),
    error => {
      assert.equal(error.code, CODES.EXPLAIN_MAX_PROBES)
      assert.equal(error.data.next, 'quiz')
      assert.equal(error.data.probeCount, 3)
      assert.match(error.message, /换一道轻题/)
      return true
    },
  )
  assert.equal(resumeBytes(store), bytes, 'the refused probe must not write')
})

test('probe refuses an empty question and an unknown reaction without writing', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))
  const bytes = resumeBytes(store)

  await rejects(probe(store, { subject: 'logic', unit: 'prop', question: '   ', reaction: 'jump' }), CODES.NOTE_INCOMPLETE)
  await rejects(probe(store, { subject: 'logic', unit: 'prop', question: '？！', reaction: 'jump' }), CODES.NOTE_INCOMPLETE)
  await rejects(probe(store, { subject: 'logic', unit: 'prop', question: '再说一遍？', reaction: 'shout' }), CODES.SECTION_UNKNOWN)
  await rejects(probe(store, { subject: 'logic', unit: 'missing', question: '再说一遍？', reaction: 'jump' }), CODES.UNIT_NOT_FOUND)
  assert.equal(resumeBytes(store), bytes)
})

test('degrade stops probing but keeps the count it reached', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))

  await probe(store, { subject: 'logic', unit: 'prop', question: '换个说法？', reaction: 'jargon' })
  const result = await degrade(store, { subject: 'logic', unit: 'prop' })

  assert.equal(result.data.degraded, true)
  assert.equal(result.data.probeCount, 1)
  assert.equal(result.data.quizMode, 'degrade')
  assert.match(result.body, /这块先不追了，换一道轻题：/)
  assert.match(result.body, /还有没有不懂的地方/)
  assert.equal(resumeOf(store).explain.probeCount, 1, 'degrade must not reset the counter')
  assert.equal(resumeOf(store).explain.degraded, true)
})

test('finishing a degraded segment without an unclear answer asks first and writes no version', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))

  await degrade(store, { subject: 'logic', unit: 'prop' })
  const bytes = resumeBytes(store)
  const result = await finish(store, { subject: 'logic', unit: 'prop', verdict: 'passed' })

  assert.equal(result.data.pendingUnclear, true)
  assert.equal(result.data.askUnclear, true)
  assert.equal(result.data.version, null)
  assert.match(result.body, /还有没有不懂的地方/)
  assert.equal(fs.existsSync(path.join(root, 'subjects', 'logic', 'explain', 'prop', 'v1.md')), false)
  assert.equal(resumeBytes(store), bytes, 'a pending finish must not write')
})

test('finishing with an unclear answer stores a version that only grows', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))

  await degrade(store, { subject: 'logic', unit: 'prop' })
  const result = await finish(store, {
    subject: 'logic',
    unit: 'prop',
    verdict: 'passed',
    transcript: '命题就是一句能分真假的话。',
    unclearAnswer: '联结词还没搞懂',
  })

  assert.equal(result.data.version, 1)
  assert.equal(result.data.file, 'explain/prop/v1.md')
  assert.equal(result.data.askUnclear, false, 'the learner already answered — do not ask again')
  assert.equal(result.data.askUnclearReason, null)
  assert.match(result.body, /这遍讲通了，存到 v1。/)
  assert.match(result.body, /记下了：「联结词还没搞懂」。/)
  assert.equal(result.body.includes('还有没有不懂的地方'), false)

  const file = path.join(root, 'subjects', 'logic', 'explain', 'prop', 'v1.md')
  const text = fs.readFileSync(file, 'utf8')
  const meta = readMeta(text)
  assert.equal(meta.version, 1)
  assert.equal(meta.verdict, 'passed')
  assert.equal(meta.degraded, true)
  assert.equal(meta.audience, 'lay')
  assert.equal(meta.unclearAnswer, '联结词还没搞懂')
  assert.ok(text.endsWith('命题就是一句能分真假的话。\n'))

  const resume = resumeOf(store)
  assert.equal(resume.explain.active, false)
  assert.equal(resume.explain.probeCount, 0)
  assert.equal(resume.explain.degraded, false)
  const last = store.readJournal(50).entries.at(-1)
  assert.equal(last.event, '讲')
  assert.equal(last.version, 1)
  assert.equal(last.verdict, 'passed')
  assert.equal(last.file, 'explain/prop/v1.md')
})

test('a second finish writes v2 and leaves v1 untouched', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))

  await finish(store, {
    subject: 'logic', unit: 'prop', verdict: 'partial', transcript: '第一遍。',
  })
  const first = fs.readFileSync(path.join(root, 'subjects', 'logic', 'explain', 'prop', 'v1.md'), 'utf8')

  const second = await finish(store, {
    subject: 'logic', unit: 'prop', verdict: 'passed', transcript: '第二遍。',
  })
  assert.equal(second.data.version, 2)
  assert.equal(second.data.askUnclearReason, 'confirm')
  assert.equal(
    fs.readFileSync(path.join(root, 'subjects', 'logic', 'explain', 'prop', 'v1.md'), 'utf8'),
    first,
    'an earlier version must never be rewritten',
  )
  assert.equal(nextVersion(store, 'logic', 'prop'), 3)
})

test('finish requires a verdict and an existing unit', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))
  const bytes = resumeBytes(store)

  await rejects(finish(store, { subject: 'logic', unit: 'prop' }), CODES.NOTE_INCOMPLETE)
  await rejects(finish(store, { subject: 'logic', unit: 'prop', verdict: 'great' }), CODES.NOTE_INCOMPLETE)
  await rejects(finish(store, { subject: 'logic', unit: 'nope', verdict: 'passed' }), CODES.UNIT_NOT_FOUND)
  assert.equal(resumeBytes(store), bytes)
})

test('probing after a stored version starts a fresh segment', async t => {
  const { root, store } = await opened()
  t.after(() => cleanup(root))

  await finish(store, { subject: 'logic', unit: 'prop', verdict: 'passed', transcript: '一遍。' })
  const again = await probe(store, { subject: 'logic', unit: 'prop', question: '再讲一遍？', reaction: 'jump' })
  assert.equal(again.data.probeCount, 1, 'the counter restarts after a stored version')
})

test('readMeta tolerates plain markdown and nextVersion starts at one', async t => {
  assert.equal(readMeta('# 命题\n\n正文'), null)
  assert.equal(readMeta(undefined), null)
  assert.deepEqual(readMeta('<!-- study-explain: {"version":4} -->\n正文'), { version: 4 })

  const { root, store } = await opened()
  t.after(() => cleanup(root))
  assert.equal(nextVersion(store, 'logic', 'prop'), 1)
  assert.equal(nextVersion(store, 'logic', 'never-written'), 1)
})

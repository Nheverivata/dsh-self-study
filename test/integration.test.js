import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { apply } from '../index.js'
import { findForbidden } from '../lib/render.js'
import { CODES } from '../lib/schema.js'
import { freshRoot, cleanup, readJsonFile, stripLearnerQuotes } from './_fixture.js'

/**
 * Boot the plugin the way the host does: a fake context with `tools.register`
 * and `effect`, then drive the registered tool objects through `execute`.
 *
 * Review M2: every earlier test called libraries directly, so a guard that fires
 * *after* the disk write stayed invisible. This file never touches `lib/`
 * internals for behaviour — only the public `execute` surface.
 * @param {string} root
 */
async function boot(root) {
  const registry = new Map()
  const ctx = {
    tools: {
      register(def) {
        registry.set(def.name, def)
        return () => registry.delete(def.name)
      },
    },
    effect(callback) {
      return callback()
    },
    get() {
      return undefined
    },
  }
  await apply(ctx, { root })

  return {
    registry,
    /**
     * @param {string} name
     * @param {object} args
     * @param {{learnerWords?: string}} [options] text that legitimately echoes
     *   the learner's own sentence — the only hits allowed there are that
     *   sentence's own words.
     */
    async call(name, args, options = {}) {
      const def = registry.get(name)
      assert.ok(def, `tool ${name} should be registered`)
      const value = await def.execute(args, { signal: { aborted: false } })
      // F1: the learner's own sentence may appear verbatim inside 「…」; the
      // product's own voice outside the quotes must stay clean.
      const hits = findForbidden(stripLearnerQuotes(value.text))
      if (options.learnerWords) {
        const foreign = hits.filter(hit => !options.learnerWords.includes(hit.word))
        assert.deepEqual(foreign, [], `${name} must not add forbidden words of its own: ${value.text}`)
      } else {
        assert.deepEqual(hits, [], `${name} must not expose ${JSON.stringify(hits.map(hit => hit.word))}: ${value.text}`)
      }
      assert.equal(typeof value.text, 'string')
      assert.equal(typeof value.data, 'object')
      return value
    },
  }
}

test('integration: nine execute calls, no forbidden text, a dirty quote survives', async t => {
  const root = freshRoot('integration-loop')
  t.after(() => cleanup(root))
  const plugin = await boot(root)

  assert.deepEqual([...plugin.registry.keys()].sort(), [
    'study_curriculum',
    'study_map',
    'study_materials',
    'study_quiz',
    'study_review',
    'study_session',
    'study_status',
  ])

  // The learner's own wording contains exactly the words the old runtime guard
  // used to reject. It must stay valid data.
  const dirtyQuote = '我连续三天没学了，昨天做的题得分很低，正确率 60%。'
  assert.ok(findForbidden(dirtyQuote).length > 0, 'the raw sentence would trip the test-time guard')

  await plugin.call('study_curriculum', {
    action: 'scaffold',
    subject: 'logic',
    title: '逻辑学',
    tone: 'peer',
    stance: 'build',
    confirmed: true,
    units: [
      { id: 'prop', title: '命题', concepts: ['命题', '真值'] },
      { id: 'arg', title: '论证', dependsOn: ['prop'], concepts: ['前提', '结论'] },
    ],
  })

  const opened = await plugin.call('study_session', { action: 'open', subject: 'logic', minutes: 25 })
  assert.ok(opened.data.sessionId, 'open creates a session')
  const sessionId = opened.data.sessionId

  const noted = await plugin.call('study_session', {
    action: 'note',
    subject: 'logic',
    unit: 'prop',
    positioning: '这节先分清句子和命题',
    points: ['命题是能判断真假的句子'],
    quote: dirtyQuote,
    unclear: ['连续三天没学之后，联结词还是没搞懂'],
  })
  assert.equal(noted.data.file, 'note.md')

  await plugin.call('study_session', {
    action: 'explain',
    subject: 'logic',
    unit: 'prop',
    mode: 'probe',
    reaction: 'jargon',
    question: '你刚才说「蕴涵」，这个词我没跟上。',
  })

  const finished = await plugin.call('study_session', {
    action: 'explain',
    subject: 'logic',
    unit: 'prop',
    mode: 'finish',
    verdict: 'passed',
    transcript: '命题是能判断真假的句子；真值只有两种。',
    unclearAnswer: '联结词还没搞懂',
  })
  assert.equal(finished.data.version, 1)

  const asked = await plugin.call('study_quiz', {
    action: 'ask',
    subject: 'logic',
    unit: 'prop',
    questions: [{ id: 'q1', prompt: '举一个不是命题的句子。', unit: 'prop', kind: 'apply' }],
  })
  assert.equal(asked.data.round, 1)

  const graded = await plugin.call('study_quiz', {
    action: 'grade',
    subject: 'logic',
    unit: 'prop',
    results: [{ id: 'q1', correct: false, note: '举的不是句子。' }],
  })
  assert.equal(graded.data.correct, 0)
  assert.equal(graded.data.cardsCreated.length, 1)
  const cardId = graded.data.cardsCreated[0]

  await plugin.call('study_review', { action: 'due', subject: 'logic', minutes: 10 })

  const submitted = await plugin.call('study_review', { action: 'submit', subject: 'logic', cardId, result: 'pass' })
  assert.match(submitted.text, /下次再见/)
  assert.doesNotMatch(submitted.text, /\d+\s*天/)

  await plugin.call('study_review', { action: 'skip', subject: 'logic', cardId })

  // F1: no sessionId — close takes the session that is currently open.
  const closed = await plugin.call('study_session', { action: 'close', subject: 'logic', unitVerdict: 'passed' })
  assert.equal(closed.data.closed, true)

  // M3: both touch fields move with the close, not only at scaffold time.
  const subjectFile = path.join(root, 'subjects', 'logic', 'subject.json')
  const indexFile = path.join(root, 'index.json')
  const subject = readJsonFile(subjectFile)
  const index = readJsonFile(indexFile)
  assert.ok(subject.lastStudiedAt, 'subject.lastStudiedAt is set')
  assert.ok(index.subjects.find(item => item.id === 'logic').lastTouchedAt, 'index.lastTouchedAt is set')

  // A second sitting reads the dirty quote back and still must not blow up.
  // Its own words may show up verbatim — nothing else from the guard list may.
  const reopened = await plugin.call('study_session', { action: 'open', subject: 'logic', minutes: 15 }, { learnerWords: dirtyQuote })
  assert.ok(reopened.data.sessionId)

  const status = await plugin.call('study_status', { section: 'overview' }, { learnerWords: dirtyQuote })
  assert.match(status.text, /上次停在哪/)

  const second = await plugin.call('study_status', { section: 'subject', subject: 'logic' }, { learnerWords: dirtyQuote })
  assert.match(second.text, /现在可以做什么/)
})

test('integration: an empty outline opens nothing and leaves the disk untouched', async t => {
  const root = freshRoot('integration-empty')
  t.after(() => cleanup(root))
  const plugin = await boot(root)

  await plugin.call('study_curriculum', {
    action: 'scaffold',
    subject: 'empty',
    title: '空课纲',
    tone: 'peer',
    stance: 'explore',
    confirmed: true,
  })

  const resumeFile = path.join(root, 'subjects', 'empty', 'resume.json')
  const before = fs.readFileSync(resumeFile, 'utf8')
  const opened = await plugin.call('study_session', { action: 'open', subject: 'empty', minutes: 20 })
  assert.equal(opened.data.sessionId, null, 'no session against an empty outline')
  assert.equal(opened.data.emptyCurriculum, true)
  assert.match(opened.text, /课纲还是空的/)
  assert.match(opened.text, /upsert/)
  assert.equal(fs.readFileSync(resumeFile, 'utf8'), before, 'open wrote nothing')

  // The old bug: a session with no unit stored `explain.unit = ''`, and every
  // later call failed PATH_TRAVERSAL. Note still writes; close says "session gone".
  const noted = await plugin.call('study_session', {
    action: 'note',
    subject: 'empty',
    positioning: '还没开节也能记一句',
    points: ['先记下来'],
  })
  assert.equal(noted.data.file, 'note.md')

  await assert.rejects(
    () => plugin.call('study_session', { action: 'close', subject: 'empty', sessionId: 's-00000000' }),
    error => error.code === CODES.CONCURRENT_WRITE,
    'close without a real session is a concurrency problem, not PATH_TRAVERSAL',
  )

  const status = await plugin.call('study_status', { section: 'subject', subject: 'empty' })
  assert.match(status.text, /上次停在哪/)
})

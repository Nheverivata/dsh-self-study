import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createHash } from 'node:crypto'

import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'
import { open, note, close } from '../lib/session.js'
import { finish } from '../lib/explain.js'
import { mapTool } from '../lib/map.js'
import { materialsTool } from '../lib/materials.js'
import { appendLine, makeEntry } from '../lib/journal.js'
import { CODES } from '../lib/schema.js'

const LEARNER_WORDS = [
  '想弄清楚什么叫有效论证',
  '先把命题和句子分开',
  '命题能判断真假',
  '原来命题不是句子',
  '合取和析取的区别',
  '命题就是有真值的陈述句。',
  '析取是不是包含合取',
  '下次从联结词接着讲',
  '书架第二层',
  '第三章讲得清楚',
  'example.com',
  '能分辨命题与非命题',
]

/** @param {import('../lib/store.js').Store} store */
async function prepare(store) {
  await scaffoldSubject(store, {
    title: '逻辑学',
    goal: '想弄清楚什么叫有效论证',
    units: [
      { id: 'prop', title: '命题', minutes: 25, criteria: '能分辨命题与非命题' },
      { id: 'conn', title: '联结词', minutes: 20 },
    ],
  })
  await materialsTool(store, {
    action: 'add',
    subject: 'logic',
    title: '逻辑学导论',
    kind: 'book',
    where: '书架第二层',
    url: 'https://example.com/book',
    note: '第三章讲得清楚',
  })
  await open(store, { subject: 'logic', minutes: 46, unit: 'prop' })
  await note(store, {
    subject: 'logic',
    positioning: '先把命题和句子分开',
    points: ['命题能判断真假', '疑问句不算命题'],
    quote: '原来命题不是句子',
    unclear: ['合取和析取的区别'],
  })
  await finish(store, {
    subject: 'logic',
    unit: 'prop',
    verdict: 'passed',
    transcript: '命题就是有真值的陈述句。',
    unclearAnswer: '析取是不是包含合取',
  })
  await close(store, { subject: 'logic', summary: '下次从联结词接着讲', minutes: 39, unitVerdict: 'passed' })
}

/**
 * @param {import('../lib/store.js').Store} store
 * @param {object} [extra]
 */
function share(store, extra = {}) {
  return mapTool(store, { action: 'export', subject: 'logic', share: true, ...extra })
}

/** @param {string} file */
function hash(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

test('share writes one self-contained report with eight chapters', async t => {
  const root = freshRoot('share-shape')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)

  const result = await share(store)
  const file = path.join(root, 'report.html')
  assert.equal(result.data.written, true)
  assert.equal(result.data.path, 'report.html')
  assert.equal(result.data.share, true)
  assert.equal(result.data.bytes, fs.statSync(file).size)
  assert.equal(result.data.hash, hash(file))

  const html = fs.readFileSync(file, 'utf8')
  assert.match(html, /^<!DOCTYPE html>\n<html lang="zh">/)
  assert.match(html, /<meta charset="utf-8">/)
  assert.match(html, /Content-Security-Policy/)
  assert.equal((html.match(/<section>/g) ?? []).length, 8)
  assert.equal((html.match(/<style>/g) ?? []).length, 1, 'one inline stylesheet')
  for (const chapter of ['概况', '单元', '便签', '讲解', '材料', '最近轨迹']) {
    assert.ok(html.includes(chapter), `chapter: ${chapter}`)
  }
  assert.ok(html.includes('逻辑学'), 'subject title')
  assert.ok(html.includes('2 个单元，1 个学完了；1 份材料。'), 'overview counts')
  assert.ok(html.includes('2 条要点 · 1 条没搞懂'), 'note counts only')
  assert.ok(html.includes('讲过 1 个单元，共 1 版。'))
  assert.ok(html.includes('逻辑学导论'))
  assert.ok(html.includes('纯文本，注意别随手发人。'))

  for (const forbidden of ['<script', '<link', 'src=', '@import', 'url(', 'http://', 'https://', 'javascript:', 'data:']) {
    assert.ok(!html.toLowerCase().includes(forbidden.toLowerCase()), `no ${forbidden}`)
  }
  assert.ok(!fs.existsSync(path.join(root, 'export.md')), 'share never writes export.md')
})

test('the report never prints the learner\'s own words', async t => {
  const root = freshRoot('share-privacy')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)

  await share(store)
  const html = fs.readFileSync(path.join(root, 'report.html'), 'utf8')
  for (const word of LEARNER_WORDS) {
    assert.ok(!html.includes(word), `must not leak: ${word}`)
  }
})

test('titles are escaped, not injected', async t => {
  const root = freshRoot('share-escape')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    title: '逻辑<学>',
    units: [{ id: 'prop', title: '命题 & 真值', minutes: 20 }],
  })

  const result = await share(store)
  assert.equal(result.data.written, true)
  const html = fs.readFileSync(path.join(root, 'report.html'), 'utf8')
  assert.ok(html.includes('逻辑&lt;学&gt;'))
  assert.ok(html.includes('命题 &amp; 真值'))
  assert.ok(!html.includes('<学>'))
})

test('the index remembers the report it wrote', async t => {
  const root = freshRoot('share-index')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  const before = store.readIndex({ required: true }).index

  const result = await share(store)
  const after = store.readIndex({ required: true }).index
  assert.equal(after.reportHash, result.data.hash)
  assert.equal(after.reportSubject, 'logic')
  assert.equal(after.rev, before.rev + 1)
  assert.equal(after.exportHash, before.exportHash, 'export.md hash untouched')
})

test('a hand-edited report is not overwritten without force', async t => {
  const root = freshRoot('share-conflict')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  await share(store)
  const file = path.join(root, 'report.html')
  fs.appendFileSync(file, '\n<!-- hand edited -->\n')
  const edited = hash(file)

  await assert.rejects(
    () => share(store),
    error => error.code === CODES.EXPORT_CONFLICT,
  )
  assert.equal(hash(file), edited, 'the edit is still there')

  const forced = await share(store, { force: true })
  assert.equal(forced.data.written, true)
  assert.equal(hash(file), forced.data.hash)
  assert.ok(!fs.readFileSync(file, 'utf8').includes('hand edited'))
})

test('sharing another subject keeps the previous report under its old name', async t => {
  const root = freshRoot('share-cross')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  await share(store)
  const first = fs.readFileSync(path.join(root, 'report.html'), 'utf8')

  await scaffoldSubject(store, {
    subject: 'math',
    title: '数学',
    units: [{ id: 'sets', title: '集合', minutes: 20 }],
  })
  const result = await mapTool(store, { action: 'export', subject: 'math', share: true })

  assert.equal(result.data.written, true)
  assert.equal(result.data.replacedSubject, 'logic')
  assert.equal(result.data.keptAs, 'report.logic.html')
  assert.ok(result.warnings.some(line => line.includes('已覆盖上一份分享报告')))
  assert.equal(fs.readFileSync(path.join(root, 'report.logic.html'), 'utf8'), first)
  assert.ok(fs.readFileSync(path.join(root, 'report.html'), 'utf8').includes('数学'))
  assert.equal(store.readIndex({ required: true }).index.reportSubject, 'math')
})

test('includeTime rounds the ledger minutes to half hours', async t => {
  const root = freshRoot('share-time')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store, {
    title: '逻辑学',
    units: [{ id: 'prop', title: '命题', minutes: 25 }],
  })
  await open(store, { subject: 'logic', minutes: 45, unit: 'prop' })
  await close(store, { subject: 'logic', minutes: 45 })
  await open(store, { subject: 'logic', minutes: 40, unit: 'prop' })
  await close(store, { subject: 'logic', minutes: 40 })

  const result = await share(store, { includeTime: true })
  assert.equal(result.data.includeTime, true)
  assert.equal(result.data.timeText, '大约 1.5 小时')
  assert.ok(result.body.includes('这次一共学了大约 1.5 小时'))

  const plain = await share(store)
  assert.equal(plain.data.timeText, null)
  assert.ok(!plain.body.includes('这次一共学了'))
  const html = fs.readFileSync(path.join(root, 'report.html'), 'utf8')
  assert.ok(!html.includes('大约'))
})

test('includeTime must be a boolean', async t => {
  const root = freshRoot('share-time-type')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  await share(store)
  const file = path.join(root, 'report.html')
  const before = fs.statSync(file).mtimeMs

  await assert.rejects(
    () => share(store, { includeTime: 'yes' }),
    error => error.code === CODES.INPUT_INVALID,
  )
  assert.equal(fs.statSync(file).mtimeMs, before, 'nothing rewritten')
})

test('the trail chapter stops at twenty entries', async t => {
  const root = freshRoot('share-trail')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  for (let index = 0; index < 25; index += 1) {
    appendLine(root, makeEntry({ subject: 'logic', event: '复习' }).entry)
  }

  await share(store)
  const html = fs.readFileSync(path.join(root, 'report.html'), 'utf8')
  const chapter = html.slice(html.indexOf('最近轨迹'))
  assert.equal((chapter.match(/<li>/g) ?? []).length, 20)
})

test('share:false still writes markdown and leaves report.html alone', async t => {
  const root = freshRoot('share-off')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  await share(store)
  const report = fs.readFileSync(path.join(root, 'report.html'), 'utf8')

  const result = await mapTool(store, { action: 'export', subject: 'logic', share: false })
  assert.equal(result.data.path, 'export.md')
  assert.equal(fs.readFileSync(path.join(root, 'report.html'), 'utf8'), report)
  assert.ok(!fs.existsSync(path.join(root, 'report.logic.html')))
})

test('share without a subject is refused', async t => {
  const root = freshRoot('share-no-subject')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)

  await assert.rejects(
    () => mapTool(store, { action: 'export', share: true }),
    error => error.code === CODES.SUBJECT_REQUIRED,
  )
  assert.ok(!fs.existsSync(path.join(root, 'report.html')))
})

test('the trail carries dates and event names only, never payload numbers', async t => {
  const root = freshRoot('share-trail-payload')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  const file = path.join(root, 'report.html')

  await share(store)
  const plain = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(plain, /分钟|小时/, 'no study length anywhere by default')
  const plainTrail = plain.slice(plain.indexOf('最近轨迹'))
  assert.doesNotMatch(plainTrail, /分钟|小时|轮|题|张/, 'the trail keeps no payload text')

  await share(store, { includeTime: true, force: true })
  const timed = fs.readFileSync(file, 'utf8')
  assert.equal((timed.match(/小时/g) ?? []).length, 1, 'only the summary rounds the time')
  assert.ok(timed.includes('大约半小时'), 'the single summary sentence')
  assert.doesNotMatch(timed, /分钟/)
  const timedTrail = timed.slice(timed.indexOf('最近轨迹'))
  assert.doesNotMatch(timedTrail, /分钟|小时|轮|题|张/, 'even includeTime leaves the trail bare')
})

test('graph and share refuse a bad subject with the same error', async t => {
  const root = freshRoot('share-same-refusal')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)

  /** @param {() => Promise<unknown>} run */
  async function refusal(run) {
    try {
      await run()
      return null
    } catch (error) {
      return { code: error.code, message: error.message }
    }
  }

  for (const subject of ['../x', 'nope']) {
    const fromGraph = await refusal(() => mapTool(store, { action: 'graph', subject }))
    const fromShare = await refusal(() => mapTool(store, { action: 'export', subject, share: true }))
    assert.ok(fromGraph, `graph refuses ${subject}`)
    assert.deepEqual(fromShare, fromGraph, `the same refusal for ${subject}`)
  }
  assert.ok(!fs.existsSync(path.join(root, 'report.html')))
})

test('a report.html nobody recorded is treated as someone else\'s file', async t => {
  const root = freshRoot('share-unrecorded')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  const file = path.join(root, 'report.html')
  fs.writeFileSync(file, '<!DOCTYPE html>\n<html><body>hand made</body></html>\n')

  await assert.rejects(
    () => share(store),
    error => error.code === CODES.EXPORT_CONFLICT,
  )
  assert.ok(fs.readFileSync(file, 'utf8').includes('hand made'))

  const forced = await share(store, { force: true })
  assert.equal(forced.data.written, true)
  assert.ok(!fs.readFileSync(file, 'utf8').includes('hand made'))
})

test('consecutive subject switches keep exactly one old report', async t => {
  const root = freshRoot('share-two-switches')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await prepare(store)
  await share(store)

  await scaffoldSubject(store, {
    subject: 'math',
    title: '数学',
    units: [{ id: 'sets', title: '集合', minutes: 20 }],
  })
  await mapTool(store, { action: 'export', subject: 'math', share: true })
  const mathBytes = fs.readFileSync(path.join(root, 'report.html'), 'utf8')

  await scaffoldSubject(store, {
    subject: 'ethics',
    title: '伦理学',
    units: [{ id: 'good', title: '善', minutes: 20 }],
  })
  await mapTool(store, { action: 'export', subject: 'ethics', share: true })

  const kept = fs.readdirSync(root).filter(name => /^report\.[a-z0-9-]+\.html$/.test(name))
  assert.deepEqual(kept, ['report.math.html'], 'only the previous report stays behind')
  assert.equal(fs.readFileSync(path.join(root, 'report.math.html'), 'utf8'), mathBytes)
  assert.ok(!fs.existsSync(path.join(root, 'report.logic.html')))
})

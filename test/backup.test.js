/**
 * `study_map {action:'backup'}` (ARCH §15.1, SPEC A45/A47/A51).
 *
 * A backup is a byte copy, not a repair: it must never migrate, never clean,
 * never delete what is not ours, and never leave a half snapshot behind.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'
import { backup, backupStamp, formatBytes, snapshotFiles } from '../lib/backup.js'
import { appendLine, makeEntry, readLines } from '../lib/journal.js'
import { cleanupStaleTmp } from '../lib/atomic.js'
import { open, note } from '../lib/session.js'
import { CODES } from '../lib/schema.js'

const TMP_NAME = '.note.md.1.1.deadbeef.study-tmp.tmp'

/**
 * @param {string} file
 * @returns {string}
 */
function read(file) {
  return fs.readFileSync(file, 'utf8')
}

/**
 * @param {string} root
 * @returns {Record<string,string>} every snapshot-worthy file, by relative path
 */
function sourceBytes(root) {
  const out = {}
  for (const file of snapshotFiles(root)) out[file.rel] = read(file.abs)
  return out
}

/**
 * @param {string} dir
 * @returns {Record<string,string>} bytes of every regular file under dir
 */
function treeBytes(dir) {
  const out = {}
  /** @type {string[]} */
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(abs)
      else out[path.relative(dir, abs).split(path.sep).join('/')] = read(abs)
    }
  }
  return out
}

/**
 * @param {import('../lib/store.js').Store} store
 */
function seedJournal(store) {
  appendLine(store.root, makeEntry({
    subject: 'logic',
    event: '资料',
    file: 'materials.json',
    payload: { material: 'book', status: 'reading' },
  }).entry)
}

test('backup writes a stamped snapshot and leaves the root alone', async t => {
  const root = freshRoot('backup-copy')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  await scaffoldSubject(store, { subject: 'math', title: '数学' })
  seedJournal(store)

  const before = sourceBytes(root)
  const result = await backup(store)
  const stamp = backupStamp()
  assert.match(result.data.path, /^backups\/\d{8}-\d{6}(-\d+)?$/)
  assert.ok(result.data.path.startsWith(`backups/${stamp.slice(0, 8)}`))
  const snapshot = path.join(root, ...result.data.path.split('/'))
  assert.ok(fs.existsSync(snapshot), 'the stamped directory exists')

  const copied = treeBytes(snapshot)
  assert.deepEqual(copied, before, 'the snapshot is byte-for-byte the source')
  assert.equal(result.data.fileCount, Object.keys(before).length)
  assert.equal(result.data.bytes, Object.values(before).reduce((sum, text) => sum + Buffer.byteLength(text), 0))
  assert.equal(result.data.kept, 1)
  assert.deepEqual(result.data.dropped, [])
  assert.deepEqual(treeBytes(root).subjects, before.subjects, 'root sources untouched')

  // The snapshot never contains `backups/` itself.
  assert.equal(fs.existsSync(path.join(snapshot, 'backups')), false)
})

test('backup keeps five and drops by name', async t => {
  const root = freshRoot('backup-keep')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const backups = path.join(root, 'backups')
  fs.mkdirSync(backups, { recursive: true })
  const stamps = ['20260101-000001', '20260101-000002', '20260101-000003', '20260101-000004', '20260101-000005', '20260101-000006']
  for (const stamp of stamps) {
    fs.mkdirSync(path.join(backups, stamp))
    fs.writeFileSync(path.join(backups, stamp, 'marker.txt'), stamp)
  }
  // Not ours: kept, never counted, never dropped.
  fs.mkdirSync(path.join(backups, 'my-notes'))
  fs.writeFileSync(path.join(backups, 'my-notes', 'todo.md'), 'mine')

  const result = await backup(store)
  assert.equal(result.data.kept, 5)
  assert.deepEqual(result.data.dropped, ['20260101-000001', '20260101-000002'])
  assert.equal(fs.existsSync(path.join(backups, '20260101-000001')), false)
  assert.equal(fs.existsSync(path.join(backups, '20260101-000002')), false)
  assert.equal(read(path.join(backups, 'my-notes', 'todo.md')), 'mine')
  assert.equal(fs.existsSync(path.join(backups, '20260101-000003')), true)
  assert.match(result.body, /备份好了/)
  assert.match(result.body, /清掉了 2 份更早的/)
})

test('backup accepts a v1 root without migrating (A45)', async t => {
  const root = freshRoot('backup-v1')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const legacy = path.join(root, 'subjects', 'logic', 'curriculum.json')
  fs.writeFileSync(legacy, '{"version":1,"modules":[]}')

  const result = await backup(store)
  const snapshot = path.join(root, ...result.data.path.split('/'))
  assert.equal(read(path.join(snapshot, 'subjects', 'logic', 'curriculum.json')), '{"version":1,"modules":[]}')
  const talk = readLines(root, 1000)
  assert.equal(talk.entries.some(entry => entry.event === '迁移'), false, 'backup never migrates')

  // The same root still refuses the write entry point: the guard is the
  // migration path, not the copy path. A fresh Store sees the marker (the
  // legacy check is cached on first read by design).
  await assert.rejects(
    open(storeAt(root), { subject: 'logic', minutes: 20 }),
    error => error.code === CODES.LEGACY_DATA,
  )
})

test('backup raises the lock timeout to 30 s (A47)', async t => {
  const root = freshRoot('backup-lock')
  t.after(() => cleanup(root))
  const store = storeAt(root, { lockTimeoutMs: 200, lockStaleMs: 600000 })
  await scaffoldSubject(store)
  const lock = path.join(root, '.lock')

  // A live foreign writer: our own pid, so the lock is not stale, and gone
  // after 900ms — well past the store's 200ms timeout.
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'foreign', startedAt: new Date().toISOString() }))
  setTimeout(() => {
    try {
      fs.unlinkSync(lock)
    } catch {
      // The test's clean-up already ran.
    }
  }, 900)
  const started = Date.now()
  const result = await backup(store)
  assert.ok(Date.now() - started >= 500, 'backup waited for the lock instead of failing at 200ms')
  assert.match(result.data.path, /^backups\//)
  assert.equal(fs.existsSync(lock), false, 'our own lock was released')

  // Negative: an ordinary write with the store's own 200ms budget refuses.
  await open(store, { subject: 'logic', minutes: 20 })
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token: 'foreign-2', startedAt: new Date().toISOString() }))
  t.after(() => {
    try {
      fs.unlinkSync(lock)
    } catch {
      // Already gone.
    }
  })
  await assert.rejects(
    note(store, { subject: 'logic', positioning: '命题在整条线的开头', points: ['命题有真假'] }),
    error => error.code === CODES.CONCURRENT_WRITE,
  )
})

test('cleanupStaleTmp skips backups (A51)', async t => {
  const root = freshRoot('backup-tmp')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const insideBackup = path.join(root, 'backups', '.tmp-rebuild')
  fs.mkdirSync(insideBackup, { recursive: true })
  fs.writeFileSync(path.join(insideBackup, 'keep.txt'), 'keep')
  const stale = path.join(root, 'subjects', 'logic', TMP_NAME)
  fs.writeFileSync(stale, 'half written')

  const warnings = cleanupStaleTmp(root)
  assert.deepEqual(warnings, [])
  assert.equal(fs.existsSync(insideBackup), true, 'backups/ is nobody else\'s to clean')
  assert.equal(read(path.join(insideBackup, 'keep.txt')), 'keep')
  assert.equal(fs.existsSync(stale), false, 'ordinary .tmp files are still cleaned')
})

test('backup in the same second gets a -2 suffix', async t => {
  const root = freshRoot('backup-stamp')
  t.after(() => cleanup(root))
  // Pin Date so all three backups land in the same second; crossing a second
  // boundary is otherwise a flaky failure, not a contract violation.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-05T04:00:00+08:00') })
  const store = storeAt(root)
  await scaffoldSubject(store)

  const backups = path.join(root, 'backups')
  const stamp = backupStamp()
  fs.mkdirSync(path.join(backups, stamp), { recursive: true })

  const second = await backup(store)
  assert.equal(second.data.path, `backups/${stamp}-2`)
  const third = await backup(store)
  assert.equal(third.data.path, `backups/${stamp}-3`)
  for (const name of [stamp, `${stamp}-2`, `${stamp}-3`]) {
    assert.equal(fs.existsSync(path.join(backups, name)), true, `${name} is a real directory`)
  }
  assert.equal(second.data.kept, 2)
  assert.equal(third.data.kept, 3)
})

test('backup failure leaves data untouched', async t => {
  const root = freshRoot('backup-fail')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const journalBefore = read(path.join(root, 'journal.jsonl'))
  const before = treeBytes(root)

  const realCopy = fs.copyFileSync
  fs.copyFileSync = () => {
    const error = new Error('no access')
    error.code = 'EACCES'
    throw error
  }
  try {
    await assert.rejects(backup(store), error => error.code === CODES.CONCURRENT_WRITE)
  } finally {
    fs.copyFileSync = realCopy
  }
  assert.equal(read(path.join(root, 'journal.jsonl')), journalBefore)
  assert.deepEqual(treeBytes(root).subjects, before.subjects)
  const leftovers = fs.readdirSync(path.join(root, 'backups'))
  assert.deepEqual(leftovers, [], 'the hidden build directory is gone')
})

test('backup retries the rename on ENOTEMPTY instead of failing', async t => {
  const root = freshRoot('backup-rename')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const realRename = fs.renameSync
  let calls = 0
  fs.renameSync = (from, to) => {
    calls += 1
    if (calls === 1) {
      const error = new Error('not empty')
      error.code = 'ENOTEMPTY'
      throw error
    }
    return realRename(from, to)
  }
  let result
  try {
    result = await backup(store)
  } finally {
    fs.renameSync = realRename
  }
  assert.equal(calls, 2)
  assert.match(result.data.path, /^backups\/\d{8}-\d{6}-2$/)
})

test('backup with no data root reports code 23', async t => {
  const root = freshRoot('backup-missing')
  t.after(() => cleanup(root))
  const store = storeAt(root)

  await assert.rejects(backup(store), error => {
    assert.equal(error.code, CODES.INPUT_INVALID)
    assert.equal(CODES.INPUT_INVALID, 'STUDY_E_INPUT_INVALID')
    assert.match(error.message, /数据根还没建立/)
    return true
  })
  assert.equal(fs.existsSync(root), false, 'the root is not created by the failure')
  assert.equal(fs.existsSync(path.join(root, 'backups')), false)
  assert.equal(fs.existsSync(path.join(root, '.lock')), false)

  // An existing but empty root is a legal (if boring) backup.
  fs.mkdirSync(root, { recursive: true })
  const result = await backup(store)
  assert.equal(result.data.fileCount, 0, 'empty root, empty snapshot')
  assert.equal(result.data.bytes, 0)
  assert.deepEqual(fs.readdirSync(path.join(root, 'backups')).filter(name => !name.startsWith('.tmp-')).length, 1)
})

test('backup journal event is root level with subject null', async t => {
  const root = freshRoot('backup-journal')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const result = await backup(store)
  const { entries, warnings } = readLines(root, 1000)
  assert.deepEqual(warnings, [], 'a root event is not a bad line')
  const last = entries.at(-1)
  assert.equal(last.event, '备份')
  assert.equal(last.subject, null)
  assert.deepEqual(Object.keys(last.payload).sort(), ['bytes', 'dropped', 'fileCount', 'kept', 'path'])
  assert.equal(typeof last.payload.dropped, 'number')
  assert.equal(last.payload.dropped, result.data.dropped.length)
  assert.equal(last.payload.bytes, result.data.bytes)
  assert.ok(last.payload.fileCount > 0)
  assert.equal(last.payload.kept, result.data.kept)
})

test('retention orders same-second suffixes numerically, not as text', async t => {
  const root = freshRoot('backup-suffix-order')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)

  const backups = path.join(root, 'backups')
  fs.mkdirSync(backups, { recursive: true })
  const stamps = ['20260101-000001']
  for (let suffix = 2; suffix <= 11; suffix += 1) stamps.push(`20260101-000001-${suffix}`)
  for (const stamp of stamps) {
    fs.mkdirSync(path.join(backups, stamp))
    fs.writeFileSync(path.join(backups, stamp, 'marker.txt'), stamp)
  }

  const result = await backup(store)
  assert.equal(result.data.kept, 5)
  assert.equal(result.data.dropped.length, 7)
  // Numeric order keeps -11 … -8; a plain string sort would keep -9 and -7.
  for (const suffix of [8, 9, 10, 11]) {
    assert.equal(fs.existsSync(path.join(backups, `20260101-000001-${suffix}`)), true, `kept -${suffix}`)
  }
  assert.equal(fs.existsSync(path.join(backups, '20260101-000001-7')), false)
  assert.equal(result.data.dropped.includes('20260101-000001-8'), false)
})

test('a v1 index is a version problem, not legacy data', async t => {
  const root = freshRoot('backup-v1-index')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const file = path.join(root, 'index.json')
  const index = JSON.parse(read(file))
  fs.writeFileSync(file, `${JSON.stringify({ ...index, schemaVersion: 1 }, null, 2)}\n`)

  const fresh = storeAt(root)
  assert.throws(
    () => fresh.readIndex({ required: true }),
    error => error.code === CODES.SCHEMA_VERSION,
  )
  assert.ok(!fs.existsSync(path.join(root, 'backups')))
})

test('a root that disappears mid-call is reported, not resurrected', async t => {
  const root = freshRoot('backup-root-gone')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  await scaffoldSubject(store)
  const original = store.withLock.bind(store)
  store.withLock = async (fn, options) => {
    fs.rmSync(root, { recursive: true, force: true })
    return original(fn, options)
  }

  await assert.rejects(
    () => backup(store),
    error => error.code === CODES.INPUT_INVALID,
  )
  assert.equal(fs.existsSync(root), false, 'the empty root is not left behind')
})

test('formatBytes is human, one decimal at most', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(512), '512 B')
  assert.equal(formatBytes(1024), '1 KiB')
  assert.equal(formatBytes(2359), '2.3 KiB')
  assert.equal(formatBytes(1024 * 1024 * 4.25), '4.3 MiB')
})

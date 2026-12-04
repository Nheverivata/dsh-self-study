import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { cleanup, freshRoot } from './_fixture.js'
import { cleanupStaleTmp, isOwnTmp } from '../lib/atomic.js'

const writer = path.join(path.dirname(fileURLToPath(import.meta.url)), '_crash-writer.js')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * @param {string} root
 * @returns {string[]} every leftover temp file under root
 */
function tempFiles(root) {
  const found = []
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (isOwnTmp(entry.name)) found.push(full)
    }
  }
  return found
}

test('a process killed mid-write leaves either the old file or the new one, never a half JSON', async t => {
  const root = freshRoot('crash-kill')
  t.after(() => cleanup(root))
  fs.mkdirSync(root, { recursive: true })
  const file = path.join(root, 'index.json')

  for (const delay of [90, 40, 160]) {
    const child = spawn(process.execPath, [writer, root], {
      stdio: 'ignore',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    const started = Date.now()
    while (!fs.existsSync(file)) {
      if (Date.now() - started > 5000) throw new Error('the writer never produced a file')
      await sleep(10)
    }
    await sleep(delay)
    child.kill('SIGKILL')
    await new Promise(resolve => child.once('exit', resolve))

    const text = fs.readFileSync(file, 'utf8')
    assert.ok(text.length > 0, 'the file is not empty')
    const parsed = JSON.parse(text) // a half-written file would throw here
    assert.equal(parsed.schemaVersion, 2)
    assert.equal(typeof parsed.rev, 'number')
    assert.equal(parsed.padding.length, 256 * 1024, 'the payload is complete, not truncated')
  }

  // A kill may legitimately strand a temp file; the next process cleans it up.
  cleanupStaleTmp(root)
  assert.deepEqual(tempFiles(root), [], 'no temp residue once cleanup has run')
})

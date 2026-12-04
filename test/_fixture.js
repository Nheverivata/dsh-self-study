/**
 * Shared test fixtures: every test gets its own throwaway root so the real
 * `~/.dsh/study` is never touched.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createStore } from '../lib/store.js'
import { curriculumTool } from '../lib/curriculum.js'

/**
 * @param {string} [label]
 * @returns {string} a fresh, non-existent directory path
 */
export function freshRoot(label = 'study-test') {
  const root = path.join(os.tmpdir(), `${label}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`)
  fs.rmSync(root, { recursive: true, force: true })
  return root
}

/**
 * @param {string} root
 */
export function cleanup(root) {
  try {
    fs.rmSync(root, { recursive: true, force: true })
  } catch {
    // Windows sometimes keeps a handle for a moment; a temp dir is not a failure.
  }
}

/**
 * @param {string} root
 * @param {object} [overrides]
 * @returns {import('../lib/store.js').Store}
 */
export function storeAt(root, overrides = {}) {
  return createStore({ root, lockTimeoutMs: 200, lockStaleMs: 5000, ...overrides })
}

/**
 * Scaffold a confirmed subject in one call (tone is required by design).
 * @param {import('../lib/store.js').Store} store
 * @param {Record<string, any>} [overrides]
 * @returns {Promise<object>}
 */
export async function scaffoldSubject(store, overrides = {}) {
  return curriculumTool({
    store,
    action: 'scaffold',
    subject: 'logic',
    title: '逻辑学',
    tone: 'peer',
    stance: 'build',
    confirmed: true,
    ...overrides,
  })
}

/**
 * Strip `「…」` spans before scanning for forbidden wording (QA-2 F1).
 *
 * Learner quotes are exempt: the product must not paraphrase or censor the
 * learner's own sentence, it only has to attribute it in quotation marks. What
 * remains after stripping is the product's own voice — that is what must stay
 * clean.
 * @param {unknown} value
 * @returns {string}
 */
export function stripLearnerQuotes(value) {
  return String(value ?? '').replace(/「[^」]*」/g, '「」')
}

/**
 * @param {string} file
 * @returns {any}
 */
export function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/**
 * @param {string} dir
 * @param {string} [suffix]
 * @returns {string[]} every file under `dir` (absolute)
 */
export function walk(dir, suffix = '') {
  const found = []
  if (!fs.existsSync(dir)) return found
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walk(full, suffix))
    else if (entry.name.endsWith(suffix)) found.push(full)
  }
  return found
}

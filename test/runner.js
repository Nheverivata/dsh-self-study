/**
 * Test runner: `node test/runner.js` (or `node --test test/`).
 *
 * Every `*.test.js` sitting next to this file is imported; each uses
 * `node:test`, so the built-in harness reports and sets the exit code. No test
 * ever touches `~/.dsh/study` — each one builds a throwaway root.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const files = fs
  .readdirSync(here)
  .filter(name => name.endsWith('.test.js'))
  .sort()

if (files.length === 0) {
  console.error('no test files found next to runner.js')
  process.exitCode = 1
} else {
  for (const name of files) {
    await import(pathToFileURL(path.join(here, name)).href)
  }
}

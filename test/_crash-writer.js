/**
 * Child process for `crash.test.js`: rewrites index.json forever so the parent
 * can kill it mid-write. The payload is big enough that a kill has a real
 * chance of landing between "temp written" and "rename".
 */

import path from 'node:path'

import { createStore } from '../lib/store.js'

const root = process.argv[2]
const store = createStore({ root })
const file = path.join(root, 'index.json')
const padding = 'x'.repeat(256 * 1024)

for (let rev = 1; ; rev += 1) {
  store.writeJson(file, {
    schemaVersion: 2,
    rev,
    updatedAt: new Date().toISOString(),
    subjects: [],
    exportHash: null,
    padding,
  }, 'index.json')
}

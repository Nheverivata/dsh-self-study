/**
 * Study-state derivation shared by the graph, the trail and the session gate.
 *
 * A unit's state is a *reading* of what already happened (ledger + note +
 * explain), never a score. Stage 3 moved the graph itself to
 * {@link module:dsh-self-study/map}; what lives here is the one four-state rule that
 * both the map and `session open`'s checkup gate must agree on.
 * @module dsh-self-study/knowledge
 */

import fs from 'node:fs'
import path from 'node:path'

import { explainDir } from './paths.js'

/** Which journal events mean "something happened around this unit". */
const EVENTS_THAT_TOUCH = new Set(['便签', '讲', '出题', '批改', '提交'])

/**
 * @param {object} entry
 * @returns {boolean}
 */
const isPass = entry => entry?.event === '讲'
  && entry.payload?.op === 'finish'
  && entry.verdict === 'passed'

/**
 * @param {object} entry
 * @returns {boolean}
 */
const isFail = entry => {
  if (!entry || typeof entry !== 'object') return false
  if (entry.event === '讲' && entry.payload?.op === 'finish') {
    return entry.verdict === 'partial' || entry.verdict === 'failed'
  }
  if (entry.event === '批改') {
    const correct = entry.payload?.correct
    const total = entry.payload?.total
    return Number.isFinite(correct) && Number.isFinite(total) && correct < total
  }
  if (entry.event === '提交') return entry.payload?.result === 'fail'
  return false
}

/**
 * The four study states, derived only from what actually happened.
 *
 * Precedence: an open unclear item or a newer failure outranks a done status —
 * "done" is a plan flag, not proof of understanding.
 * @param {object} unit
 * @param {object[]} entries journal entries, oldest first
 * @param {{unclear?: boolean}} [signals]
 * @returns {'solid'|'shaky'|'met'|'unseen'}
 */
export function stateOf(unit, entries, signals = {}) {
  let lastPass = -1
  let lastFail = -1
  let touched = false
  const journal = Array.isArray(entries) ? entries : []
  journal.forEach((entry, position) => {
    if (!entry || entry.unit !== unit?.id) return
    if (isPass(entry)) lastPass = position
    if (isFail(entry)) lastFail = position
    if (EVENTS_THAT_TOUCH.has(entry.event)) touched = true
  })

  if (signals.unclear === true) return 'shaky'
  if (lastFail >= 0 && (lastPass < 0 || lastFail > lastPass)) return 'shaky'
  if (lastPass >= 0 && lastPass > lastFail) return 'solid'
  if (unit?.status === 'done') return 'solid'
  if (unit?.status === 'doing' || touched) return 'met'
  return 'unseen'
}

/**
 * `solid` beats `shaky` when the same concept shows up twice — the stronger
 * reading wins, exactly like the stage-2 cache did.
 * @type {Readonly<Record<string, number>>}
 */
export const STATE_WEIGHT = Object.freeze({ solid: 3, shaky: 2, met: 1, unseen: 0 })

/**
 * @param {string} root
 * @param {string} id
 * @returns {number} how many explain versions exist on disk
 */
export function countExplainVersions(root, id) {
  const dir = explainDir(root, id)
  let count = 0
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      const versions = fs.readdirSync(path.join(dir, entry.name))
      count += versions.filter(name => /^v\d+\.md$/.test(name)).length
    } catch {
      // a vanished unit directory simply has no versions
    }
  }
  return count
}

/**
 * True when the cache already matches its sources.
 * @param {object|null} previous the cache document on disk
 * @param {object} sourceRev
 * @returns {boolean}
 */
export function knowledgeFresh(previous, sourceRev) {
  if (!previous) return false
  const current = previous.sourceRev ?? {}
  return current.units === sourceRev.units
    && current.noteMtime === sourceRev.noteMtime
    && current.explainCount === sourceRev.explainCount
    && current.journalLines === sourceRev.journalLines
}

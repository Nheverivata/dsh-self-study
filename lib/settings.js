/**
 * `settings.json`: the one file that remembers which language to speak.
 *
 * It sits at the data root next to `index.json` and is deliberately tiny —
 * `{schemaVersion, language, rev, updatedAt}` — because it is read on every
 * tool call (DESIGN §17.3: a switch is live on the next call, no restart).
 *
 * Reading and writing treat a broken file differently on purpose:
 * - **read** degrades to Chinese with a warning. A preference that cannot be
 *   parsed must not stop the learner from studying.
 * - **write** refuses with `STUDY_E_CORRUPT_JSON` and leaves the bytes alone.
 *   Overwriting a hand-edited file would erase whatever the person wrote there,
 *   which is exactly the silent loss this plugin refuses everywhere else.
 *
 * Writes are atomic (temporary sibling + rename) under the root lock, so two
 * panels cannot interleave a rev. Nothing here touches the journal: a language
 * switch is not study activity.
 * @module dsh-self-study/settings
 */

import path from 'node:path'

import { exists, readJson, toJson, writeAtomic } from './atomic.js'
import { LANGUAGES, isLanguage, t } from './i18n.js'
import { withRootLock } from './lock.js'
import { ROOT_FILES } from './paths.js'
import { CODES, fail, nowIso } from './schema.js'

/** The only version this build writes. A future format bump is a new number. */
export const SETTINGS_VERSION = 1

/** What a missing file means: Chinese, revision zero. */
export const DEFAULT_SETTINGS = Object.freeze({ schemaVersion: SETTINGS_VERSION, language: 'zh', rev: 0 })

/**
 * @param {string} root
 * @returns {string}
 */
export function settingsFile(root) {
  return path.join(path.resolve(root), ROOT_FILES.settings)
}

/**
 * A settings document that is safe to write back: exactly the four fields, no
 * extras. Unknown fields are dropped rather than preserved, matching the
 * store's rule that a hand-edited file cannot smuggle state in.
 * @param {{language?: string, rev?: number}} [input]
 * @returns {{schemaVersion: number, language: string, rev: number, updatedAt: string}}
 */
export function normalizeSettings(input = {}) {
  const language = isLanguage(input.language) ? input.language : DEFAULT_SETTINGS.language
  const rev = Number.isInteger(input.rev) && input.rev >= 0 ? input.rev : DEFAULT_SETTINGS.rev
  return { schemaVersion: SETTINGS_VERSION, language, rev, updatedAt: nowIso() }
}

/**
 * Read the preference, never throwing.
 *
 * @param {string} root
 * @returns {{exists: boolean, language: string|null, rev: number, corrupt: boolean, warning?: string}}
 *   `language` is `null` when the file is missing or unusable; `warning` says so
 *   in the language currently being spoken (Chinese when nothing else is).
 */
export function readSettings(root) {
  const file = settingsFile(root)
  if (!exists(file)) return { exists: false, language: null, rev: 0, corrupt: false }
  let raw
  try {
    raw = readJson(file, ROOT_FILES.settings)
  } catch (error) {
    void error
    return {
      exists: true,
      language: null,
      rev: 0,
      corrupt: true,
      warning: t('settings.warning.corrupt'),
    }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { exists: true, language: null, rev: 0, corrupt: true, warning: t('settings.warning.corrupt') }
  }
  const language = isLanguage(raw.language) ? raw.language : null
  const rev = Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0
  if (raw.schemaVersion !== SETTINGS_VERSION || language === null) {
    return { exists: true, language: null, rev, corrupt: true, warning: t('settings.warning.corrupt') }
  }
  return {
    exists: true,
    language,
    rev,
    corrupt: false,
    ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
  }
}

/**
 * Write a whole settings document. Caller holds the root lock.
 * @param {string} root
 * @param {{language: string, rev: number}} settings
 * @returns {{schemaVersion: number, language: string, rev: number, updatedAt: string}}
 */
export function saveSettings(root, settings) {
  const document = normalizeSettings(settings)
  writeAtomic(settingsFile(root), toJson(document))
  return document
}

/**
 * The strict read a writer uses: a missing file is fine (defaults), a file that
 * exists but is unusable is a refusal. Never overwrite what cannot be read.
 * @param {string} root
 * @returns {{language: string, rev: number, exists: boolean}}
 */
function readForWrite(root) {
  const file = settingsFile(root)
  if (!exists(file)) return { ...DEFAULT_SETTINGS, exists: false }
  let raw
  try {
    raw = readJson(file, ROOT_FILES.settings)
  } catch {
    fail(CODES.CORRUPT_JSON, t('settings.write.corrupt'), t('settings.write.corrupt.hint'))
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || raw.schemaVersion !== SETTINGS_VERSION) {
    fail(CODES.CORRUPT_JSON, t('settings.write.corrupt'), t('settings.write.corrupt.hint'))
  }
  if (!isLanguage(raw.language)) {
    fail(CODES.CORRUPT_JSON, t('settings.write.corrupt'), t('settings.write.corrupt.hint'))
  }
  const rev = Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0
  return { language: raw.language, rev, exists: true }
}

/**
 * Set the language, atomically, under the root lock.
 *
 * An unknown value is `STUDY_E_INPUT_INVALID` with the allowed list in `data` —
 * no new code (the 24 are frozen) and no write.
 * @param {import('./store.js').Store} store
 * @param {unknown} value
 * @returns {Promise<{language: string, source: 'settings', changed: boolean, rev: number}>}
 */
export async function setLanguage(store, value) {
  if (!isLanguage(value)) {
    fail(
      CODES.INPUT_INVALID,
      t('settings.invalid', { value: String(value) }),
      t('settings.invalid.hint'),
      { allowed: [...LANGUAGES] },
    )
  }
  const root = path.resolve(store.root)
  return withRootLock(root, store.config ?? {}, async () => {
    const current = readForWrite(root)
    if (current.exists && current.language === value) {
      return { language: value, source: 'settings', changed: false, rev: current.rev }
    }
    const rev = current.rev + 1
    saveSettings(root, { language: value, rev })
    return { language: value, source: 'settings', changed: true, rev }
  })
}

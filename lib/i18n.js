/**
 * The language layer: one message table per language, one lookup, and the rule
 * that decides which language a call is speaking.
 *
 * Two languages ship, `zh` and `en`. Chinese is the source of truth: a key that
 * exists only in Chinese falls back to Chinese and warns once (a missing
 * translation must never make a tool fail or swallow a sentence). English must
 * cover every key — a test compares the two key sets, so a half-translated
 * table cannot ship.
 *
 * **Which language?** `settings.json` wins over `config.language`, which wins
 * over `zh`; {@link resolveLanguage} is the only place that order lives. The
 * store is re-read on every tool call, so changing the language takes effect on
 * the next call, not on the next restart (DESIGN §17.3).
 *
 * **How does a leaf helper know the language?** Threading a `lang` argument
 * through every renderer would touch hundreds of signatures and invite drift.
 * Instead the dispatch point wraps the call in {@link withLanguage}; Node's
 * `AsyncLocalStorage` carries the language down the whole call chain — across
 * `await` and into helpers that never heard of i18n. An explicit `lang`
 * argument still wins when a caller has one. Concurrency is safe: two calls in
 * two languages never see each other's context.
 *
 * Message tables live in `lib/i18n-<area>.js` and are merged here, so a module
 * can own its copy without editing this file (and two people can translate two
 * areas without fighting over one blob). Keys are dotted namespaces:
 * `status.overview.resume`, `schema.unit_not_found`.
 * @module dsh-self-study/i18n
 */

import { AsyncLocalStorage } from 'node:async_hooks'

import core from './i18n-core.js'
import render from './i18n-render.js'
import schema from './i18n-schema.js'
import storage from './i18n-storage.js'
import status from './i18n-status.js'
import curriculum from './i18n-curriculum.js'
import session from './i18n-session.js'
import explain from './i18n-explain.js'
import quiz from './i18n-quiz.js'
import review from './i18n-review.js'
import materials from './i18n-materials.js'
import map from './i18n-map.js'
import index from './i18n-index.js'
import settings from './i18n-settings.js'

/** Languages this build understands, in the order a picker shows them. */
export const LANGUAGES = Object.freeze(['zh', 'en'])

/** The source language, and the fallback for a key English is missing. */
export const DEFAULT_LANGUAGE = 'zh'

/**
 * Chinese first: a translation writes the English side, and Chinese is what
 * every other module keeps using as the reference text.
 * @type {{zh: Record<string, string>, en: Record<string, string>}}
 */
export const MESSAGES = { zh: {}, en: {} }

for (const area of [core, render, schema, storage, status, curriculum, session, explain, quiz, review, materials, map, index, settings]) {
  Object.assign(MESSAGES.zh, area.zh)
  Object.assign(MESSAGES.en, area.en)
}

/** @param {string} language @returns {boolean} */
export function isLanguage(language) {
  return typeof language === 'string' && LANGUAGES.includes(language)
}

/**
 * @param {string} [language]
 * @returns {string[]} every key known in that language, sorted
 */
export function localeKeys(language = DEFAULT_LANGUAGE) {
  const table = MESSAGES[language]
  return table ? Object.keys(table).sort() : []
}

/**
 * @param {string} key
 * @param {string} [language]
 * @returns {boolean}
 */
export function hasKey(key, language = DEFAULT_LANGUAGE) {
  const table = MESSAGES[language]
  return Boolean(table) && typeof table[key] === 'string'
}

/** @type {Set<string>} */
const warned = new Set()

/** Carries the active language down a whole call chain, across `await`. */
const als = new AsyncLocalStorage()

/**
 * One warning line per missing key, not one per call: a hot loop that renders a
 * broken key must not flood a log.
 * @param {string} message
 */
function warnOnce(message) {
  if (warned.has(message)) return
  warned.add(message)
  console.warn(`[dsh-self-study] ${message}`)
}

/**
 * Replace `{name}` with `params.name`. An unmatched placeholder stays literal
 * and warns: silently dropping it would print a sentence with a hole in it.
 * @param {string} template
 * @param {Record<string, unknown>} [params]
 * @param {string} [key] used only for the warning text
 * @returns {string}
 */
export function format(template, params, key = '') {
  if (!params || typeof params !== 'object') return template
  return template.replace(/\{([a-z][a-z0-9_]*)\}/gi, (whole, name) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      const value = params[name]
      return value === undefined || value === null ? '' : String(value)
    }
    warnOnce(`missing i18n param "${name}" for ${key || 'a message'}`)
    return whole
  })
}

/**
 * The language of the current call chain, or `zh` outside a {@link withLanguage}.
 * @returns {string}
 */
export function currentLanguage() {
  const active = als.getStore()
  return isLanguage(active) ? active : DEFAULT_LANGUAGE
}

/**
 * Run `fn` with `language` active for everything it awaits.
 * @template T
 * @param {string} language
 * @param {() => T} fn
 * @returns {T}
 */
export function withLanguage(language, fn) {
  if (!isLanguage(language)) {
    throw new TypeError(`unknown language: ${String(language)}`)
  }
  return als.run(language, fn)
}

/**
 * A sentence in the current (or given) language.
 *
 * A key missing from the requested table falls back to Chinese and warns; a key
 * missing everywhere returns the key itself and warns. Never throws: no
 * translation bug may take a tool call down.
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @param {string} [language] explicit language; defaults to the current one
 * @returns {string}
 */
export function t(key, params, language) {
  if (typeof key !== 'string' || key.length === 0) return ''
  const active = isLanguage(language) ? language : currentLanguage()
  const table = MESSAGES[active] ?? MESSAGES[DEFAULT_LANGUAGE]
  const template = table[key]
  if (typeof template === 'string') return format(template, params, key)
  const fallback = MESSAGES[DEFAULT_LANGUAGE][key]
  warnOnce(`missing i18n key: ${key} (${active})`)
  if (typeof fallback === 'string') return format(fallback, params, key)
  return key
}

/**
 * Like {@link t}, but a missing key is reported into the caller's `warnings`
 * array instead of the console. Used where a tool already returns warnings.
 * @param {string} key
 * @param {Record<string, unknown>|undefined} params
 * @param {string} language
 * @param {string[]} warnings
 * @returns {string}
 */
export function tOr(key, params, language, warnings) {
  const active = isLanguage(language) ? language : currentLanguage()
  if (!hasKey(key, active)) {
    if (Array.isArray(warnings)) warnings.push(`missing i18n key: ${key}`)
    const fallback = MESSAGES[DEFAULT_LANGUAGE][key]
    return typeof fallback === 'string' ? format(fallback, params, key) : key
  }
  return format(MESSAGES[active][key], params, key)
}

/**
 * The language a call should speak: `settings.json` → `config.language` → `zh`.
 *
 * `store.readSettings()` is called on every resolution (never cached) so a
 * language switch is visible on the next tool call. A corrupt settings file
 * degrades to Chinese with a warning rather than failing a tool — reading a
 * broken preference must not block the work (DESIGN §17.3, lead ruling).
 * @param {{readSettings?: () => object}|null|undefined} store
 * @param {unknown} [explicit] `config.language`, already validated by the caller
 * @returns {{language: string, source: 'settings'|'config'|'default', warning?: string}}
 */
export function resolveLanguage(store, explicit) {
  let read = null
  if (store && typeof store.readSettings === 'function') {
    try {
      read = store.readSettings()
    } catch (error) {
      read = null
      void error
    }
  }
  if (read && read.warning) {
    return { language: DEFAULT_LANGUAGE, source: 'default', warning: read.warning }
  }
  if (read && read.exists !== false && isLanguage(read.language)) {
    return { language: read.language, source: 'settings' }
  }
  // `config.language` is the fallback below `settings.json`; callers that know
  // the config (index.js) pass it, and a store carries it otherwise.
  const fromConfig = isLanguage(explicit) ? explicit : (store && store.config ? store.config.language : undefined)
  if (isLanguage(fromConfig)) return { language: fromConfig, source: 'config' }
  return { language: DEFAULT_LANGUAGE, source: 'default' }
}

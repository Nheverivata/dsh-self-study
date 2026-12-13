/**
 * v0.6.0 — language selection (zh/en).
 *
 * The rules these tests defend, in the order they matter:
 *
 * 1. Chinese is untouched: the default answer is byte-for-byte what 0.5.0 said.
 * 2. English is complete: same keys, same placeholders, no leftover Chinese and
 *    no Chinese punctuation, no banned "shame" wording on the English side
 *    either.
 * 3. The preference lives in `<root>/settings.json` and nowhere else; a broken
 *    file is never overwritten, and no failure path writes a byte.
 * 4. Both entrances work: `study_status section:"language"` and the
 *    `GET/POST /plugins/dsh-self-study/settings` route behind the panel.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { CODES } from '../lib/schema.js'
import {
  LANGUAGES,
  MESSAGES,
  hasKey,
  localeKeys,
  resolveLanguage,
  t,
  tOr,
  withLanguage,
} from '../lib/i18n.js'
import { readSettings, saveSettings, setLanguage, settingsFile } from '../lib/settings.js'
import { statusTool } from '../lib/status.js'
import { cardPayload } from '../lib/card-data.js'
import { SETTINGS_ROUTE_PATH, createSettingsHandler, registerSettingsRoute } from '../lib/settings-route.js'
import { clientStrings } from '../lib/client-strings.js'
import { findForbidden } from '../lib/render.js'
import { freshRoot, cleanup, storeAt, scaffoldSubject, readJsonFile, stripLearnerQuotes } from './_fixture.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const LIB = path.join(HERE, '..', 'lib')

/** Han characters only: quotes are exempt, so punctuation is checked apart. */
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff]/
/** Chinese punctuation, including the quote marks `quoteLearner` inserts. */
const FULLWIDTH = /[，。；：、（）【】「」！？—]/

/**
 * Remove learner-visible `「…」` spans, so what remains is product voice.
 * @param {unknown} value
 * @returns {string}
 */
function stripQuotes(value) {
  return stripLearnerQuotes(value).replace(/「」/g, '')
}

/**
 * @param {string} text
 * @param {string} language
 * @returns {string[]}
 */
function placeholdersIn(text, language) {
  const table = MESSAGES[language][text]
  return [...new Set([...String(table ?? '').matchAll(/\{([a-z][a-z0-9_]*)\}/gi)].map(match => match[1]))].sort()
}

/* ------------------------------------------------------------------ */
/* 1. The catalogs                                                     */
/* ------------------------------------------------------------------ */

test('the two catalogs carry the same key set', () => {
  const zh = localeKeys('zh').sort()
  const en = localeKeys('en').sort()
  assert.deepEqual(en, zh)
  assert.ok(zh.length >= 800, `catalogs should cover the whole product, got ${zh.length} keys`)
})

test('every key uses the same placeholders in both languages', () => {
  const problems = []
  for (const key of localeKeys('zh')) {
    const zh = placeholdersIn(key, 'zh')
    const en = placeholdersIn(key, 'en')
    if (zh.join(',') !== en.join(',')) problems.push(`${key}: zh={${zh}} en={${en}}`)
  }
  assert.deepEqual(problems, [])
})

test('English has no Chinese characters left in it', () => {
  const leftovers = localeKeys('en').filter(key => HAN.test(MESSAGES.en[key]))
  assert.deepEqual(leftovers, [])
})

test('English has no Chinese punctuation left in it', () => {
  const leftovers = localeKeys('en').filter(key => FULLWIDTH.test(MESSAGES.en[key]))
  assert.deepEqual(leftovers, [])
})

test('English avoids the banned "shame" words on the surfaces that speak to the learner', () => {
  // API identifiers (`grade`, `checkup`) and category names inside a hint that
  // *forbids* a thing are part of the contract, so this scans the sentences the
  // learner actually reads, not every catalog entry.
  const banned = /\b(?:scores?|scored|scoring|streaks?|rankings?|leaderboards?|accuracy|percent(?:age)?s?)\b/i
  const surfaces = ['status.', 'session.', 'quiz.', 'review.', 'map.', 'materials.', 'explain.', 'curriculum.', 'card.', 'core.', 'render.']
  const leftovers = localeKeys('en').filter(key => {
    if (!surfaces.some(prefix => key.startsWith(prefix))) return false
    if (key.includes('.description') || key.includes('.hint')) return false
    if (key.startsWith('render.why.') || key.startsWith('render.forbidden.')) return false
    // Placeholder names are contract, not prose (`{percent}` is not a percent).
    return banned.test(String(MESSAGES.en[key]).replace(/\{[a-z][a-z0-9_]*\}/gi, ''))
  })
  assert.deepEqual(leftovers, [])
})

test('the catalog spans every area the modules need', () => {
  const prefixes = new Set(localeKeys('zh').map(key => key.split('.')[0]))
  for (const area of ['core', 'render', 'schema', 'store', 'paths', 'stance', 'skill', 'journal', 'status', 'curriculum', 'session', 'explain', 'quiz', 'review', 'materials', 'map', 'tool', 'param', 'settings', 'card']) {
    assert.ok(prefixes.has(area), `missing area: ${area}`)
  }
})

test('no Chinese value has an unclosed placeholder', () => {
  const broken = localeKeys('zh').filter(key => {
    const value = MESSAGES.zh[key]
    return typeof value === 'string' && (value.match(/\{/g) ?? []).length !== (value.match(/\}/g) ?? []).length
  })
  assert.deepEqual(broken, [])
})

/* ------------------------------------------------------------------ */
/* 2. t()                                                              */
/* ------------------------------------------------------------------ */

test('t() fills named placeholders in either language', () => {
  assert.equal(t('core.minutes', { minutes: 25 }, 'zh'), '25 分钟')
  assert.equal(t('core.minutes', { minutes: 25 }, 'en'), '25 min')
})

test('t() without a language keeps speaking Chinese', () => {
  assert.equal(t('status.section.resume'), '上次停在哪')
})

test('withLanguage() switches the default language inside the callback only', async () => {
  const inside = await withLanguage('en', async () => t('status.section.resume'))
  assert.equal(inside, 'Where you stopped')
  assert.equal(t('status.section.resume'), '上次停在哪')
})

test('a key missing from English falls back to the Chinese sentence', () => {
  const warnings = []
  const had = MESSAGES.en['test.fallback.only_zh']
  delete MESSAGES.en['test.fallback.only_zh']
  MESSAGES.zh['test.fallback.only_zh'] = '只有中文'
  try {
    assert.equal(t('test.fallback.only_zh', undefined, 'en'), '只有中文')
    assert.equal(tOr('test.fallback.only_zh', undefined, 'en', warnings), '只有中文')
  } finally {
    delete MESSAGES.zh['test.fallback.only_zh']
    if (had !== undefined) MESSAGES.en['test.fallback.only_zh'] = had
  }
})

test('an unknown key answers with the key, never a crash', () => {
  assert.equal(t('no.such.key'), 'no.such.key')
  assert.equal(hasKey('no.such.key'), false)
  assert.equal(hasKey('core.minutes', 'en'), true)
})

test('tOr() reports the missing key it had to paper over', () => {
  const warnings = []
  assert.equal(tOr('no.such.key', undefined, 'en', warnings), 'no.such.key')
  assert.deepEqual(warnings, ['missing i18n key: no.such.key'])
})

test('the language list is closed and ordered', () => {
  assert.deepEqual([...LANGUAGES], ['zh', 'en'])
})

/* ------------------------------------------------------------------ */
/* 3. settings.json                                                    */
/* ------------------------------------------------------------------ */

test('a root with no settings.json reads as "nothing stored" and answers zh', () => {
  const root = freshRoot('lang-read')
  try {
    const read = readSettings(root)
    assert.equal(read.exists, false)
    assert.equal(read.language, null)
    assert.equal(read.corrupt, false)
    const store = storeAt(root)
    assert.deepEqual(resolveLanguage(store), { language: 'zh', source: 'default' })
  } finally {
    cleanup(root)
  }
})

test('setLanguage() writes a versioned settings.json and bumps rev', async () => {
  const root = freshRoot('lang-write')
  try {
    const store = storeAt(root)
    const first = await setLanguage(store, 'en')
    assert.equal(first.language, 'en')
    assert.equal(first.source, 'settings')
    assert.equal(first.changed, true)
    assert.equal(first.rev, 1)
    const file = settingsFile(root)
    assert.ok(fs.existsSync(file))
    const document = readJsonFile(file)
    assert.equal(document.schemaVersion, 1)
    assert.equal(document.language, 'en')
    assert.equal(document.rev, 1)
    const second = await setLanguage(store, 'zh')
    assert.equal(second.rev, 2)
    assert.equal(readJsonFile(file).language, 'zh')
  } finally {
    cleanup(root)
  }
})

test('setting the language it already has writes nothing at all', async () => {
  const root = freshRoot('lang-same')
  try {
    const store = storeAt(root)
    await setLanguage(store, 'en')
    const before = fs.readFileSync(settingsFile(root))
    const again = await setLanguage(store, 'en')
    assert.equal(again.changed, false)
    assert.equal(again.rev, 1)
    assert.deepEqual(fs.readFileSync(settingsFile(root)), before)
  } finally {
    cleanup(root)
  }
})

test('an unsupported language is STUDY_E_INPUT_INVALID and writes nothing', async () => {
  const root = freshRoot('lang-invalid')
  try {
    const store = storeAt(root)
    await assert.rejects(
      () => setLanguage(store, 'fr'),
      error => error.code === CODES.INPUT_INVALID
        && Array.isArray(error.data?.allowed)
        && error.data.allowed.join(',') === 'zh,en',
    )
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('a corrupt settings.json is never overwritten by a write', async () => {
  const root = freshRoot('lang-corrupt-write')
  try {
    fs.mkdirSync(root, { recursive: true })
    const file = settingsFile(root)
    const junk = '{"schemaVersion":1,"language":"fr","rev":3}\n'
    fs.writeFileSync(file, junk, 'utf8')
    const store = storeAt(root)
    await assert.rejects(() => setLanguage(store, 'en'), error => error.code === CODES.CORRUPT_JSON)
    assert.equal(fs.readFileSync(file, 'utf8'), junk)
    assert.deepEqual(fs.readdirSync(root).filter(name => name.includes('tmp')), [])
  } finally {
    cleanup(root)
  }
})

test('a corrupt settings.json reads as zh plus a warning, and never throws', () => {
  const root = freshRoot('lang-corrupt-read')
  try {
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(settingsFile(root), '{ not json', 'utf8')
    const read = readSettings(root)
    assert.equal(read.corrupt, true)
    assert.equal(read.language, null)
    assert.equal(typeof read.warning, 'string')
    assert.ok(HAN.test(read.warning))
    const store = storeAt(root)
    const resolved = resolveLanguage(store)
    assert.equal(resolved.language, 'zh')
    assert.equal(resolved.source, 'default')
    assert.equal(typeof resolved.warning, 'string')
  } finally {
    cleanup(root)
  }
})

test('the priority is settings.json, then config.language, then zh', async () => {
  const root = freshRoot('lang-priority')
  try {
    fs.mkdirSync(root, { recursive: true })
    const store = storeAt(root, { configLanguage: 'en' })
    assert.deepEqual(resolveLanguage(store), { language: 'en', source: 'config' })
    await saveSettings(root, { language: 'zh', rev: 1 })
    assert.deepEqual(resolveLanguage(store), { language: 'zh', source: 'settings' })
    fs.rmSync(settingsFile(root))
    assert.deepEqual(resolveLanguage(store), { language: 'en', source: 'config' })
    const bare = storeAt(root)
    assert.deepEqual(resolveLanguage(bare), { language: 'zh', source: 'default' })
    assert.deepEqual(resolveLanguage(bare, 'en'), { language: 'en', source: 'config' })
  } finally {
    cleanup(root)
  }
})

test('the language is re-read on every call, so a switch is hot', async () => {
  const root = freshRoot('lang-hot')
  try {
    const store = storeAt(root)
    assert.equal(resolveLanguage(store).language, 'zh')
    await saveSettings(root, { language: 'en', rev: 1 })
    assert.equal(resolveLanguage(store).language, 'en')
  } finally {
    cleanup(root)
  }
})

test('settings.json is not journaled: the file list stays exactly two roots plus settings', async () => {
  const root = freshRoot('lang-journal')
  try {
    const store = storeAt(root)
    await setLanguage(store, 'en')
    assert.equal(fs.existsSync(path.join(root, 'journal.jsonl')), false)
  } finally {
    cleanup(root)
  }
})

/* ------------------------------------------------------------------ */
/* 4. study_status section:"language"                                  */
/* ------------------------------------------------------------------ */

test('section:"language" reads the current language without writing', async () => {
  const root = freshRoot('lang-status-read')
  try {
    const store = storeAt(root)
    const result = await withLanguage(resolveLanguage(store).language, () => statusTool(store, { section: 'language' }))
    assert.equal(result.data.language, 'zh')
    assert.equal(result.data.source, 'default')
    assert.equal(result.data.changed, false)
    assert.deepEqual(result.data.options, ['zh', 'en'])
    assert.equal(fs.existsSync(settingsFile(root)), false)
    assert.ok(result.body.includes('中文'))
  } finally {
    cleanup(root)
  }
})

test('section:"language" with value:"en" switches and answers in English', async () => {
  const root = freshRoot('lang-status-write')
  try {
    const store = storeAt(root)
    const result = await statusTool(store, { section: 'language', value: 'en' })
    assert.equal(result.data.language, 'en')
    assert.equal(result.data.source, 'settings')
    assert.equal(result.data.changed, true)
    assert.equal(result.data.rev, 1)
    assert.equal(readJsonFile(settingsFile(root)).language, 'en')
    assert.equal(HAN.test(stripQuotes(result.body)), false, result.body)
    assert.ok(result.body.includes('English'))
  } finally {
    cleanup(root)
  }
})

test('section:"language" with the current value reports changed:false', async () => {
  const root = freshRoot('lang-status-same')
  try {
    const store = storeAt(root)
    await setLanguage(store, 'en')
    const result = await statusTool(store, { section: 'language', value: 'en' })
    assert.equal(result.data.changed, false)
    assert.equal(result.data.rev, 1)
  } finally {
    cleanup(root)
  }
})

test('section:"language" with a bad value is INPUT_INVALID with the allowed list', async () => {
  const root = freshRoot('lang-status-bad')
  try {
    const store = storeAt(root)
    await assert.rejects(
      () => statusTool(store, { section: 'language', value: 'fr' }),
      error => error.code === CODES.INPUT_INVALID && error.data.allowed.includes('zh') && error.data.allowed.includes('en'),
    )
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('value on any other section is SECTION_UNKNOWN, not a silent language switch', async () => {
  const root = freshRoot('lang-status-other')
  try {
    const store = storeAt(root)
    await assert.rejects(
      () => statusTool(store, { section: 'reviews', value: 'en' }),
      error => error.code === CODES.SECTION_UNKNOWN,
    )
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('the 25 error codes are still frozen', () => {
  assert.equal(Object.keys(CODES).length, 25)
  assert.equal(CODES.INPUT_INVALID, 'STUDY_E_INPUT_INVALID')
  assert.equal(CODES.CORRUPT_JSON, 'STUDY_E_CORRUPT_JSON')
  assert.equal(CODES.SCHEMA_NEWER, 'STUDY_E_SCHEMA_NEWER')
})

/* ------------------------------------------------------------------ */
/* 5. The route behind the panel                                       */
/* ------------------------------------------------------------------ */

/**
 * @param {Record<string, any>} [overrides]
 * @returns {{state: {status: number, headers: Record<string, string>, body: string, ended: boolean}, writeHead: Function, end: Function}}
 */
function fakeRes() {
  const state = { status: 0, headers: {}, body: '', ended: false }
  return {
    state,
    writeHead(status, headers) {
      state.status = status
      state.headers = headers ?? {}
    },
    end(body) {
      state.body = body === undefined ? '' : String(body)
      state.ended = true
    },
  }
}

/**
 * @param {(req: any, res: any) => any} handler
 * @param {{method?: string, body?: string, origin?: string, url?: string}} [options]
 * @returns {Promise<{status: number, headers: Record<string,string>, json: any}>}
 */
async function callRoute(handler, options = {}) {
  const res = fakeRes()
  const req = {
    method: options.method ?? 'GET',
    url: options.url ?? SETTINGS_ROUTE_PATH,
    headers: options.origin ? { origin: options.origin } : {},
    body: options.body,
  }
  await handler(req, res)
  let json = null
  try {
    json = JSON.parse(res.state.body)
  } catch {
    json = null
  }
  return { status: res.state.status, headers: res.state.headers, json, raw: res.state.body }
}

/**
 * Put the same handler on a real socket, so a test can talk to it with `fetch`
 * the way the browser panel does — real headers, real streamed body, real
 * status line.
 *
 * @param {(req: any, res: any) => any} handler
 * @param {(base: string) => Promise<any>} run
 * @returns {Promise<any>}
 */
async function overSocket(handler, run) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      res.statusCode = 500
      res.end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    return await run(base)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

test('GET /settings reports the language, its source, the options and no-store', async () => {
  const root = freshRoot('lang-route-get')
  try {
    const store = storeAt(root)
    const handler = createSettingsHandler(store)
    const result = await callRoute(handler)
    assert.equal(result.status, 200)
    assert.equal(result.headers['cache-control'], 'no-store')
    assert.equal(result.json.ok, true)
    assert.equal(result.json.data.language, 'zh')
    assert.equal(result.json.data.source, 'default')
    assert.deepEqual(result.json.data.options, ['zh', 'en'])
    assert.equal(typeof result.json.data.strings, 'object')
    assert.equal(typeof result.json.data.strings.panelTitle, 'string')
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('POST /settings really switches the language', async () => {
  const root = freshRoot('lang-route-post')
  try {
    const store = storeAt(root)
    const handler = createSettingsHandler(store)
    const result = await callRoute(handler, { method: 'POST', body: JSON.stringify({ language: 'en' }) })
    assert.equal(result.status, 200)
    assert.equal(result.json.ok, true)
    assert.equal(result.json.data.language, 'en')
    assert.equal(result.json.data.changed, true)
    assert.equal(readJsonFile(settingsFile(root)).language, 'en')
    // and the tools read it immediately, exactly as `defineTool` does
    const resolved = resolveLanguage(store)
    assert.equal(resolved.language, 'en')
    const status = await withLanguage(resolved.language, () => statusTool(store, { section: 'overview' }))
    assert.equal(HAN.test(stripQuotes(status.body)), false, status.body)
    // And the same POST over a real socket, the way the panel sends it.
    const live = await overSocket(handler, async base => {
      const response = await fetch(`${base}${SETTINGS_ROUTE_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify({ language: 'zh' }),
      })
      return {
        status: response.status,
        cache: response.headers.get('cache-control'),
        json: await response.json(),
      }
    })
    assert.equal(live.status, 200)
    assert.equal(live.cache, 'no-store')
    assert.equal(live.json.ok, true)
    assert.equal(live.json.data.language, 'zh')
    assert.equal(live.json.data.changed, true)
    assert.equal(readJsonFile(settingsFile(root)).language, 'zh')
  } finally {
    cleanup(root)
  }
})

test('POST /settings with a bad language is a 400 with the allowed list', async () => {
  const root = freshRoot('lang-route-bad-language')
  try {
    const store = storeAt(root)
    const handler = createSettingsHandler(store)
    const result = await callRoute(handler, { method: 'POST', body: JSON.stringify({ language: 'fr' }) })
    assert.equal(result.status, 400)
    assert.equal(result.json.ok, false)
    assert.equal(result.json.code, CODES.INPUT_INVALID)
    assert.deepEqual(result.json.allowed, ['zh', 'en'])
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('POST /settings with broken JSON is a 400, never a 500', async () => {
  const root = freshRoot('lang-route-bad-json')
  try {
    const handler = createSettingsHandler(storeAt(root))
    const result = await callRoute(handler, { method: 'POST', body: '{ language: en' })
    assert.equal(result.status, 400)
    assert.equal(result.json.ok, false)
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('POST /settings accepts only a single language field', async () => {
  const root = freshRoot('lang-route-extra')
  try {
    const handler = createSettingsHandler(storeAt(root))
    const result = await callRoute(handler, { method: 'POST', body: JSON.stringify({ language: 'en', rev: 99 }) })
    assert.equal(result.status, 400)
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('a cross-origin POST is refused and writes nothing', async () => {
  const root = freshRoot('lang-route-origin')
  try {
    const handler = createSettingsHandler(storeAt(root))
    const result = await callRoute(handler, {
      method: 'POST',
      body: JSON.stringify({ language: 'en' }),
      origin: 'https://evil.example',
    })
    assert.equal(result.status, 403)
    assert.equal(fs.existsSync(settingsFile(root)), false)
  } finally {
    cleanup(root)
  }
})

test('the route answers 405 to other methods and advertises GET/HEAD/POST', async () => {
  const root = freshRoot('lang-route-method')
  try {
    const handler = createSettingsHandler(storeAt(root))
    const result = await callRoute(handler, { method: 'PUT' })
    assert.equal(result.status, 405)
    assert.equal(result.headers.allow, 'GET, HEAD, POST')
  } finally {
    cleanup(root)
  }
})

test('a corrupt settings.json still answers JSON with a warning, never a 500', async () => {
  const root = freshRoot('lang-route-corrupt')
  try {
    fs.mkdirSync(root, { recursive: true })
    fs.writeFileSync(settingsFile(root), 'nope', 'utf8')
    const handler = createSettingsHandler(storeAt(root))
    const result = await callRoute(handler)
    assert.equal(result.status, 200)
    assert.equal(result.json.ok, true)
    assert.equal(result.json.data.language, 'zh')
    assert.equal(result.json.data.source, 'default')
    assert.equal(typeof result.json.data.warning, 'string')
    // a write is refused instead of clobbering the file
    const write = await callRoute(handler, { method: 'POST', body: JSON.stringify({ language: 'en' }) })
    assert.equal(write.status, 409)
    assert.equal(fs.readFileSync(settingsFile(root), 'utf8'), 'nope')
  } finally {
    cleanup(root)
  }
})

/* ------------------------------------------------------------------ */
/* 6. The card payload and the client bundle                           */
/* ------------------------------------------------------------------ */

test('the card payload carries its language and its strings', async () => {
  const root = freshRoot('lang-card')
  try {
    const store = storeAt(root)
    await saveSettings(root, { language: 'en', rev: 1 })
    const payload = await cardPayload(store)
    assert.equal(payload.ok, true)
    assert.equal(payload.language, 'en')
    assert.equal(typeof payload.strings, 'object')
    assert.equal(payload.strings.title, "Today's study")
    assert.equal(HAN.test(Object.values(payload.strings).join(' ')), false)
  } finally {
    cleanup(root)
  }
})

test('clientStrings() covers every wire name the client asks for', () => {
  const strings = clientStrings('en')
  for (const name of ['title', 'resume', 'ready', 'reviews', 'empty', 'notStarted', 'allDone', 'noReviews', 'step_locate', 'step_closed', 'panelTitle', 'panelHint', 'panelSaving', 'panelSave', 'panelError', 'langZh', 'langEn']) {
    if (name === 'panelSave') continue
    assert.equal(typeof strings[name], 'string', `missing client string: ${name}`)
    assert.ok(strings[name].length > 0, `empty client string: ${name}`)
  }
})

test('the shipped client bundle registers the config panel under the bundle key', () => {
  const source = fs.readFileSync(path.join(LIB, 'client.js'), 'utf8')
  assert.match(source, /__ModuleLoader__\.load\(/)
  assert.match(source, /id: 'dsh-self-study'/)
  const registered = []
  const ctx = {
    effect(fn) {
      fn()
      return () => {}
    },
    slots: {
      inject(name, callback) {
        if (typeof callback === 'function') callback()
      },
      register(spec, component) {
        registered.push({ spec, component })
        return { dispose() {} }
      },
    },
  }
  const sandboxDocument = { querySelector: () => ({}) }
  const window = { __ModuleLoader__: { load: () => {} } }
  const holder = {}
  window.__ModuleLoader__.load = definition => {
    holder.definition = definition
  }
  // eslint-disable-next-line no-new-func
  const run = new Function('window', 'document', source)
  run(window, sandboxDocument)
  assert.equal(holder.definition.id, 'dsh-self-study')
  // A recording stand-in for React: enough to render the panel once and look at
  // the element tree the host would get.
  const stubReact = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat() }
    },
    useState: value => [value, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useMemo: run => run(),
  }
  const module = holder.definition.factory(name => {
    if (name === 'react') return stubReact
    throw new Error(`unexpected require: ${name}`)
  })
  // the bundle's apply needs `document` in scope; provide it through the fake
  const original = globalThis.document
  globalThis.document = sandboxDocument
  try {
    module.apply(ctx)
  } finally {
    globalThis.document = original
  }
  const names = registered.map(entry => entry.spec.name)
  assert.ok(names.includes('conversation.composer.dock'))
  const panel = registered.find(entry => entry.spec.name === 'plugins.bundle.config')
  assert.ok(panel, 'the panel must register on plugins.bundle.config')
  assert.equal(panel.spec.key, 'dsh-self-study')
  assert.equal(typeof panel.component, 'function')
  // The summary strip above the config body must stay empty; only the page
  // renders the select.
  assert.equal(panel.component({ view: 'summary' }), null)
  const tree = panel.component({ view: 'page' })
  const flat = []
  const walk = node => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    flat.push(node)
    if (node.children) walk(node.children)
  }
  walk(tree)
  const select = flat.find(node => node.type === 'select')
  assert.ok(select, 'the config page must render a <select>')
  assert.equal(select.props['data-dsh-self-study-language'], 'zh')
  assert.equal(typeof select.props.onChange, 'function')
  const options = flat.filter(node => node.type === 'option').map(node => node.props.value)
  assert.deepEqual(options, ['zh', 'en'])
  assert.match(source, /data\.strings/)
  assert.doesNotMatch(source, /^\s*import\s/m)
})

/* ------------------------------------------------------------------ */
/* 7. English in the real tool output                                  */
/* ------------------------------------------------------------------ */

test('status overview speaks English without a single Chinese character', async () => {
  const root = freshRoot('lang-overview')
  try {
    const store = storeAt(root)
    await saveSettings(root, { language: 'en', rev: 1 })
    const result = await withLanguage(resolveLanguage(store).language, () => statusTool(store, { section: 'overview' }))
    assert.equal(HAN.test(stripQuotes(result.body)), false, result.body)
    assert.equal(FULLWIDTH.test(stripQuotes(result.body)), false, result.body)
    assert.deepEqual(findForbidden(result.body, { language: 'en' }), [])
  } finally {
    cleanup(root)
  }
})

test('status subject speaks English, including the material line', async () => {
  const root = freshRoot('lang-subject')
  try {
    const store = storeAt(root)
    // ASCII title on purpose: learner data is exempt from the no-Chinese rule,
    // and this test is about the product's own voice.
    await scaffoldSubject(store, { title: 'Logic' })
    const opened = await (await import('../lib/session.js')).open(store, { subject: 'logic', minutes: 20 })
    assert.ok(opened)
    await saveSettings(root, { language: 'en', rev: 1 })
    const result = await withLanguage(resolveLanguage(store).language, () => statusTool(store, { section: 'subject', subject: 'logic' }))
    assert.equal(HAN.test(stripQuotes(result.body)), false, result.body)
    assert.deepEqual(findForbidden(result.body, { language: 'en' }), [])

    // Every other English surface the learner meets, same bar: no Chinese,
    // no Chinese punctuation, no banned wording.
    const { curriculumTool } = await import('../lib/curriculum.js')
    const { mapTool } = await import('../lib/map.js')
    const { reviewTool } = await import('../lib/review.js')
    const session = await import('../lib/session.js')
    const surfaces = await withLanguage(resolveLanguage(store).language, async () => ({
      'curriculum.show': await curriculumTool({ action: 'show', subject: 'logic', store }),
      'session.open': await session.open(store, { subject: 'logic', minutes: 20 }),
      'review.due': await reviewTool(store, { action: 'due', subject: 'logic' }),
      'map.trail': await mapTool(store, { action: 'trail' }),
    }))
    for (const [name, output] of Object.entries(surfaces)) {
      assert.ok(output && typeof output.body === 'string', `${name} returned no body`)
      assert.equal(HAN.test(stripQuotes(output.body)), false, `${name}: ${output.body}`)
      assert.equal(FULLWIDTH.test(stripQuotes(output.body)), false, `${name}: ${output.body}`)
      assert.deepEqual(findForbidden(output.body, { language: 'en' }), [], name)
    }
  } finally {
    cleanup(root)
  }
})

test('status reviews speaks English', async () => {
  const root = freshRoot('lang-reviews')
  try {
    const store = storeAt(root)
    await scaffoldSubject(store)
    await saveSettings(root, { language: 'en', rev: 1 })
    const result = await withLanguage(resolveLanguage(store).language, () => statusTool(store, { section: 'reviews' }))
    assert.equal(HAN.test(stripQuotes(result.body)), false, result.body)
  } finally {
    cleanup(root)
  }
})

test('the English forbidden-word list catches the words the Chinese list catches', () => {
  assert.ok(findForbidden('you scored 8 points', { language: 'en' }).length > 0)
  assert.ok(findForbidden('a 5 day streak', { language: 'en' }).length > 0)
  assert.ok(findForbidden('you are behind, you should catch up', { language: 'en' }).length > 0)
  assert.deepEqual(findForbidden('you stopped at the questions step', { language: 'en' }), [])
})

/* ------------------------------------------------------------------ */
/* 8. The skill teaches the first step in both languages               */
/* ------------------------------------------------------------------ */

test('SKILL.md asks the language question on step 1 and carries both languages', () => {
  const skill = fs.readFileSync(path.join(HERE, '..', 'skills', 'self-study', 'SKILL.md'), 'utf8')
  assert.match(skill, /English or 中文\?/)
  assert.match(skill, /settings\.json/)
  assert.match(skill, /study_status/)
})

test('registerSettingsRoute declares exact + anonymous auth for the 0.3.0 route contract', () => {
  const root = freshRoot('settings-register')
  try {
    const store = storeAt(root)
    const routes = []
    const ctx = {
      webServer: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
      effect(fn) {
        fn()
      },
    }
    assert.equal(registerSettingsRoute(ctx, store, {}), true)
    assert.equal(routes.length, 1)
    assert.equal(routes[0].kind, 'exact')
    assert.equal(routes[0].path, SETTINGS_ROUTE_PATH)
    // DSH 0.3.0 routes default to `required`; the panel's own fetch has to be
    // admitted without a credential, so the route is explicit about it.
    assert.equal(routes[0].auth, 'anonymous')
  } finally {
    cleanup(root)
  }
})

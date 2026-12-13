/**
 * `GET`/`POST /plugins/dsh-self-study/settings` — the HTTP door to the one
 * preference this plugin owns: which language it answers in.
 *
 * The route is deliberately a real `handler` route, not a `resource` route:
 * the host answers a resource route with 405 to anything but GET/HEAD (proven
 * against `dsh-host-webserver` 0.1.x and against the running host — a POST to
 * the card route returns `405 allow: GET, HEAD`). A language switch has to be a
 * POST, so it lives here.
 *
 * Everything answerable is JSON, including every failure: a broken settings
 * file or an unparsable body is a 4xx with a code, never a 500. The panel is
 * optional UI; a bug in it must never take the plugin down.
 *
 * Same-origin guard is the one the card route uses: a cross-origin `Origin` is
 * refused, a missing `Origin` (curl, same-origin fetch) is allowed.
 *
 * @module dsh-self-study/lib/settings-route
 */

import { LANGUAGES, isLanguage, resolveLanguage, t } from './i18n.js'
import { CODES, isStudyError } from './schema.js'
import { isLocalOrigin } from './card-route.js'
import { clientStrings } from './client-strings.js'
import { setLanguage } from './settings.js'

/** @type {string} */
export const SETTINGS_ROUTE_PATH = '/plugins/dsh-self-study/settings'

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
})

/** A settings POST is a preference, not a document. */
const MAX_BODY_BYTES = 16 * 1024

/**
 * @param {any} res
 * @param {number} status
 * @param {object} payload
 * @param {Record<string,string>} [extraHeaders]
 * @param {boolean} [head] HEAD must not write a body.
 */
function send(res, status, payload, extraHeaders, head = false) {
  try {
    res.writeHead(status, { ...JSON_HEADERS, ...(extraHeaders ?? {}) })
    if (head) {
      res.end()
      return
    }
    res.end(JSON.stringify(payload))
  } catch {
    /* the response is gone; nothing left to say */
  }
}

/**
 * Read the request body with a hard cap. `req.body` is honoured first so a
 * test (or a host that pre-reads) can hand the bytes over directly.
 * @param {any} req
 * @returns {Promise<string>}
 */
async function readBody(req) {
  if (req && typeof req.body === 'string') return req.body
  if (req && Buffer.isBuffer(req.body)) return req.body.toString('utf8')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > MAX_BODY_BYTES) {
      const error = new Error('body too large')
      error.code = 'BODY_TOO_LARGE'
      throw error
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * The language a GET reports, plus where it came from. Never throws: a corrupt
 * settings file is reported as a warning on a Chinese answer.
 * @param {import('./store.js').Store} store
 * @returns {{language: string, source: string, options: string[], rev: number, warning?: string}}
 */
function currentSettings(store) {
  const resolved = resolveLanguage(store, store && store.config ? store.config.language : undefined)
  let rev = 0
  try {
    const read = store && typeof store.readSettings === 'function' ? store.readSettings() : null
    if (read && Number.isFinite(read.rev)) rev = read.rev
  } catch {
    rev = 0
  }
  const data = { language: resolved.language, source: resolved.source, options: [...LANGUAGES], rev, strings: clientStrings(resolved.language) }
  if (resolved.warning) data.warning = resolved.warning
  return data
}

/**
 * @param {import('./store.js').Store} store
 * @returns {(req: any, res: any) => Promise<void>}
 */
export function createSettingsHandler(store) {
  return async function settingsHandler(req, res) {
    const method = String(req?.method ?? 'GET').toUpperCase()
    const head = method === 'HEAD'
    try {
      if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
        send(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', code: CODES.INPUT_INVALID }, { allow: 'GET, HEAD, POST' }, head)
        return
      }

      const origin = req?.headers?.origin
      if (typeof origin === 'string' && origin.length > 0 && !isLocalOrigin(origin)) {
        send(res, 403, { ok: false, error: 'FORBIDDEN', code: CODES.INPUT_INVALID }, undefined, head)
        return
      }

      if (method !== 'POST') {
        send(res, 200, { ok: true, data: currentSettings(store) }, undefined, head)
        return
      }

      const language = resolveLanguage(store, store && store.config ? store.config.language : undefined).language
      let raw
      try {
        raw = await readBody(req)
      } catch (error) {
        const message = error && error.code === 'BODY_TOO_LARGE' ? t('settings.route.body_too_large', undefined, language) : t('settings.route.bad_body', undefined, language)
        send(res, 413, { ok: false, error: 'BODY_TOO_LARGE', code: CODES.INPUT_INVALID, message }, undefined, head)
        return
      }

      let parsed
      try {
        parsed = raw.trim().length === 0 ? {} : JSON.parse(raw)
      } catch {
        send(res, 400, { ok: false, error: 'BAD_JSON', code: CODES.INPUT_INVALID, message: t('settings.route.bad_json', undefined, language) }, undefined, head)
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        send(res, 400, { ok: false, error: 'BAD_BODY', code: CODES.INPUT_INVALID, message: t('settings.route.bad_body', undefined, language) }, undefined, head)
        return
      }
      const unknown = Object.keys(parsed).filter(key => key !== 'language')
      if (unknown.length > 0) {
        send(res, 400, { ok: false, error: 'BAD_BODY', code: CODES.INPUT_INVALID, message: t('settings.route.bad_body', undefined, language) }, undefined, head)
        return
      }
      if (!isLanguage(parsed.language)) {
        send(res, 400, {
          ok: false,
          error: 'BAD_LANGUAGE',
          code: CODES.INPUT_INVALID,
          allowed: [...LANGUAGES],
          message: t('settings.invalid', { value: String(parsed.language) }, language),
        }, undefined, head)
        return
      }

      try {
        const result = await setLanguage(store, parsed.language)
        send(res, 200, { ok: true, data: result }, undefined, head)
      } catch (error) {
        if (isStudyError(error) && error.code === CODES.CORRUPT_JSON) {
          // The file on disk is broken. Report it, change nothing.
          send(res, 409, { ok: false, error: 'CORRUPT_JSON', code: CODES.CORRUPT_JSON, message: error.message }, undefined, head)
          return
        }
        if (isStudyError(error) && error.code === CODES.CONCURRENT_WRITE) {
          send(res, 409, { ok: false, error: 'CONCURRENT_WRITE', code: CODES.CONCURRENT_WRITE, message: error.message }, undefined, head)
          return
        }
        send(res, 400, {
          ok: false,
          error: 'BAD_REQUEST',
          code: isStudyError(error) ? error.code : CODES.INPUT_INVALID,
          message: isStudyError(error) ? error.message : t('settings.route.unavailable', undefined, language),
        }, undefined, head)
      }
    } catch {
      // The route is a preference editor, not the tool surface: never 500.
      send(res, 200, { ok: false, error: 'UNAVAILABLE' }, undefined, head)
    }
  }
}

/**
 * @param {{register: Function}} server
 * @param {(req: any, res: any) => Promise<void>} handler
 * @returns {() => void}
 */
function makeRegister(server, handler) {
  return function register() {
    try {
      const dispose = server.register({
        kind: 'exact',
        path: SETTINGS_ROUTE_PATH,
        // See the card route: DSH 0.3.0 defaults a route to `required`, which
        // blocks the page's own fetch. This route is the bundle's own settings
        // (language only), it still refuses cross-origin callers below, so it
        // is registered as anonymous.
        auth: 'anonymous',
        handler,
      })
      return typeof dispose === 'function' ? dispose : () => {}
    } catch (error) {
      if (process.env.DSH_STUDY_DEBUG === '1') {
        console.warn('[dsh-self-study] settings route not registered:', error?.message ?? error)
      }
      return () => {}
    }
  }
}

/**
 * @param {object} ctx cordis context (may lack `inject` in tests/fakes)
 * @param {import('./store.js').Store} store
 * @param {{enableSettings?: boolean}} [options]
 * @returns {boolean} whether a registration was attempted
 */
export function registerSettingsRoute(ctx, store, options = {}) {
  if (!ctx || options.enableSettings === false) return false
  const handler = createSettingsHandler(store)

  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], inner => {
        const server = inner?.webServer
        if (!server || typeof server.register !== 'function') return
        const register = makeRegister(server, handler)
        if (typeof inner.effect === 'function') inner.effect(register, 'dsh-self-study: settings route')
        else register()
      })
      return true
    } catch {
      return false
    }
  }

  let server = null
  try {
    server = typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer
  } catch {
    server = null
  }
  if (!server || typeof server.register !== 'function') return false
  const register = makeRegister(server, handler)
  if (typeof ctx.effect === 'function') ctx.effect(register, 'dsh-self-study: settings route')
  else register()
  return true
}

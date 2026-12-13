/**
 * Read-only HTTP route behind the "today's self-study" card (stage 4).
 *
 * The web client cannot touch the host's filesystem, so it asks this route for
 * one small JSON payload. The route is intentionally boring and total:
 *
 * - GET (and HEAD) only; anything else gets 405 with an `allow` header.
 * - Same-origin-ish guard: a cross-origin `Origin` header is refused. Requests
 *   without `Origin` (curl, same-origin navigations, some fetches) are allowed;
 *   this endpoint carries no secrets, the guard only stops other pages from
 *   reading the learner's data.
 * - Every failure is still JSON. The handler never throws and never 500s.
 *
 * `webServer` is an optional host service. When it is missing the card hides
 * itself; we must not hold the plugin's startup hostage for an optional UI.
 *
 * @module dsh-self-study/lib/card-route
 */

import { cardPayload } from './card-data.js'

/** @type {string} */
export const CARD_ROUTE_PATH = '/plugins/dsh-self-study/card'

const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
})

/**
 * `http://127.0.0.1:53972` and `http://localhost:53972` are the desktop GUI in
 * http mode. Anything else is another origin.
 * @param {string} origin
 * @returns {boolean}
 */
export function isLocalOrigin(origin) {
  if (typeof origin !== 'string' || origin.length === 0) return true
  try {
    const url = new URL(origin)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    const host = url.hostname
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

/**
 * Build the request handler. Exported separately so tests can drive it with a
 * fake `req`/`res` without a real HTTP server.
 * @param {import('./store.js').Store} store
 * @returns {(req: any, res: any) => Promise<void>}
 */
export function createCardHandler(store) {
  return async function cardHandler(req, res) {
    try {
      const method = String(req?.method ?? 'GET').toUpperCase()
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { ...JSON_HEADERS, allow: 'GET, HEAD' })
        res.end(JSON.stringify({ ok: false, error: 'METHOD_NOT_ALLOWED' }))
        return
      }

      const origin = req?.headers?.origin
      if (typeof origin === 'string' && origin.length > 0 && !isLocalOrigin(origin)) {
        res.writeHead(403, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: 'FORBIDDEN' }))
        return
      }

      let payload
      try {
        payload = await cardPayload(store)
      } catch {
        payload = { ok: false, error: 'UNAVAILABLE' }
      }

      const body = JSON.stringify(payload)
      res.writeHead(200, JSON_HEADERS)
      if (method === 'HEAD') {
        res.end()
        return
      }
      res.end(body)
    } catch {
      // A dead stream / already-closed response: nothing else we can do.
      try {
        res.writeHead(500, JSON_HEADERS)
        res.end(JSON.stringify({ ok: false, error: 'UNAVAILABLE' }))
      } catch {
        /* response is gone */
      }
    }
  }
}

/**
 * Wrap `server.register` so a duplicate route (HMR, double apply) can never
 * take the whole plugin down: the card is optional, the tools are not.
 * @param {{register: Function}} server
 * @param {(req: any, res: any) => Promise<void>} handler
 * @returns {() => void} disposer (no-op when registration failed)
 */
function makeRegister(server, handler) {
  return function register() {
    try {
      const dispose = server.register({
        kind: 'exact',
        path: CARD_ROUTE_PATH,
        // DSH 0.3.0 resolves every route's auth to `anonymous`, `required`
        // (the default) or `deny`; an unauthenticated fetch of a `required`
        // route never reaches this handler (the connection answers 401 before
        // the browser can read the payload). The card is a read-only, local
        // surface, so it declares itself anonymous; the Origin guard above is
        // what keeps other pages from reading it.
        auth: 'anonymous',
        handler,
      })
      return typeof dispose === 'function' ? dispose : () => {}
    } catch (error) {
      if (process.env.DSH_STUDY_DEBUG === '1') {
        console.warn('[dsh-self-study] card route not registered:', error?.message ?? error)
      }
      return () => {}
    }
  }
}

/**
 * @param {object} ctx cordis context (may lack `inject` in tests/fakes)
 * @param {import('./store.js').Store} store
 * @param {{enableCard?: boolean}} [options]
 * @returns {boolean} whether a registration was attempted
 */
export function registerCardRoute(ctx, store, options = {}) {
  if (!ctx || options.enableCard === false) return false
  const handler = createCardHandler(store)

  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['webServer'], inner => {
        const server = inner?.webServer
        if (!server || typeof server.register !== 'function') return
        const register = makeRegister(server, handler)
        if (typeof inner.effect === 'function') inner.effect(register, 'dsh-self-study: card route')
        else register()
      })
      return true
    } catch {
      return false
    }
  }

  // Fallback for hosts/fakes without `ctx.inject`: treat webServer as optional.
  let server = null
  try {
    server = typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer
  } catch {
    server = null
  }
  if (!server || typeof server.register !== 'function') return false
  const register = makeRegister(server, handler)
  if (typeof ctx.effect === 'function') ctx.effect(register, 'dsh-self-study: card route')
  else register()
  return true
}

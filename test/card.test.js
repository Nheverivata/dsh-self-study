/**
 * Stage 4: the read-only card payload and its HTTP route.
 *
 * These tests drive the route handler with fake `req`/`res` objects and a fake
 * cordis context, so they run without the desktop shell. The client bundle is
 * not executed here (it needs a browser), but we do assert the loader contract
 * that the host depends on.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { cleanup, freshRoot, scaffoldSubject, storeAt } from './_fixture.js'
import { cardPayload } from '../lib/card-data.js'
import { CARD_ROUTE_PATH, createCardHandler, isLocalOrigin, registerCardRoute } from '../lib/card-route.js'
import { sessionTool } from '../lib/session.js'

function fakeRes() {
  const state = { status: 0, headers: null, body: null, ended: 0 }
  return {
    state,
    writeHead(status, headers) {
      state.status = status
      state.headers = headers ?? {}
    },
    end(body) {
      state.ended += 1
      state.body = body === undefined ? null : String(body)
    },
  }
}

async function call(handler, { method = 'GET', origin } = {}) {
  const res = fakeRes()
  const headers = {}
  if (origin !== undefined) headers.origin = origin
  await handler({ method, headers }, res)
  return res
}

function fakeCtx({ webServer } = {}) {
  const registrations = []
  const injected = []
  const effects = []
  const ctx = {
    inject(deps, callback) {
      injected.push(deps)
      callback({
        webServer: webServer && {
          register(route) {
            registrations.push(route)
            return webServer.register(route)
          },
        },
        effect(fn, label) {
          effects.push(label)
          return fn()
        },
      })
    },
    effect(fn) {
      return fn()
    },
    get() {
      return undefined
    },
  }
  return { ctx, registrations, injected, effects }
}

test('cardPayload on a fresh root is ok with nothing to show', async () => {
  const root = freshRoot('card-empty')
  try {
    const store = storeAt(root)
    const payload = await cardPayload(store)
    assert.equal(payload.ok, true)
    assert.equal(payload.subjects, 0)
    assert.equal(payload.resume, null)
    assert.equal(payload.ready, null)
    assert.equal(payload.reviews.remaining, 0)
    assert.equal(payload.reviews.remainingMinutes, 0)
    assert.ok(Array.isArray(payload.warnings))
  } finally {
    cleanup(root)
  }
})

test('cardPayload exposes the first resume and the first ready unit', async () => {
  const root = freshRoot('card-data')
  try {
    const store = storeAt(root)
    await scaffoldSubject(store, {
      units: [
        { id: 'prop', title: '命题', minutes: 25 },
        { id: 'arg', title: '论证', minutes: 25, dependsOn: ['prop'] },
      ],
    })
    await sessionTool(store, { action: 'open', subject: 'logic', minutes: 25 })

    const payload = await cardPayload(store)
    assert.equal(payload.ok, true)
    assert.equal(payload.subjects, 1)
    assert.equal(payload.resume.subject, 'logic')
    assert.equal(payload.resume.unit, 'prop')
    assert.equal(payload.resume.step, 'locate')
    assert.equal(typeof payload.resume.lastLine, 'string')

    // The reviews block only reports this batch.
    assert.equal(payload.reviews.remaining, 0)
    assert.equal(typeof payload.reviews.queueDate, 'string')
  } finally {
    cleanup(root)
  }
})

test('cardPayload reports a ready unit before the first session', async () => {
  const root = freshRoot('card-ready')
  try {
    const store = storeAt(root)
    await scaffoldSubject(store, { units: [{ id: 'prop', title: '命题', minutes: 25 }] })
    const payload = await cardPayload(store)
    assert.equal(payload.ok, true)
    assert.equal(payload.resume, null)
    assert.equal(payload.ready.subject, 'logic')
    assert.equal(typeof payload.ready.reason, 'string')
    assert.ok(payload.ready.reason.length > 0)
  } finally {
    cleanup(root)
  }
})

test('cardPayload never throws: a broken store becomes {ok:false}', async () => {
  const broken = {
    readIndex() {
      throw new Error('disk on fire')
    },
  }
  const payload = await cardPayload(broken)
  assert.deepEqual(payload, { ok: false, error: 'UNAVAILABLE' })
})

test('GET returns JSON with no-store and the payload', async () => {
  const root = freshRoot('card-route-get')
  try {
    const store = storeAt(root)
    const handler = createCardHandler(store)
    const res = await call(handler, { method: 'GET' })
    assert.equal(res.state.status, 200)
    assert.equal(res.state.headers['content-type'], 'application/json; charset=utf-8')
    assert.equal(res.state.headers['cache-control'], 'no-store')
    const body = JSON.parse(res.state.body)
    assert.equal(body.ok, true)
    assert.equal(body.subjects, 0)
  } finally {
    cleanup(root)
  }
})

test('HEAD answers with headers and no body', async () => {
  const root = freshRoot('card-route-head')
  try {
    const handler = createCardHandler(storeAt(root))
    const res = await call(handler, { method: 'HEAD' })
    assert.equal(res.state.status, 200)
    assert.equal(res.state.body, null)
    assert.equal(res.state.ended, 1)
  } finally {
    cleanup(root)
  }
})

test('POST is refused with 405 and an allow header', async () => {
  const root = freshRoot('card-route-post')
  try {
    const handler = createCardHandler(storeAt(root))
    const res = await call(handler, { method: 'POST' })
    assert.equal(res.state.status, 405)
    assert.equal(res.state.headers.allow, 'GET, HEAD')
    assert.deepEqual(JSON.parse(res.state.body), { ok: false, error: 'METHOD_NOT_ALLOWED' })
  } finally {
    cleanup(root)
  }
})

test('a foreign Origin is refused with 403', async () => {
  const root = freshRoot('card-route-origin')
  try {
    const handler = createCardHandler(storeAt(root))
    const res = await call(handler, { origin: 'https://evil.example' })
    assert.equal(res.state.status, 403)
    assert.deepEqual(JSON.parse(res.state.body), { ok: false, error: 'FORBIDDEN' })

    const local = await call(handler, { origin: 'http://127.0.0.1:53972' })
    assert.equal(local.state.status, 200)
    const localhost = await call(handler, { origin: 'http://localhost:53972' })
    assert.equal(localhost.state.status, 200)
  } finally {
    cleanup(root)
  }
})

test('isLocalOrigin accepts loopback and malformed origins conservatively', () => {
  assert.equal(isLocalOrigin('http://127.0.0.1:1'), true)
  assert.equal(isLocalOrigin('http://localhost:53972'), true)
  assert.equal(isLocalOrigin(''), true)
  assert.equal(isLocalOrigin('not a url'), false)
  assert.equal(isLocalOrigin('https://evil.example'), false)
  assert.equal(isLocalOrigin('file:///tmp/x'), false)
})

test('registerCardRoute registers one exact GET route on the web server', async () => {
  const root = freshRoot('card-register')
  try {
    const store = storeAt(root)
    const webServer = {
      routes: [],
      register(route) {
        this.routes.push(route)
        return () => {}
      },
    }
    const { ctx, injected } = fakeCtx({ webServer })
    assert.equal(registerCardRoute(ctx, store, {}), true)
    assert.deepEqual(injected, [['webServer']])
    assert.equal(webServer.routes.length, 1)
    const route = webServer.routes[0]
    assert.equal(route.kind, 'exact')
    assert.equal(route.path, CARD_ROUTE_PATH)
    // DSH 0.3.0 defaults a route to `required`; the card must stay readable
    // by the page without a credential, so it declares anonymous auth.
    assert.equal(route.auth, 'anonymous')
    assert.equal(CARD_ROUTE_PATH, '/plugins/dsh-self-study/card')

    const res = fakeRes()
    await route.handler({ method: 'GET', headers: {} }, res)
    assert.equal(JSON.parse(res.state.body).ok, true)
  } finally {
    cleanup(root)
  }
})

test('registerCardRoute is disabled by config and absent service', () => {
  const root = freshRoot('card-register-off')
  try {
    const store = storeAt(root)
    const webServer = { routes: [], register(route) { this.routes.push(route) } }

    const disabled = fakeCtx({ webServer })
    assert.equal(registerCardRoute(disabled.ctx, store, { enableCard: false }), false)
    assert.deepEqual(disabled.injected, [])
    assert.equal(webServer.routes.length, 0)

    const noServer = fakeCtx({ webServer: null })
    assert.equal(registerCardRoute(noServer.ctx, store, {}), true)
    assert.equal(webServer.routes.length, 0)

    // A host without `ctx.inject` may still expose webServer via `ctx.get`.
    const routes = []
    const legacy = {
      effect(fn) { return fn() },
      get(name) { return name === 'webServer' ? { register: route => routes.push(route) } : undefined },
    }
    assert.equal(registerCardRoute(legacy, store, {}), true)
    assert.equal(routes.length, 1)
  } finally {
    cleanup(root)
  }
})

test('a failing web server never breaks plugin startup', () => {
  const root = freshRoot('card-register-throws')
  try {
    const store = storeAt(root)
    const ctx = {
      inject(deps, callback) {
        callback({
          webServer: {
            register() {
              throw new Error('duplicate route')
            },
          },
          effect(fn) {
            return fn()
          },
        })
      },
      effect(fn) {
        return fn()
      },
      get() {
        return undefined
      },
    }
    assert.doesNotThrow(() => registerCardRoute(ctx, store, {}))
  } finally {
    cleanup(root)
  }
})

test('the shipped client bundle declares the loader id and no imports', () => {
  const file = path.join(import.meta.dirname, '..', 'lib', 'client.js')
  const source = readFileSync(file, 'utf8')
  assert.match(source, /__ModuleLoader__\.load\(/)
  assert.match(source, /id: 'dsh-self-study'/)
  assert.match(source, /require\('react'\)/)
  assert.equal(/^\s*import\s/m.test(source), false, 'client bundles cannot use ESM imports')
})

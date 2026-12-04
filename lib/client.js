/**
 * Client half of "today's self-study" (stage 4, v0.6.0 language switch).
 *
 * This file is hand-written and shipped as-is: the web client materialises it
 * through `window.__ModuleLoader__.load({id, factory})`, so it must be plain
 * CommonJS, must only `require('react')`, and may not import anything else.
 *
 * Two surfaces live here:
 *
 * 1. The card in the composer dock — a pure display surface for
 *    `GET /plugins/dsh-self-study/card`. Its wording comes from the payload
 *    (`data.strings`, assembled by the host from the same catalogs as the tool
 *    text); the local tables below are only a fallback for an old payload.
 * 2. The settings panel registered on `plugins.bundle.config` under the
 *    `dsh-self-study` key — one `<select>` for 中文 / English, saving through
 *    `POST /plugins/dsh-self-study/settings`. The panel is a separate surface
 *    from the card because the bundle's detail page is where a learner looks
 *    for configuration; both read the same `settings.json`.
 *
 * Wording: no scores, no percentages, no streaks, no day counts. The only
 * number shown is "how many cards are left in this batch", which the host
 * computes.
 */
window.__ModuleLoader__.load({
  id: 'dsh-self-study',
  factory: function (require) {
    var React = require('react')
    var h = React.createElement

    var NS = 'dsh-self-study'
    var ROUTE = '/plugins/dsh-self-study/card'
    var SETTINGS_ROUTE = '/plugins/dsh-self-study/settings'
    var POLL_MS = 90 * 1000
    var DEBOUNCE_MS = 2 * 1000
    var TRUNCATE_AT = 48
    var LANGUAGES = ['zh', 'en']

    var CSS = [
      '.dsh-self-study-card{margin:8px 12px 10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);' +
        'border-radius:10px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);' +
        'font-size:12px;line-height:18px;display:flex;flex-direction:column;gap:4px}',
      '.dsh-self-study-title{font-weight:600}',
      '.dsh-self-study-row{display:flex;gap:8px;min-width:0}',
      '.dsh-self-study-label{color:var(--dsw-alias-label-secondary);flex:0 0 auto}',
      '.dsh-self-study-value{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dsh-self-study-empty{color:var(--dsw-alias-label-secondary)}',
      '.dsh-self-study-head{font-weight:600;margin-right:2px}',
      '.dsh-self-study-panel{display:flex;flex-direction:column;gap:6px;font-size:12px;line-height:18px;padding:2px 0}',
      '.dsh-self-study-panel-title{font-weight:600}',
      '.dsh-self-study-panel-row{display:flex;align-items:center;gap:8px}',
      '.dsh-self-study-panel select{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;' +
        'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:2px 6px;font-size:12px}',
      '.dsh-self-study-panel-note{color:var(--dsw-alias-label-secondary)}',
      '.dsh-self-study-panel-error{color:var(--dsw-alias-label-secondary)}',
    ].join('\n')

    // Fallback copy for a payload that predates `strings` (older host cache).
    // The host copy wins whenever it is present.
    var ZH = {
      title: '今日自学',
      resume: '上次停在哪',
      ready: '现在可以做什么',
      reviews: '今天要过的卡',
      empty: '尚未开始学习任务。跟 agent 说一声就开始。',
      notStarted: '还没开始',
      allDone: '都学完了，可以歇着',
      noReviews: '今天没有要过的卡',
      step_locate: '定位',
      step_read: '读',
      step_explain: '讲解',
      step_quiz: '出题',
      step_note: '便签',
      step_chat: '聊',
      step_close: '收尾',
      step_closed: '读',
      panelTitle: '语言',
      panelHint: '切换后立刻生效，下次工具调用就用新语言。',
      panelSaving: '正在保存…',
      panelSaved: '已保存',
      panelError: '没保存成功，原样留着。',
      langZh: '中文',
      langEn: 'English',
    }

    var EN = {
      title: "Today's study",
      resume: 'Stopped at',
      ready: 'Ready next',
      reviews: 'Cards due today',
      empty: 'No subject yet. Ask the agent to start one.',
      notStarted: 'Not started yet',
      allDone: 'All caught up, take it easy',
      noReviews: 'No cards due today',
      step_locate: 'locate',
      step_read: 'read',
      step_explain: 'explain',
      step_quiz: 'quiz',
      step_note: 'note',
      step_chat: 'chat',
      step_close: 'wrap up',
      step_closed: 'read',
      panelTitle: 'Language',
      panelHint: 'Takes effect immediately; the next tool call answers in the new language.',
      panelSaving: 'Saving...',
      panelSaved: 'Saved',
      panelError: 'Not saved; nothing changed.',
      langZh: 'Chinese',
      langEn: 'English',
    }

    function dictOf(payload) {
      var strings = payload && payload.strings && typeof payload.strings === 'object' ? payload.strings : null
      var language = payload && payload.language === 'en' ? 'en' : 'zh'
      var base = language === 'en' ? EN : ZH
      return function (key) {
        if (strings && strings[key] != null && strings[key] !== '') return strings[key]
        if (base[key] != null) return base[key]
        if (ZH[key] != null) return ZH[key]
        return key
      }
    }

    function ensureStyle(doc) {
      if (!doc || !doc.head) return function () {}
      if (doc.querySelector('style[data-dsh-self-study-card]')) return function () {}
      var style = doc.createElement('style')
      style.setAttribute('data-dsh-self-study-card', '1')
      style.textContent = CSS
      doc.head.appendChild(style)
      return function () {
        if (style.parentNode) style.parentNode.removeChild(style)
      }
    }

    function truncate(value) {
      var text = String(value == null ? '' : value)
      if (text.length <= TRUNCATE_AT) return text
      return text.slice(0, TRUNCATE_AT) + '…'
    }

    function getJson(url) {
      return fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      }).then(function (response) {
        if (!response || !response.ok) return null
        return response.json()
      })
    }

    function postJson(url, body) {
      return fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      }).then(function (response) {
        if (!response) return null
        return response.json().then(function (data) {
          return { ok: response.ok, status: response.status, data: data }
        }).catch(function () {
          return { ok: false, status: response.status, data: null }
        })
      })
    }

    function fetchCard(setState, isAlive) {
      return getJson(ROUTE)
        .then(function (data) {
          if (isAlive()) setState({ phase: 'ready', data: data })
        })
        .catch(function () {
          if (isAlive()) setState({ phase: 'ready', data: null })
        })
    }

    function useCard() {
      var pair = React.useState({ phase: 'loading', data: null })
      var snapshot = pair[0]
      var setSnapshot = pair[1]

      React.useEffect(function () {
        var alive = true
        var lastAt = 0
        function isAlive() {
          return alive
        }
        function load(force) {
          var now = Date.now()
          if (!force && now - lastAt < DEBOUNCE_MS) return
          lastAt = now
          fetchCard(setSnapshot, isAlive)
        }
        load(true)
        var timer = setInterval(function () { load(false) }, POLL_MS)
        function onFocus() { load(false) }
        function onVisibility() {
          if (document.visibilityState === 'visible') load(false)
        }
        window.addEventListener('focus', onFocus)
        document.addEventListener('visibilitychange', onVisibility)
        return function () {
          alive = false
          clearInterval(timer)
          window.removeEventListener('focus', onFocus)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [])

      return snapshot
    }

    function Row(props) {
      return h('div', { className: 'dsh-self-study-row' },
        h('span', { className: 'dsh-self-study-label' }, props.label),
        h('span', { className: 'dsh-self-study-value', title: props.value }, props.value),
      )
    }

    function Card(props) {
      var snapshot = useCard()
      if (snapshot.phase !== 'ready') return null
      var data = snapshot.data
      if (!data || data.ok !== true) return null
      var t = dictOf(data)

      if (!data.subjects) {
        return h('div', { className: 'dsh-self-study-card' },
          h('div', { className: 'dsh-self-study-title' }, t('title')),
          h('div', { className: 'dsh-self-study-empty' }, t('empty')),
        )
      }

      var resumeValue = t('notStarted')
      if (data.resume) {
        var detail = data.resume.lastLine
          ? truncate(data.resume.lastLine)
          : (t('step_' + data.resume.step) || '')
        resumeValue = data.resume.title + ' · ' + detail
      }

      var readyValue = data.ready ? data.ready.reason : t('allDone')
      var reviewsValue = data.reviews && data.reviews.remaining > 0
        ? (data.reviews.line || t('noReviews'))
        : t('noReviews')

      return h('div', { className: 'dsh-self-study-card' },
        h('div', { className: 'dsh-self-study-title' }, t('title')),
        h(Row, { label: t('resume'), value: resumeValue }),
        h(Row, { label: t('ready'), value: readyValue }),
        h(Row, { label: t('reviews'), value: reviewsValue }),
      )
    }

    /**
     * The bundle config page: one select, one save. Reads the same
     * `settings.json` the tools read, so a change is visible to the next tool
     * call without waiting for the poll.
     */
    function SettingsPanel(props) {
      // The slot is handed to us for the whole page; we only render in the
      // config body, never in the summary strip above it.
      if (props && props.view && props.view !== 'page') return null

      var pair = React.useState({ phase: 'loading', data: null })
      var state = pair[0]
      var setState = pair[1]
      var savingPair = React.useState(false)
      var saving = savingPair[0]
      var setSaving = savingPair[1]
      var notePair = React.useState('')
      var note = notePair[0]
      var setNote = notePair[1]

      React.useEffect(function () {
        var alive = true
        function load() {
          getJson(SETTINGS_ROUTE).then(function (raw) {
            if (!alive) return
            var data = raw && raw.ok === true ? raw.data : null
            setState({ phase: 'ready', data: data })
          }).catch(function () {
            if (alive) setState({ phase: 'ready', data: null })
          })
        }
        load()
        return function () { alive = false }
      }, [])

      var data = state.data
      var t = dictOf(data)
      var options = data && Array.isArray(data.options) && data.options.length > 0 ? data.options : LANGUAGES
      var current = data && data.language ? data.language : 'zh'

      function label(code) {
        return code === 'zh' ? t('langZh') : t('langEn')
      }

      function onChange(event) {
        var next = event && event.target ? event.target.value : current
        if (next === current || saving) return
        setSaving(true)
        setNote('')
        postJson(SETTINGS_ROUTE, { language: next }).then(function (result) {
          setSaving(false)
          if (result && result.ok && result.data && result.data.ok === true) {
            setState({ phase: 'ready', data: result.data.data })
            setNote('saved')
          } else {
            setNote('error')
          }
        }).catch(function () {
          setSaving(false)
          setNote('error')
        })
      }

      return h('div', { className: 'dsh-self-study-panel' },
        h('div', { className: 'dsh-self-study-panel-title' }, t('panelTitle')),
        h('div', { className: 'dsh-self-study-panel-row' },
          h('select', {
            value: current,
            disabled: saving || options.length < 2,
            'aria-label': t('panelTitle'),
            'data-dsh-self-study-language': current,
            onChange: onChange,
          }, options.map(function (code) {
            return h('option', { key: code, value: code }, label(code))
          })),
        ),
        h('div', { className: 'dsh-self-study-panel-note' },
          saving ? t('panelSaving') : (note === 'saved' ? t('panelSaved') : t('panelHint')),
        ),
        note === 'error'
          ? h('div', { className: 'dsh-self-study-panel-error' }, t('panelError'))
          : null,
      )
    }

    var exports = {
      inject: ['slots'],
      apply: function (ctx) {
        ctx.effect(function () { return ensureStyle(document) }, 'dsh-self-study: card style')

        // The card speaks the language the payload was assembled in; the panel
        // switches it. Both surfaces are registered here so a single bundle
        // carries the whole v0.6.0 face.
        ctx.slots.inject('conversation.composer.dock', function () {
          return ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'dsh-self-study-card',
            order: 40,
          }, Card)
        })

        // Keyed slot: the bundle package is what the Plugin Manager uses to
        // find the config section on its detail page (`entryKey: pkg.name`).
        ctx.slots.inject('plugins.bundle.config', function () {
          return ctx.slots.register({
            name: 'plugins.bundle.config',
            key: NS,
            locale: NS,
            order: 10,
          }, SettingsPanel)
        })
      },
    }

    return exports
  },
})

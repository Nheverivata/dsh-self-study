/**
 * Client half of the "today's self-study" card (stage 4).
 *
 * This file is hand-written and shipped as-is: the web client materialises it
 * through `window.__ModuleLoader__.load({id, factory})`, so it must be plain
 * CommonJS, must only `require('react')`, and may not import anything else.
 *
 * The card is a pure display surface for `GET /plugins/dsh-self-study/card`:
 * three lines about where the learner stopped, what is ready next, and how many
 * cards are left in today's batch. When the route is missing (older host, no
 * webServer) or answers `{ok:false}`, the card renders nothing at all.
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
    var POLL_MS = 90 * 1000
    var DEBOUNCE_MS = 2 * 1000
    var TRUNCATE_AT = 48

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
    ].join('\n')

    var ZH = {
      title: '今日自学',
      resume: '上次停在哪',
      ready: '现在可以做什么',
      reviews: '今天要过的卡',
      empty: '还没有开课。跟 agent 说一声就开始。',
      notStarted: '还没开始',
      allDone: '都学完了，可以歇着',
      noReviews: '今天没有要过的卡',
      reviewsHas: '还有',
      reviewsUnit: '张（约',
      reviewsMinutes: '分钟）',
      step_locate: '定位',
      step_read: '读',
      step_explain: '讲给我听',
      step_quiz: '出题',
      step_note: '便签',
      step_chat: '聊',
      step_close: '收尾',
      step_closed: '读',
    }

    var EN = {
      title: "Today's study",
      resume: 'Stopped at',
      ready: 'Ready next',
      reviews: 'Cards due today',
      empty: 'No subject yet. Ask the agent to start one.',
      notStarted: 'Not started yet',
      allDone: 'All caught up — take it easy',
      noReviews: 'No cards due today',
      reviewsHas: '',
      reviewsUnit: 'left (about',
      reviewsMinutes: 'min)',
      step_locate: 'locate',
      step_read: 'read',
      step_explain: 'explain',
      step_quiz: 'quiz',
      step_note: 'note',
      step_chat: 'chat',
      step_close: 'wrap up',
      step_closed: 'read',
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

    function fetchCard(setState, isAlive) {
      return fetch(ROUTE, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      })
        .then(function (response) {
          if (!response || !response.ok) return null
          return response.json()
        })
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
      var t = typeof props.t === 'function'
        ? props.t
        : function (key) { return ZH[key] != null ? ZH[key] : key }
      var snapshot = useCard()
      if (snapshot.phase !== 'ready') return null
      var data = snapshot.data
      if (!data || data.ok !== true) return null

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

      var reviewsValue = t('noReviews')
      if (data.reviews && data.reviews.remaining > 0) {
        reviewsValue = t('reviewsHas') + ' ' + data.reviews.remaining + ' ' +
          t('reviewsUnit') + ' ' + data.reviews.remainingMinutes + ' ' + t('reviewsMinutes')
      }

      return h('div', { className: 'dsh-self-study-card' },
        h('div', { className: 'dsh-self-study-title' }, t('title')),
        h(Row, { label: t('resume'), value: resumeValue }),
        h(Row, { label: t('ready'), value: readyValue }),
        h(Row, { label: t('reviews'), value: reviewsValue }),
      )
    }

    var exports = {
      inject: ['slots'],
      apply: function (ctx) {
        ctx.effect(function () { return ensureStyle(document) }, 'dsh-self-study: card style')

        // The card speaks one language on purpose: the strings below are the
        // product's own voice, short and fixed. If the host ever passes a `t`
        // prop the component prefers it; otherwise it uses these.
        ctx.slots.inject('conversation.composer.dock', function () {
          return ctx.slots.register({
            name: 'conversation.composer.dock',
            id: 'dsh-self-study-card',
            order: 40,
          }, Card)
        })
      },
    }

    return exports
  },
})

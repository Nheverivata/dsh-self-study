/**
 * The guard's own sentences: the refusal line, its two hints, and the names of
 * the banned families. Every rule carries a `whyKey` so a hit can explain
 * itself in the language the learner is reading.
 * @module dsh-self-study/i18n/render
 */

export default {
  zh: {
    'render.forbidden.hit': '输出里出现了「{word}」——这类{why}不该出现在学习记录里。',
    'render.forbidden.hint_percent': '换成「还差两个单元」这类说法；只有冲刺姿态可以显示百分比。',
    'render.forbidden.hint_generic': '换成「上次停在哪里 / 现在可以做什么」这类只给选项的说法。',
    'render.why.percent': '百分比',
    'render.why.day_count': '天数',
    'render.why.guilt': '催缴口吻',
    'render.why.streak': '打卡',
    'render.why.streak_run': '连续天数',
    'render.why.rank': '排名',
    'render.why.score': '打分',
    'render.why.rate': '正确率',
    'render.why.due_total': '到期总数',
    'render.why.points': '分数',
    'render.why.decimal_score': '小数分数',
  },
  en: {
    'render.forbidden.hit': 'The output says "{word}": {why} does not belong in a study record.',
    'render.forbidden.hint_percent': 'Say "two units to go" instead; only a sprint posture may show percentages.',
    'render.forbidden.hint_generic': 'Offer options instead: "where you stopped" or "what you can do now".',
    'render.why.percent': 'percentages',
    'render.why.day_count': 'day counts',
    'render.why.guilt': 'a dunning tone',
    'render.why.streak': 'check-ins',
    'render.why.streak_run': 'streak counts',
    'render.why.rank': 'rankings',
    'render.why.score': 'grades',
    'render.why.rate': 'accuracy rates',
    'render.why.due_total': 'due totals',
    'render.why.points': 'scores',
    'render.why.decimal_score': 'decimal scores',
  },
}

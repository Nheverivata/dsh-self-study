/**
 * Quiz area messages: round bookkeeping, the ask/grade/checkup bodies, the
 * refusal hints, and the count words the Chinese sentences spell out.
 *
 * `quiz.numeral.*` exists because Chinese writes `三块` where English writes
 * `3 blocks`: the templates keep one `{count}` placeholder and only the value
 * changes with the language, so no sentence has to branch on the language.
 * @module dsh-self-study/i18n/quiz
 */

export default {
  zh: {
    'quiz.mode.invalid': 'mode 只能是 {modes}（收到 {value}）。',

    'quiz.questions.empty': 'questions 至少要有 1 道题。',
    'quiz.questions.empty.hint': '每题给 id 和 prompt；unit/kind 可选。',
    'quiz.questions.too_many': '一轮最多 {max} 道题（这次给了 {count}）。',
    'quiz.questions.not_object': '第 {index} 道题不是对象。',
    'quiz.questions.missing_id': '第 {index} 道题缺 id。',
    'quiz.questions.duplicate_id': '题目 id 重复了：{id}。',
    'quiz.questions.empty_prompt': '第 {index} 道题的 prompt 是空的。',
    'quiz.questions.prompt_too_long': '第 {index} 道题的 prompt 超过 500 字了。',
    'quiz.questions.bad_kind': '题目的 kind 只能是 {kinds}。',
    'quiz.questions.unit_missing': '没有单元 {unit}，这道题记不了。',
    'quiz.questions.unit_missing.hint': '先 study_curriculum show 看一眼单元 id。',

    'quiz.results.empty': 'results 至少要有 1 条。',
    'quiz.results.empty.hint': '每条给 id 和 correct。',
    'quiz.results.too_many': '一轮最多 {max} 条结果（这次给了 {count}）。',
    'quiz.results.not_object': '第 {index} 条结果不是对象。',
    'quiz.results.missing_id': '第 {index} 条结果缺 id。',
    'quiz.results.bad_correct': '第 {index} 条结果的 correct 要是 true/false。',

    'quiz.card.limit': '卡已经到 {limit} 张上限了，这张没建；可以把旧的 retired 掉。',
    'quiz.card.from_id': '题 {id}',
    'quiz.card.no_unit': '这一轮没有单元信息，有错题没落成卡；下次开节时可以补一张。',

    'quiz.ask.two_rounds': '今天两轮出完了，再出就先停一下；想接着学，讲讲或聊聊更好。',
    'quiz.ask.two_rounds.hint': '真的是用户主动要，就带 override:true 再调一次。',
    'quiz.ask.light_recorded': '轻题记下了：{count} 道。',
    'quiz.ask.checkup_recorded': '体检的题记下了：{count} 道。',
    'quiz.ask.round_more': '今天第 {round} 轮，还剩 {remaining} 轮',
    'quiz.ask.round_done': '今天第 {round} 轮，两轮出完了',
    'quiz.ask.round_over': '今天第 {round} 轮',
    'quiz.ask.recorded': '这轮记下了：{count} 道题（{progress}）。',
    'quiz.ask.override': '你说要，那就再出一轮。',
    'quiz.ask.explain_first': '刚才讲得还卡着，下一轮换成讲或聊，别继续出题。',

    'quiz.grade.checkup_pass': '体检结果：都还记得。',
    'quiz.grade.checkup_partial': '体检结果：有{count}处还模糊。',
    'quiz.grade.keep_going': '接着学就行，不用退。',
    'quiz.grade.rewind': '回「{title}」把要点重讲 10 分钟，旧笔记都留着。',
    'quiz.grade.restart': '从「{title}」重新过一遍，旧笔记都留着。',
    'quiz.grade.previous_unit': '上一节',
    'quiz.grade.first_unit': '第一节',
    'quiz.grade.degraded_pass': '这道过了。',
    'quiz.grade.degraded_fail': '这道先记下，回头再补。',
    'quiz.grade.unclear': '还有没有不懂的地方？',
    'quiz.grade.all_right': '这轮都过了。',
    'quiz.grade.some_wrong': '有{count}处要回头看。',
    'quiz.grade.cards_saved': '错的记下来了，下次开节先复习。',
    'quiz.grade.suggest_explain': '下一轮别继续出题，讲讲看。',

    'quiz.checkup.no_units': '这一科还没有能体检的单元，先加一节再说这个。',
    'quiz.checkup.intro': '先看这{count}块：',
    'quiz.checkup.instruction': '每块我出一道，凭印象答。',

    'quiz.tool.unknown_action': 'study_quiz 不认识 action {action}。',
    'quiz.tool.unknown_action.hint': '可用的是 {actions}。',

    'quiz.numeral.0': '零',
    'quiz.numeral.1': '一',
    'quiz.numeral.2': '两',
    'quiz.numeral.3': '三',
    'quiz.numeral.4': '四',
    'quiz.numeral.5': '五',
    'quiz.numeral.6': '六',
    'quiz.numeral.7': '七',
    'quiz.numeral.8': '八',
    'quiz.numeral.9': '九',
    'quiz.numeral.10': '十',
  },
  en: {
    'quiz.mode.invalid': 'mode must be one of {modes} (got {value}).',

    'quiz.questions.empty': 'questions must include at least 1 question.',
    'quiz.questions.empty.hint': 'Give each question an id and a prompt; unit and kind are optional.',
    'quiz.questions.too_many': 'A round holds at most {max} questions (this one has {count}).',
    'quiz.questions.not_object': 'Question {index} is not an object.',
    'quiz.questions.missing_id': 'Question {index} has no id.',
    'quiz.questions.duplicate_id': 'Duplicate question id: {id}.',
    'quiz.questions.empty_prompt': 'Question {index} has an empty prompt.',
    'quiz.questions.prompt_too_long': 'Question {index} has a prompt longer than 500 characters.',
    'quiz.questions.bad_kind': 'Question kind must be one of {kinds}.',
    'quiz.questions.unit_missing': 'There is no unit {unit}, so this question cannot be recorded.',
    'quiz.questions.unit_missing.hint': 'Run study_curriculum show to see the unit ids.',

    'quiz.results.empty': 'results must include at least 1 item.',
    'quiz.results.empty.hint': 'Give each item an id and correct.',
    'quiz.results.too_many': 'A round holds at most {max} results (this one has {count}).',
    'quiz.results.not_object': 'Result {index} is not an object.',
    'quiz.results.missing_id': 'Result {index} has no id.',
    'quiz.results.bad_correct': 'Result {index} needs correct set to true or false.',

    'quiz.card.limit': 'The card list is at its {limit}-card limit, so this card was not created; you can retire old ones.',
    'quiz.card.from_id': 'Question {id}',
    'quiz.card.no_unit': 'This round had no unit information, so some misses did not become cards; you can add one when you next open a session.',

    'quiz.ask.two_rounds': 'Both rounds for today are done, so pause here; if you want to keep going, explaining or chatting works better.',
    'quiz.ask.two_rounds.hint': 'If the learner really asked for it, call again with override:true.',
    'quiz.ask.light_recorded': 'Light round recorded. Questions: {count}.',
    'quiz.ask.checkup_recorded': 'Checkup round recorded. Questions: {count}.',
    'quiz.ask.round_more': 'round {round} today, {remaining} more to go',
    'quiz.ask.round_done': 'round {round} today, both rounds are done',
    'quiz.ask.round_over': 'round {round} today',
    'quiz.ask.recorded': 'This round is recorded: {progress}. Questions: {count}.',
    'quiz.ask.override': 'You asked for it, so here is one more round.',
    'quiz.ask.explain_first': 'The explanation is still stuck; switch to explaining or chatting next round instead of more questions.',

    'quiz.grade.checkup_pass': 'Checkup result: you remembered everything.',
    'quiz.grade.checkup_partial': 'Checkup result: {count} still fuzzy.',
    'quiz.grade.keep_going': 'Just keep going; no need to step back.',
    'quiz.grade.rewind': 'Go back to "{title}" and restate the key points for 10 minutes; the old notes stay.',
    'quiz.grade.restart': 'Start again from "{title}"; the old notes stay.',
    'quiz.grade.previous_unit': 'the previous unit',
    'quiz.grade.first_unit': 'the first unit',
    'quiz.grade.degraded_pass': 'This one passed.',
    'quiz.grade.degraded_fail': 'This one is noted; we will come back to it.',
    'quiz.grade.unclear': 'Is there anything still unclear?',
    'quiz.grade.all_right': 'Everything in this round is done.',
    'quiz.grade.some_wrong': '{count} to look at again.',
    'quiz.grade.cards_saved': 'The misses are noted; review them first when the next session opens.',
    'quiz.grade.suggest_explain': 'Do not pose more questions next round; try explaining instead.',

    'quiz.checkup.no_units': 'This subject has no units to check yet; add a unit first.',
    'quiz.checkup.intro': 'Let us look at these {count} blocks:',
    'quiz.checkup.instruction': 'I will ask one question per block; answer from memory.',

    'quiz.tool.unknown_action': 'study_quiz does not know action {action}.',
    'quiz.tool.unknown_action.hint': 'Available: {actions}.',

    'quiz.numeral.0': '0',
    'quiz.numeral.1': '1',
    'quiz.numeral.2': '2',
    'quiz.numeral.3': '3',
    'quiz.numeral.4': '4',
    'quiz.numeral.5': '5',
    'quiz.numeral.6': '6',
    'quiz.numeral.7': '7',
    'quiz.numeral.8': '8',
    'quiz.numeral.9': '9',
    'quiz.numeral.10': '10',
  },
}

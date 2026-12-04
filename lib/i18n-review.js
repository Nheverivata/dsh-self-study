/**
 * Review area messages: the due/submit/skip bodies, the queue-conflict notice,
 * and the errors and hints for the review tool.
 * @module dsh-self-study/i18n/review
 */

export default {
  zh: {
    'review.minutes.invalid': 'minutes 只能是 {min}–{max} 之间的整数（收到 {value}）。',
    'review.card_id.empty': '{label} 不能空着。',
    'review.queue.conflict': '卡片刚被别人动过，重读一次再记。',
    'review.due.none': '今天没有到期的卡。',
    'review.due.head': '今天 {count} 张卡：',
    'review.due.concept_head': '{concept}：',
    'review.due.instruction': '做完一张说一声。',
    'review.submit.bad_result': 'result 只能是 pass 或 fail。',
    'review.card.missing': '没有这张卡（{cardId}）。',
    'review.card.missing.hint': 'study_review due 看今天有哪些卡。',
    'review.submit.pass': '这张过了，下次再见。',
    'review.submit.fail': '这张先记下，明天再来。',
    'review.remaining': '还剩 {count} 张。',
    'review.submit.batch_done': '今天的卡都过了一遍。',
    'review.skip.done': '跳过了。',
    'review.tool.unknown_action': 'study_review 不认识 action {action}。',
    'review.tool.unknown_action.hint': '可用的是 due / submit / skip。',
  },
  en: {
    'review.minutes.invalid': 'minutes must be an integer between {min} and {max} (got {value}).',
    'review.card_id.empty': '{label} cannot be empty.',
    'review.queue.conflict': 'The card file was just changed elsewhere; reading it again before writing.',
    'review.due.none': 'No cards are due today.',
    'review.due.head': "Today's batch ({count}):",
    'review.due.concept_head': '{concept}: ',
    'review.due.instruction': 'Tell me when you finish one.',
    'review.submit.bad_result': 'result must be pass or fail.',
    'review.card.missing': 'There is no card ({cardId}).',
    'review.card.missing.hint': "Run study_review due to see today's cards.",
    'review.submit.pass': 'This one is done; it will come around again.',
    'review.submit.fail': 'This one is noted; come back tomorrow.',
    'review.remaining': '{count} more to go.',
    'review.submit.batch_done': 'Every card for today has been through once.',
    'review.skip.done': 'Skipped.',
    'review.tool.unknown_action': 'study_review does not know action {action}.',
    'review.tool.unknown_action.hint': 'Available: due / submit / skip.',
  },
}

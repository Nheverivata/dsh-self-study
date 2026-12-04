/**
 * The explain state machine's own sentences: the probe counter, the handoff to
 * a light question, and the closing report.
 *
 * Learner data never lives here. A transcript, the last line the learner left,
 * a unit title, or the learner's own words arrive as `{…}` parameters and are
 * printed untouched — translating them would rewrite what the learner said.
 * The subject and unit id labels are shared, so they come from `i18n-core.js`.
 * @module dsh-self-study/i18n/explain
 */

export default {
  zh: {
    'explain.label.question': '追问的问题',

    'explain.text.required': '{label} 要一段文字。',
    'explain.text.empty': '{label} 不能空着。',
    'explain.text.too_long': '{label} 太长了（最多 {max} 字，这次 {length} 字）。',
    'explain.text.punctuation_only': '{label} 只有标点，等于没问。',
    'explain.hint.write_one_line': '写一句就好。',
    'explain.hint.ask_like_a_person': '用一句人话问：复述、换词、或者要个反例。',
    'explain.hint.shorten': '压短一点。',

    'explain.reaction.invalid': 'reaction 只能是 {allowed}（这次是 {value}）。',
    'explain.reaction.hint': 'jargon=术语没听懂；jump=跳步；counterexample=反例。',
    'explain.mode.invalid': 'mode 只能是 probe / degrade / finish（这次是 {value}）。',
    'explain.mode.hint': '不传就按 probe。',

    'explain.subject.missing': '没有这个学科。',
    'explain.subject.missing_hint': '先用 study_curriculum show 看看有哪些学科。',
    'explain.unit.required': '要讲哪一单元？这次没带 unit。',
    'explain.unit.required_hint': '先 study_session open 选一节，或者直接给 unit。',
    'explain.unit.missing': '「{subject}」里没有单元 {unit}。',
    'explain.unit.missing_hint': '先 study_curriculum show 看一眼单元 id。',

    'explain.probe.counter': '（第 {count}/{limit} 次追问）',
    'explain.probe.counter_gentle': '（第 {count}/{limit} 次追问，慢慢来）',
    'explain.probe.maxed': '三次追问到这儿，不追了。换一道轻题，做完告诉我还有没有不懂的地方。',

    'explain.max_probes.message': '连续三次追问都到这儿了，不再追问：换一道轻题，做完告诉我还有没有不懂的地方。',
    'explain.max_probes.hint': '调 study_quiz ask，mode=degrade。',
    'explain.max_probes.instruction': '连续三次没跟上，改出一道轻题；做完再问还有没有不懂的地方。',

    'explain.degrade.instruction': '用一句话说说「{title}」讲的是什么，不用术语。',
    'explain.degrade.lead': '这块先不追了，换一道轻题：',
    'explain.degrade.tail': '做完告诉我，还有没有不懂的地方。',

    'explain.finish.verdict_required': 'finish 要给 verdict（passed / partial / failed 三选一；这次是 {value}）。',
    'explain.finish.verdict_hint': '讲完自己判断一下：讲通了、讲了一半、还是没讲通。',
    'explain.finish.audience_invalid': 'audience 只能是 {allowed}。',
    'explain.finish.audience_hint': '不讲就按外行。',
    'explain.finish.unclear_too_long': 'unclearAnswer 太长了（最多 {max} 字）。',
    'explain.finish.pending_lead': '先别急着收：还有没有不懂的地方？',
    'explain.finish.pending_tail': '说一句我再存版本；这也算这一遍的收尾。',
    'explain.finish.empty_transcript': '（这次没留逐字稿，只有这一遍的判断。）',
    'explain.finish.rollback_failed': '版本文件没写成功，游标也没退回去（{code}）。',
    'explain.common.unknown': '未知',
    'explain.finish.ask_unclear': '还有没有不懂的地方？',
    'explain.finish.ask_unclear_gentle': '还有没有不懂的地方？说给我听。',
    'explain.finish.saved_passed': '这遍讲通了，存到 v{version}。',
    'explain.finish.saved_unclear': '存到 v{version} 了，这遍还没讲通。',
    'explain.finish.noted': '记下了：{quote}。',
    'explain.finish.degraded_note': '（这一遍走过退化，后面可以再补一次慢的。）',
  },
  en: {
    'explain.label.question': 'follow-up question',

    'explain.text.required': 'The {label} needs a line of text.',
    'explain.text.empty': 'The {label} is empty.',
    'explain.text.too_long': 'The {label} is too long (up to {max} characters; this one is {length}).',
    'explain.text.punctuation_only': 'The {label} is only punctuation, so it asks nothing.',
    'explain.hint.write_one_line': 'One short sentence is enough.',
    'explain.hint.ask_like_a_person': 'Ask in plain words: say it back, use different words, or ask for a counterexample.',
    'explain.hint.shorten': 'Make it shorter.',

    'explain.reaction.invalid': 'reaction has to be one of {allowed} (got {value}).',
    'explain.reaction.hint': 'jargon = the term was unclear; jump = a step was skipped; counterexample = you want a counterexample.',
    'explain.mode.invalid': 'mode has to be probe / degrade / finish (got {value}).',
    'explain.mode.hint': 'If you leave it out, probe is used.',

    'explain.subject.missing': 'There is no such subject.',
    'explain.subject.missing_hint': 'Run study_curriculum show to see which subjects exist.',
    'explain.unit.required': 'Which unit should I explain? No unit came with this call.',
    'explain.unit.required_hint': 'Run study_session open to pick a unit, or pass unit directly.',
    'explain.unit.missing': '"{subject}" has no unit {unit}.',
    'explain.unit.missing_hint': 'Run study_curriculum show to see the unit ids.',

    'explain.probe.counter': '(follow-up {count} of {limit})',
    'explain.probe.counter_gentle': '(follow-up {count} of {limit}; take your time)',
    'explain.probe.maxed': 'That is three follow-ups, so I will stop here. Take a lighter question; when you finish, tell me whether anything is still unclear.',

    'explain.max_probes.message': 'Three follow-ups in a row have brought us here, so I will not probe again: take a lighter question, and when you finish, tell me whether anything is still unclear.',
    'explain.max_probes.hint': 'Call study_quiz ask with mode=degrade.',
    'explain.max_probes.instruction': 'Three follow-ups in a row did not land; set one lighter question, then ask again whether anything is still unclear.',

    'explain.degrade.instruction': 'In one sentence, say what "{title}" is about, without jargon.',
    'explain.degrade.lead': 'Let us set this aside and take a lighter question:',
    'explain.degrade.tail': 'When you finish, tell me whether anything is still unclear.',

    'explain.finish.verdict_required': 'finish needs a verdict (choose passed / partial / failed; got {value}).',
    'explain.finish.verdict_hint': 'Judge it yourself when you finish: it landed, it half landed, or it did not land.',
    'explain.finish.audience_invalid': 'audience has to be one of {allowed}.',
    'explain.finish.audience_hint': 'If you leave it out, it counts as a lay listener.',
    'explain.finish.unclear_too_long': 'unclearAnswer is too long (up to {max} characters).',
    'explain.finish.pending_lead': 'Hold on before closing: is there anything still unclear?',
    'explain.finish.pending_tail': 'Say a line and I will save the version; that also closes out this pass.',
    'explain.finish.empty_transcript': '(No transcript this time, only the judgment on this pass.)',
    'explain.finish.rollback_failed': 'The version file was not written, and the cursor was not put back either ({code}).',
    'explain.common.unknown': 'unknown',
    'explain.finish.ask_unclear': 'Is there anything still unclear?',
    'explain.finish.ask_unclear_gentle': 'Is there anything still unclear? Tell me.',
    'explain.finish.saved_passed': 'This pass landed; saved as v{version}.',
    'explain.finish.saved_unclear': 'Saved as v{version}; this pass has not landed yet.',
    'explain.finish.noted': 'Noted: {quote}.',
    'explain.finish.degraded_note': '(This pass went through the lighter mode; a slower pass can come later.)',
  },
}

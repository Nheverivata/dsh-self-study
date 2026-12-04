/**
 * `study_materials` messages: kind words, the three actions' refusals and
 * bodies, and the field labels that appear inside those refusals.
 *
 * Material titles, `where`, `note` and `readTo` are the learner's own data:
 * they travel as params, never as keys.
 * @module dsh-self-study/i18n/materials
 */

export default {
  zh: {
    'materials.kind.book': '书',
    'materials.kind.paper': '论文',
    'materials.kind.course': '课程',
    'materials.kind.article': '文章',
    'materials.kind.regulation': '法规',
    'materials.kind.other': '资料',

    'materials.archived.msg': '学科已归档，只读。',
    'materials.archived.hint': '归档后不能加材料；要看旧材料用 study_status subject。',

    'materials.text.not_string': '{label} 得是文字。',
    'materials.text.not_string.hint': '把要记的内容写成一段话再试。',
    'materials.text.too_long': '{label} 太长了（{length} 字，上限 {max}）。',
    'materials.text.too_long.hint': '删短一点再试。',

    'materials.field.where': 'where（在哪能找到）',
    'materials.field.url': 'url',
    'materials.field.note': 'note（备注）',

    'materials.kind.unknown': 'kind={kind} 不认识。',
    'materials.kind.unknown.hint': '可用的：{values}。',
    'materials.freshness.unknown': 'freshness={freshness} 不认识。',
    'materials.freshness.unknown.hint': '可用的：{values}。',

    'materials.title.max': '材料标题最多 200 字。',
    'materials.title.max.hint': '写个能认出来的名字。',
    'materials.title.invalid': '材料标题得是 1–200 字。',
    'materials.title.invalid.hint': '写个能认出来的名字，比如书名或文件名。',
    'materials.kind.kept': 'kind 以首次为准，没有改。',

    'materials.add.merged': '这份之前记过，更新了出处。',
    'materials.add.same': '这份之前记过，内容没变。',
    'materials.add.cap': '一个学科最多记 {max} 份材料，现在满了。',
    'materials.add.cap.hint': '先删掉不再用的，或者另开一个学科。',
    'materials.add.created': '记下了，你的资料：「{title}」（{kind}）。',

    'materials.material_missing': '没有 {materialId} 这份材料（可能记在别的学科，或者已经删了）。',
    'materials.material_missing.hint': '先 study_status subject 看这个学科的材料列表。',

    'materials.cite.missing_material_id': 'materialId 没给：要标哪一份材料？',
    'materials.cite.missing_material_id.hint': '先 study_status subject 看材料列表。',
    'materials.cite.read_to': 'readTo 得是 1–200 字（读到哪：页码/章节/条文）。',
    'materials.cite.read_to.hint': '写个能回头找到的位置。',
    'materials.cite.missing_unit_id': 'unitId 没给：这份材料读给哪一单元？',
    'materials.cite.missing_unit_id.hint': '先 study_status subject 看单元。',
    'materials.cite.unit_missing': '「{subject}」里没有单元 {unitId}。',
    'materials.cite.unit_missing.hint': '先 study_curriculum show 看单元 id。',
    'materials.cite.unit_fallback': '这一单元',
    'materials.cite.marked': '标为读过了：{unit}，读到「{readTo}」。',

    'materials.touch.missing_material_id': 'materialId 没给：要核对哪一份材料？',
    'materials.touch.recorded': '已记下这次核对。',
    'materials.touch.recorded_no_freshness': '已记下这次核对。\n这份不设时效。',

    'materials.unknown_action': 'study_materials 没有 action={action}。',
    'materials.unknown_action.hint': '可用的：add / cite / touch。',
  },
  en: {
    'materials.kind.book': 'book',
    'materials.kind.paper': 'paper',
    'materials.kind.course': 'course',
    'materials.kind.article': 'article',
    'materials.kind.regulation': 'regulation',
    'materials.kind.other': 'material',

    'materials.archived.msg': 'This subject is archived, so it is read-only.',
    'materials.archived.hint': 'Archived subjects take no new materials; to see the old ones, use study_status subject.',

    'materials.text.not_string': '{label} must be text.',
    'materials.text.not_string.hint': 'Write what you want to record as one passage and try again.',
    'materials.text.too_long': '{label} is too long ({length} characters; the limit is {max}).',
    'materials.text.too_long.hint': 'Cut it shorter and try again.',

    'materials.field.where': 'where (how to find it)',
    'materials.field.url': 'url',
    'materials.field.note': 'note (remarks)',

    'materials.kind.unknown': 'kind={kind} is not a known kind.',
    'materials.kind.unknown.hint': 'Available: {values}.',
    'materials.freshness.unknown': 'freshness={freshness} is not a known value.',
    'materials.freshness.unknown.hint': 'Available: {values}.',

    'materials.title.max': 'A material title is at most 200 characters.',
    'materials.title.max.hint': 'Write a name you will recognize.',
    'materials.title.invalid': 'A material title must be 1-200 characters.',
    'materials.title.invalid.hint': 'Write a name you will recognize, such as a book or a file name.',
    'materials.kind.kept': 'The kind stays as first recorded; it was not changed.',

    'materials.add.merged': 'This one was recorded before; its source was updated.',
    'materials.add.same': 'This one was recorded before; the content did not change.',
    'materials.add.cap': 'One subject holds at most {max} materials, and it is full now.',
    'materials.add.cap.hint': 'Remove the ones you no longer use, or start another subject.',
    'materials.add.created': 'Recorded your material: "{title}" ({kind}).',

    'materials.material_missing': 'There is no material {materialId} (it may be recorded under another subject, or it was removed).',
    'materials.material_missing.hint': 'Use study_status subject to see the material list of this subject.',

    'materials.cite.missing_material_id': 'materialId is missing: which material are you marking?',
    'materials.cite.missing_material_id.hint': 'Use study_status subject to see the material list.',
    'materials.cite.read_to': 'readTo must be 1-200 characters (where you read to: page, chapter, clause).',
    'materials.cite.read_to.hint': 'Write a position you can find again.',
    'materials.cite.missing_unit_id': 'unitId is missing: which unit is this material read for?',
    'materials.cite.missing_unit_id.hint': 'Use study_status subject to see the units.',
    'materials.cite.unit_missing': 'There is no unit {unitId} in {subject}.',
    'materials.cite.unit_missing.hint': 'Use study_curriculum show to see unit ids.',
    'materials.cite.unit_fallback': 'that unit',
    'materials.cite.marked': 'Marked as read: {unit}, up to {readTo}.',

    'materials.touch.missing_material_id': 'materialId is missing: which material are you checking?',
    'materials.touch.recorded': 'This check was recorded.',
    'materials.touch.recorded_no_freshness': 'This check was recorded.\nThis one has no freshness limit.',

    'materials.unknown_action': 'study_materials has no action={action}.',
    'materials.unknown_action.hint': 'Available: add / cite / touch.',
  },
}

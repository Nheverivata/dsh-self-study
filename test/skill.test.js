import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  SKILL_NAME_RE,
  buildSkillRegistration,
  defaultSkillPath,
  loadSkill,
  packageVersion,
  parseFrontmatter,
  parseSkill,
  skillRegistration,
} from '../lib/skill.js'
import { CODES } from '../lib/schema.js'

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

test('frontmatter is parsed into a small key/value map', () => {
  const parsed = parseFrontmatter([
    '---',
    'name: self-study',
    'description: "陪一段"',
    "whenToUse: '用户说继续学'",
    '---',
    '',
    '# body',
    '',
    '正文',
  ].join('\n'))
  assert.equal(parsed.hasFrontmatter, true)
  assert.equal(parsed.data.name, 'self-study')
  assert.equal(parsed.data.description, '陪一段')
  assert.equal(parsed.data.whenToUse, '用户说继续学')
  assert.equal(parsed.body, '# body\n\n正文')
})

test('text without frontmatter is returned as-is', () => {
  const parsed = parseFrontmatter('# 没有头\n\n正文')
  assert.equal(parsed.hasFrontmatter, false)
  assert.deepEqual(parsed.data, {})
  assert.equal(parsed.body, '# 没有头\n\n正文')
})

test('a skill name must be kebab-case and a description is required', () => {
  assert.equal(SKILL_NAME_RE.test('self-study'), true)
  const badName = ['---', 'name: Self_Study', 'description: x', '---', 'body'].join('\n')
  assert.throws(() => parseSkill(badName), error => error.code === CODES.SECTION_UNKNOWN)

  const noDescription = ['---', 'name: self-study', '---', 'body'].join('\n')
  assert.throws(() => parseSkill(noDescription), error => error.code === CODES.SECTION_UNKNOWN)
})

test('the bundled skill file loads with the fields the host needs', () => {
  const skill = loadSkill()
  assert.ok(skill, 'skills/self-study/SKILL.md exists')
  assert.equal(skill.name, 'self-study')
  assert.match(skill.description, /一次学一小段/)
  assert.match(skill.whenToUse, /继续学/)
  assert.match(skill.content, /^# self-study/)
  assert.equal(skill.content.startsWith('---'), false, 'frontmatter is stripped from the content')
  assert.equal(path.basename(skill.dir), 'self-study')
  assert.equal(path.basename(path.dirname(skill.dir)), 'skills')
})

test('the registration object matches the runtime skill surface', () => {
  const skill = loadSkill()
  const registration = skillRegistration(skill, { version: '2.0.0' })
  assert.equal(registration.name, 'self-study')
  assert.equal(registration.source, 'runtime')
  assert.equal(registration.invocation, undefined)
  assert.equal(registration.provider, undefined)
  assert.deepEqual(registration.resourceBase.kind, 'directory')
  assert.match(registration.resourceBase.path.replace(/\\/g, '/'), /skills\/self-study$/)
  assert.deepEqual(registration.metadata, { plugin: 'dsh-self-study', version: '2.0.0' })
  assert.equal(typeof registration.description, 'string')
  assert.equal(typeof registration.content, 'string')
})

test('the skill routes the four starting points and ranks their authority', () => {
  const body = loadSkill().content
  assert.match(body, /先看手头有什么/, 'the triage section exists')
  for (const branch of ['有大纲', '有资料、没大纲', '学过但忘了', '只有题目', '什么都没有']) {
    assert.ok(body.includes(branch), `the ${branch} path is spelled out`)
  }
  assert.match(body, /权威顺序/, 'authority is stated')
  assert.match(body, /用户的大纲 > 用户的资料与题目 > 你的建议/, 'authority order is explicit')
  assert.match(body, /骨架来自/, 'the proposal names where the skeleton came from')
  assert.match(body, /没有材料可对照/, 'a unit without material is flagged before explaining')
})

test('the built registration is versioned from package.json and ships in files', () => {
  const bundle = buildSkillRegistration()
  assert.ok(bundle)
  assert.equal(bundle.metadata.version, packageVersion())
  const pkg = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'))
  assert.ok(pkg.files.includes('skills'), 'the skills directory is shipped')
})

test('a missing skill file is a null, not a throw', () => {
  const missing = path.join(packageDir, 'skills', 'nope', 'SKILL.md')
  assert.equal(loadSkill(missing), null)
  assert.equal(buildSkillRegistration(missing), null)
  assert.equal(fs.existsSync(defaultSkillPath()), true)
})

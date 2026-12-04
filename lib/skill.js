/**
 * 技能注册：把包内 `skills/self-study/SKILL.md` 读出来，交给 `ctx.skills.register`。
 *
 * 为什么是运行时注册：插件包里的 `skills/` 目录不会被 filesystem provider 扫描，
 * 必须由插件自己把正文交上去。所以这里只做「读文件 + 解析 frontmatter + 拼注册对象」，
 * 不假设宿主一定装了技能服务——宿主没有 `skills` 时调用方静默跳过。
 * @module dsh-self-study/skill
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { CODES, StudyError, fail } from './schema.js'
import { t } from './i18n.js'

/** 技能相对包根的位置。 */
export const SKILL_RELATIVE = 'skills/self-study/SKILL.md'

/** 技能名必须是 kebab-case（宿主校验，这里先自己挡一层）。 */
export const SKILL_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/

/**
 * 解析 Markdown 的 frontmatter（只认 `key: value` 单行，够用）。
 * @param {string} markdown
 * @returns {{data: Record<string, string>, body: string, hasFrontmatter: boolean}}
 */
export function parseFrontmatter(markdown) {
  const text = String(markdown ?? '').replace(/\r\n/g, '\n')
  if (!text.startsWith('---\n')) {
    return { data: {}, body: text, hasFrontmatter: false }
  }
  const end = text.indexOf('\n---', 3)
  if (end < 0) {
    return { data: {}, body: text, hasFrontmatter: false }
  }
  const block = text.slice(4, end)
  const rest = text.slice(end + 4).replace(/^\n+/, '')
  /** @type {Record<string, string>} */
  const data = {}
  for (const line of block.split('\n')) {
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line.trimEnd())
    if (!match) continue
    const key = match[1]
    let value = match[2].trim()
    if (
      value.length >= 2
      && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1)
    }
    data[key] = value
  }
  return { data, body: rest, hasFrontmatter: true }
}

/**
 * 包根目录（本模块在 `<pkg>/lib/` 下）。
 * @returns {string}
 */
export function packageRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

/**
 * 默认技能文件路径。
 * @returns {string}
 */
export function defaultSkillPath() {
  return path.join(packageRoot(), ...SKILL_RELATIVE.split('/'))
}

/**
 * 读技能文件；文件不存在返回 null（宿主缺技能文件时插件仍要能装载）。
 * @param {string} [skillPath]
 * @returns {string|null}
 */
export function readSkillMarkdown(skillPath = defaultSkillPath()) {
  try {
    return fs.readFileSync(skillPath, 'utf8')
  } catch {
    return null
  }
}

/**
 * 解析并校验技能。
 * @param {string} markdown
 * @param {{path?: string, file?: string}} [origin]
 * @returns {{name: string, description: string, whenToUse: string|undefined, content: string, dir: string, path: string}}
 */
export function parseSkill(markdown, origin = {}) {
  const { data, body } = parseFrontmatter(markdown)
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name) {
    fail(
      CODES.SECTION_UNKNOWN,
      t('skill.missing_name'),
      t('skill.missing_name.hint'),
    )
  }
  if (!SKILL_NAME_RE.test(name)) {
    fail(CODES.SECTION_UNKNOWN, t('skill.invalid_name', { name }))
  }
  const description = typeof data.description === 'string' ? data.description.trim() : ''
  if (!description) {
    fail(
      CODES.SECTION_UNKNOWN,
      t('skill.missing_description', { name }),
      t('skill.missing_description.hint'),
    )
  }
  const whenToUse = typeof data.whenToUse === 'string' ? data.whenToUse.trim() : undefined
  const file = origin.path ?? origin.file ?? defaultSkillPath()
  return {
    name,
    description,
    whenToUse,
    content: body,
    dir: path.dirname(file),
    path: file,
  }
}

/**
 * 读取一个技能；读不到返回 null，不抛（装载期不该因为技能文件失败）。
 * @param {string} [skillPath]
 * @returns {object|null}
 */
export function loadSkill(skillPath = defaultSkillPath()) {
  const markdown = readSkillMarkdown(skillPath)
  if (markdown === null) return null
  try {
    return parseSkill(markdown, { path: skillPath })
  } catch {
    return null
  }
}

/**
 * 拼 `ctx.skills.register` 要的对象。
 * @param {{name: string, description: string, whenToUse?: string, content: string, dir: string}} skill
 * @param {{version?: string}} [options]
 * @returns {object}
 */
export function skillRegistration(skill, options = {}) {
  /** @type {Record<string, unknown>} */
  const registration = {
    name: skill.name,
    description: skill.description,
    content: skill.content,
    source: 'runtime',
    resourceBase: { kind: 'directory', path: skill.dir },
    metadata: { plugin: 'dsh-self-study', version: options.version ?? '2.0.0' },
  }
  if (skill.whenToUse) registration.whenToUse = skill.whenToUse
  return registration
}

/**
 * 读 package.json 里的版本号（读不到就返回 undefined，不抛）。
 * @returns {string|undefined}
 */
export function packageVersion() {
  try {
    const raw = fs.readFileSync(path.join(packageRoot(), 'package.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return typeof parsed.version === 'string' ? parsed.version : undefined
  } catch {
    return undefined
  }
}

/**
 * 组装好的注册对象；技能文件缺失返回 null。
 * @param {string} [skillPath]
 * @returns {object|null}
 */
export function buildSkillRegistration(skillPath = defaultSkillPath()) {
  const skill = loadSkill(skillPath)
  if (!skill) return null
  return skillRegistration(skill, { version: packageVersion() })
}

export { StudyError }

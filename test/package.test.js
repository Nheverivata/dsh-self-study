import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createStudyTools, inject, name, PLANNED_TOOLS, TOOL_NAMES, apply } from '../index.js'
import { cleanup, freshRoot, storeAt } from './_fixture.js'
import { CODES } from '../lib/schema.js'

const packageDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const readJson = relative => JSON.parse(fs.readFileSync(path.join(packageDir, relative), 'utf8'))

test('package.json is a host-only bundle patch with no runtime dependencies', () => {
  const pkg = readJson('package.json')
  assert.equal(pkg.name, 'dsh-self-study')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, 'index.js')
  assert.equal(pkg.icon, './icon.svg')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dependencies, undefined, 'no runtime dependencies')
  assert.equal(pkg.devDependencies, undefined, 'no dev dependencies either')

  for (const key of ['.', './package.json', './locale/*.json', './icon', './client']) {
    assert.equal(typeof pkg.exports[key], 'string', `exports["${key}"] is declared`)
  }
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.dsh.client.platform, 'web', 'the web card needs a web client bundle')
  assert.ok(pkg.files.includes('index.js'))
  assert.ok(pkg.files.includes('lib'))
  assert.ok(fs.existsSync(path.join(packageDir, 'icon.svg')))
  assert.ok(fs.existsSync(path.join(packageDir, 'locale/zh.json')))
  assert.ok(fs.existsSync(path.join(packageDir, 'locale/en.json')))
})

test('cordis.patch.yml inserts one row named dsh-self-study', () => {
  const yml = fs.readFileSync(path.join(packageDir, 'cordis.patch.yml'), 'utf8')
  assert.match(yml, /- insert:/)
  assert.match(yml, /id: study/)
  assert.match(yml, /name: dsh-self-study/)
  assert.match(yml, /config:/)
  assert.match(yml, /root:/)
})

test('the entry exports the documented surface and registers the shipped tools', async t => {
  const root = freshRoot('pkg-apply')
  t.after(() => cleanup(root))
  assert.equal(name, 'study')
  // `skills` is optional on purpose (review S1): the tool surface must load on a
  // host without the skill service.
  assert.deepEqual(inject, ['tools'])
  assert.equal(typeof apply, 'function')

  const registered = []
  const ctx = {
    tools: { register: def => { registered.push(def); return () => {} } },
    effect: (callback, label) => { assert.equal(typeof label, 'string'); callback() },
  }
  await apply(ctx, { root })
  assert.deepEqual(registered.map(def => def.name), [
    'study_curriculum',
    'study_status',
    'study_session',
    'study_quiz',
    'study_review',
    'study_materials',
    'study_map',
  ])
  assert.deepEqual(TOOL_NAMES, [
    'study_curriculum',
    'study_status',
    'study_session',
    'study_quiz',
    'study_review',
    'study_materials',
    'study_map',
  ])
  assert.deepEqual(PLANNED_TOOLS, [], 'every planned tool now ships')
  assert.equal(fs.existsSync(root), false, 'apply() reads nothing and creates nothing')
})

test('apply registers the bundled skill when the host has a skills service', async t => {
  const root = freshRoot('pkg-skill')
  t.after(() => cleanup(root))
  const skills = []
  const ctx = {
    tools: { register: () => () => {} },
    effect: callback => callback(),
    get: service => (service === 'skills' ? { register: entry => { skills.push(entry); return () => {} } } : undefined),
  }
  await apply(ctx, { root })
  assert.equal(skills.length, 1, 'one skill registered')
  const skill = skills[0]
  assert.equal(skill.name, 'self-study')
  assert.match(skill.description, /一次学一小段/)
  assert.match(skill.whenToUse, /继续学/)
  assert.match(skill.content, /# self-study/)
  assert.equal(skill.source, 'runtime')
  assert.deepEqual(skill.resourceBase.kind, 'directory')
  assert.match(skill.resourceBase.path.replace(/\\/g, '/'), /skills\/self-study$/)
  assert.equal(skill.metadata.plugin, 'dsh-self-study')

  // 宿主没有技能服务时，工具照常注册，技能静默跳过。
  const tools = []
  const bare = { tools: { register: def => { tools.push(def); return () => {} } }, effect: callback => callback() }
  await apply(bare, { root })
  assert.equal(tools.length, 7)
})

test('every tool definition satisfies the host shape rules', async t => {
  const root = freshRoot('pkg-shape')
  t.after(() => cleanup(root))
  const tools = createStudyTools(storeAt(root))
  assert.equal(tools.length, 7)

  const ALLOWED = new Set(['type', 'enum', 'const', 'required', 'properties', 'additionalProperties', 'items', 'oneOf', 'description', 'title', 'default', 'examples'])
  /** @param {any} node @param {string} at */
  const walkSchema = (node, at) => {
    for (const key of Object.keys(node)) assert.ok(ALLOWED.has(key), `${at} has unsupported key ${key}`)
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, `${at} must close its object`)
    }
    for (const [key, child] of Object.entries(node.properties ?? {})) walkSchema(child, `${at}.${key}`)
    if (node.items) walkSchema(node.items, `${at}[]`)
  }

  for (const tool of tools) {
    assert.match(tool.name, /^study_[a-z]+$/)
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 10)
    assert.equal(tool.parameters.type, 'object')
    assert.equal(
      tool.parameters.additionalProperties,
      false,
      `${tool.name}: root parameters must close the object so an unknown key like overwrite is rejected`,
    )
    walkSchema(tool.parameters, 'parameters')
    assert.ok(Array.isArray(tool.parameters.required))
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.output.schema.required.includes('text'), true)
    assert.deepEqual(tool.output.render({}, { text: 'hi' }), [{ type: 'text', text: 'hi' }])
  }

  const status = tools.find(tool => tool.name === 'study_status')
  assert.deepEqual(status.parameters.required, ['section'])
  const curriculum = tools.find(tool => tool.name === 'study_curriculum')
  // S4: `validate` may run across every subject, so `subject` is conditional.
  assert.deepEqual(curriculum.parameters.required, ['action', 'subject'])
  assert.match(curriculum.parameters.properties.subject.description, /除 validate/)
})

test('execute returns text and data, and lets StudyError through', async t => {
  const root = freshRoot('pkg-exec')
  t.after(() => cleanup(root))
  const store = storeAt(root)
  const tools = createStudyTools(store)
  const curriculum = tools.find(tool => tool.name === 'study_curriculum')
  const status = tools.find(tool => tool.name === 'study_status')
  const exec = { signal: { aborted: false } }

  const proposal = await curriculum.execute({ action: 'scaffold', subject: 'logic', title: '逻辑学', tone: 'peer' }, exec)
  assert.equal(typeof proposal.text, 'string')
  assert.match(proposal.text, /现在什么都没写/)
  assert.equal(proposal.action, 'scaffold')

  await assert.rejects(
    () => curriculum.execute({ action: 'scaffold', subject: 'logic', title: '逻辑学', confirmed: true }, exec),
    error => error.code === CODES.TONE_UNKNOWN,
  )

  const overview = await status.execute({ section: 'overview' }, exec)
  assert.match(overview.text, /上次停在哪/)
  assert.equal(Object.prototype.hasOwnProperty.call(overview, 'action'), false, 'status has no action key')
  assert.equal(typeof overview.data, 'object')
})

test('the library imports nothing it cannot resolve inside the plugin', () => {
  const libDir = path.join(packageDir, 'lib')
  const files = [path.join(packageDir, 'index.js'), ...fs.readdirSync(libDir).map(file => path.join(libDir, file))]
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    const specifiers = [...text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map(match => match[1])
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('node:'),
        `${path.basename(file)} imports a bare specifier: ${specifier}`,
      )
    }
    assert.equal(/from '\.\.\/index\.js'/.test(text), false, `${path.basename(file)} must not import index.js`)
  }
})

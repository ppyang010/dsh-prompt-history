import './register-source.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><body><main id="root"></main></body>', { url: 'http://localhost' })
for (const name of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Node', 'navigator']) {
  Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { Simulate } = await import('react-dom/test-utils')
const { TemplatesAction, installTemplateStyle } = await import('../src/client/TemplatesAction.tsx')
const { bindRootContext } = await import('../src/client/sessionCtx.ts')
const { getTemplates, quickPromptLibrary, saveTemplate, removeTemplate } = await import('../src/client/templateLibrary.ts')
const { setTranslator } = await import('../src/client/i18n.ts')
const { zh } = await import('../src/client/locales.ts')
setTranslator(key => zh[key] ?? key)

const body = '请定位边界条件\n\n保留原始换行与完整正文。'
const quickButton = () => document.querySelector('button[aria-label="快捷发送"]')
const panel = () => document.querySelector('[role="dialog"]')
const sendButtons = () => [...panel().querySelectorAll('.dsh-ph-tpl-send')]
const filter = () => panel().querySelector('.dsh-ph-tpl-filter')
const accepted = { ok: true, value: { accepted: true } }

function setup(t, prompt) {
  const root = createRoot(document.querySelector('#root'))
  const calls = []
  const props = {
    draft: '尚未提交的草稿', phase: 'plain',
    actions: {
      setDraft: () => assert.fail('快捷发送不得改写草稿'),
      insertText: () => assert.fail('快捷发送不得插入草稿'),
      submit: () => assert.fail('快捷发送不得提交现有草稿、附件或引用'),
    },
  }
  bindRootContext({ get: name => name === 'sessions' ? {
    using: (sessionId, { source }, run) => {
      assert.equal(source, 'dsh-prompt-history.quick-send')
      return run({ binding: { session: { prompt: (...args) => {
        const request = { sessionId, args }
        calls.push(request)
        return prompt(request)
      } } } })
    },
  } : undefined })
  const template = saveTemplate(null, '模板库条目', '仅插入草稿')
  quickPromptLibrary.save(null, '代码审查', body)
  quickPromptLibrary.save(null, '讲人话', '请用简洁中文解释。')
  const render = (sessionId, values = {}) => act(() => root.render(createElement(TemplatesAction, { ...props, ...values, key: sessionId, sessionId })))
  render('session-original')
  t.after(() => {
    act(() => root.unmount())
    removeTemplate(template.id)
    for (const item of quickPromptLibrary.getSnapshot()) quickPromptLibrary.remove(item.id)
  })
  return { calls, render }
}

test('快捷发送按正文筛选，完整正文只提交一次且保持草稿', async t => {
  const { promise, resolve } = Promise.withResolvers()
  const { calls } = setup(t, () => promise)
  act(() => document.querySelector('button[aria-label="提示词模板"]').click())
  assert.match(panel().textContent, /模板库条目/)
  assert.doesNotMatch(panel().textContent, /代码审查/)
  assert.equal(calls.length, 0)
  act(() => quickButton().click())
  assert.equal(panel().getAttribute('aria-label'), '快捷发送')
  assert.equal(document.activeElement, filter())
  act(() => { filter().value = '原始换行'; Simulate.change(filter()) })
  assert.equal(sendButtons().length, 1)
  const [button] = sendButtons()
  assert.equal(button.textContent.trim(), '发送')
  assert.equal(button.getAttribute('aria-label'), '发送「代码审查」')
  const row = button.closest('li')
  act(() => {
    row.querySelector('.dsh-ph-tpl-name').click()
    row.querySelector('.dsh-ph-tpl-preview').click()
    Simulate.keyDown(filter(), { key: 'Enter' })
  })
  assert.equal(calls.length, 0, '点击标题、预览或在筛选框按回车均不发送')
  assert.ok(panel())
  act(() => Simulate.keyDown(filter(), { key: 'Enter', nativeEvent: { isComposing: true } }))
  assert.equal(calls.length, 0, '输入法确认不能触发发送')
  act(() => { sendButtons()[0].click(); sendButtons()[0].click() })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sessionId, 'session-original')
  assert.deepEqual(calls[0].args.slice(0, 3), [[{ type: 'text', text: body }], 'queue', undefined])
  assert.equal(sendButtons()[0].disabled, true)
  await act(async () => resolve(accepted))
  assert.equal(panel(), null)
})

test('失败显示宿主原因，重试复用请求 ID，会话切换关闭旧面板', async t => {
  const { promise, resolve } = Promise.withResolvers()
  let attempt = 0
  const { calls, render } = setup(t, () => ++attempt === 1
    ? Promise.resolve({ ok: false, error: { message: '暂时不能提交' } })
    : promise)
  act(() => quickButton().click())
  await act(async () => sendButtons()[0].click())
  assert.equal(panel().querySelector('[role="alert"]').textContent, '暂时不能提交')
  assert.equal(sendButtons()[0].disabled, false)
  act(() => sendButtons()[0].click())
  assert.equal(calls.length, 2)
  assert.ok(calls[0].args[3])
  assert.equal(calls[0].args[3], calls[1].args[3])
  render('session-other')
  assert.equal(panel(), null)
  act(() => quickButton().click())
  assert.equal(panel().getAttribute('aria-label'), '快捷发送')
  await act(async () => resolve(accepted))
  assert.ok(panel(), '旧会话的回执不能关闭新会话的面板')
  assert.ok(calls.every(call => call.sessionId === 'session-original'))
})

test('管理模式调整顺序、编辑、新建和删除，顺序即时保存且不触发发送', t => {
  const { calls } = setup(t, () => Promise.resolve(accepted))
  const click = (label) => [...panel().querySelectorAll('button')]
    .find(button => button.getAttribute('aria-label') === label || button.textContent === label).click()
  const change = (selector, value) => {
    const input = panel().querySelector(selector)
    input.value = value
    Simulate.change(input)
  }
  act(() => quickButton().click())
  act(() => { filter().value = '边界'; Simulate.change(filter()) })
  assert.equal(sendButtons().length, 1)
  act(() => click(zh['tpl.quickManage']))
  assert.equal(panel().getAttribute('aria-label'), '管理快捷提示词')
  assert.equal(sendButtons().length, 0)
  assert.equal(filter(), null)
  assert.ok(panel().querySelector('button[aria-label="上移 · 代码审查"]').disabled)
  act(() => click('上移 · 讲人话'))
  assert.deepEqual(quickPromptLibrary.getSnapshot().map(item => item.name), ['讲人话', '代码审查'])
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-prompt-history.quick-prompts')).items.map(item => item.name), ['讲人话', '代码审查'])
  act(() => click('下移 · 讲人话'))
  act(() => click(zh['tpl.edit']))
  act(() => change('.dsh-ph-tpl-input', '独立修改'))
  act(() => click(zh['tpl.saveAction']))
  assert.equal(quickPromptLibrary.getSnapshot()[0].name, '独立修改')
  act(() => click(zh['tpl.quickAdd']))
  act(() => change('.dsh-ph-tpl-input', '独立新建'))
  act(() => change('.dsh-ph-tpl-body', '独立正文'))
  act(() => click(zh['tpl.saveAction']))
  assert.deepEqual(quickPromptLibrary.getSnapshot().map(item => item.name), ['独立修改', '讲人话', '独立新建'])
  act(() => click('移到顶部 · 独立新建'))
  const order = ['独立新建', '独立修改', '讲人话']
  assert.deepEqual(quickPromptLibrary.getSnapshot().map(item => item.name), order)
  assert.deepEqual(JSON.parse(localStorage.getItem('dsh-prompt-history.quick-prompts')).items.map(item => item.name), order)
  assert.ok(panel().querySelector('button[aria-label="移到顶部 · 独立新建"]').disabled)
  const editedRow = [...panel().querySelectorAll('li')].find(row => row.textContent.includes('独立修改'))
  act(() => editedRow.querySelector(`button[aria-label="${zh['tpl.delete']}"]`).click())
  assert.ok(panel().querySelector('button[aria-label="下移 · 独立修改"]').disabled)
  act(() => click(zh['tpl.deleteConfirm']))
  act(() => click(zh['tpl.quickDone']))
  assert.deepEqual(sendButtons().map(button => button.closest('li').querySelector('.dsh-ph-tpl-name').textContent), ['独立新建', '讲人话'])
  assert.deepEqual(getTemplates().map(item => item.name), ['模板库条目'])
  assert.equal(calls.length, 0)
})

test('两个列表随按钮上方空间缩放，给窗口顶部留出间距', t => {
  setup(t, () => Promise.resolve(accepted))
  for (const button of [quickButton(), document.querySelector('button[aria-label="提示词模板"]')]) {
    let top = 820
    button.getBoundingClientRect = () => ({ top, right: 600 })
    act(() => button.click())
    assert.match(panel().style.minHeight, /620px/)
    assert.match(panel().style.maxHeight, /860px/)
    top = 400
    act(() => window.dispatchEvent(new window.Event('resize')))
    const inset = window.innerHeight - top + 8 + 12
    assert.ok(panel().style.minHeight.includes(`${inset}px`))
    assert.ok(panel().style.maxHeight.includes(`${inset}px`))
    act(() => button.click())
  }
})

test('模板管理返回原库，预览不提交，插入沿用打开时的光标', t => {
  const { calls, render } = setup(t, () => Promise.resolve(accepted))
  const card = document.createElement('div')
  card.dataset.composerCard = ''
  card.innerHTML = '<textarea></textarea>'
  document.body.append(card)
  t.after(() => card.remove())
  const inserted = []
  let captures = 0
  render('session-original', { actions: {
    captureInsertion: () => ++captures,
    insertText: (...args) => { inserted.push(args); return true },
  } })
  const click = label => act(() => [...panel().querySelectorAll('button')].find(b => b.textContent === label).click())
  act(() => document.querySelector('button[aria-label="提示词模板"]').click())
  assert.equal(panel().querySelector('.dsh-ph-tpl-preview').textContent, '仅插入草稿')
  act(() => panel().querySelector('.dsh-ph-tpl-preview').click())
  assert.deepEqual(inserted, [])
  click('管理')
  assert.equal(panel().getAttribute('aria-label'), '管理提示词模板')
  assert.ok(panel().querySelector('[aria-label="移到顶部 · 模板库条目"]'))
  click('新建')
  assert.equal(panel().querySelector('textarea').value, '尚未提交的草稿')
  click(zh['tpl.cancel'])
  click('完成')
  click('插入')
  assert.deepEqual(inserted, [['仅插入草稿', 1]])
  assert.equal(captures, 1)
  assert.equal(calls.length, 0)
  assert.equal(panel(), null)
})

test('仅初始化一次，刷新后已清空的快捷库不会从模板恢复', async () => {
  localStorage.setItem('dsh-prompt-history.templates', JSON.stringify({
    version: 1, seeded: true, items: [{ id: 'old', name: '原模板', body }],
  }))
  localStorage.removeItem('dsh-prompt-history.quick-prompts')
  const fresh = await import('../src/client/templateLibrary.ts?quick-init')
  fresh.ensureSeeded()
  const [copy] = fresh.quickPromptLibrary.getSnapshot()
  assert.deepEqual(copy, fresh.getTemplates()[0])
  assert.notEqual(copy, fresh.getTemplates()[0])
  fresh.saveTemplate(null, '新增模板', '不会同步到快捷发送')
  fresh.quickPromptLibrary.remove(copy.id)
  const reloaded = await import('../src/client/templateLibrary.ts?quick-reload')
  reloaded.ensureSeeded()
  assert.deepEqual(reloaded.quickPromptLibrary.getSnapshot(), [])
  assert.deepEqual(reloaded.getTemplates().map(item => item.name), ['原模板', '新增模板'])
})

test('重载用新版样式替换残留样式，停用时清理', () => {
  const oldStyle = document.createElement('style')
  oldStyle.id = 'dsh-ph-templates-style'
  document.head.append(oldStyle)
  const dispose = installTemplateStyle()
  const style = document.getElementById(oldStyle.id)
  assert.notEqual(style, oldStyle)
  assert.match(style.textContent, /dsh-ph-tpl-preview\{[^}]*text-overflow:ellipsis/)
  dispose()
  assert.equal(document.getElementById(oldStyle.id), null)
})

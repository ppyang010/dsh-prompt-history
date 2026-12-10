import { test } from 'node:test'
import assert from 'node:assert/strict'
import './register-source.mjs'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<main></main><iframe></iframe>', { url: 'https://dsh.test', pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, Element: dom.window.Element })
const { bindPageNavigation } = await import('../src/client/pageNavigation.ts')
const { setPref } = await import('../src/client/prefs.ts')

function state(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
    set: next => { value = next; for (const fn of listeners) fn() },
  }
}

const flush = () => Promise.resolve()
function mouse(button, target = window.document.querySelector('main')) {
  return ['mousedown', 'mouseup', 'auxclick'].map(type => target.dispatchEvent(
    new window.MouseEvent(type, { button, bubbles: true, cancelable: true }),
  ))
}

test('侧键跨会话、主面板和设置分区往返，重开新页后清除前进记录', async () => {
  const selection = state({ sessionId: 'a' })
  const panelInfo = state({ activePanelId: null })
  const selectPanel = activePanelId => panelInfo.set({ activePanelId })
  const settings = state({ open: false })
  settings.actions = {
    close: () => settings.set({ open: false }),
    openSection: activeId => settings.set({ open: true, activeId }),
  }
  const commands = new Map()
  const services = {
    uiWorkspace: { selection, openSession: sessionId => { selection.set({ sessionId }); selectPanel(null) } },
    layout: { panelInfo, selectPanel },
    shortcuts: { register(command) { commands.set(command.id, command); return () => commands.delete(command.id) } },
  }
  const effects = []
  const ctx = {
    get: name => services[name],
    inject: (_services, install) => install(ctx),
    effect: setup => effects.push(setup()),
    slots: {
      subscribe: () => () => {},
      entries: name => name === 'sidebar.settings' ? [{ options: { store: { create: () => settings } } }]
        : ['general', 'model'].map((id, order) => ({ options: { id, order } })),
    },
  }
  const current = () => [selection.getSnapshot().sessionId, panelInfo.getSnapshot().activePanelId, settings.getSnapshot()]
  bindPageNavigation(ctx)
  try {
    assert.deepEqual(mouse(3), [true, true, true])
    setPref('mousePageNavigation', true)
    selectPanel('plugins')
    await flush()
    settings.set({ open: true })
    await flush()
    settings.actions.openSection('model')
    await flush()
    assert.deepEqual(mouse(3), [false, false, false])
    assert.deepEqual(current(), ['a', 'plugins', { open: true, activeId: 'general' }])
    await flush()
    mouse(3)
    assert.deepEqual(current(), ['a', 'plugins', { open: false }])
    mouse(3)
    assert.deepEqual(current(), ['a', null, { open: false }])
    mouse(4); mouse(4); mouse(4)
    assert.deepEqual(current(), ['a', 'plugins', { open: true, activeId: 'model' }])
    assert.deepEqual(mouse(3, window.document.querySelector('iframe')), [true, true, true])
    assert.equal(settings.getSnapshot().activeId, 'model')
    commands.get('prompt-history.page-back').resolve({ modal: 'settings' }).run()
    assert.equal(settings.getSnapshot().activeId, 'general')
    mouse(3)
    services.uiWorkspace.openSession('b')
    await flush()
    mouse(4)
    assert.deepEqual(current(), ['b', null, { open: false }])
    mouse(3)
    assert.equal(panelInfo.getSnapshot().activePanelId, 'plugins')
    mouse(3)
    assert.deepEqual(current(), ['a', null, { open: false }])
    mouse(4)
    assert.equal(panelInfo.getSnapshot().activePanelId, 'plugins')
    mouse(4)
    assert.deepEqual(current(), ['b', null, { open: false }])
    setPref('mousePageNavigation', false)
    assert.deepEqual(mouse(3), [true, true, true])
  } finally {
    setPref('mousePageNavigation', false)
    for (const dispose of effects.reverse()) dispose()
    dom.window.close()
  }
  assert.equal(commands.size, 0)
})

test('鼠标后退离开会话后，展开对应工作区和更多会话，滚到刚退出的会话', async () => {
  const browser = new JSDOM('<main></main><div role="tree"></div>', { pretendToBeVisual: true })
  const previousWindow = globalThis.window
  const previousElement = globalThis.Element
  const win = browser.window
  Object.assign(globalThis, { window: win, Element: win.Element })
  const selection = state({})
  const panelInfo = state({ activePanelId: null })
  const services = {
    uiWorkspace: { selection, openSession: sessionId => selection.set({ sessionId }), clearMain: () => selection.set({}) },
    workspaces: { list: state({ items: [{ workspaceId: 'work', path: '/work', sessionIds: ['a', 'b'] }] }) },
    layout: { panelInfo, selectPanel: activePanelId => panelInfo.set({ activePanelId }) },
  }
  const effects = []
  const ctx = {
    get: name => services[name],
    inject: (_services, install) => install(ctx),
    effect: setup => effects.push(setup()),
    slots: { subscribe: () => () => {}, entries: () => [] },
  }
  const tree = win.document.querySelector('[role="tree"]')
  const addRow = (key, expanded) => {
    const row = win.document.createElement('button')
    row.dataset.rowKey = key
    if (expanded !== undefined) row.setAttribute('aria-expanded', expanded)
    row.getClientRects = () => [{ width: 50, height: 30 }]
    tree.append(row)
    return row
  }
  const group = addRow('workspace:work', 'false')
  let row
  let scrollCalls = 0
  group.onclick = () => {
    group.setAttribute('aria-expanded', 'true')
    const overflow = addRow('overflow:work', 'false')
    overflow.onclick = () => {
      overflow.setAttribute('aria-expanded', 'true')
      row = addRow('session:a')
      row.scrollIntoView = options => { assert.equal(options.block, 'nearest'); scrollCalls++ }
      row.onclick = () => assert.fail('定位不应重新打开会话')
    }
  }
  const nextFrame = () => new Promise(resolve => win.requestAnimationFrame(resolve))
  setPref('mousePageNavigation', true)
  bindPageNavigation(ctx)
  try {
    services.uiWorkspace.openSession('a')
    await flush()
    services.uiWorkspace.openSession('b')
    await flush()
    mouse(3)
    await nextFrame()
    assert.equal(selection.getSnapshot().sessionId, 'a')
    assert.equal(group.getAttribute('aria-expanded'), 'false')
    mouse(3)
    await nextFrame(); await nextFrame(); await nextFrame()
    assert.deepEqual(selection.getSnapshot(), {})
    assert.equal(scrollCalls, 1)
    assert.equal(row.hasAttribute('data-dsh-ph-returned-session'), true)
    mouse(4)
    assert.equal(selection.getSnapshot().sessionId, 'a')
    assert.equal(row.hasAttribute('data-dsh-ph-returned-session'), false)
    assert.equal(scrollCalls, 1)
  } finally {
    setPref('mousePageNavigation', false)
    for (const dispose of effects.reverse()) dispose()
    Object.assign(globalThis, { window: previousWindow, Element: previousElement })
    win.close()
  }
})

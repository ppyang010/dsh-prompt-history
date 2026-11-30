import { test } from 'node:test'
import assert from 'node:assert/strict'
import './register-source.mjs'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<main></main><iframe></iframe>', { url: 'https://dsh.test' })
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

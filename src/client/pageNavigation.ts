import type { Context } from '@deepseek-ai/cordis'
import { getPrefs, subscribePrefs } from './prefs.ts'
import { T } from './i18n.ts'

interface Snapshot<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}
interface Workspace {
  selection: Snapshot<{ sessionId?: string | null; subagentAddress?: string | null }>
  openSession(target: string): void
}
interface Layout {
  panelInfo: Snapshot<{ activePanelId: string | null }>
  selectPanel(id: string | null): void
}
interface Settings extends Snapshot<{ open: boolean; activeId?: string }> {
  actions: { close(): void; openSection(id: string): void }
}
interface SettingsSlot {
  subscribe(name: string, listener: () => void): () => void
  entries(name: string): readonly { options: { id?: string; order?: number; store?: { create(): Settings } } }[]
}
interface Page {
  panelId: string | null
  session: string | null
  section: string | null
}
type Direction = -1 | 1

// 主面板打开期间，后台会话选择变化不算一次可见跳转。
function samePage(a: Page | undefined, b: Page): boolean {
  return a !== undefined && a.panelId === b.panelId && a.section === b.section
    && (a.panelId !== null || a.session === b.session)
}

export function createPageHistory(read: () => Page, restore: (page: Page) => void) {
  const entries: Page[] = []
  let cursor = -1
  let replaying = false
  function capture(): void {
    if (replaying) return
    const page = read()
    if (samePage(entries[cursor], page)) return
    entries.splice(cursor + 1, entries.length, page)
    if (entries.length > 100) entries.shift()
    cursor = entries.length - 1
  }
  function move(direction: Direction): void {
    capture()
    replaying = true
    try {
      for (let index = cursor + direction; index >= 0 && index < entries.length; index += direction) {
        const page = entries[index]!
        try {
          restore(page)
          if (!samePage(read(), page)) continue
          cursor = index
          return
        } catch { /* 面板或设置分区可能已被卸载，继续找相邻记录。 */ }
      }
    } finally { replaying = false }
  }
  return { capture, move }
}

export function bindMouseNavigation(target: Window, move: (direction: Direction) => void): () => void {
  let held: number | undefined
  let released: number | undefined
  const excluded = (event: MouseEvent): boolean => event.composedPath().some(node =>
    node instanceof Element && node.matches('iframe, webview, [data-sidebar-browser-frame], [aria-modal="true"]:not([data-shortcut-modal="settings"])'))
  const cancel = () => { held = undefined; released = undefined }
  const down = (event: MouseEvent): void => {
    if (event.button !== 3 && event.button !== 4) return
    cancel()
    if (event.defaultPrevented || excluded(event)) return
    event.preventDefault()
    held = event.button
  }
  const up = (event: MouseEvent): void => {
    if (held !== event.button) return
    held = undefined
    if (excluded(event)) return
    event.preventDefault()
    released = event.button
    move(event.button === 3 ? -1 : 1)
  }
  const aux = (event: MouseEvent): void => {
    if (released !== event.button) return
    released = undefined
    event.preventDefault()
  }
  target.addEventListener('mousedown', down, true)
  target.addEventListener('mouseup', up, true)
  target.addEventListener('auxclick', aux, true)
  target.addEventListener('blur', cancel)
  return () => {
    target.removeEventListener('mousedown', down, true)
    target.removeEventListener('mouseup', up, true)
    target.removeEventListener('auxclick', aux, true)
    target.removeEventListener('blur', cancel)
  }
}

export function bindPageNavigation(ctx: Context): void {
  ctx.inject(['uiWorkspace', 'layout', 'slots'], child => {
    const workspace = child.get('uiWorkspace') as Workspace | undefined
    const layout = child.get('layout') as Layout | undefined
    if (!workspace?.selection || !layout?.panelInfo) return
    const slots = child.slots as unknown as SettingsSlot
    let move: ((direction: Direction) => void) | undefined
    child.effect(() => {
      let stop: (() => void) | undefined
      function sync(): void {
        if (!getPrefs().mousePageNavigation) {
          stop?.()
          stop = undefined
          return
        }
        if (stop) return
        let settings: Settings | undefined
        let stopSettings: (() => void) | undefined
        let scheduled = false
        let disposed = false
        const sections = () => [...slots.entries('settings.section')].sort((a, b) => (a.options.order ?? 0) - (b.options.order ?? 0))
        const read = (): Page => {
          const { activePanelId } = layout!.panelInfo.getSnapshot()
          const selected = workspace!.selection.getSnapshot()
          const state = settings?.getSnapshot()
          const rows = state?.open ? sections() : []
          const section = rows.find(row => row.options.id === state?.activeId)?.options.id ?? rows[0]?.options.id ?? null
          return { panelId: activePanelId, session: activePanelId === null ? selected?.subagentAddress || selected?.sessionId || null : null, section }
        }
        const history = createPageHistory(read, page => {
          if (page.section !== null && (!settings || !sections().some(row => row.options.id === page.section))) {
            throw new Error('设置分区已不可用')
          }
          const current = read()
          if (page.panelId === null && page.session !== null && page.session !== current.session) workspace!.openSession(page.session)
          if (page.panelId !== layout!.panelInfo.getSnapshot().activePanelId) layout!.selectPanel(page.panelId)
          if (page.section !== null) settings!.actions.openSection(page.section)
          else if (settings?.getSnapshot().open) settings.actions.close()
        })
        function schedule(): void {
          if (scheduled) return
          scheduled = true
          queueMicrotask(() => { scheduled = false; if (!disposed) history.capture() })
        }
        const attachSettings = () => {
          // 当前宿主的 sidebar.settings 注册共享同一个窗口级 store 实例。
          const next = slots.entries('sidebar.settings')[0]?.options.store?.create()
          if (next === settings) return
          stopSettings?.()
          settings = next
          stopSettings = next?.subscribe(schedule)
          schedule()
        }
        const offSlot = slots.subscribe('sidebar.settings', attachSettings)
        const offSections = slots.subscribe('settings.section', schedule)
        attachSettings()
        history.capture()
        const offWorkspace = workspace!.selection.subscribe(schedule)
        const offLayout = layout!.panelInfo.subscribe(schedule)
        const offMouse = bindMouseNavigation(window, history.move)
        move = history.move
        stop = () => {
          disposed = true
          move = undefined
          offSlot()
          offSections()
          stopSettings?.()
          offWorkspace()
          offLayout()
          offMouse()
        }
      }
      sync()
      const unsubscribe = subscribePrefs(sync)
      return () => { unsubscribe(); stop?.() }
    }, 'dsh-prompt-history: page navigation')
    child.inject(['shortcuts'], shortcutCtx => {
      const shortcuts = shortcutCtx.get('shortcuts') as { register(command: {
        id: string; label(): string; defaults: {}; regions: string[]; modals: string[]
        resolve(context: { modal: string | null }): { status: 'handled'; run(): void } | { status: 'blocked'; reason: string }
      }): () => void } | undefined
      if (!shortcuts) return
      shortcutCtx.effect(() => {
        const disposers = ([-1, 1] as const).map(direction => shortcuts.register({
          id: direction === -1 ? 'prompt-history.page-back' : 'prompt-history.page-forward',
          label: () => T(direction === -1 ? 'navigation.back' : 'navigation.forward'),
          defaults: {}, regions: ['page', 'editable'], modals: ['settings'],
          resolve: ({ modal }) => {
            const navigate = move
            if (!navigate || (modal !== null && modal !== 'settings')) return { status: 'blocked', reason: 'unavailable' }
            return { status: 'handled', run: () => navigate(direction) }
          },
        }))
        return () => { for (const dispose of disposers) dispose() }
      }, 'dsh-prompt-history: page navigation shortcuts')
    })
  })
}

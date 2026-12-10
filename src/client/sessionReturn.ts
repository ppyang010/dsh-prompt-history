export interface WorkspaceList {
  items: readonly { workspaceId: string; path: string; sessionIds: readonly string[] }[]
  archivedSessionIds?: readonly string[]
}

const highlight = 'data-dsh-ph-returned-session'

function folderPath(path: string): string {
  const normalized = /^[a-z]:[/\\]|^\\\\/i.test(path) ? path.replaceAll('\\', '/') : path
  return normalized.replace(/\/+$/, '')
}

/** 在原生侧栏中定位会话。等待分组展开或列表重绘，离开目标页立即取消。 */
export function revealReturnedSession(
  target: Window,
  sessionId: string,
  readWorkspaces: () => WorkspaceList | undefined,
  stillOnPage: () => boolean,
  openSidebar?: () => void,
): () => void {
  const { document } = target
  const clicked = new WeakMap<HTMLElement, string>()
  let frame: number | undefined
  let timeout: number | undefined
  let highlighted: HTMLElement | undefined
  let sidebarOpened = false

  function stopWatching(): void {
    observer.disconnect()
    if (frame !== undefined) target.cancelAnimationFrame(frame)
    if (timeout !== undefined) target.clearTimeout(timeout)
  }

  function dispose(): void {
    stopWatching()
    highlighted?.removeAttribute(highlight)
  }

  function reveal(): void {
    frame = undefined
    if (!stillOnPage()) { dispose(); return }
    const snapshot = readWorkspaces()
    if (snapshot?.archivedSessionIds?.includes(sessionId)) { dispose(); return }
    if (document.querySelector('[data-sidebar-collapsed]')) {
      if (!sidebarOpened && openSidebar) { sidebarOpened = true; openSidebar() }
      return
    }
    const rows = new Map([...document.querySelectorAll<HTMLElement>('[role="tree"] [data-row-key]')]
      .filter(row => row.getClientRects().length > 0 && !row.closest('[inert], [hidden], [aria-hidden="true"]'))
      .map(row => [row.dataset.rowKey, row]))
    const row = rows.get(`session:${sessionId}`)
    if (row) {
      stopWatching()
      row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      row.setAttribute(highlight, '')
      highlighted = row
      timeout = target.setTimeout(dispose, 1800)
      return
    }

    if (!snapshot) return
    const owner = snapshot.items.find(workspace => workspace.sessionIds.includes(sessionId))
    const key = owner?.workspaceId ?? ''
    let group = rows.get(`workspace:${key}`)
    if (!group && owner) {
      const path = folderPath(owner.path)
      // 树形布局可能先折叠了祖先。逐层展开实际存在的分组。
      const ancestors = snapshot.items.filter(workspace => workspace !== owner && path.startsWith(`${folderPath(workspace.path)}/`))
        .sort((left, right) => right.path.length - left.path.length)
      group = ancestors.map(workspace => rows.get(`workspace:${workspace.workspaceId}`)).find(row => row !== undefined)
    }
    const overflow = rows.get(`overflow:${key}`)
    const control = group?.getAttribute('aria-expanded') === 'false' ? group
      : overflow?.getAttribute('aria-expanded') === 'false' ? overflow : undefined
    if (!control) return
    const state = control.textContent ?? ''
    if (clicked.get(control) !== state) { clicked.set(control, state); control.click() }
  }

  function schedule(): void {
    if (frame === undefined) frame = target.requestAnimationFrame(reveal)
  }

  const observer = new (document.defaultView!.MutationObserver)(schedule)
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded', 'aria-hidden', 'inert', 'data-sidebar-collapsed', 'data-row-key', 'hidden'], characterData: true })
  timeout = target.setTimeout(dispose, 3000)
  schedule()
  return dispose
}

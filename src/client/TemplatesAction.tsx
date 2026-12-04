/**
 * The prompt-template button and its floating panel.
 *
 * A 📋 button sits next to the ✨ enhancement action in the composer's input
 * slot. Clicking it opens a panel anchored to the button: the saved templates,
 * a filter, and one click to write a template's body into the composer at the
 * caret. New templates come from the current draft, so saving is "type it,
 * then keep it" rather than a separate editor.
 *
 * Insertion goes through the same host capability the prediction and the quote
 * marks use (`captureInsertion()` + `insertText()`), with `setDraft` as the
 * fallback for older hosts. Row mousedown is prevented so the composer keeps
 * focus and its caret: without that, clicking a row would collapse the
 * selection before the span is captured and every insertion would land at the
 * end of the draft.
 *
 * The panel carries `role="dialog"`, which is also how `occlusion.ts` learns to
 * make the plugin's own ghost overlays yield under it — the panel never has
 * prediction text bleeding across its rows.
 *
 * @module dsh-prompt-history/client/TemplatesAction
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { getPrefs, subscribePrefs } from './prefs.ts'
import { T } from './i18n.ts'
import { editorHost, focusEditor, setEditorCaret } from './editor.ts'
import { rootContextOrNull } from './sessionCtx.ts'
import {
  BODY_MAX, NAME_MAX, quickPromptLibrary, templateLibrary,
  type PromptTemplate,
} from './templateLibrary.ts'

/** The composer action face this component needs (the rest is ignored). */
interface ComposerWriter {
  /** Capture the insertion span at the moment of the click. */
  readonly captureInsertion?: () => unknown
  /** Write text at a captured span; true when the span mapped. */
  readonly insertText?: (text: string, span: unknown) => boolean
  /** Replace the whole draft (older hosts). */
  readonly setDraft?: (text: string) => void
}

/** Props of the template entry, mirroring the composer slot's share. */
export interface TemplatesActionProps {
  /** The live draft, read when a template is saved from it. */
  readonly draft: string
  /** Composer phase; a sending composer cannot take an insertion. */
  readonly phase: string
  /** The composer's public action face, narrowed inside `insertBody`. */
  readonly actions: unknown
  /** Session id: the panel closes on a session switch. */
  readonly sessionId?: string
  readonly removed?: boolean
}

type PanelMode = 'insert' | 'send' | 'manage'

type PromptReceipt = { ok: true; value: { accepted: true } } | { ok: false; error: { message?: string } }
interface NativeSessions {
  using(id: string, options: { source: string }, run: (reference: {
    binding: { session: { prompt(content: { type: 'text'; text: string }[], mode: 'queue', signal: undefined, requestId: string): Promise<PromptReceipt> } }
  }) => Promise<PromptReceipt>): Promise<PromptReceipt>
}

// 发送期间切换会话再切回来，也不能重复提交同一会话的模板请求。
const sendingSessions = new Set<string>()

/** The inline editor state: `id === null` means "new template". */
interface EditDraft {
  readonly id: string | null
  readonly name: string
  readonly body: string
}

const STYLE_ID = 'dsh-ph-templates-style'

/** 重新加载插件时替换旧样式，停用后随插件卸载。 */
export function installTemplateStyle(): () => void {
  document.getElementById(STYLE_ID)?.remove()
  const tag = document.createElement('style')
  tag.id = STYLE_ID
  tag.textContent = [
    '.dsh-ph-tpl-btn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;',
    'border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);',
    'font-size:14px;line-height:1;cursor:pointer;padding:0;transition:background .15s,color .15s;}',
    '.dsh-ph-tpl-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
    '.dsh-ph-tpl-btn:disabled{opacity:.4;cursor:default;}',
    '.dsh-ph-tpl-panel{position:fixed;z-index:2147483000;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;',
    'max-height:min(60vh,520px);padding:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;',
    'background:var(--dsw-alias-bg-layer-1);box-shadow:0 8px 28px rgba(0,0,0,.25);}',
    '.dsh-ph-tpl-head{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);}',
    '.dsh-ph-tpl-head span{flex:1;}',
    '.dsh-ph-tpl-count{font-size:11px;font-weight:400;color:var(--dsw-alias-label-tertiary);}',
    '.dsh-ph-tpl-close{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:16px;line-height:1;padding:2px 4px;}',
    '.dsh-ph-tpl-filter{height:26px;box-sizing:border-box;padding:0 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);',
    'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;}',
    '.dsh-ph-tpl-list{flex:1 1 auto;min-height:0;overflow-y:auto;margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:2px;}',
    '.dsh-ph-tpl-row{display:flex;align-items:center;gap:6px;padding:5px 6px;border-radius:6px;cursor:pointer;}',
    '.dsh-ph-tpl-row:hover,.dsh-ph-tpl-row--active{background:var(--dsw-alias-bg-layer-2);}',
    '.dsh-ph-tpl-name{flex:1 1 auto;min-width:0;font-size:12.5px;color:var(--dsw-alias-label-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.dsh-ph-tpl-actions{display:flex;gap:2px;opacity:0;flex:0 0 auto;}',
    '.dsh-ph-tpl-row:hover .dsh-ph-tpl-actions,.dsh-ph-tpl-row--active .dsh-ph-tpl-actions{opacity:1;}',
    '.dsh-ph-tpl-icon{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:12px;line-height:1;padding:2px 4px;border-radius:4px;}',
    '.dsh-ph-tpl-icon:hover{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);}',
    '.dsh-ph-tpl-empty{margin:0;padding:8px 4px;font-size:12px;color:var(--dsw-alias-label-tertiary);}',
    '.dsh-ph-tpl-foot{display:flex;gap:6px;align-items:center;border-top:1px solid var(--dsw-alias-border-l1);padding-top:8px;}',
    '.dsh-ph-tpl-foot span{flex:1;font-size:11px;color:var(--dsw-alias-label-tertiary);}',
    '.dsh-ph-tpl-act{height:26px;padding:0 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:transparent;',
    'color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer;}',
    '.dsh-ph-tpl-act:not(.dsh-ph-tpl-act--primary):hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);}',
    '.dsh-ph-tpl-act:disabled{opacity:.4;cursor:default;}',
    '.dsh-ph-tpl-act.dsh-ph-tpl-act--primary{background:var(--dsw-alias-label-primary,#202733);color:var(--dsw-alias-bg-layer-1,#fff);border-color:transparent;}',
    '.dsh-ph-tpl-act.dsh-ph-tpl-act--primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-label-primary,#202733) 86%,var(--dsw-alias-bg-layer-1,#fff));}',
    '.dsh-ph-tpl-edit{display:flex;flex-direction:column;gap:6px;min-height:0;}',
    '.dsh-ph-tpl-input,.dsh-ph-tpl-body{width:100%;box-sizing:border-box;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);',
    'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;padding:6px 8px;}',
    '.dsh-ph-tpl-body{min-height:96px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;}',
    '.dsh-ph-tpl-hint{font-size:11px;color:var(--dsw-alias-label-tertiary);}',
    '.dsh-ph-tpl-panel--quick .dsh-ph-tpl-list{gap:0;}',
    '.dsh-ph-tpl-panel--quick .dsh-ph-tpl-filter{min-height:30px;}',
    '.dsh-ph-tpl-quick-item{display:flex;align-items:center;gap:2px;min-width:0;flex:none;padding:2px 0;}',
    '.dsh-ph-tpl-quick-item+.dsh-ph-tpl-quick-item{border-top:1px solid var(--dsw-alias-border-l1,#e8eaed);}',
    '.dsh-ph-tpl-panel--quick button.dsh-ph-tpl-sendrow,.dsh-ph-tpl-panel--quick .dsh-ph-tpl-actions button{all:unset;box-sizing:border-box;cursor:pointer;}',
    '.dsh-ph-tpl-panel--quick button.dsh-ph-tpl-sendrow{display:flex;align-items:center;gap:8px;flex:1;min-width:0;min-height:44px;padding:5px 8px;border-radius:6px;text-align:start;}',
    '.dsh-ph-tpl-panel--quick button.dsh-ph-tpl-sendrow:hover,.dsh-ph-tpl-panel--quick button.dsh-ph-tpl-row--active{background:var(--dsw-alias-bg-layer-2,#f4f5f6);}',
    '.dsh-ph-tpl-panel--quick button.dsh-ph-tpl-sendrow:disabled,.dsh-ph-tpl-panel--quick button.dsh-ph-tpl-icon:disabled{opacity:.5;cursor:default;}',
    '.dsh-ph-tpl-panel--quick button.dsh-ph-tpl-sendrow:focus-visible,.dsh-ph-tpl-panel--quick .dsh-ph-tpl-actions button:focus-visible{outline:2px solid var(--dsw-static-blue-900,#3662ec);outline-offset:-2px;}',
    '.dsh-ph-tpl-summary{display:flex;flex:1;min-width:0;flex-direction:column;gap:2px;}',
    '.dsh-ph-tpl-summary .dsh-ph-tpl-name{font-size:13px;font-weight:600;line-height:17px;}',
    '.dsh-ph-tpl-preview{font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary,#606775);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.dsh-ph-tpl-sendicon{flex:none;color:var(--dsw-alias-label-secondary,#606775);font-size:15px;}',
    '.dsh-ph-tpl-quick-item--manage{min-height:44px;padding-inline:8px 2px;}',
    '.dsh-ph-tpl-quick-item--manage .dsh-ph-tpl-actions{opacity:1;}',
    '.dsh-ph-tpl-panel--quick .dsh-ph-tpl-actions button{display:grid;place-items:center;width:28px;height:30px;border-radius:6px;font-size:13px;color:var(--dsw-alias-label-secondary,#606775);}',
    '.dsh-ph-tpl-panel--quick .dsh-ph-tpl-actions button:hover{background:var(--dsw-alias-bg-layer-2,#f4f5f6);}',
    '.dsh-ph-tpl-error{margin:0;font-size:12px;color:var(--dsw-alias-label-danger,#b42318);overflow-wrap:anywhere;}',
  ].join('')
  document.head.appendChild(tag)
  return () => { tag.remove() }
}

/** An insertion span captured while the composer still owned the caret. */
interface CapturedSpan {
  /** Whatever `captureInsertion()` returned. */
  readonly span: unknown
  /** The draft at capture time: a changed draft makes the span stale. */
  readonly draft: string
}

/**
 * Write a template body into the composer.
 *
 * Prefers the host's own insertion (keeps undo history and reference chips
 * intact); falls back to a draft write parked at the end for older hosts.
 *
 * `captured` is the span taken when the panel opened, while the composer still
 * owned the caret — the panel itself takes focus (so Enter edits the panel
 * instead of sending the message), which is exactly why the span has to be
 * snapshotted up front rather than read at click time.
 *
 * @param props - the composer facts captured by the caller.
 * @param body - the text to insert.
 * @param captured - the span snapshot, or null when none could be taken.
 * @returns whether anything was written.
 */
function insertBody(props: TemplatesActionProps, body: string, captured: CapturedSpan | null): boolean {
  const host = editorHost()
  if (host === null) return false
  const writer = props.actions as ComposerWriter
  if (captured !== null && captured.draft === props.draft && typeof writer.insertText === 'function') {
    try {
      if (writer.insertText(body, captured.span) === true) { focusEditor(host); return true }
    } catch { /* stale span: fall through to a fresh capture */ }
  }
  // Focus first: a focused host reports its live caret and Lexical restores the
  // last selection on focus, so a fresh span lands where the user was typing.
  focusEditor(host)
  if (typeof writer.captureInsertion === 'function' && typeof writer.insertText === 'function') {
    try {
      if (writer.insertText(body, writer.captureInsertion()) === true) return true
    } catch { /* host refused the span: fall through to a draft write */ }
  }
  const next = props.draft === '' ? body : `${props.draft}\n\n${body}`
  writer.setDraft?.(next)
  setEditorCaret(host, next.length)
  return true
}

/**
 * The 📋 button and its panel.
 * @param props - draft, phase, composer actions and session id.
 * @returns the button, plus a portal panel while open.
 */
export function TemplatesAction(props: TemplatesActionProps): JSX.Element | null {
  const prefs = useSyncExternalStore(subscribePrefs, getPrefs)
  const [mode, setMode] = useState<PanelMode | null>(null)
  const open = mode !== null
  const managing = mode === 'manage'
  const quick = managing || mode === 'send'
  const library = quick ? quickPromptLibrary : templateLibrary
  const templates = useSyncExternalStore(library.subscribe, library.getSnapshot)
  const [query, setQuery] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const requestRef = useRef<{ id: string; body: string; requestId: string } | null>(null)
  const [active, setActive] = useState(0)
  const [editing, setEditing] = useState<EditDraft | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const sendButtonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const doneRef = useRef<HTMLButtonElement>(null)
  const editingOpen = editing !== null
  // Span snapshot taken at open time, while the composer still owned the caret.
  const spanRef = useRef<CapturedSpan | null>(null)
  // State, not a ref: the first paint with `open` happens before the button can
  // be measured, so the measurement must trigger one more render.
  const [anchor, setAnchor] = useState({ bottom: 140, right: 24 })

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (needle === '') return templates
    return templates.filter((entry) => `${entry.name}\n${entry.body}`.toLowerCase().includes(needle))
  }, [templates, query])

  // Selection stays inside the filtered list as it shrinks.
  useEffect(() => {
    setActive((current) => (filtered.length === 0 ? 0 : Math.min(current, filtered.length - 1)))
  }, [filtered.length])

  /** Anchor the panel above the button, right-aligned to it. */
  const place = useCallback((): void => {
    const trigger = quick ? sendButtonRef.current : buttonRef.current
    const rect = trigger?.getBoundingClientRect()
    if (rect === undefined) return
    const next = {
      bottom: Math.max(12, window.innerHeight - rect.top + 8),
      right: Math.max(12, window.innerWidth - rect.right),
    }
    // Only re-render when the measurement actually moved.
    setAnchor((current) => (current.bottom === next.bottom && current.right === next.right ? current : next))
  }, [quick])

  /** 关闭面板后把焦点交还当前输入框。 */
  const close = useCallback((): void => {
    setMode(null)
    if (buttonRef.current === null) return
    const host = editorHost()
    if (host !== null) focusEditor(host)
  }, [])

  // Focusing the filter on open keeps Enter/↑/↓ inside the panel: with the
  // composer still focused, Enter would send the message instead of inserting.
  useEffect(() => {
    if (!open) return
    if (editingOpen) nameRef.current?.focus()
    else if (managing) doneRef.current?.focus()
    else filterRef.current?.focus()
  }, [open, mode, editingOpen, managing])

  useEffect(() => {
    if (!open) return
    place()
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('resize', place) }
  }, [open, place])

  // Escape closes (dropping an edit first); an outside pointer press closes too.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (event.isComposing) return
      event.stopPropagation()
      if (sending) return
      if (editing !== null) { setEditing(null); return }
      if (confirming !== null) { setConfirming(null); return }
      close()
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (panelRef.current?.contains(target) === true) return
      if (buttonRef.current?.contains(target) === true || sendButtonRef.current?.contains(target) === true) return
      if (!sending) setMode(null)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open, editing, confirming, sending, close])

  const canInsert = props.phase !== 'submitting' && props.phase !== 'adjudicating'
  const canSend = canInsert && !!props.sessionId && !props.removed

  async function send(template: PromptTemplate): Promise<void> {
    const id = props.sessionId
    if (!canSend || !id || !template.body.trim()) return
    if (sendingSessions.has(id)) {
      setSendError(T('tpl.quickSending'))
      return
    }
    sendingSessions.add(id)
    setSending(true)
    setSendError('')
    try {
      const sessions = rootContextOrNull()?.get('sessions') as NativeSessions | undefined
      if (typeof sessions?.using !== 'function') throw new Error(T('tpl.quickUnavailable'))
      // 同一模板重试沿用原请求 ID，避免回执丢失时重复发送。
      const prior = requestRef.current
      const requestId = prior?.id === template.id && prior.body === template.body ? prior.requestId : crypto.randomUUID()
      requestRef.current = { id: template.id, body: template.body, requestId }
      const result = await sessions.using(id, { source: 'dsh-prompt-history.quick-send' }, ({ binding }) =>
        binding.session.prompt([{ type: 'text', text: template.body }], 'queue', undefined, requestId))
      if (!result.ok) throw new Error(result.error.message || T('tpl.quickFailed'))
      if (result.value.accepted !== true) throw new Error(T('tpl.quickFailed'))
      requestRef.current = null
      if (panelRef.current?.contains(document.activeElement)) close()
      else setMode(null)
    } catch (error) {
      setSendError(error instanceof Error && error.message ? error.message : T('tpl.quickFailed'))
    } finally {
      sendingSessions.delete(id)
      setSending(false)
    }
  }

  const choose = (template: PromptTemplate): void => {
    if (managing) return
    if (quick) { void send(template); return }
    if (canInsert && insertBody(props, template.body, spanRef.current)) setMode(null)
  }

  const startNew = useCallback((): void => {
    setEditing({ id: null, name: '', body: props.draft })
    setConfirming(null)
  }, [props.draft])

  const commit = useCallback((): void => {
    if (editing === null) return
    const saved = library.save(editing.id, editing.name, editing.body)
    if (saved === null) return
    setEditing(null)
    if (quick) { setQuery(''); setActive(0) }
  }, [editing, library, quick])

  function toggle(next: PanelMode): void {
    if (mode === next) { close(); return }
    if (next === 'insert') {
      // 在筛选框接管焦点前取得插入位置。
      const writer = props.actions as ComposerWriter
      let span: unknown = null
      try { span = writer.captureInsertion?.() ?? null } catch { /* 宿主可能不支持捕获插入位置。 */ }
      spanRef.current = span === null ? null : { span, draft: props.draft }
    }
    setMode(next)
    setQuery('')
    setActive(0)
    setEditing(null)
    setConfirming(null)
    setSendError('')
  }

  if (!prefs.promptTemplates) return null
  const title = T(managing ? 'tpl.quickManageTitle' : quick ? 'tpl.quickTitle' : 'tpl.title')

  const button = (
    <button
      ref={buttonRef}
      type="button"
      className="dsh-ph-tpl-btn"
      title={T('tpl.title')}
      aria-label={T('tpl.title')}
      aria-haspopup="dialog"
      aria-expanded={mode === 'insert'}
      disabled={!canInsert || sending}
      onClick={() => { toggle('insert') }}
    >
      📋
    </button>
  )

  const sendButton = (
    <button ref={sendButtonRef} type="button" className="dsh-ph-tpl-btn"
      title={T('tpl.quickTitle')} aria-label={T('tpl.quickTitle')} aria-haspopup="dialog"
      aria-expanded={quick} disabled={!canSend || sending}
      onClick={() => { if (quick) close(); else toggle('send') }}>
      <span aria-hidden="true">⚡</span>
    </button>
  )

  function rowActions(template: PromptTemplate, index: number) {
    const deleting = confirming === template.id
    return (
      <span className="dsh-ph-tpl-actions">
        {managing && ([
          { direction: 'top', text: 'tpl.quickTop', icon: '⤒', disabled: index === 0 },
          { direction: -1, text: 'tpl.quickUp', icon: '↑', disabled: index === 0 },
          { direction: 1, text: 'tpl.quickDown', icon: '↓', disabled: index === templates.length - 1 },
        ] as const).map(({ direction, text, icon, disabled }) => {
          const label = T(text)
          return <button key={direction} type="button" className="dsh-ph-tpl-icon" title={label}
            aria-label={`${label} · ${template.name}`} disabled={confirming !== null || disabled}
            onClick={(event) => {
              const list = event.currentTarget.closest('ul')
              library.move(template.id, direction)
              if (direction === 'top' && list) list.scrollTop = 0
            }}>
            {icon}
          </button>
        })}
        <button type="button" className="dsh-ph-tpl-icon"
          title={T(deleting ? 'tpl.deleteConfirm' : 'tpl.edit')}
          aria-label={T(deleting ? 'tpl.deleteConfirm' : 'tpl.edit')} disabled={sending}
          onClick={(event) => {
            event.stopPropagation()
            if (deleting) library.remove(template.id)
            else setEditing({ id: template.id, name: template.name, body: template.body })
            setConfirming(null)
          }}>{deleting ? '✓' : '✎'}</button>
        <button type="button" className="dsh-ph-tpl-icon"
          title={T(deleting ? 'tpl.cancel' : 'tpl.delete')}
          aria-label={T(deleting ? 'tpl.cancel' : 'tpl.delete')} disabled={sending}
          onClick={(event) => {
            event.stopPropagation()
            setConfirming(deleting ? null : template.id)
          }}>{deleting ? '↩' : '×'}</button>
      </span>
    )
  }

  const list = (
    <ul className="dsh-ph-tpl-list" role="list">
      {filtered.length === 0 && <li className="dsh-ph-tpl-empty">{T(templates.length ? 'tpl.noMatch' : quick ? 'tpl.quickEmpty' : 'tpl.empty')}</li>}
      {filtered.map((template, index) => {
        const selected = index === active
        const isConfirming = confirming === template.id
        const summary = quick && (
          <span className="dsh-ph-tpl-summary" title={template.body}>
            <span className="dsh-ph-tpl-name">{template.name}</span>
            <span className="dsh-ph-tpl-preview">{template.body || T('tpl.quickEmptyBody')}</span>
          </span>
        )
        if (managing) return (
          <li key={template.id} className="dsh-ph-tpl-quick-item dsh-ph-tpl-quick-item--manage">
            {summary}
            {rowActions(template, index)}
          </li>
        )
        if (quick) return (
          <li key={template.id} className="dsh-ph-tpl-quick-item">
            <button type="button" className={`dsh-ph-tpl-sendrow${selected ? ' dsh-ph-tpl-row--active' : ''}`}
              title={template.body || T('tpl.quickEmptyBody')}
              aria-label={T('tpl.quickRow').replace('{name}', () => template.name)}
              disabled={!canSend || sending || !template.body.trim()}
              onMouseEnter={() => { setActive(index) }} onClick={() => { choose(template) }}>
              {summary}
              <span className="dsh-ph-tpl-sendicon" aria-hidden="true">↗</span>
            </button>
          </li>
        )
        return (
          <li key={template.id} className={`dsh-ph-tpl-row${selected ? ' dsh-ph-tpl-row--active' : ''}`}
            onMouseDown={(event) => { event.preventDefault() }}
            onMouseEnter={() => { setActive(index) }}
            onClick={() => { if (!isConfirming) choose(template) }}>
            <span className="dsh-ph-tpl-name" title={template.body}>{template.name}</span>
            {rowActions(template, index)}
          </li>
        )
      })}
    </ul>
  )

  const editor = editing !== null
    ? (
      <div className="dsh-ph-tpl-edit">
        <input
          ref={nameRef}
          className="dsh-ph-tpl-input"
          value={editing.name}
          maxLength={NAME_MAX}
          placeholder={T('tpl.namePlaceholder')}
          aria-label={T('tpl.namePlaceholder')}
          onChange={(event) => { setEditing({ ...editing, name: event.target.value }) }}
        />
        <textarea
          className="dsh-ph-tpl-body"
          value={editing.body}
          maxLength={BODY_MAX}
          placeholder={T(quick ? 'tpl.quickBody' : 'tpl.bodyPlaceholder')}
          aria-label={T(quick ? 'tpl.quickBody' : 'tpl.bodyPlaceholder')}
          onChange={(event) => { setEditing({ ...editing, body: event.target.value }) }}
        />
        <div className="dsh-ph-tpl-foot">
          <span>{T(quick ? 'tpl.quickLibraryHint' : 'tpl.bodyHint')}</span>
          <button type="button" className="dsh-ph-tpl-act" onClick={() => { setEditing(null) }}>{T('tpl.cancel')}</button>
          <button type="button" className="dsh-ph-tpl-act dsh-ph-tpl-act--primary" onClick={commit}>{T('tpl.saveAction')}</button>
        </div>
      </div>
    )
    : null

  const panel = open && typeof document !== 'undefined'
    ? createPortal(
      <div
        ref={panelRef}
        className={`dsh-ph-tpl-panel${quick ? ' dsh-ph-tpl-panel--quick' : ''}`}
        style={{
          bottom: anchor.bottom,
          right: anchor.right,
          width: 360,
          maxWidth: 'calc(100vw - 24px)',
        }}
        role="dialog"
        aria-label={title}
        aria-busy={sending}
        onKeyDown={(event) => {
          if (managing || editing !== null || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (mode === 'send' && event.target !== filterRef.current) return
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setActive((current) => (filtered.length === 0 ? 0 : (current + 1) % filtered.length))
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setActive((current) => (filtered.length === 0 ? 0 : (current - 1 + filtered.length) % filtered.length))
          } else if (event.key === 'Enter') {
            const target = filtered[active]
            if (target !== undefined) {
              event.preventDefault()
              if (mode !== 'send' || !event.repeat) choose(target)
            }
          }
        }}
      >
        <div className="dsh-ph-tpl-head">
          <span>{title}</span>
          <span className="dsh-ph-tpl-count">{T('tpl.count').replace('{n}', String(filtered.length))}</span>
          <button type="button" className="dsh-ph-tpl-close" aria-label={T('tpl.close')} disabled={sending} onClick={close}>×</button>
        </div>
        {editor ?? (
          <>
            {!managing && <input
              ref={filterRef}
              className="dsh-ph-tpl-filter"
              value={query}
              placeholder={T(quick ? 'tpl.quickFilter' : 'tpl.filter')}
              aria-label={T(quick ? 'tpl.quickFilter' : 'tpl.filter')}
              onChange={(event) => { setQuery(event.target.value); setActive(0) }}
            />}
            {list}
            {managing ? (
              <div className="dsh-ph-tpl-foot">
                <span>{T('tpl.quickOrderHint')}</span>
                <button className="dsh-ph-tpl-act" type="button" onClick={startNew}>{T('tpl.quickAdd')}</button>
                <button className="dsh-ph-tpl-act dsh-ph-tpl-act--primary" type="button" ref={doneRef} onClick={() => { toggle('send') }}>{T('tpl.quickDone')}</button>
              </div>
            ) : quick ? (
              <>
                {sendError && <p role="alert" className="dsh-ph-tpl-error">{sendError}</p>}
                <div className="dsh-ph-tpl-foot">
                  <span role="status">{T(sending ? 'tpl.quickSending' : 'tpl.quickHint')}</span>
                  <button className="dsh-ph-tpl-act" type="button" disabled={sending} onClick={() => { toggle('manage') }}>{T('tpl.quickManage')}</button>
                </div>
              </>
            ) : (
              <div className="dsh-ph-tpl-foot">
                <span>{T('tpl.saveHint')}</span>
                <button
                  type="button"
                  className="dsh-ph-tpl-act dsh-ph-tpl-act--primary"
                  disabled={props.draft.trim() === '' || !canInsert}
                  title={props.draft.trim() === '' ? T('tpl.noDraft') : T('tpl.saveCurrent')}
                  onClick={startNew}
                >
                  {T('tpl.saveCurrent')}
                </button>
              </div>
            )}
          </>
        )}
      </div>,
      document.body,
    )
    : null

  return <>{sendButton}{button}{panel}</>
}

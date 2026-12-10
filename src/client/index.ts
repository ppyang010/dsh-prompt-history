/**
 * Prompt-history plugin, browser half: the composer entry (bash-like history,
 * copy modes, right-click paste, selection quote — see InputHistory.tsx) plus
 * a settings section with user toggles, internationalized (zh/en follows the
 * DSH app locale).
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Type-only: pulls the Context merge (ctx.slots) from the renderer service.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
// Type-only: pulls the ui-conversation SlotMap merge (the input.right entry)
// and the session standard kit members used by the component.
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
// Type-only: pulls the ui-settings SlotMap merge (the settings.section entry).
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { InputHistory } from './InputHistory.tsx'
import { SettingsSection } from './SettingsSection.tsx'
import { NS, en, zh } from './locales.ts'
import { setTranslator, T } from './i18n.ts'
import { createBridge, mountContribution, setActiveBridge } from './suggest.ts'
import { hideSuggestion, installSuggestStyle, showPending, showSuggestion } from './suggestOverlay.ts'
import { hideGhost, showGhost } from './ghost.ts'
import { bindSideChat } from './sideChat.tsx'
import { bindRootContext } from './sessionCtx.ts'
import { bindQuoteNotes, installQuoteSubmissionBridge } from './quoteMarks.tsx'
import { ensureSeeded } from './templateLibrary.ts'
import { installTemplateStyle } from './TemplatesAction.tsx'
import { bindNativeSelectionMenu } from './NativeSelectionMenu.tsx'
import { bindAnswerQuote } from './AnswerQuoteAction.tsx'
import { bindPageNavigation } from './pageNavigation.ts'

/** Required services: the slot registry, the locale service. */
export const inject = ['slots', 'locale']

/** One-time style tag for the settings section (theme tokens adapt to light/dark). */
const SETTINGS_CSS = [
  '.dsh-ph-settings{padding:4px 2px;}',
  '[data-dsh-ph-returned-session]{background-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#5378e8) 15%,transparent)!important;box-shadow:inset 0 0 0 1px var(--dsw-alias-state-business-primary,#5378e8);}',
  'body:has([data-ph-sidenote-menu]) .dsh-ph-native-menu:not([data-ph-sidenote-menu] .dsh-ph-native-menu){display:none!important;}',
  '[data-ph-sidenote-menu] .dsh-ph-native-menu{border:none;box-shadow:none;padding:0;background:transparent;}',
  '.dsh-ph-native-menu{display:flex;align-items:center;flex-wrap:wrap;gap:2px;padding:4px;max-width:calc(100vw - 24px);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base,#fff));color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-panel,0 4px 16px #0003);isolation:isolate;}',
  '.dsh-ph-native-menu button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;border:0;border-radius:8px;padding:5px 10px;background:transparent;color:inherit;font:var(--dsw-font-xs-13,13px sans-serif);white-space:nowrap;cursor:pointer;box-shadow:none;}',
  '.dsh-ph-native-menu button:hover,.dsh-ph-native-menu button:focus-visible{background:var(--dsw-alias-interactive-bg-hover);}',
  '.dsh-ph-native-menu button:disabled{opacity:.5;cursor:default;}',
  '.dsh-ph-native-menu [role=status]{max-width:260px;padding:4px 8px;font-size:12px;}',
  'button.dsh-ph-answer-quote{all:unset;box-sizing:border-box;display:inline-grid;place-items:center;flex:none;width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));border-radius:var(--dsw-radius-sm,6px);color:var(--dsw-alias-label-tertiary);font-size:calc(17px + var(--dsh-content-font-delta,0px));line-height:1;cursor:pointer;}',
  'button.dsh-ph-answer-quote:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);}',
  'button.dsh-ph-answer-quote:focus-visible{outline:2px solid var(--dsw-static-blue-900,#3662ec);outline-offset:-2px;}',
  '.dsh-ph-title{margin:0 0 10px;font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);}',
  '.dsh-ph-row{display:flex;align-items:flex-start;gap:8px;margin:8px 0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary);cursor:pointer;}',
  '.dsh-ph-row input{margin-top:3px;accent-color:var(--dsw-static-blue-900);}',
  '.dsh-ph-fork-badge{display:inline-block;margin-inline-start:4px;padding:0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:500;line-height:16px;white-space:nowrap;}',
  '.dsh-ph-row input[type=number]{width:4.5em;margin-top:0;flex:0 0 auto;}',
  '.dsh-ph-note{margin:10px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary);}',
  '.dsh-ph-group{margin:8px 0 4px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);}',
  // Header-fixed / list-scrollable: the list is a flex child with min-height:0
  // so it shrinks to the remaining panel height; each item is flex-shrink:0 so
  // entries NEVER compress when the list overflows — the excess simply scrolls
  // (overflow-y:auto), keeping every row's height, font and line-height intact.
  // Uniform directory rows: fixed 28px height, leading index column, and a
  // single-line ellipsis label (standard text-overflow — no line-clamp, which
  // Chromium 148 renders unreliably). Rows are therefore all exactly the same
  // compact height no matter the message length; the FULL text shows in the
  // hover tooltip, so shortening the preview loses nothing. No inter-row gap:
  // the entries stack as one tight directory (hover highlights the row).
  '.dsh-ph-button{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:4px 12px;font-size:12px;line-height:1.4;cursor:pointer;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);}',
  '.dsh-ph-button:hover{background:var(--dsw-alias-bg-layer-3);}',
  '.dsh-ph-sidechat{display:flex;flex-direction:column;height:100%;min-height:0;gap:8px;padding:10px;}',
  '.dsh-ph-sidechat-strip{display:flex;gap:6px;flex-wrap:wrap;flex:0 0 auto;}',
  '.dsh-ph-sidechat-chip{border:1px solid var(--dsw-alias-border-l1);border-radius:999px;padding:2px 10px;font-size:12px;cursor:pointer;background:transparent;color:var(--dsw-alias-label-secondary);}',
  '.dsh-ph-sidechat-chip--on{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);}',
  '.dsh-ph-sidechat-log{flex:1 1 auto;min-height:0;overflow-y:auto;border-radius:8px;border:1px dashed var(--dsw-alias-border-l1);padding:10px;}',
  '.dsh-ph-sidechat-empty{margin:0;font-size:12px;color:var(--dsw-alias-label-tertiary);}',
  '.dsh-ph-sidechat-chipLabel{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:0;}',
  '.dsh-ph-sidechat-chipClose{border:0;background:transparent;color:inherit;cursor:pointer;opacity:.6;font-size:12px;padding:0 0 0 6px;}',
  '.dsh-ph-sidechat-chipClose:hover{opacity:1;}',
  '.dsh-ph-sidechat-row{display:flex;gap:8px;padding:6px 2px;border-bottom:1px solid var(--dsw-alias-border-l1);}',
  '.dsh-ph-sidechat-row:last-child{border-bottom:0;}',
  '.dsh-ph-sidechat-role{flex:0 0 62px;font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:var(--dsw-alias-label-tertiary);}',
  '.dsh-ph-sidechat-text{flex:1 1 auto;min-width:0;white-space:pre-wrap;word-break:break-word;font-size:12px;color:var(--dsw-alias-label-primary);}',
  '.dsh-ph-sidechat-row--tool .dsh-ph-sidechat-text{color:var(--dsw-alias-label-secondary);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;}',
  '.dsh-ph-sidechat-row--user .dsh-ph-sidechat-text{color:var(--dsw-alias-label-primary);}',
  '.dsh-ph-sidechat-compose{display:flex;gap:6px;align-items:flex-end;flex:0 0 auto;}',
  '.dsh-ph-guard{flex:0 0 auto;border-radius:6px;padding:6px 8px;font-size:11px;line-height:1.5;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);}',
  '.dsh-ph-guard--clash{background:color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);color:var(--dsw-alias-label-primary);}',
  '.dsh-ph-guardList{margin:4px 0 0;padding-left:16px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;}',
  '.dsh-ph-sidechat-head{display:flex;gap:4px;justify-content:flex-end;flex:0 0 auto;}',
  '.dsh-ph-iconButton{border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;border-radius:4px;font-size:12px;line-height:1;padding:3px 6px;}',
  '.dsh-ph-iconButton:hover{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);}',
  '.dsh-ph-sidechat-title{display:inline-flex;align-items:center;gap:4px;}',
  '.dsh-ph-sidechat-badge{display:inline-flex;align-items:center;justify-content:center;min-width:15px;height:15px;padding:0 4px;border-radius:999px;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-layer-2);font-size:10px;font-weight:600;line-height:1;}',
  '.dsh-ph-sidechat-running{font-size:10px;opacity:.7;}',
  '.dsh-ph-panelComposer{display:flex;flex-direction:column;gap:4px;flex:1 1 auto;min-width:0;}',
  '.dsh-ph-panelHint{font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
  '.dsh-ph-panelHintText{color:var(--dsw-alias-label-secondary);}',
  '.dsh-ph-sidechat-input{flex:1 1 auto;min-width:0;resize:vertical;border-radius:6px;border:1px solid var(--dsw-alias-border-l1);',
  'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:12px system-ui,sans-serif;padding:6px 8px;}',
].join('')

/**
 * Client plugin body: register the dictionaries, the composer input-history
 * entry, and the settings section (locale-aware label). Declarations live in
 * other packages whose apply order is unconstrained — slots.inject waits on
 * each declaration and retires the contribution with this plugin's fiber.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const style = document.createElement('style')
  // data-plugin-css (not data-plugin): the theme/skin system also tags style
  // elements with the bundle's package name, so a query on data-plugin would
  // be ambiguous.
  style.dataset.pluginCss = 'dsh-ph-settings'
  style.textContent = SETTINGS_CSS
  document.head.appendChild(style)

  // Dictionaries + the vanilla-DOM translator (toolbar/pills/overlay).
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-prompt-history: dictionaries')
  setTranslator(ctx.locale.bind(NS))
  // 模板与快捷库各自只初始化一次，默认内容使用当前应用语言。
  ensureSeeded()
  ctx.effect(installTemplateStyle, 'dsh-prompt-history: template styles')

  // Keep the root context so component code (which has no ctx) can reach the
  // sessions service; it is resolved lazily per call because it appears only
  // after the host connection.
  bindRootContext(ctx)
  // Quote marks need the same root context: the transcript pill registers its
  // user-text rule and node renderer on uiConversation + slots, and both live
  // outside React's tree.
  bindQuoteNotes(ctx)
  ctx.effect(installQuoteSubmissionBridge, 'dsh-prompt-history: quote submission bridge')
  bindNativeSelectionMenu(ctx)
  bindAnswerQuote(ctx)
  bindPageNavigation(ctx)
  // Style first: the suggestion overlay hides the composer's own placeholder.
  installSuggestStyle()

  // Test seam: the E2E suite opts in through localStorage so the overlay
  // regressions (stray ghost over typed text, ghost above a covering popup,
  // geometry after a layout change) can be exercised deterministically without a
  // model round-trip. Only the harness sets this key; users never get a global.
  try {
    if (window.localStorage.getItem('dsh-prompt-history.testSeam') === '1') {
      Reflect.set(window, '__dshPhTest', {
        showSuggestion, showPending, hideSuggestion, showGhost, hideGhost,
        suggestionVisible: (): boolean => document.querySelector('.dsh-ph-suggest') !== null,
        ghostVisible: (): boolean => document.querySelector('.dsh-ph-ghost') !== null,
      })
    }
  } catch { /* storage unavailable: no seam */ }

  // Side chat rides the right sidebar: the toggle decides whether the tab type
  // and its body are registered at all.
  ctx.inject(['sidebarRightTabs', 'sidebarRight', 'slots'], (sideCtx) => {
    bindSideChat(sideCtx)
  })

  // The next-prompt suggestion needs the `remote` service: mount this
  // package's host face from an injected child context, then publish the
  // bridge to the composer entry. Without the service the feature stays off.
  ctx.inject(['remote'], (remoteCtx) => {
    void mountContribution(remoteCtx).then((mounted) => {
      if (!mounted) return
      setActiveBridge(createBridge(remoteCtx))
    })
  })

  // The suggestion bridge needs the `remote` service (mounted from an injected
  // child context) and then its `remote.promptSuggest` namespace service, which
  // only exists after the mount — the second inject waits for exactly that.
  // 左侧插槽位于权限/计划选择之后，增强与模板按钮在此显示。
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
    { name: 'conversation.input.left', id: 'dsh-prompt-history' },
    InputHistory,
  ))
  ctx.slots.inject('settings.section', () => ctx.slots.register(
    {
      name: 'settings.section',
      id: 'dsh-prompt-history',
      order: 60,
      locale: NS,
      label: () => T('settings.nav'),
    },
    SettingsSection,
  ))

}

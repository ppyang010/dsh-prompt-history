import { useRef } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { T } from './i18n.ts'
import { canQuote } from './NativeSelectionMenu.tsx'
import { addNativeQuoteNote } from './nativeQuoteNote.ts'

// 对应宿主回答底栏传入的最终消息 ID。旧版宿主没有此槽时不会挂载按钮。
declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    'conversation.chat.assistant-actions': { kind: 'list'; scope: 'session'; owner: { messageId: string } }
  }
}

interface AnswerBlock {
  readonly kind: string
  readonly text?: string
}

interface ChatNode {
  readonly kind: string
  readonly data?: { closing?: { finalNode: { messageId?: string }; blocks: readonly AnswerBlock[] } | null }
}

interface ConversationReader {
  binding(id: string): {
    target(name: 'chat'): { getSnapshot(): { nodes: { values(): Iterable<ChatNode> } } | undefined } | undefined
  }
}

function readAnswer(ctx: Context, sessionId: string, messageId: string): string {
  const conversation = ctx.get('uiConversation') as ConversationReader | undefined
  try {
    const chat = conversation?.binding(sessionId).target('chat')?.getSnapshot()
    for (const node of chat?.nodes.values() ?? []) {
      if (node.kind !== 'turn-tail') continue
      const closing = node.data?.closing
      if (closing?.finalNode.messageId !== messageId) continue
      // 与宿主该工具栏的复制操作一致，只串接最终回答的 Markdown 文本块。
      return closing.blocks.map(block => block.kind === 'text' ? block.text ?? '' : '').join('')
    }
  } catch { /* 会话已关闭或投影不可用时没有正文可引用。 */ }
  return ''
}

type AnswerQuoteProps = PropsRuntime<'conversation.chat.assistant-actions'> & { readText(messageId: string): string }

function AnswerQuoteAction({ messageId, sessionId, useSession, readText }: AnswerQuoteProps): JSX.Element | null {
  const enabled = useSession((session: unknown) => canQuote(session as Parameters<typeof canQuote>[0]))
  const pending = useRef(false)
  if (!enabled) return null
  const label = T('quote.wholeAnswer')
  return <button type="button" className="dsh-ph-answer-quote" title={label} aria-label={label} onClick={(event) => {
    if (pending.current) return
    const text = readText(messageId)
    if (!text.trim()) return
    pending.current = true
    void addNativeQuoteNote(sessionId, text, event.currentTarget.getBoundingClientRect()).finally(() => { pending.current = false })
  }}><span aria-hidden="true">❞</span></button>
}

export function bindAnswerQuote(ctx: Context): void {
  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'dsh-prompt-history.answer-quote',
    order: 20,
    inject: (sessionId) => ({ readText: (messageId: string) => readAnswer(ctx, sessionId, messageId) }),
  }, AnswerQuoteAction))
}

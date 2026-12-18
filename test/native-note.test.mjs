import './register-source.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
const dom = new JSDOM('<!doctype html><body><pre><code class="language-js">const n = 1</code></pre></body>', { url: 'https://test.local' })
for (const name of ['window', 'document', 'localStorage', 'HTMLElement', 'Element', 'Node', 'NodeFilter', 'DOMRect', 'navigator']) {
  Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true })
}
const { prepareNativeQuoteNote } = await import('../src/client/nativeQuoteNote.ts')
const { quoteEntries } = await import('../src/client/quoteMarks.tsx')
const { setPref } = await import('../src/client/prefs.ts')
const { bindAnswerQuote } = await import('../src/client/AnswerQuoteAction.tsx')
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
globalThis.IS_REACT_ACT_ENVIRONMENT = true

test('笔记保存代码类型与出处快照，清选区后仍可创建', async () => {
  setPref('quoteComment', false)
  const range = document.createRange()
  range.selectNodeContents(document.querySelector('code'))
  document.getSelection().addRange(range)
  const apply = prepareNativeQuoteNote('code-session', 'const n = 1')
  document.getSelection().removeAllRanges()
  await apply()
  const note = quoteEntries('code-session')[0]
  assert.equal(note.text, 'const n = 1')
  assert.equal(note.fence, '```js')
  assert.ok(note.anchor)
})

test('连续引用同一条回复时保留高亮，不主动滚动原文', async () => {
  setPref('quoteComment', false)
  const row = document.createElement('article')
  row.dataset.chatAnchorKey = 'long-answer'
  row.innerHTML = '<p>第一处</p><p>第二处</p>'
  document.body.append(row)
  let scrolls = 0
  row.scrollIntoView = () => { scrolls++ }
  try {
    for (const part of row.children) {
      const range = document.createRange()
      range.selectNodeContents(part)
      document.getSelection().addRange(range)
      const apply = prepareNativeQuoteNote('read-position', part.textContent)
      document.getSelection().removeAllRanges()
      await apply()
      assert.equal(scrolls, 0)
      assert.ok(row.classList.contains('dsh-ph-qflash'))
    }
    assert.deepEqual(quoteEntries('read-position').map(entry => entry.text), ['第一处', '第二处'])
  } finally { row.remove() }
})

test('评论取消不创建笔记，提交保留评论与逐条回应且绑定原会话', async () => {
  setPref('quoteComment', true)
  const cancelled = prepareNativeQuoteNote('cancel-session', '局部原文')()
  const cancelPanel = document.querySelector('textarea').parentElement
  cancelPanel.querySelector('button:not([data-primary])').click()
  await cancelled
  assert.equal(quoteEntries('cancel-session').length, 0)
  const committed = prepareNativeQuoteNote('comment-session', '另一段局部原文')()
  const input = document.querySelector('textarea')
  input.value = '这点需要说明'
  const panel = input.parentElement
  panel.querySelector('input[type=checkbox]').checked = true
  panel.querySelector('button[data-primary]').click()
  await committed
  const note = quoteEntries('comment-session')[0]
  assert.equal(note.text, '另一段局部原文')
  assert.equal(note.comment, '这点需要说明')
  assert.equal(note.perItem, true)
  assert.equal(note.anchor, null)
  assert.equal(quoteEntries('cancel-session').length, 0)
})

test('回答底栏按最终消息 ID 引用完整 Markdown，保留代码块并加入所属会话', async t => {
  setPref('quoteComment', false)
  const sessionId = 'whole-answer-session'
  const markdown = '## 小结\n\n```js\nconst result = 1\n```\n\n'
  const nodes = new Map([
    ['one', { kind: 'turn-tail', data: { closing: { finalNode: { messageId: 'other' }, blocks: [{ kind: 'text', text: '别的回答' }] } } }],
    ['two', { kind: 'turn-tail', data: { closing: { finalNode: { messageId: 'target' }, blocks: [
      { kind: 'reasoning', text: '思考内容' }, { kind: 'text', text: markdown },
      { kind: 'tool-call', text: '工具内容' }, { kind: 'text', text: '保留最后一段。' },
    ] } } }],
  ])
  let slot
  let Action
  bindAnswerQuote({
    slots: {
      inject(name, inject) { assert.equal(name, 'conversation.chat.assistant-actions'); inject() },
      register(spec, component) { slot = spec; Action = component },
    },
    get(name) {
      assert.equal(name, 'uiConversation')
      return { binding(id) {
        assert.equal(id, sessionId)
        return { target(name) { assert.equal(name, 'chat'); return { getSnapshot: () => ({ nodes }) } } }
      } }
    },
  })
  const mount = document.body.appendChild(document.createElement('div'))
  const root = createRoot(mount)
  t.after(() => { act(() => root.unmount()); mount.remove() })
  const render = (messageId, removed = false) => act(() => root.render(createElement(Action, {
    sessionId, messageId, useSession: selector => selector({ removed, subagent: null }), ...slot.inject(sessionId),
  })))
  render('target', true)
  assert.equal(mount.querySelector('button'), null)
  render('missing')
  await act(async () => mount.querySelector('button').click())
  assert.equal(quoteEntries(sessionId).length, 0)
  render('target')
  await act(async () => mount.querySelector('button').click())
  assert.equal(quoteEntries(sessionId).length, 1)
  assert.equal(quoteEntries(sessionId)[0].text, `${markdown}保留最后一段。`)
  assert.equal(quoteEntries(sessionId)[0].fence, null)
})

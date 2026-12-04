/**
 * The prompt-template library: user-saved prompt snippets the composer inserts
 * with one click (the "常用提示词" half of dsh-prompt-history).
 *
 * Storage is localStorage, versioned so a shape change never strands a
 * payload: every read normalizes through one sanitizer, and a payload written
 * by an older build still loads. The list is a tiny observable store — the
 * snapshot keeps its identity until a mutation — so React can subscribe through
 * useSyncExternalStore and event-time readers see the same authoritative value.
 *
 * Nothing here touches the DOM or the composer: insertion lives in
 * TemplatesAction.tsx, this module only owns the data.
 *
 * @module dsh-prompt-history/client/templateLibrary
 */
import { T } from './i18n.ts'
import type { PromptHistoryKey } from './locales.ts'

/** One saved prompt template. */
export interface PromptTemplate {
  /** Stable identity, generated on creation (never reused). */
  readonly id: string
  /** Short display name; the row's only always-visible line. */
  readonly name: string
  /** The text written into the composer when the row is clicked. */
  readonly body: string
}

/** Longest accepted template name. */
export const NAME_MAX = 40
/** Longest accepted template body. */
export const BODY_MAX = 8_000
/** Most templates kept; the oldest is dropped past this. */
export const LIBRARY_CAP = 100

const TEMPLATE_STORAGE_KEY = 'dsh-prompt-history.templates'
const QUICK_STORAGE_KEY = 'dsh-prompt-history.quick-prompts'
/** Stored shape version; bump when the normalization rules change. */
const STORE_VERSION = 1

/**
 * The payload actually persisted. `seeded` records that the starter set was
 * already offered once, so deleting every starter never brings them back.
 */
interface StoredLibrary {
  readonly version: number
  readonly seeded: boolean
  readonly items: readonly unknown[]
}

/** Generate a collision-proof id without depending on crypto.randomUUID. */
function newId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** Trim to a length the panel can render, or '' when the value is unusable. */
function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed
}

/**
 * Normalize one stored entry, dropping anything that cannot render.
 * Ids are regenerated when missing so a hand-edited payload still loads.
 * @param raw - one unknown entry from storage.
 * @returns the template, or null when the entry carries no name and no body.
 */
function sanitize(raw: unknown): PromptTemplate | null {
  if (raw === null || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const name = text(record.name, NAME_MAX)
  const body = text(record.body, BODY_MAX)
  if (name === '' && body === '') return null
  const id = typeof record.id === 'string' && record.id !== '' ? record.id : newId()
  return { id, name: name === '' ? body.slice(0, NAME_MAX) : name, body }
}

/**
 * Read the persisted library (any stored shape).
 * @returns the normalized templates, oldest first, capped.
 */
function load(storageKey: string): { readonly items: readonly PromptTemplate[]; readonly seeded: boolean } {
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw === null) return { items: [], seeded: false }
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object') return { items: [], seeded: false }
    const record = parsed as Partial<StoredLibrary>
    // Tolerate the degenerate shape a draft build may have written: a bare array.
    const source: readonly unknown[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(record.items) ? record.items : []
    const out: PromptTemplate[] = []
    for (const entry of source) {
      const template = sanitize(entry)
      if (template !== null) out.push(template)
      if (out.length >= LIBRARY_CAP) break
    }
    return { items: out, seeded: record.seeded === true }
  } catch {
    // Unreadable payload (private mode, quota, hand-edited JSON): start empty
    // rather than crash the composer.
    return { items: [], seeded: false }
  }
}

function createLibrary(storageKey: string) {
  let { items, seeded } = load(storageKey)
  const listeners = new Set<() => void>()

  function publish(): void {
    try {
      const payload: StoredLibrary = { version: STORE_VERSION, seeded, items }
      localStorage.setItem(storageKey, JSON.stringify(payload))
    } catch { /* 存储不可用时，当前页面仍可使用内存中的记录。 */ }
    for (const fn of [...listeners]) {
      try { fn() } catch { /* 单个订阅者失败时继续通知其他订阅者。 */ }
    }
  }

  return {
    initialize(makeItems: (current: readonly PromptTemplate[]) => readonly PromptTemplate[]): void {
      if (seeded) return
      items = makeItems(items).slice(0, LIBRARY_CAP)
      seeded = true
      publish()
    },
    getSnapshot: () => items,
    subscribe(fn: () => void): () => void {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    save(id: string | null, name: string, body: string): PromptTemplate | null {
      const cleanName = text(name, NAME_MAX)
      const cleanBody = text(body, BODY_MAX)
      if (cleanName === '' && cleanBody === '') return null
      const next = { id: id || newId(), name: cleanName || cleanBody.slice(0, NAME_MAX), body: cleanBody }
      const index = id ? items.findIndex((entry) => entry.id === id) : -1
      if (index === -1) items = [...items, next].slice(-LIBRARY_CAP)
      else items = items.map((entry, position) => position === index ? next : entry)
      publish()
      return next
    },
    move(id: string, direction: 'top' | -1 | 1): void {
      const index = items.findIndex((entry) => entry.id === id)
      const target = direction === 'top' ? 0 : index + direction
      if (index < 0 || target === index || target < 0 || target >= items.length) return
      const next = [...items]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item!)
      items = next
      publish()
    },
    remove(id: string): void {
      const next = items.filter((entry) => entry.id !== id)
      if (next.length === items.length) return
      items = next
      publish()
    },
  }
}

export const templateLibrary = createLibrary(TEMPLATE_STORAGE_KEY)
export const quickPromptLibrary = createLibrary(QUICK_STORAGE_KEY)
export const getTemplates = templateLibrary.getSnapshot
export const subscribeTemplates = templateLibrary.subscribe
export const saveTemplate = templateLibrary.save
export const removeTemplate = templateLibrary.remove

const SEEDS: ReadonlyArray<{ readonly name: PromptHistoryKey; readonly body: PromptHistoryKey }> = [
  { name: 'tpl.seedReview.name', body: 'tpl.seedReview.body' },
  { name: 'tpl.seedExplain.name', body: 'tpl.seedExplain.body' },
  { name: 'tpl.seedTests.name', body: 'tpl.seedTests.body' },
  { name: 'tpl.seedEdge.name', body: 'tpl.seedEdge.body' },
  { name: 'tpl.seedRefactor.name', body: 'tpl.seedRefactor.body' },
]

/** 初始化默认模板，再将当时的模板库复制到快捷发送库一次。 */
export function ensureSeeded(): void {
  templateLibrary.initialize((current) => {
    const out = [...current]
    for (const seed of SEEDS) {
      if (out.length >= LIBRARY_CAP) break
      const name = T(seed.name)
      const body = T(seed.body)
      if (name.startsWith('tpl.') || body.startsWith('tpl.')) continue
      out.push({ id: newId(), name: text(name, NAME_MAX), body: text(body, BODY_MAX) })
    }
    return out
  })
  quickPromptLibrary.initialize(() => getTemplates().map((entry) => ({ ...entry })))
}

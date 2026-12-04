// Multica over HTTP and its realtime socket. Shapes follow the server's handlers
// (server/internal/handler/{issue,inbox,comment}.go, server/internal/realtime/hub.go).
import { t } from './i18n'

export type Session = { server: string; token: string; workspaceId?: string }
type Query = Record<string, string | number | boolean | undefined>

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** Tests shorten these. */
export const timing = { retryMs: 1000, secondMs: 1000, reconnectMs: 2000, requestMs: 30_000 }

/** The largest answer read; the inbox and a page of 100 issues are far below it. */
export const MAX_BODY = 8 << 20

/** The token travels only over https, or plain http to this machine. */
export function safeServer(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
  } catch {
    return false
  }
}

/** Multica ids are UUIDs; nothing else goes into a request path. */
export const isId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

/** One call. Reads retry once on 429, 5xx or a network failure; writes never retry. */
export async function api<T = unknown>(s: Session, method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
  const url = new URL(s.server.replace(/\/+$/, '') + path)
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v))
  const headers: Record<string, string> = { authorization: `Bearer ${s.token}`, accept: 'application/json' }
  if (s.workspaceId) headers['x-workspace-id'] = s.workspaceId
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const body = opts.body === undefined ? undefined : JSON.stringify(opts.body)
  for (let attempt = 0; ; attempt++) {
    const retry = method === 'GET' && attempt === 0
    let res: Response
    try {
      // A redirect is refused, not followed: it could carry the token to another origin or to http.
      res = await fetch(url, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(timing.requestMs) })
    } catch (e) {
      if (retry) {
        await sleep(timing.retryMs)
        continue
      }
      throw new HttpError(0, t.cannotReach(url.host, (e as Error).message))
    }
    if (retry && (res.status === 429 || res.status >= 500)) {
      await sleep(Math.min(Number(res.headers.get('retry-after')) * 1000 || timing.retryMs, 10_000))
      continue
    }
    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
      await res.body?.cancel()
      throw new HttpError(res.status, t.redirected(res.status))
    }
    const text = await readCapped(res)
    if (!res.ok) {
      let msg = text.slice(0, 200)
      try {
        msg = (JSON.parse(text) as { error?: string }).error ?? msg
      } catch {}
      throw new HttpError(res.status, `${res.status} ${msg}`.trim())
    }
    return (text ? JSON.parse(text) : undefined) as T
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function readCapped(res: Response): Promise<string> {
  const dec = new TextDecoder()
  let text = ''
  let size = 0
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength
    // Leaving the loop by a throw cancels the stream.
    if (size > MAX_BODY) throw new HttpError(res.status, t.tooLarge(MAX_BODY >> 20))
    text += dec.decode(chunk, { stream: true })
  }
  return text + dec.decode()
}

/** A list answer, bare or wrapped as `{ [key]: [...] }`. */
export function rows(data: unknown, key: string): Record<string, unknown>[] {
  const list = Array.isArray(data) ? data : (data as Record<string, unknown> | null)?.[key]
  if (!Array.isArray(list)) throw new HttpError(200, t.unexpected(key))
  return list.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null)
const time = (v: unknown) => Date.parse(str(v)) || 0

export type Issue = {
  id: string
  identifier: string
  title: string
  /** The status key, built-in or the workspace's own. */
  status: string
  parentId: string | null
  projectId: string | null
  assignee: string
  labels: { id: string; name: string }[]
  updatedAt: number
}

export function parseIssue(r: Record<string, unknown>): Issue {
  const type = str(r.assignee_type)
  const who = str(r.assignee_id)
  return {
    id: str(r.id),
    identifier: str(r.identifier),
    title: str(r.title),
    status: str(r.status),
    parentId: strOrNull(r.parent_issue_id),
    projectId: strOrNull(r.project_id),
    assignee: type && who ? `${type}:${who}` : '',
    labels: (Array.isArray(r.labels) ? r.labels : []).map((l) => ({ id: str(l?.id), name: str(l?.name) })).filter((l) => l.name),
    updatedAt: time(r.updated_at) || time(r.created_at)
  }
}

export type InboxEvent = {
  id: string
  issueId: string | null
  identifier: string
  title: string
  read: boolean
  at: number
  actor: string
  /** The body in brief (see `digest`). */
  brief: Head
  /** A leading `==label==` verdict of four characters or fewer, else ''. */
  verdict: string
  mention: boolean
  status: string
  projectId: string | null
}

/** `GET /api/inbox`: a bare array of notifications; archived ones are not the inbox. */
export function parseInbox(data: unknown): InboxEvent[] {
  return rows(data, 'items')
    .filter((r) => !r.archived && typeof r.id === 'string')
    .map((r) => ({
      id: str(r.id),
      issueId: strOrNull(r.issue_id),
      identifier: str(r.issue_identifier),
      title: str(r.title),
      read: r.read === true,
      at: time(r.created_at),
      actor: `${str(r.actor_type)}:${str(r.actor_id)}`,
      brief: digest(str(r.body)),
      verdict: /^\s*==([^=\n]{1,4})==/.exec(str(r.body))?.[1].trim() ?? '',
      mention: r.type === 'mentioned',
      status: str(r.issue_status),
      projectId: strOrNull(r.issue_project_id)
    }))
}

/** Markdown down to one plain line. */
export function plain(md: string): string {
  return md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~#>=]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

/** A result in brief: an optional state label and up to three lines that may carry `==mark==` and `**bold**`. */
export type Head = { label: string; lines: string[] }

/** Inline markdown down to what a brief line renders: links to their text, no code ticks, no `*italic*` marks. */
const inline = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`/g, '')
    .replace(/(?<![*\s])\*(?!\*)|(?<!\*)\*(?![*\s])/g, '')
    .replace(/\s+/g, ' ')
    .trim()
/** Up to three sentences; an ASCII period ends one only before a space or the end, so 1.2 stays whole. */
const sentences = (s: string) => (s.match(/.+?(?:[。！？!?]+|\.(?=\s|$)|$)/g) ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 3)

/**
 * The head of a result block: an optional `==state==` line, then `1.` `2.` `3.` lines; or the older
 * shape, a first paragraph of state and/or a bold sentence, one sentence per line. Null otherwise.
 */
/** A description with no result block: its first paragraph of prose, plain, three sentences at most. */
export function excerpt(md: string): Head | null {
  // Skips headings, tables, fences, html, images, lists and rules.
  const para = md.split(/\n\s*\n/).find((p) => /^\s*(?:\*\*|[^\s#|`<!*+-])/.test(p))
  const lines = sentences(plain(para ?? ''))
  return lines.length ? { label: '', lines } : null
}

export function head(md: string): Head | null {
  const text = md.trim()
  const lead = /^==([^=\n]+)==[ \t]*\n?/.exec(text)
  const label = lead?.[1].trim() ?? ''
  const rest = lead ? text.slice(lead[0].length).trim() : text
  const numbered: string[] = []
  for (const line of rest.split('\n')) {
    if (numbered.length === 3 || !new RegExp(`^${numbered.length + 1}[.、)]\\s*\\S`).test(line.trim())) break
    numbered.push(inline(line))
  }
  if (numbered.length) return { label, lines: numbered }
  const para = inline(rest.split(/\n\s*\n/)[0])
  const bold = /^\*\*(.+?)\*\*/.exec(para)
  if (!lead && !bold) return null
  // A bold run over the whole paragraph is the old shape's sentence, not an emphasis worth keeping.
  const body = bold?.[0] === para ? bold[1] : para
  return { label, lines: sentences(body).map((l) => (l.split('**').length % 2 ? l : l.replace(/\*\*/g, ''))) }
}

/**
 * A comment or notification in brief: a conclusion of 25 characters or fewer followed only by up to
 * three bullets; else its head when it opens with one; else its first sentence, cut at 40.
 */
export function digest(md: string): Head {
  const lines = md.split('\n').map((l) => l.trim()).filter(Boolean)
  const rest = lines.slice(1)
  const first = plain(lines[0] ?? '')
  if (first && first.length <= 25 && rest.length && rest.length <= 3 && rest.every((l) => /^[-*•]\s/.test(l))) return { label: '', lines: [first, ...rest.map((l) => `· ${plain(l.slice(1))}`)] }
  const found = head(md)
  if (found) return found
  const all = plain(md)
  const sentence = /^.*?(?:[。！？]|[.!?](?=\s|$))/.exec(all)?.[0] ?? all
  return { label: '', lines: sentence ? [sentence.length > 40 ? `${sentence.slice(0, 40)}…` : sentence] : [] }
}

export type Live = { close(): void }
type Socket = {
  onopen: (() => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send(data: string): void
  close(): void
}
export type SocketCtor = new (url: string) => Socket

/**
 * The realtime channel: `/ws?workspace_id=`, then `{type:"auth"}` with the token as the first
 * frame (personal access tokens are accepted). Reconnects with backoff until closed.
 */
export function openLive(s: Session & { workspaceId: string }, onEvent: (type: string, payload: Record<string, unknown>) => void, onUp: (up: boolean) => void, Ctor: SocketCtor | undefined): Live {
  let closed = false
  let ws: Socket | null = null
  let wait = timing.reconnectMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const connect = () => {
    if (closed || !Ctor) return
    const url = `${s.server.replace(/\/+$/, '').replace(/^http/, 'ws')}/ws?workspace_id=${encodeURIComponent(s.workspaceId)}`
    ws = new Ctor(url)
    ws.onopen = () => ws?.send(JSON.stringify({ type: 'auth', payload: { token: s.token } }))
    ws.onmessage = (e) => {
      let msg: { type?: unknown; payload?: unknown } = {}
      try {
        msg = JSON.parse(String(e.data)) as typeof msg
      } catch {}
      const type = str(msg.type)
      if (type === 'auth_ack') {
        wait = timing.reconnectMs
        onUp(true)
      } else if (type) onEvent(type, (msg.payload ?? {}) as Record<string, unknown>)
    }
    ws.onerror = () => ws?.close()
    ws.onclose = () => {
      onUp(false)
      if (closed) return
      timer = setTimeout(connect, wait)
      wait = Math.min(wait * 2, 120_000)
    }
  }
  connect()
  return {
    close() {
      closed = true
      clearTimeout(timer)
      ws?.close()
    }
  }
}

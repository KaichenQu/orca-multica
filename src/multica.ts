// Multica over HTTP and its realtime socket. Shapes follow the server's handlers
// (server/internal/handler/{issue,inbox,comment}.go, server/internal/realtime/hub.go).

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
export const timing = { retryMs: 1000, secondMs: 1000, reconnectMs: 2000 }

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
      res = await fetch(url, { method, headers, body })
    } catch (e) {
      if (retry) {
        await sleep(timing.retryMs)
        continue
      }
      throw new HttpError(0, `无法连接 ${url.host}：${(e as Error).message}`)
    }
    if (retry && (res.status === 429 || res.status >= 500)) {
      await sleep(Math.min(Number(res.headers.get('retry-after')) * 1000 || timing.retryMs, 10_000))
      continue
    }
    const text = await res.text()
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

/** A list answer, bare or wrapped as `{ [key]: [...] }`. */
export function rows(data: unknown, key: string): Record<string, unknown>[] {
  const list = Array.isArray(data) ? data : (data as Record<string, unknown> | null)?.[key]
  if (!Array.isArray(list)) throw new HttpError(200, `意外的响应：缺少 ${key}`)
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
  summary: string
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
      summary: plain(str(r.body)),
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

/** Every comment the plugin writes is a `/note`: Multica never starts an agent run for one. */
export const noteBody = (text: string) => (/^\s*\/note(\s|$)/i.test(text) ? text.trim() : `/note ${text.trim()}`)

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

// A small Multica API on localhost for the worker tests; shapes as the server's handlers answer.
import { createServer } from 'node:http'

type Raw = Record<string, unknown>
/** What a hand-written answer needs of the response. */
export type Res = { writeHead(status: number, headers?: Record<string, string>): unknown; end(body?: string): unknown }
export type Seen = { method: string; path: string; query: URLSearchParams; body: unknown; headers: Record<string, string> }

export const TOKEN = 'mul_test'
const T0 = Date.parse('2026-11-30T12:00:00Z')

/** Issue ids are UUIDs, as the server issues them. */
export const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** The workspace catalog: the built-ins plus two custom statuses, as `/api/issue-statuses` lists them. */
export const STATUSES = [
  ['backlog', 'Backlog', 'unstarted'],
  ['todo', 'Todo', 'unstarted'],
  ['parked', '搁置', 'unstarted'],
  ['in_progress', 'In Progress', 'started'],
  ['in_review', 'In Review', 'started'],
  ['qa_check', '验收', 'started'],
  ['blocked', 'Blocked', 'started'],
  ['done', 'Done', 'done'],
  ['cancelled', 'Cancelled', 'closed']
].map(([key, name, category]) => ({ key, name, category, archived_at: null }))
const categoryOf = (key: string) => STATUSES.find((s) => s.key === key)?.category ?? ''
/** issuestatus.ParseCategory: a legacy seven-value spelling means its whole lifecycle category. */
const LEGACY: Record<string, string> = { backlog: 'unstarted', todo: 'unstarted', in_progress: 'started', in_review: 'started', blocked: 'started', done: 'done', cancelled: 'closed' }
/** issuestatus.WireCategory: built-ins answer their key; custom statuses a stand-in built-in. */
const WIRE: Record<string, string> = { unstarted: 'todo', started: 'in_progress', done: 'done', closed: 'cancelled' }

export function issue(n: number, over: Raw = {}): Raw {
  const status = String(over.status ?? 'todo')
  return {
    id: uid(n),
    identifier: `ACME-${n}`,
    title: `Issue ${n}`,
    status,
    status_category: LEGACY[status] ? status : WIRE[categoryOf(status)],
    parent_issue_id: null,
    project_id: 'p1',
    assignee_type: 'agent',
    assignee_id: 'a1',
    labels: [],
    description: `Body ${n}`,
    updated_at: new Date(T0 - n * 60_000).toISOString(),
    ...over
  }
}

export function note(of: Raw, minutesAgo: number, over: Raw = {}): Raw {
  return {
    id: `n-${of.id}-${minutesAgo}`,
    issue_id: of.id,
    issue_identifier: of.identifier,
    title: of.title,
    body: `**Update** ${minutesAgo}`,
    read: false,
    archived: false,
    created_at: new Date(T0 - minutesAgo * 60_000).toISOString(),
    issue_status: of.status,
    issue_project_id: of.project_id,
    actor_type: 'agent',
    actor_id: 'a1',
    ...over
  }
}

export async function startServer(data: { issues?: Raw[]; inbox?: Raw[]; workspaces?: Raw[] } = {}) {
  const db = {
    issues: data.issues ?? [],
    inbox: data.inbox ?? [],
    workspaces: data.workspaces ?? [{ id: 'w1', slug: 'acme' }],
    comments: {} as Record<string, Raw[]>,
    seen: [] as Seen[],
    /** Answer this status instead, for requests it matches. */
    fail: null as ((s: Seen) => number | undefined) | null,
    /** Answer after this many milliseconds. */
    delay: null as ((s: Seen) => number) | null,
    /** Answer by hand, for requests it returns true for. */
    raw: null as ((s: Seen, res: Res) => boolean) | null,
    config: { daemon_setup_target: 'self_host', daemon_app_url: 'https://app.example.com/' } as Raw
  }
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const url = new URL(req.url ?? '/', 'http://x')
    const s: Seen = { method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, body: text ? JSON.parse(text) : undefined, headers: req.headers as Record<string, string> }
    db.seen.push(s)
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    await new Promise((r) => setTimeout(r, db.delay?.(s) ?? 0))
    if (db.raw?.(s, res)) return
    const failed = db.fail?.(s)
    if (failed) return send(failed, { error: 'injected' })
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'invalid token' })
    const q = url.searchParams
    const one = /^\/api\/issues\/([^/]+)(\/comments|\/children)?$/.exec(url.pathname)
    const terminal = (i: Raw) => ['done', 'closed'].includes(categoryOf(String(i.status)))
    if (url.pathname === '/api/me') return send(200, { id: 'u1', name: 'Alice' })
    if (url.pathname === '/api/workspaces') return send(200, db.workspaces)
    if (url.pathname === '/api/workspaces/w1/members') return send(200, [{ id: 'm1', user_id: 'u1', name: 'Alice' }])
    if (url.pathname === '/api/agents') return send(200, [{ id: 'a1', name: 'Builder' }])
    if (url.pathname === '/api/labels') return send(200, { labels: [{ id: 'l1', name: 'bug' }] })
    if (url.pathname === '/api/projects') return send(200, { projects: [{ id: 'p1', title: 'Web' }], total: 1 })
    if (url.pathname === '/api/issue-statuses') return send(200, { statuses: STATUSES, total: STATUSES.length })
    if (url.pathname === '/api/config') return send(200, db.config)
    if (url.pathname === '/api/inbox') return send(200, db.inbox)
    const read = /^\/api\/inbox\/([^/]+)\/read$/.exec(url.pathname)
    if (read && req.method === 'POST') {
      // As the server does: the item and every other unread item on its issue.
      const item = db.inbox.find((n) => n.id === decodeURIComponent(read[1]))
      if (!item) return send(404, { error: 'not found' })
      const group = db.inbox.filter((n) => !n.read && (n === item || (item.issue_id && n.issue_id === item.issue_id)))
      for (const n of group) n.read = true
      return send(200, { ...item, count: group.length })
    }
    const unread = /^\/api\/inbox\/([^/]+)\/unread$/.exec(url.pathname)
    if (unread && req.method === 'POST') {
      const item = db.inbox.find((n) => n.id === decodeURIComponent(unread[1]))
      if (!item) return send(404, { error: 'not found' })
      item.read = false
      return send(200, item)
    }
    if (url.pathname === '/api/issues/child-progress') {
      const parents = [...new Set(db.issues.map((i) => i.parent_issue_id).filter(Boolean))]
      const kids = (p: unknown) => db.issues.filter((i) => i.parent_issue_id === p)
      return send(200, { progress: parents.map((p) => ({ parent_issue_id: p, total: kids(p).length, done: kids(p).filter(terminal).length })) })
    }
    if (url.pathname === '/api/issues') {
      const ids = q.get('ids')?.split(',')
      const actors = q.get('assignee_filters')?.split(',').filter(Boolean) ?? []
      const exact = q.get('status')?.split(',')
      const categories = q.get('status_category')?.split(',').map((c) => LEGACY[c] ?? c)
      const list = db.issues.filter(
        (i) =>
          (!ids || ids.includes(String(i.id))) &&
          (!exact || exact.includes(String(i.status))) &&
          (!categories || categories.includes(categoryOf(String(i.status)))) &&
          (!q.get('q') || String(i.title).toLowerCase().includes(q.get('q')!.toLowerCase())) &&
          (!actors.length || actors.includes(`${i.assignee_type}:${i.assignee_id}`))
      )
      return send(200, { issues: list.slice(0, Number(q.get('limit') || 50)), total: list.length })
    }
    const found = one && db.issues.find((i) => i.id === one[1])
    if (!found) return send(404, { error: 'not found' })
    if (one![2] && req.method === 'POST') {
      const c = { id: `c${db.seen.length}`, author_type: 'member', author_id: 'u1', created_at: new Date(T0).toISOString(), ...(s.body as Raw) }
      ;(db.comments[String(found.id)] ??= []).push(c)
      return send(201, c)
    }
    if (one![2] === '/children') return send(200, { issues: db.issues.filter((i) => i.parent_issue_id === found.id) })
    if (one![2]) return send(200, db.comments[String(found.id)] ?? [])
    if (req.method === 'PUT') {
      const b = s.body as Raw
      if (b.status) Object.assign(found, { status: b.status, status_category: issue(0, { status: b.status }).status_category })
      if ('assignee_type' in b) Object.assign(found, { assignee_type: b.assignee_type, assignee_id: b.assignee_id })
    }
    return send(200, found)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as { port: number }
  return Object.assign(db, { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) })
}

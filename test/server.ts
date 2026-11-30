// A small Multica API on localhost for the worker tests; shapes as the server's handlers answer.
import { createServer } from 'node:http'

type Raw = Record<string, unknown>
export type Seen = { method: string; path: string; query: URLSearchParams; body: unknown; headers: Record<string, string> }

export const TOKEN = 'mul_test'
const T0 = Date.parse('2026-11-30T12:00:00Z')

export function issue(n: number, over: Raw = {}): Raw {
  return {
    id: `i${n}`,
    identifier: `ACME-${n}`,
    title: `Issue ${n}`,
    status: 'todo',
    status_category: 'todo',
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
    fail: null as ((s: Seen) => number | undefined) | null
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
    const failed = db.fail?.(s)
    if (failed) return send(failed, { error: 'injected' })
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'invalid token' })
    const q = url.searchParams
    const one = /^\/api\/issues\/([^/]+)(\/comments)?$/.exec(url.pathname)
    if (url.pathname === '/api/me') return send(200, { id: 'u1', name: 'Alice' })
    if (url.pathname === '/api/workspaces') return send(200, db.workspaces)
    if (url.pathname === '/api/workspaces/w1/members') return send(200, [{ id: 'm1', user_id: 'u1', name: 'Alice' }])
    if (url.pathname === '/api/agents') return send(200, [{ id: 'a1', name: 'Builder' }])
    if (url.pathname === '/api/labels') return send(200, { labels: [{ id: 'l1', name: 'bug' }] })
    if (url.pathname === '/api/projects') return send(200, { projects: [{ id: 'p1', title: 'Web' }], total: 1 })
    if (url.pathname === '/api/config') return send(200, { daemon_setup_target: 'self_host', daemon_app_url: 'https://app.example.com/' })
    if (url.pathname === '/api/inbox') return send(200, db.inbox)
    if (url.pathname === '/api/issues') {
      const ids = q.get('ids')?.split(',')
      const actors = q.get('assignee_filters')?.split(',').filter(Boolean) ?? []
      const list = db.issues.filter(
        (i) =>
          (!ids || ids.includes(String(i.id))) &&
          (!q.get('status_category') || i.status_category === q.get('status_category')) &&
          (!q.get('q') || String(i.title).toLowerCase().includes(q.get('q')!.toLowerCase())) &&
          (!actors.length || actors.includes(`${i.assignee_type}:${i.assignee_id}`))
      )
      return send(200, { issues: list.slice(0, Number(q.get('limit') || 50)), total: list.length })
    }
    const found = one && db.issues.find((i) => i.id === one[1])
    if (!found) return send(404, { error: 'not found' })
    if (one![2] && req.method === 'POST') {
      const c = { id: `c${Math.random()}`, author_type: 'member', author_id: 'u1', created_at: new Date(T0).toISOString(), ...(s.body as Raw) }
      ;(db.comments[String(found.id)] ??= []).push(c)
      return send(201, c)
    }
    if (one![2]) return send(200, db.comments[String(found.id)] ?? [])
    if (req.method === 'PUT') {
      const b = s.body as Raw
      Object.assign(found, b.status ? { status: b.status, status_category: b.status } : {}, 'assignee_type' in b ? { assignee_type: b.assignee_type, assignee_id: b.assignee_id } : {})
    }
    return send(200, found)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as { port: number }
  return Object.assign(db, { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) })
}

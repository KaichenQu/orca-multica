// Holds the Multica connection: syncs the inbox (realtime channel first, polling as fallback),
// answers the panel, and keeps the status bar and notifications current.
import { execFile } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import { api, HttpError, noteBody, openLive, parseInbox, parseIssue, rows, type Issue, type Live, type Session, type SocketCtor } from './multica'
import type { Detail, IssueQuery, Listing, Option, Outcome, State } from './protocol'
import { buildTree, inboxItems, issueItems, NO_PROJECT } from './tree'

export const TABS = ['in_review', 'in_progress', 'todo', 'blocked', 'done']
const CLOUD_APP = 'https://multica.ai'
const SNAPSHOT = 'inbox'
const META_TTL_MS = 5 * 60_000
const LIVE_POLL_SEC = 600

/** What the worker reaches outside Orca; tests replace it. */
export const system = {
  platform: process.platform,
  open: (url: string) => new Promise<void>((done, fail) => void execFile('/usr/bin/open', [url], (e) => (e ? fail(e) : done()))),
  Socket: (globalThis as { WebSocket?: SocketCtor }).WebSocket
}

/** Filter field → the `/api/issues` query it becomes. */
const FILTER_QUERY: Record<string, (values: string[]) => Record<string, string | undefined>> = {
  assignee: (v) => ({ assignee_filters: v.filter((x) => x !== 'none').join(','), include_no_assignee: v.includes('none') ? 'true' : undefined }),
  label: (v) => ({ label_ids: v.join(',') })
}

let stop = () => {}
export function deactivate(): void {
  stop()
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const readConfig = async () => {
    const s = await orca.settings.get()
    const text = (k: string, d = '') => (typeof s[k] === 'string' ? (s[k] as string).trim() : d)
    return {
      serverUrl: text('serverUrl') || 'https://api.multica.ai',
      workspace: text('workspace'),
      appUrl: text('appUrl'),
      pollSec: Math.max(20, Number(s.pollIntervalSec) || 60),
      notify: s.notifyInbox !== false
    }
  }
  let cfg = await readConfig()
  let token = await orca.secrets.get('token')
  let session: (Session & { workspaceId: string }) | null = null
  let slug = ''
  let appUrl = ''
  let live: Live | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let soonTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const soon = new Set<'inbox' | 'issues'>()
  const names = new Map<string, string>()
  const projects = new Map<string, string>()
  const issues = new Map<string, Issue>()
  const gone = new Set<string>()
  let issuesAt = 0
  /** Unread inbox keys at the last sync; null until the first sync of a connection. */
  let known: Set<string> | null = null
  const state: State = {
    conn: token ? 'connecting' : 'off',
    message: '',
    user: '',
    workspace: '',
    serverUrl: cfg.serverUrl,
    workspaceSetting: cfg.workspace,
    live: false,
    unread: 0,
    counts: {},
    options: { assignee: [], label: [] },
    canOpenApp: system.platform === 'darwin'
  }
  const snap = (await orca.storage.get(SNAPSHOT)) as { listing: Listing; unread: number } | null
  let inbox: Listing = snap?.listing ?? { sections: [], total: 0, error: null }
  state.unread = snap?.unread ?? 0

  const project = (id: string | null) => (id && projects.get(id)) || NO_PROJECT
  const nameOf = (actor: string) => names.get(actor) ?? ''

  const publish = () => {
    orca.panels.post('state', state)
    const bad = state.conn === 'auth' || state.conn === 'error'
    void orca.host.call('statusBar.update', {
      id: 'inbox',
      text: state.conn === 'off' ? 'Multica 未连接' : `收件箱 ${state.unread}`,
      tone: bad ? 'danger' : 'neutral',
      tooltip: bad ? state.message : '刷新 Multica'
    })
  }
  const fail = (e: unknown) => {
    const auth = e instanceof HttpError && (e.status === 401 || e.status === 403)
    state.conn = auth ? 'auth' : 'error'
    state.message = (e as Error).message
    if (auth) disconnectLive()
    publish()
  }
  const need = () => {
    if (!session) throw new Error(state.message || '未连接 Multica')
    return session
  }
  const disconnectLive = () => {
    live?.close()
    live = null
    session = null
    state.live = false
  }

  async function connect(): Promise<boolean> {
    disconnectLive()
    known = null
    if (!token) {
      state.conn = 'off'
      state.message = ''
      publish()
      return false
    }
    state.conn = 'connecting'
    publish()
    try {
      const base = { server: cfg.serverUrl, token }
      const me = await api<{ name?: string; email?: string }>(base, 'GET', '/api/me')
      const spaces = rows(await api(base, 'GET', '/api/workspaces'), 'workspaces')
      const want = cfg.workspace.toLowerCase()
      const slugs = spaces.map((w) => String(w.slug)).join('、')
      const ws = want ? spaces.find((w) => String(w.id).toLowerCase() === want || String(w.slug).toLowerCase() === want) : spaces.length === 1 ? spaces[0] : undefined
      if (!ws) throw new HttpError(400, want ? `找不到工作区 ${cfg.workspace}；可选：${slugs}` : `请填写工作区：${slugs}`)
      const s = { ...base, workspaceId: String(ws.id) }
      // Names, labels and projects only decorate the view: a failure leaves them empty.
      const list = (path: string, key: string, query?: Record<string, string>) =>
        api(s, 'GET', path, { query })
          .then((d) => rows(d, key))
          .catch(() => [] as Record<string, unknown>[])
      const [members, agents, labels, projs, conf] = await Promise.all([
        list(`/api/workspaces/${s.workspaceId}/members`, 'members'),
        list('/api/agents', 'agents'),
        list('/api/labels', 'labels'),
        list('/api/projects', 'projects', { include_archived: 'true' }),
        api<{ daemon_app_url?: string; daemon_setup_target?: string }>(s, 'GET', '/api/config').catch(() => ({}) as Record<string, string>)
      ])
      names.clear()
      for (const m of members) names.set(`member:${m.user_id}`, String(m.name || m.email))
      for (const a of agents) names.set(`agent:${a.id}`, String(a.name))
      for (const p of projs) projects.set(String(p.id), String(p.title || p.name))
      const people: Option[] = [...names].map(([value, label]) => ({ value, label }))
      state.options = {
        assignee: [{ value: 'none', label: '未分配' }, ...people],
        label: labels.map((l) => ({ value: String(l.id), label: String(l.name) }))
      }
      appUrl = (cfg.appUrl || conf.daemon_app_url || (conf.daemon_setup_target === 'cloud' ? CLOUD_APP : cfg.serverUrl)).replace(/\/+$/, '')
      slug = String(ws.slug || ws.id)
      session = s
      Object.assign(state, { conn: 'ok', message: '', user: String(me.name || me.email || ''), workspace: slug })
      live = openLive(s, onLive, (up) => {
        state.live = up
        publish()
        schedule()
      }, system.Socket)
      publish()
      return true
    } catch (e) {
      fail(e)
      return false
    }
  }

  function onLive(type: string) {
    if (type.startsWith('inbox:')) soon.add('inbox')
    else if (type.startsWith('issue') || type.startsWith('comment')) soon.add('issues')
    else return
    clearTimeout(soonTimer)
    soonTimer = setTimeout(() => {
      const what = new Set(soon)
      soon.clear()
      void (async () => {
        try {
          if (what.has('inbox')) await syncInbox()
          if (what.has('issues')) await syncIssues()
        } catch (e) {
          fail(e)
        }
      })()
    }, 1000)
  }

  async function syncInbox(): Promise<void> {
    const s = need()
    try {
      const events = parseInbox(await api(s, 'GET', '/api/inbox'))
      if (Date.now() - issuesAt > META_TTL_MS) {
        issues.clear()
        gone.clear()
        issuesAt = Date.now()
      }
      // The issues behind the notifications, then their ancestors, a level per round.
      const missing = (ids: (string | null | undefined)[]) => [...new Set(ids)].filter((id): id is string => !!id && !issues.has(id) && !gone.has(id))
      for (let ids = missing(events.map((e) => e.issueId)); ids.length; ids = missing(ids.map((id) => issues.get(id)?.parentId))) {
        for (let i = 0; i < ids.length; i += 100) {
          const page = rows(await api(s, 'GET', '/api/issues', { query: { ids: ids.slice(i, i + 100).join(','), limit: 100 } }), 'issues')
          for (const r of page.map(parseIssue)) issues.set(r.id, r)
        }
        for (const id of ids) if (!issues.has(id)) gone.add(id)
      }
      const items = inboxItems(events, issues, project, nameOf)
      const unread = items.filter((i) => i.unread)
      if (known && cfg.notify) {
        const fresh = unread.filter((i) => !known!.has(i.key))
        if (fresh.length)
          void orca.host.call('notifications.show', {
            title: fresh.length > 1 ? `Multica 收件箱：${fresh.length} 个新问题` : 'Multica 收件箱',
            body: fresh.slice(0, 3).map((i) => i.title).join('\n')
          })
      }
      known = new Set(unread.map((i) => i.key))
      setInbox({ sections: buildTree(items), total: items.filter((i) => !i.dim).length, error: null }, unread.length)
    } catch (e) {
      if (e instanceof HttpError && (e.status === 401 || e.status === 403)) throw e
      setInbox({ ...inbox, error: (e as Error).message }, state.unread)
    }
  }

  function setInbox(next: Listing, unread: number) {
    let json = JSON.stringify(next)
    // shortcut: posts and storage values are capped at 256 KiB, so a very large inbox loses its
    // notes; page the inbox if that ever bites.
    if (json.length > 200_000) json = JSON.stringify(next, (k, v) => (k === 'note' ? '' : v))
    if (json === JSON.stringify(inbox) && unread === state.unread) return
    inbox = JSON.parse(json) as Listing
    state.unread = unread
    void orca.storage.set(SNAPSHOT, { listing: inbox, unread })
    orca.panels.post('inbox', inbox)
    publish()
  }

  async function syncIssues(): Promise<void> {
    const s = need()
    const totals = await Promise.all(TABS.map((st) => api<{ total?: number }>(s, 'GET', '/api/issues', { query: { status_category: st, limit: 1 } })))
    const counts = Object.fromEntries(TABS.map((st, i) => [st, totals[i].total ?? 0]))
    if (JSON.stringify(counts) !== JSON.stringify(state.counts)) {
      state.counts = counts
      publish()
    }
    orca.panels.post('stale', { at: Date.now() })
  }

  async function sync(): Promise<void> {
    if (!session && !(await connect())) return
    try {
      await syncInbox()
      await syncIssues()
      if (state.conn !== 'ok') {
        Object.assign(state, { conn: 'ok', message: '' })
        publish()
      }
    } catch (e) {
      fail(e)
    }
  }

  function schedule() {
    clearTimeout(timer)
    if (!token || stopped) return
    timer = setTimeout(() => void sync().then(schedule), (state.live ? Math.max(LIVE_POLL_SEC, cfg.pollSec) : cfg.pollSec) * 1000)
  }

  async function restart(): Promise<void> {
    issues.clear()
    gone.clear()
    session = null
    await sync()
    schedule()
  }

  async function each(ids: string[], write: (s: Session, id: string) => Promise<unknown>): Promise<Outcome[]> {
    const s = need()
    const out: Outcome[] = []
    for (const id of ids) {
      try {
        await write(s, id)
        out.push({ id, error: null })
      } catch (e) {
        out.push({ id, error: (e as Error).message })
      }
    }
    void syncIssues().catch(fail)
    return out
  }

  orca.panels.handle('state.get', () => state)
  orca.panels.handle('inbox.get', () => inbox)
  orca.panels.handle('refresh', async () => {
    await sync()
    schedule()
    return state
  })
  orca.panels.handle('connect', async ({ serverUrl, workspace, token: next }) => {
    const url = serverUrl.trim().replace(/\/+$/, '')
    if (!/^https?:\/\/[^/\s]+/.test(url)) throw new Error('Server URL 需以 http:// 或 https:// 开头')
    cfg = { ...cfg, serverUrl: url, workspace: workspace.trim() }
    await orca.settings.set('serverUrl', cfg.serverUrl)
    await orca.settings.set('workspace', cfg.workspace)
    if (next?.trim()) {
      token = next.trim()
      await orca.secrets.set('token', token)
    }
    Object.assign(state, { serverUrl: cfg.serverUrl, workspaceSetting: cfg.workspace })
    await restart()
    return state
  })
  orca.panels.handle('disconnect', async () => {
    await orca.secrets.delete('token')
    await orca.storage.delete(SNAPSHOT)
    token = null
    clearTimeout(timer)
    inbox = { sections: [], total: 0, error: null }
    Object.assign(state, { unread: 0, counts: {}, user: '', workspace: '' })
    orca.panels.post('inbox', inbox)
    await connect()
    return state
  })
  orca.panels.handle('issues.query', async (q: IssueQuery) => {
    const s = need()
    const query: Record<string, string | number | undefined> = { status_category: q.status, q: q.text.trim(), limit: 100, sort: 'updated_at', direction: 'desc' }
    for (const [field, values] of Object.entries(q.filters)) if (values.length && FILTER_QUERY[field]) Object.assign(query, FILTER_QUERY[field](values))
    // shortcut: the newest 100 matches only; add paging when a tab needs more than search finds.
    const data = await api<{ total?: number }>(s, 'GET', '/api/issues', { query })
    const list = rows(data, 'issues').map(parseIssue)
    return { sections: buildTree(issueItems(list, q.groupBy, project)), total: data.total ?? list.length, error: null }
  })
  orca.panels.handle('issue.get', async ({ id }) => {
    const s = need()
    const [raw, cs] = await Promise.all([api<Record<string, unknown>>(s, 'GET', `/api/issues/${id}`), api(s, 'GET', `/api/issues/${id}/comments`)])
    const i = parseIssue(raw)
    const comments = rows(cs, 'comments')
      .map((c) => ({ author: nameOf(`${c.author_type}:${c.author_id}`), at: Date.parse(String(c.created_at)) || 0, content: String(c.content ?? '') }))
      .sort((a, b) => b.at - a.at)
      .slice(0, 10)
    const detail: Detail = {
      id: i.id,
      identifier: i.identifier,
      title: i.title,
      status: i.status,
      assignee: i.assignee,
      assigneeName: nameOf(i.assignee),
      updatedAt: i.updatedAt,
      description: typeof raw.description === 'string' ? raw.description : '',
      comments,
      webUrl: `${appUrl}/${slug}/issues/${i.identifier || i.id}`
    }
    return detail
  })
  orca.panels.handle('issues.update', ({ ids, status, assignee }) => {
    const body: Record<string, unknown> = { suppress_run: true }
    if (status) body.status = status
    if (assignee !== undefined) {
      const [type, id] = assignee ? assignee.split(':') : [null, null]
      Object.assign(body, { assignee_type: type, assignee_id: id })
    }
    return each(ids, (s, id) => api(s, 'PUT', `/api/issues/${id}`, { body }))
  })
  orca.panels.handle('issues.comment', ({ ids, text }) => {
    if (!text.trim()) throw new Error('评论为空')
    return each(ids, (s, id) => api(s, 'POST', `/api/issues/${id}/comments`, { body: { content: noteBody(text) } }))
  })
  orca.panels.handle('issue.openApp', async ({ id }) => {
    if (system.platform !== 'darwin') throw new Error('Multica 应用打开仅支持 macOS')
    const ident = issues.get(id)?.identifier || parseIssue(await api(need(), 'GET', `/api/issues/${id}`)).identifier || id
    try {
      await system.open(`multica://open/issue?url=${encodeURIComponent(`${appUrl}/${slug}/issues/${ident}`)}`)
    } catch (e) {
      throw new Error(`无法打开 Multica 应用：${(e as Error).message}`)
    }
    return { ok: true as const }
  })
  orca.commands.register('multica-inbox.refresh', async () => {
    await sync()
    schedule()
    return state.conn === 'ok' ? `Multica：收件箱 ${state.unread} 个未读` : `Multica：${state.message || '未连接'}`
  })
  orca.settings.onDidChange(async () => {
    const next = await readConfig()
    const reconnect = next.serverUrl !== cfg.serverUrl || next.workspace !== cfg.workspace || next.appUrl !== cfg.appUrl
    cfg = next
    Object.assign(state, { serverUrl: cfg.serverUrl, workspaceSetting: cfg.workspace })
    if (reconnect) await restart()
    else schedule()
  })

  stop = () => {
    stopped = true
    clearTimeout(timer)
    clearTimeout(soonTimer)
    disconnectLive()
  }
  publish()
  if (token) void restart()
}

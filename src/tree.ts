// One tree builder for the inbox and the status tabs: nest by parent, roll up unread and
// activity, split roots into sections, order "has unread, then newest" at every level.
import type { GroupBy, Section, TreeNode } from './protocol'
import type { InboxEvent, Issue } from './multica'

export type Item = Omit<TreeNode, 'children' | 'unreadCount' | 'latest'> & {
  parentId: string | null
  /** Section titles; only a root's count. */
  groups: string[]
}

export const NO_PROJECT = '未归项目'
export const NO_LABEL = '无标签'

const byActivity = (a: { unreadCount: number; latest: number }, b: typeof a) => Number(b.unreadCount > 0) - Number(a.unreadCount > 0) || b.latest - a.latest

export function buildTree(items: Item[]): Section[] {
  const byKey = new Map(items.map((i) => [i.key, i]))
  const kids = new Map<string, Item[]>()
  for (const it of items) {
    const p = it.parentId !== it.key && it.parentId && byKey.has(it.parentId) ? it.parentId : null
    if (p) kids.set(p, [...(kids.get(p) ?? []), it])
  }
  const seen = new Set<string>()
  const grow = (it: Item): TreeNode => {
    seen.add(it.key)
    const children = (kids.get(it.key) ?? []).filter((c) => !seen.has(c.key)).map(grow).sort(byActivity)
    const { parentId: _p, groups: _g, ...rest } = it
    return {
      ...rest,
      children,
      unreadCount: children.reduce((n, c) => n + c.unreadCount, it.unread ? 1 : 0),
      latest: children.reduce((t, c) => Math.max(t, c.latest), it.at)
    }
  }
  const isRoot = (it: Item) => !(it.parentId && it.parentId !== it.key && byKey.has(it.parentId))
  const roots = items.filter(isRoot).map((it) => [it, grow(it)] as const)
  // Items on a parent cycle are reachable from no root: each such item roots itself.
  for (const it of items) if (!seen.has(it.key)) roots.push([it, grow(it)])
  const sections = new Map<string, Section>()
  for (const [it, node] of roots)
    for (const title of new Set(it.groups)) {
      const s = sections.get(title) ?? sections.set(title, { title, unreadCount: 0, latest: 0, nodes: [] }).get(title)!
      s.nodes.push(node)
      s.unreadCount += node.unreadCount
      s.latest = Math.max(s.latest, node.latest)
    }
  const out = [...sections.values()].sort(byActivity)
  for (const s of out) s.nodes.sort(byActivity)
  return out
}

const CATEGORIES = new Set(['backlog', 'todo', 'in_progress', 'in_review', 'done', 'blocked', 'cancelled'])

/**
 * The inbox as tree items: one per issue (unread if any of its notifications is; the newest
 * gives time and note), plus each missing ancestor, dim, so the tree has its parents.
 */
export function inboxItems(events: InboxEvent[], issues: Map<string, Issue>, project: (id: string | null) => string, name: (actor: string) => string): Item[] {
  const folded = new Map<string, { last: InboxEvent; unread: boolean }>()
  for (const e of events) {
    const k = e.issueId ?? e.id
    const f = folded.get(k)
    if (!f) folded.set(k, { last: e, unread: !e.read })
    else {
      f.unread ||= !e.read
      if (e.at > f.last.at) f.last = e
    }
  }
  const items: Item[] = []
  const have = new Set(folded.keys())
  for (const [key, { last, unread }] of folded) {
    const meta = last.issueId ? issues.get(last.issueId) : undefined
    items.push({
      key,
      issueId: last.issueId,
      title: meta?.title || last.title,
      status: meta?.status || (CATEGORIES.has(last.status) ? last.status : ''),
      unread,
      dim: false,
      at: last.at,
      note: [name(last.actor), last.summary].filter(Boolean).join('：'),
      parentId: meta?.parentId ?? null,
      groups: [project(meta?.projectId ?? last.projectId)]
    })
    for (let p = meta?.parentId ? issues.get(meta.parentId) : undefined; p && !have.has(p.id); p = p.parentId ? issues.get(p.parentId) : undefined) {
      have.add(p.id)
      items.push({ key: p.id, issueId: p.id, title: p.title, status: p.status, unread: false, dim: true, at: 0, note: '', parentId: p.parentId, groups: [project(p.projectId)] })
    }
  }
  return items
}

/** A status tab's issues as tree items; sub-issues nest under a parent in the same list. */
export function issueItems(issues: Issue[], groupBy: GroupBy, project: (id: string | null) => string): Item[] {
  return issues.map((i) => ({
    key: i.id,
    issueId: i.id,
    title: i.title,
    status: i.status,
    unread: false,
    dim: false,
    at: i.updatedAt,
    note: '',
    parentId: i.parentId,
    groups: groupBy === 'project' ? [project(i.projectId)] : groupBy === 'label' ? (i.labels.length ? i.labels.map((l) => l.name) : [NO_LABEL]) : ['']
  }))
}

export function age(at: number, now: number): string {
  const m = Math.max(1, Math.floor((now - at) / 60_000))
  if (m < 60) return `${m} 分钟`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h} 小时` : `${Math.floor(h / 24)} 天`
}

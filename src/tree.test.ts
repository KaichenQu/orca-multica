import { assert, describe, test } from 'orca/testing'
import { noteBody, parseInbox, parseIssue, plain, type InboxEvent, type Issue } from './multica'
import { age, buildTree, inboxItems, issueItems, NO_LABEL, NO_PROJECT } from './tree'

const meta = (id: string, parentId: string | null, projectId: string | null = 'p'): Issue => ({
  id,
  identifier: `T-${id}`,
  title: `title ${id}`,
  status: 'todo',
  parentId,
  projectId,
  assignee: '',
  labels: [],
  updatedAt: 0
})
const at = (minute: number) => Date.UTC(2026, 0, 1, 0, minute)
const ev = (issueId: string | null, minute: number, read: boolean, id = `${issueId}@${minute}`): InboxEvent => ({
  id,
  issueId,
  identifier: '',
  title: `event ${id}`,
  read,
  at: at(minute),
  actor: 'agent:a1',
  summary: `said ${minute}`,
  status: 'in_review',
  projectId: null
})
const keys = (nodes: { key: string }[]) => nodes.map((n) => n.key)
const projects = (id: string | null) => (id === 'p' ? 'Proj' : NO_PROJECT)
const tree = (events: InboxEvent[], issues: Issue[]) =>
  buildTree(inboxItems(events, new Map(issues.map((i) => [i.id, i])), projects, (a) => (a === 'agent:a1' ? 'Bot' : '')))

describe('inbox tree', () => {
  const issues = [meta('epic', null), meta('a', 'epic'), meta('b', 'epic'), meta('loose', null, null), meta('orphan', 'gone')]
  const sections = tree([ev('a', 1, true), ev('b', 2, false), ev('b', 3, true), ev('loose', 4, true), ev('orphan', 0, true)], issues)

  test('notifications fold to one row per issue: unread if any is, the newest gives time and note', () => {
    const b = sections[0].nodes[0].children[0]
    assert.equal(b.key, 'b')
    assert.equal(b.unread, true)
    assert.equal(b.at, at(3))
    assert.equal(b.note, 'Bot：said 3')
    assert.equal(b.title, 'title b', 'the issue title wins over the notification title')
    assert.equal(b.status, 'todo', 'the issue status wins over the one the notification carried')
  })

  test('a parent without notifications is pulled in dim and rolls up its children', () => {
    const epic = sections[0].nodes[0]
    assert.equal(epic.key, 'epic')
    assert.equal(epic.dim, true)
    assert.equal(epic.unread, false)
    assert.equal(epic.unreadCount, 1)
    assert.equal(epic.latest, at(3))
    assert.deepEqual(keys(epic.children), ['b', 'a'], 'unread child first')
  })

  test('an issue whose parent is not visible stays at the root; sections are the root project', () => {
    assert.deepEqual(
      sections.map((s) => [s.title, s.unreadCount, keys(s.nodes)]),
      [
        ['Proj', 1, ['epic', 'orphan']],
        [NO_PROJECT, 0, ['loose']]
      ]
    )
  })

  test('unread first, then newest, at every level and across sections', () => {
    const flat = ['x', 'y', 'z'].map((id) => meta(id, null))
    const s = tree([ev('x', 1, false), ev('y', 3, true), ev('z', 2, false), ev('lone', 9, true)], [...flat, meta('lone', null, null)])
    assert.deepEqual(keys(s[0].nodes), ['z', 'x', 'y'])
    assert.equal(s[1].title, NO_PROJECT, 'a newer section without unread still sorts after one with unread')
  })

  test('deep chains nest level by level; a notification without an issue is its own root', () => {
    const chain = [meta('g', null), meta('m', 'g'), meta('leaf', 'm')]
    const s = tree([ev('leaf', 1, false), ev(null, 5, false, 'quota')], chain)
    const g = s.find((x) => x.title === 'Proj')!.nodes[0]
    assert.deepEqual([g.key, g.children[0].key, g.children[0].children[0].key], ['g', 'm', 'leaf'])
    assert.equal(g.unreadCount, 1)
    const loose = s.find((x) => x.title === NO_PROJECT)!.nodes[0]
    assert.deepEqual([loose.key, loose.issueId, loose.title, loose.status], ['quota', null, 'event quota', 'in_review'])
  })

  test('a parent cycle still shows every issue', () => {
    const s = tree([ev('c1', 1, false), ev('c2', 2, false)], [meta('c1', 'c2'), meta('c2', 'c1')])
    const all = s.flatMap((x) => x.nodes).flatMap((n) => [n.key, ...keys(n.children)])
    assert.deepEqual(all.sort(), ['c1', 'c2'])
  })

  test('empty inbox', () => {
    assert.deepEqual(tree([], []), [])
  })
})

describe('status tab tree', () => {
  const list = [
    { ...meta('p', null), updatedAt: 1, labels: [{ id: 'l1', name: 'bug' }] },
    { ...meta('c', 'p'), updatedAt: 5, labels: [{ id: 'l2', name: 'ui' }] },
    { ...meta('n', 'elsewhere', null), updatedAt: 3 }
  ]
  test('sub-issues nest under a parent in the list; one unnamed section', () => {
    const [s] = buildTree(issueItems(list, 'parent', projects))
    assert.equal(s.title, '')
    assert.deepEqual(keys(s.nodes), ['p', 'n'], 'the parent sorts by its newest descendant')
    assert.deepEqual(keys(s.nodes[0].children), ['c'])
  })
  test('by label and by project', () => {
    assert.deepEqual(
      buildTree(issueItems(list, 'label', projects)).map((s) => [s.title, keys(s.nodes)]),
      [
        ['bug', ['p']],
        [NO_LABEL, ['n']]
      ]
    )
    assert.deepEqual(
      buildTree(issueItems(list, 'project', projects)).map((s) => s.title),
      ['Proj', NO_PROJECT]
    )
  })
})

describe('API parsing', () => {
  test('inbox rows: archived and malformed rows dropped, body to one plain line', () => {
    const events = parseInbox([
      { id: 'n1', issue_id: 'i1', issue_identifier: 'MUL-1', title: 'T', read: false, archived: false, created_at: '2026-01-02T03:04:05Z', actor_type: 'agent', actor_id: 'a1', body: 'See [PR](https://x)\n**done**', issue_status: 'in_review', issue_project_id: 'p1' },
      { id: 'n2', issue_id: null, title: 'Quota', read: true, created_at: '2026-01-01T00:00:00Z', body: null },
      { id: 'n3', archived: true },
      { title: 'no id' },
      'junk'
    ])
    assert.deepEqual(events[0], {
      id: 'n1',
      issueId: 'i1',
      identifier: 'MUL-1',
      title: 'T',
      read: false,
      at: Date.parse('2026-01-02T03:04:05Z'),
      actor: 'agent:a1',
      summary: 'See PR done',
      status: 'in_review',
      projectId: 'p1'
    })
    assert.deepEqual(
      events.map((e) => [e.id, e.issueId, e.summary]),
      [
        ['n1', 'i1', 'See PR done'],
        ['n2', null, '']
      ]
    )
    assert.throws(() => parseInbox({ error: 'nope' }), /items/)
  })

  test('issues: the status key as is, custom ones included; assignee as type:id', () => {
    const i = parseIssue({ id: 'i', identifier: 'MUL-2', title: 't', status: 'qa_2', status_category: 'in_review', parent_issue_id: 'p', assignee_type: 'member', assignee_id: 'u1', labels: [{ id: 'l', name: 'bug' }, { id: 'x' }], updated_at: '2026-01-01T00:00:00Z' })
    assert.deepEqual(
      [i.status, i.parentId, i.projectId, i.assignee, i.labels, i.updatedAt],
      ['qa_2', 'p', null, 'member:u1', [{ id: 'l', name: 'bug' }], Date.parse('2026-01-01T00:00:00Z')]
    )
    assert.equal(parseIssue({ id: 'j', status: 'todo' }).assignee, '')
  })

  test('helpers', () => {
    assert.equal(plain('a'.repeat(300)).length, 200)
    assert.equal(noteBody(' ok '), '/note ok')
    assert.equal(noteBody('/NOTE already'), '/NOTE already')
    const now = at(0) + 3 * 86_400_000
    assert.deepEqual(
      [now - 5_000, now - 180_000, now - 7_200_000, at(0)].map((t) => age(t, now)),
      ['1 分钟', '3 分钟', '2 小时', '3 天']
    )
  })
})

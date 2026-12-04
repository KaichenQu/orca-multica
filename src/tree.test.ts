import { assert, describe, test } from 'orca/testing'
import { digest, excerpt, head, parseInbox, parseIssue, plain, type InboxEvent, type Issue } from './multica'
import { t } from './i18n'
import { age, buildTree, inboxItems, issueItems, shortName } from './tree'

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
const ev = (issueId: string | null, minute: number, read: boolean, id = `${issueId}@${minute}`, over: Partial<InboxEvent> = {}): InboxEvent => ({
  id,
  issueId,
  identifier: '',
  title: `event ${id}`,
  read,
  at: at(minute),
  actor: 'agent:a1',
  brief: { label: '', lines: [`said ${minute}`] },
  verdict: '',
  mention: false,
  status: 'in_review',
  projectId: null,
  ...over
})
const keys = (nodes: { key: string }[]) => nodes.map((n) => n.key)
const projects = (id: string | null) => (id === 'p' ? 'Proj' : t.noProject)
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
    assert.deepEqual(b.news, { actor: 'Bot', at: at(3), label: '', lines: ['said 3'] })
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
        [t.noProject, 0, ['loose']]
      ]
    )
  })

  test('unread first, then newest, at every level and across sections', () => {
    const flat = ['x', 'y', 'z'].map((id) => meta(id, null))
    const s = tree([ev('x', 1, false), ev('y', 3, true), ev('z', 2, false), ev('lone', 9, true)], [...flat, meta('lone', null, null)])
    assert.deepEqual(keys(s[0].nodes), ['z', 'x', 'y'])
    assert.equal(s[1].title, t.noProject, 'a newer section without unread still sorts after one with unread')
  })

  test('deep chains nest level by level; a notification without an issue is its own root', () => {
    const chain = [meta('g', null), meta('m', 'g'), meta('leaf', 'm')]
    const s = tree([ev('leaf', 1, false), ev(null, 5, false, 'quota')], chain)
    const g = s.find((x) => x.title === 'Proj')!.nodes[0]
    assert.deepEqual([g.key, g.children[0].key, g.children[0].children[0].key], ['g', 'm', 'leaf'])
    assert.equal(g.unreadCount, 1)
    const loose = s.find((x) => x.title === t.noProject)!.nodes[0]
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
        [t.noLabel, ['n']]
      ]
    )
    assert.deepEqual(
      buildTree(issueItems(list, 'project', projects)).map((s) => s.title),
      ['Proj', t.noProject]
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
      brief: { label: '', lines: ['See PR done'] },
      verdict: '',
      mention: false,
      status: 'in_review',
      projectId: 'p1'
    })
    assert.deepEqual(
      events.map((e) => [e.id, e.issueId, e.brief.lines]),
      [
        ['n1', 'i1', ['See PR done']],
        ['n2', null, []]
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

  test('action badge: an unread mention, else a short verdict on the newest notification', () => {
    const badge = (...events: InboxEvent[]) => tree(events, [meta('x', null)])[0].nodes[0]
    const mention = { mention: true }
    assert.equal(badge(ev('x', 1, false, 'm', mention)).badge, '@', 'the panel words it')
    assert.equal(badge(ev('x', 1, true, 'r', { verdict: '通过' }), ev('x', 0, false, 'm', { ...mention, verdict: '转交' })).badge, '通过', 'a read mention gives way to the verdict')
    assert.equal(badge(ev('x', 1, true, 'r', { verdict: '通过' })).badge, '', 'a read row carries no badge')
    assert.equal(badge(ev('x', 1, false, 'v', { verdict: '通过' }), ev('x', 2, false, 'n')).badge, '', 'only the newest counts')
    const [v] = parseInbox([{ id: 'n', body: '==需补充== 缺复现步骤', created_at: '2026-01-01T00:00:00Z', type: 'mentioned' }])
    const [long] = parseInbox([{ id: 'l', body: '==这个标签太长了== x', created_at: '2026-01-01T00:00:00Z' }])
    assert.deepEqual([v.verdict, v.mention, long.verdict], ['需补充', true, ''])
  })

  test('short names from titles of every shape', () => {
    const one = (title: string, siblings: string[] = [title], parent = '') => shortName(title, siblings, parent)
    assert.equal(one('【会员积分】下单、退货、换货三类场景'), '会员积分')
    assert.equal(one('Gift Card 接入：余额不足时提示重试，冻结与过期分清'), 'Gift Card 接入')
    assert.equal(one('上架流程 2/3：图片审核、下架与重新上架'), '上架流程 2/3')
    assert.equal(one('库存盘点与货架标签对齐（2026-11-30）'), '库存盘点与货架标签对齐（2026-11-30）')
    assert.equal(one('整理：梳理借阅流程整体 UI 并接入书目库…'), '整理：梳理借阅流程整体 UI 并接入书目库…', 'a generic two-character lead-in is no name')
    assert.equal(one('这是一段超过十六个字的标题前缀不算短名字：后面'), '这是一段超过十六个字的标题前缀不算短名字：后面')
    assert.equal(one('feat(auth): add SSO'), 'feat(auth): add SSO', 'an ASCII colon splits nothing')
    assert.equal(one('Checkout: retry failed webhooks'), 'Checkout: retry failed webhooks')
    const siblings = ['【Phase 2 · 门店与试点】【收银台、小票】 接入新的收银接口与小票模板', '【Phase 2 · 门店与试点】【门店上线】 按店试点与回滚预案']
    assert.deepEqual(
      siblings.map((t) => one(t, siblings)),
      ['收银台、小票', '门店上线']
    )
    assert.equal(one('【会员积分】退货接入', undefined, '会员积分'), '退货接入', 'same as the parent: the next part')
  })

  test('excerpt: an ordinary description shows its first prose paragraph, plain, three sentences at most', () => {
    assert.deepEqual(excerpt('## Context\n\nThe **checkout** page times out. Retries help. See [log](https://x). More here.\n\nSecond paragraph.'), {
      label: '',
      lines: ['The checkout page times out.', 'Retries help.', 'See log.']
    })
    assert.deepEqual(excerpt('- a list\n- only\n\n| a | b |'), null)
    assert.deepEqual(excerpt(''), null)
  })

  test('head: a state line and three numbered lines, highlights kept, nothing after', () => {
    const md = '==已完成==\n1. 积分按新规则结算。\n2. 退货时==先扣积分==再退款。\n3. 请核对 [报表](https://x) 里的 `差额`。\n\n## 背景\n长文'
    assert.deepEqual(head(md), { label: '已完成', lines: ['1. 积分按新规则结算。', '2. 退货时==先扣积分==再退款。', '3. 请核对 报表 里的 差额。'] })
    assert.deepEqual(head('1. 只有编号\n2. 没有状态'), { label: '', lines: ['1. 只有编号', '2. 没有状态'] })
    assert.deepEqual(head('1. 一\n3. 跳号不算'), { label: '', lines: ['1. 一'] })
    assert.deepEqual(head('1. a\n2. b\n3. c\n4. d')?.lines, ['1. a', '2. b', '3. c'])
    assert.deepEqual(head('==通过== 已交付。*合并后在 2 * 3 台上复核。*')?.lines, ['已交付。', '合并后在 2 * 3 台上复核。'], 'italic marks go, a spaced asterisk stays')
  })

  test('head, older shape: state and/or a bold paragraph, one sentence per line, three at most', () => {
    assert.deepEqual(head('==通过== **三类场景都按统一积分规则结算。退货先扣积分。换货不变。月底复查。**\n\n## 背景'), {
      label: '通过',
      lines: ['三类场景都按统一积分规则结算。', '退货先扣积分。', '换货不变。']
    })
    assert.deepEqual(head('**只有结论句**\n\n其余'), { label: '', lines: ['只有结论句'] })
    assert.deepEqual(head('==需补充== 缺少验收截图'), { label: '需补充', lines: ['缺少验收截图'] })
    assert.equal(head('## 背景\n\n==通过== 不在开头'), null)
    assert.deepEqual(head('**结论** 后面还有话。第二句。')?.lines, ['**结论** 后面还有话。', '第二句。'], 'a bold lead-in stays bold, the rest stays')
  })

  test('digest: a head when there is one, else a short conclusion with bullets, else the first sentence cut at 40', () => {
    assert.deepEqual(digest('1. 改完了。\n2. 测试已过。').lines, ['1. 改完了。', '2. 测试已过。'])
    assert.deepEqual(digest('**可以合并**\n- 测试已过\n- 文案已改\n* 截图已附').lines, ['可以合并', '· 测试已过', '· 文案已改', '· 截图已附'])
    assert.deepEqual(digest('改完了。还有一处待确认，见下文说明。\n第二段').lines, ['改完了。'])
    assert.deepEqual(digest('结论\n- a\n- b\n- c\n- d').lines, ['结论 - a - b - c - d'], 'four bullets is not the format')
    assert.deepEqual(digest('x'.repeat(60)).lines, [`${'x'.repeat(40)}…`])
    assert.deepEqual(digest(''), { label: '', lines: [] })
  })

  test('helpers', () => {
    assert.equal(plain('a'.repeat(300)).length, 200)
    const now = at(0) + 3 * 86_400_000
    assert.deepEqual(
      [now - 5_000, now - 180_000, now - 7_200_000, at(0)].map((t) => age(t, now)),
      ['1 min', '3 min', '2 h', '3 d']
    )
  })
})

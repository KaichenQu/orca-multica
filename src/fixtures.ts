// Made-up data for the panel tests and `orca plugin check`.
import { BUILT_IN, type Detail, type Listing, type State } from './protocol'
import { buildTree, type Item } from './tree'

const NOW = Date.now()
const ago = (min: number) => NOW - min * 60_000
const item = (key: string, title: string, over: Partial<Item> = {}): Item => ({
  key,
  issueId: key,
  title,
  status: 'todo',
  unread: false,
  dim: false,
  at: ago(30),
  note: '',
  parentId: null,
  groups: ['Web'],
  ...over
})

export const STATE: State = {
  conn: 'ok',
  message: '',
  user: 'Alice',
  workspace: 'acme',
  serverUrl: 'https://api.multica.example',
  workspaceSetting: 'acme',
  live: true,
  unread: 2,
  statuses: [...BUILT_IN, { key: 'qa_check', name: '验收', category: 'started', archived: false }],
  counts: { backlog: 2, todo: 7, in_progress: 3, in_review: 12, blocked: 1, done: 40, cancelled: 0, qa_check: 4 },
  options: {
    assignee: [
      { value: 'none', label: '未分配' },
      { value: 'member:u1', label: 'Alice' },
      { value: 'agent:a1', label: 'Builder' }
    ],
    label: [
      { value: 'l1', label: 'bug' },
      { value: 'l2', label: 'ui' }
    ]
  },
  canOpenApp: true
}
export const OFF: State = { ...STATE, conn: 'off', user: '', workspace: '', workspaceSetting: '', unread: 0, counts: {}, live: false }

export const INBOX: Listing = {
  sections: buildTree([
    item('epic', 'Payments rework', { dim: true, at: 0, status: 'in_progress' }),
    item('hook', 'Webhook retries', { parentId: 'epic', status: 'in_review', at: ago(5), unread: true, note: 'Builder：Retries now back off' }),
    item('doc', 'Payments runbook', { parentId: 'epic', at: ago(180), note: 'Alice：Linked the dashboard' }),
    item('ci', 'Flaky login test', { groups: ['未归项目'], status: 'blocked', at: ago(2 * 1440), unread: true, note: 'Builder：Fails on retry' })
  ]),
  total: 3,
  error: null
}

export const LISTING: Listing = {
  sections: buildTree([
    item('i1', 'Checkout times out', { status: 'in_review', groups: [''] }),
    item('i2', 'Retry budget', { status: 'in_review', parentId: 'i1', groups: [''], at: ago(10) }),
    item('i3', 'Dark mode contrast', { status: 'in_review', groups: [''], at: ago(90) }),
    item('i4', 'Release notes', { status: 'qa_check', groups: [''], at: ago(200) })
  ]),
  total: 12,
  error: null
}

export const DETAIL: Detail = {
  id: 'hook',
  identifier: 'ACME-12',
  title: 'Webhook retries',
  status: 'in_review',
  assignee: 'agent:a1',
  assigneeName: 'Builder',
  updatedAt: ago(5),
  description: 'Retry failed webhooks with **backoff**.',
  comments: [{ author: 'Builder', at: ago(5), content: 'Retries now back off.' }],
  webUrl: 'https://multica.example/acme/issues/ACME-12'
}

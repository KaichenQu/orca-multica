import { afterEach, assert, describe, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { issue, note, startServer, TOKEN } from '../test/server'
import { timing, type SocketCtor } from './multica'
import type { Detail, Listing, Outcome, State } from './protocol'
import * as main from './worker'

timing.retryMs = 1
main.system.Socket = undefined

let fake: Awaited<ReturnType<typeof startServer>> | null = null
let worker: TestWorker | null = null
afterEach(async () => {
  await worker?.deactivate()
  worker = null
  await fake?.close()
  fake = null
})

type Params = Record<string, unknown>
const calls = (m: string) => worker!.host.callsOf(m) as Params[]
const bar = () => calls('statusBar.update').at(-1) as { text: string; tone: string }

async function start(data: Parameters<typeof startServer>[0] = {}, settings: Params = {}, token: string | null = TOKEN) {
  fake = await startServer(data)
  const host = mockHost({ settings: { serverUrl: fake.url, workspace: 'acme', ...settings }, secrets: token ? { token } : {} })
  worker = await mountWorker(main, { host })
  return settled()
}

/** The worker syncs in the background after activation; wait for it to go quiet. */
async function settled(): Promise<State> {
  for (let i = 0; i < 300; i++) {
    const s = (await worker!.request('state.get')) as State
    const quiet = fake!.seen.length
    await new Promise((r) => setTimeout(r, 15))
    if (s.conn !== 'connecting' && fake!.seen.length === quiet) return (await worker!.request('state.get')) as State
  }
  throw new Error('worker never settled')
}

describe('worker', () => {
  test('no token: off, no network, status bar says so', async () => {
    const s = await start({}, {}, null)
    assert.equal(s.conn, 'off')
    assert.equal(fake!.seen.length, 0)
    assert.equal(bar().text, 'Multica 未连接')
    assert.deepEqual(worker!.refusals, [])
  })

  test('inbox: one row per issue, ancestors fetched by id, unread on the status bar', async () => {
    const epic = issue(1, { status: 'done', status_category: 'done' })
    const child = issue(2, { parent_issue_id: 'i1' })
    const loose = issue(3, { project_id: null })
    const s = await start({ issues: [epic, child, loose], inbox: [note(child, 5, { read: true }), note(child, 2), note(loose, 9, { read: true, issue_project_id: null })] })
    assert.equal(s.conn, 'ok')
    assert.equal(s.unread, 1)
    const inbox = (await worker!.request('inbox.get')) as Listing
    assert.deepEqual(
      inbox.sections.map((x) => [x.title, x.unreadCount]),
      [
        ['Web', 1],
        ['未归项目', 0]
      ]
    )
    const root = inbox.sections[0].nodes[0]
    assert.deepEqual([root.key, root.dim, root.status], ['i1', true, 'done'], 'a done ancestor is fetched too')
    assert.deepEqual([root.children[0].key, root.children[0].note], ['i2', 'Builder：Update 2'])
    const lookups = fake!.seen.filter((r) => r.query.has('ids')).map((r) => r.query.get('ids')!.split(',').sort())
    assert.deepEqual(lookups, [['i2', 'i3'], ['i1']], 'notified issues first, then their parents')
    assert.equal(bar().text, '收件箱 1')
    assert.deepEqual(s.counts, { in_review: 0, in_progress: 0, todo: 2, blocked: 0, done: 1 })
    // The next poll reads the inbox again but reuses the cached issues.
    const before = fake!.seen.length
    await worker!.command('multica-inbox.refresh')
    assert.equal(fake!.seen.slice(before).filter((r) => r.query.has('ids')).length, 0)
    assert.deepEqual(worker!.refusals, [])
  })

  test('one notification per poll with new unread issues, never on the first sync, and it can be off', async () => {
    const list = [issue(1), issue(2), issue(3)]
    await start({ issues: list, inbox: [note(list[0], 1)] })
    assert.equal(calls('notifications.show').length, 0, 'first sync')
    fake!.inbox.push(note(list[1], 1), note(list[2], 1), note(list[0], 0))
    await worker!.command('multica-inbox.refresh')
    assert.deepEqual(calls('notifications.show'), [{ title: 'Multica 收件箱：2 个新问题', body: 'Issue 2\nIssue 3' }])
    await worker!.command('multica-inbox.refresh')
    assert.equal(calls('notifications.show').length, 1, 'the same unread set says nothing')
    await worker!.deactivate()
    worker = await mountWorker(main, { host: mockHost({ settings: { serverUrl: fake!.url, notifyInbox: false }, secrets: { token: TOKEN } }) })
    await settled()
    fake!.inbox.push(note(issue(4), 0))
    fake!.issues.push(issue(4))
    await worker!.command('multica-inbox.refresh')
    assert.equal(calls('notifications.show').length, 0)
  })

  test('the inbox snapshot shows before the network answers', async () => {
    fake = await startServer()
    const listing: Listing = { sections: [{ title: 'Web', unreadCount: 4, latest: 1, nodes: [] }], total: 4, error: null }
    worker = await mountWorker(main, { host: mockHost({ settings: { serverUrl: fake.url }, storage: { inbox: { listing, unread: 4 } } }) })
    assert.deepEqual(await worker.request('inbox.get'), listing)
    assert.equal(((await worker.request('state.get')) as State).unread, 4)
  })

  test('an inbox failure stays on the inbox; the rest syncs', async () => {
    fake = await startServer({ issues: [issue(1)] })
    fake.fail = (r) => (r.path === '/api/inbox' ? 404 : undefined)
    worker = await mountWorker(main, { host: mockHost({ settings: { serverUrl: fake.url }, secrets: { token: TOKEN } }) })
    const s = await settled()
    assert.equal(s.conn, 'ok')
    assert.equal(s.counts.todo, 1)
    assert.match(String(((await worker.request('inbox.get')) as Listing).error), /404/)
  })

  test('reads retry once on 5xx; a 401 is an auth error with a red status bar', async () => {
    let failures = 1
    fake = await startServer({ issues: [issue(1)] })
    fake.fail = (r) => (r.path === '/api/me' && failures-- > 0 ? 503 : undefined)
    worker = await mountWorker(main, { host: mockHost({ settings: { serverUrl: fake.url }, secrets: { token: TOKEN } }) })
    assert.equal((await settled()).conn, 'ok')
    await worker.deactivate()
    worker = await mountWorker(main, { host: mockHost({ settings: { serverUrl: fake.url }, secrets: { token: 'mul_revoked' } }) })
    const s = await settled()
    assert.equal(s.conn, 'auth')
    assert.equal(bar().tone, 'danger')
  })

  test('workspace: by slug or id, the only one when empty, otherwise an error naming the choices', async () => {
    const two = [
      { id: 'w1', slug: 'acme' },
      { id: 'w2', slug: 'other' }
    ]
    assert.equal((await start({ workspaces: two }, { workspace: 'W1' })).workspace, 'acme')
    for (const r of fake!.seen.filter((x) => !['/api/me', '/api/workspaces'].includes(x.path))) assert.equal(r.headers['x-workspace-id'], 'w1', r.path)
    await worker!.deactivate()
    worker = await mountWorker(main, { host: mockHost({ settings: { serverUrl: fake!.url }, secrets: { token: TOKEN } }) })
    const s = await settled()
    assert.deepEqual([s.conn, s.message], ['error', '请填写工作区：acme、other'])
  })

  test('connect saves the token in secrets only, then syncs; disconnect forgets it', async () => {
    fake = await startServer({ issues: [issue(1)], inbox: [note(issue(1), 1)] })
    const host = mockHost({ settings: {} })
    worker = await mountWorker(main, { host })
    await assert.rejects(worker.request('connect', { serverUrl: 'ftp://x', workspace: '' }), /http/)
    const s = (await worker.request('connect', { serverUrl: `${fake.url}/`, workspace: '', token: ` ${TOKEN} ` })) as State
    assert.equal(s.conn, 'ok')
    assert.equal(s.unread, 1)
    assert.equal(host.data().secrets.token, TOKEN)
    assert.equal(host.data().settings.serverUrl, fake.url)
    assert.ok(!JSON.stringify(host.data().storage).includes(TOKEN))
    const off = (await worker.request('disconnect')) as State
    assert.deepEqual([off.conn, off.unread, host.data().secrets.token, host.data().storage.inbox], ['off', 0, undefined, undefined])
  })

  test('status tab query: server-side filters and search, grouped tree', async () => {
    const list = [issue(1), issue(2, { parent_issue_id: 'i1', assignee_type: 'member', assignee_id: 'u1' }), issue(3, { status_category: 'done' })]
    await start({ issues: list })
    const all = (await worker!.request('issues.query', { status: 'todo', text: '', filters: {}, groupBy: 'parent' })) as Listing
    assert.deepEqual([all.total, all.sections[0].nodes[0].key, all.sections[0].nodes[0].children[0].key], [2, 'i1', 'i2'])
    const some = (await worker!.request('issues.query', { status: 'todo', text: ' issue 2 ', filters: { assignee: ['member:u1', 'none'], label: [] }, groupBy: 'project' })) as Listing
    const q = fake!.seen.at(-1)!.query
    assert.deepEqual(
      ['status_category', 'q', 'assignee_filters', 'include_no_assignee', 'label_ids', 'sort'].map((k) => q.get(k)),
      ['todo', 'issue 2', 'member:u1', 'true', null, 'updated_at']
    )
    assert.deepEqual([some.total, some.sections[0].title, some.sections[0].nodes[0].key], [1, 'Web', 'i2'])
  })

  test('detail: newest comments first with names, web link from the server-reported app URL', async () => {
    await start({ issues: [issue(1)] })
    fake!.comments.i1 = [
      { author_type: 'member', author_id: 'u1', content: 'first', created_at: '2026-11-01T00:00:00Z' },
      { author_type: 'agent', author_id: 'a1', content: 'second', created_at: '2026-11-02T00:00:00Z' }
    ]
    const d = (await worker!.request('issue.get', { id: 'i1' })) as Detail
    assert.deepEqual(
      d.comments.map((c) => [c.author, c.content]),
      [
        ['Builder', 'second'],
        ['Alice', 'first']
      ]
    )
    assert.deepEqual([d.description, d.assigneeName, d.webUrl], ['Body 1', 'Builder', 'https://app.example.com/acme/issues/ACME-1'])
  })

  test('writes: one call per issue, suppress_run, /note comments, per-issue failures, counts refreshed', async () => {
    await start({ issues: [issue(1), issue(2)] })
    fake!.fail = (r) => (r.method === 'PUT' && r.path.endsWith('/i2') ? 422 : undefined)
    const out = (await worker!.request('issues.update', { ids: ['i1', 'i2', 'nope'], status: 'done' })) as Outcome[]
    assert.deepEqual(
      out.map((o) => [o.id, o.error?.slice(0, 3) ?? null]),
      [
        ['i1', null],
        ['i2', '422'],
        ['nope', '404']
      ]
    )
    assert.deepEqual(fake!.seen.find((r) => r.method === 'PUT')!.body, { suppress_run: true, status: 'done' })
    await worker!.request('issues.update', { ids: ['i1'], assignee: '' })
    assert.deepEqual(fake!.seen.filter((r) => r.method === 'PUT').at(-1)!.body, { suppress_run: true, assignee_type: null, assignee_id: null })
    await worker!.request('issues.comment', { ids: ['i1', 'i2'], text: '已确认 @Builder' })
    assert.deepEqual(
      fake!.seen.filter((r) => r.method === 'POST').map((r) => r.body),
      [{ content: '/note 已确认 @Builder' }, { content: '/note 已确认 @Builder' }]
    )
    await settled()
    assert.equal(((await worker!.request('state.get')) as State).counts.done, 1)
    assert.ok(worker!.posts.some((p) => p.event === 'stale'))
  })

  test('open in app hands multica://open/issue?url=<issue page> to the OS opener', async () => {
    await start({ issues: [issue(1)] }, { appUrl: 'https://multica.example.com/' })
    const real = { ...main.system }
    const opened: string[] = []
    Object.assign(main.system, { platform: 'darwin', open: async (u: string) => void opened.push(u) })
    try {
      await worker!.request('issue.openApp', { id: 'i1' })
      assert.deepEqual(opened, ['multica://open/issue?url=https%3A%2F%2Fmultica.example.com%2Facme%2Fissues%2FACME-1'])
      main.system.open = async () => {
        throw new Error('spawn ENOENT')
      }
      await assert.rejects(worker!.request('issue.openApp', { id: 'i1' }), /无法打开 Multica 应用/)
      main.system.platform = 'linux'
      await assert.rejects(worker!.request('issue.openApp', { id: 'i1' }), /macOS/)
    } finally {
      Object.assign(main.system, real)
    }
  })

  test('realtime: authenticates with the token, inbox events resync, polling slows while it is up', async () => {
    const sockets: { url: string; sent: string[]; fire: (m: unknown) => void }[] = []
    class FakeSocket {
      onopen: (() => void) | null = null
      onmessage: ((e: { data: unknown }) => void) | null = null
      onclose: (() => void) | null = null
      onerror: (() => void) | null = null
      sent: string[] = []
      constructor(readonly url: string) {
        sockets.push({ url, sent: this.sent, fire: (m) => this.onmessage?.({ data: JSON.stringify(m) }) })
        setTimeout(() => this.onopen?.(), 0)
      }
      send(d: string) {
        this.sent.push(d)
      }
      close() {
        this.onclose?.()
      }
    }
    main.system.Socket = FakeSocket as unknown as SocketCtor
    try {
      await start({ issues: [issue(1)] })
      assert.equal(sockets[0].url, `${fake!.url.replace('http', 'ws')}/ws?workspace_id=w1`)
      assert.deepEqual(JSON.parse(sockets[0].sent[0]), { type: 'auth', payload: { token: TOKEN } })
      sockets[0].fire({ type: 'auth_ack' })
      assert.equal(((await worker!.request('state.get')) as State).live, true)
      fake!.inbox.push(note(issue(1), 0))
      const before = fake!.seen.length
      sockets[0].fire({ type: 'inbox:new', payload: {} })
      sockets[0].fire({ type: 'inbox:new', payload: {} })
      await new Promise((r) => setTimeout(r, 1200))
      assert.equal(fake!.seen.slice(before).filter((r) => r.path === '/api/inbox').length, 1, 'events within a second sync once')
      assert.equal(((await worker!.request('state.get')) as State).unread, 1)
    } finally {
      main.system.Socket = undefined
    }
  })
})

import { afterEach, assert, describe, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { DETAIL, INBOX, LISTING, OFF, STATE } from './fixtures'
import * as panel from './panel'
import type { IssueQuery, Outcome } from './protocol'

let view: TestPanel | null = null
afterEach(async () => {
  await view?.unmount()
  view = null
})

const sent: { name: string; input: unknown }[] = []
type Answer = (input: any) => any
function host(extra: Record<string, Answer> = {}) {
  sent.length = 0
  const log = (name: string, answer: Answer) => (input: unknown) => (sent.push({ name, input }), answer(input))
  return mockHost({
    requests: {
      'state.get': () => STATE,
      'inbox.get': () => INBOX,
      'issues.query': log('issues.query', () => LISTING),
      'issue.get': log('issue.get', () => DETAIL),
      ...Object.fromEntries(Object.entries(extra).map(([k, f]) => [k, log(k, f)]))
    }
  })
}
const row = (title: string) => ({ role: 'button', text: new RegExp(title) })
const tree = () => JSON.stringify(view!.tree())

describe('panel', () => {
  test('no token: the connect form saves through the worker and clears the token field', async () => {
    let state = OFF
    view = await mount(panel, { host: host({ 'state.get': () => state, connect: () => (state = STATE) }) })
    assert.ok(view.find({ text: '连接 Multica' }))
    await view.type({ label: '工作区' }, 'acme')
    await view.type({ label: 'Token' }, 'mul_secret')
    await view.press({ text: '保存并连接' })
    assert.deepEqual(sent.find((c) => c.name === 'connect')!.input, { serverUrl: OFF.serverUrl, workspace: 'acme', token: 'mul_secret' })
    assert.ok(!JSON.stringify(view.persisted).includes('mul_secret'))
    assert.ok(view.find({ text: '收件箱 2' }) || tree().includes('收件箱 2'), 'connected: back on the tabs')
    assert.deepEqual(view.errors, [])
  })

  test('inbox first: sections, nested one-line rows, red mark or age', async () => {
    view = await mount(panel, { host: host() })
    assert.match(view.summary().join('\n'), /"收件箱 2" selected/)
    const t = tree()
    assert.ok(t.indexOf('"Web"') < t.indexOf('"未归项目"'))
    assert.ok(view.find({ label: '收起 Payments rework' }))
    assert.ok(view.find(row('Webhook retries')))
    assert.ok(t.includes('"3 小时"'), 'a read row shows its age')
    assert.ok(!t.includes('Retries now back off'), 'the note waits for the detail view')
    assert.ok(t.includes('待复核 12'))
    assert.deepEqual([view.errors, view.warnings, view.refusals], [[], [], []])
  })

  test('collapsing a parent hides its children and stays collapsed through a refresh', async () => {
    view = await mount(panel, { host: host() })
    await view.press({ label: '收起 Payments rework' })
    assert.equal(view.find(row('Webhook retries')), null)
    assert.deepEqual(view.persisted.plugin?.closed, ['epic'])
    await view.post('inbox', { ...INBOX })
    assert.equal(view.find(row('Webhook retries')), null)
    await view.press({ label: '展开 Payments rework' })
    assert.ok(view.find(row('Webhook retries')))
  })

  test('a row opens the detail: newest notification, description, comments, actions', async () => {
    view = await mount(panel, { host: host({ 'issues.update': () => [{ id: 'hook', error: null }] as Outcome[], 'issues.comment': () => [{ id: 'hook', error: null }], 'issue.openApp': () => ({ ok: true }) }) })
    await view.press(row('Webhook retries'))
    assert.deepEqual(sent.find((c) => c.name === 'issue.get')!.input, { id: 'hook' })
    assert.ok(tree().includes('Builder：Retries now back off'))
    assert.ok(tree().includes('Retry failed webhooks'))
    await view.select({ label: '设置状态' }, 'done')
    await view.press({ text: '应用' })
    await view.type({ label: '添加评论' }, '已确认')
    await view.press({ text: '发表评论' })
    await view.press({ text: '在 Multica 中打开' })
    assert.deepEqual(
      sent.filter((c) => !c.name.startsWith('issue.get')).map((c) => [c.name, c.input]),
      [
        ['issues.update', { ids: ['hook'], status: 'done' }],
        ['issues.comment', { ids: ['hook'], text: '已确认' }],
        ['issue.openApp', { id: 'hook' }]
      ]
    )
    await view.press({ text: '在浏览器中打开' })
    assert.deepEqual(view.refusals, [])
    await view.press({ text: '返回' })
    assert.ok(view.find(row('Payments rework')))
  })

  test('status tab: query with search, filters and grouping goes to the worker', async () => {
    view = await mount(panel, { host: host(), persisted: { plugin: { tab: 'in_review' } } })
    assert.ok(view.find(row('Retry budget')), 'sub-issue nested under its parent')
    assert.ok(tree().includes('3 / 12'))
    await view.toggle({ text: '经办人' })
    await view.toggle({ label: 'Builder' })
    await view.select({ label: '分组' }, 'label')
    const last = sent.filter((c) => c.name === 'issues.query').at(-1)!.input as IssueQuery
    assert.deepEqual(last, { status: 'in_review', text: '', filters: { assignee: ['agent:a1'] }, groupBy: 'label' })
    assert.ok(view.find({ text: '经办人（1）' }))
  })

  test('batch: pick rows, confirm, per-issue outcome', async () => {
    let asked: unknown = null
    view = await mount(panel, {
      host: host({
        'issues.update': (input) => {
          asked = input
          return [
            { id: 'i1', error: null },
            { id: 'i3', error: '422 invalid status' }
          ]
        }
      }),
      persisted: { plugin: { tab: 'in_review' } }
    })
    await view.press({ text: '批量' })
    await view.toggle({ label: 'Checkout times out' })
    await view.toggle({ label: 'Dark mode contrast' })
    await view.select({ label: '批量操作' }, 'status:done')
    await view.press({ text: '下一步' })
    assert.ok(view.find({ text: /将对 2 个问题设为「已完成」/ }))
    assert.equal(asked, null, 'nothing is written before confirming')
    await view.press({ text: '确认（2）' })
    assert.deepEqual(asked, { ids: ['i1', 'i3'], status: 'done' })
    assert.ok(tree().includes('完成 1 个，失败 1 个'))
    assert.ok(tree().includes('Dark mode contrast：422 invalid status'))
  })

  test('auth error shows a danger callout', async () => {
    view = await mount(panel, { host: host({ 'state.get': () => ({ ...STATE, conn: 'auth', message: '401 invalid token' }) }) })
    assert.ok(tree().includes('认证失败'))
  })
})

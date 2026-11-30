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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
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
const queries = () => sent.filter((c) => c.name === 'issues.query').map((c) => c.input as IssueQuery)
const onIssues = { persisted: { plugin: { tab: 'issues' } } }

describe('panel', () => {
  test('without a token the connect form is shown; it saves through the worker and clears the token field', async () => {
    let state = OFF
    view = await mount(panel, { host: host({ 'state.get': () => state, connect: () => (state = STATE) }) })
    assert.ok(view.find({ text: '连接', type: 'Heading' }))
    await view.type({ label: '工作区' }, 'acme')
    await view.type({ label: 'Token' }, 'mul_fresh_paste')
    await view.press({ role: 'button', text: '连接' })
    assert.deepEqual(sent.find((c) => c.name === 'connect')!.input, { serverUrl: OFF.serverUrl, workspace: 'acme', token: 'mul_fresh_paste' })
    assert.ok(!JSON.stringify(view.persisted).includes('mul_fresh_paste'))
    assert.ok(tree().includes('收件箱 2'), 'connected: back on the tabs')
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

  test('a row opens the detail; status, assignee and comment go to the worker', async () => {
    const ok = (input: { ids: string[] }): Outcome[] => input.ids.map((id) => ({ id, error: null }))
    view = await mount(panel, { host: host({ 'issues.update': ok, 'issues.comment': ok, 'issue.openApp': () => ({ ok: true }) }) })
    await view.press(row('Webhook retries'))
    assert.deepEqual(sent.find((c) => c.name === 'issue.get')!.input, { id: 'hook' })
    assert.ok(tree().includes('Builder：Retries now back off'))
    assert.ok(tree().includes('Retry failed webhooks'))
    assert.equal(view.valueOf({ label: '状态' }), 'in_review')
    await view.select({ label: '状态' }, 'qa_check')
    await view.select({ label: '经办人' }, 'none')
    await view.type({ label: '评论' }, '看过了')
    await view.press({ text: '发送' })
    await view.press({ text: '应用打开' })
    assert.deepEqual(
      sent.filter((c) => c.name !== 'issue.get').map((c) => [c.name, c.input]),
      [
        ['issues.update', { ids: ['hook'], status: 'qa_check' }],
        ['issues.update', { ids: ['hook'], assignee: '' }],
        ['issues.comment', { ids: ['hook'], text: '看过了' }],
        ['issue.openApp', { id: 'hook' }]
      ]
    )
    await view.press({ text: '网页打开' })
    assert.deepEqual(view.refusals, [])
    await view.press({ text: '返回' })
    assert.ok(view.find(row('Payments rework')))
  })

  test('issues tab: every workspace status with its own name and count; query by status, search, filter, grouping', async () => {
    view = await mount(panel, { host: host(), ...onIssues })
    assert.ok(view.find(row('Retry budget')), 'sub-issue nested under its parent')
    assert.ok(tree().includes('4 / 12'))
    assert.ok(tree().includes('"验收 4"') && tree().includes('"审核中 12"'))
    await view.select({ label: '状态' }, 'qa_check')
    await view.toggle({ text: '经办人' })
    await view.toggle({ label: 'Builder' })
    await view.select({ label: '分组' }, 'label')
    await view.settled()
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(queries().at(-1), { status: 'qa_check', text: '', filters: { assignee: ['agent:a1'] }, groupBy: 'label' })
    assert.ok(view.find({ text: '经办人（1）' }))
  })

  test('batch: pick rows, confirm, per-issue outcome; a new query drops the selection', async () => {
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
      ...onIssues
    })
    await view.press({ text: '批量' })
    await view.toggle({ label: 'Checkout times out' })
    await view.type({ label: '搜索' }, 'retry')
    assert.ok(view.find({ text: '0 项' }), 'searching cleared the selection')
    await view.type({ label: '搜索' }, '')
    await view.toggle({ label: 'Checkout times out' })
    await view.toggle({ label: 'Dark mode contrast' })
    await view.select({ label: '操作' }, 'status:done')
    await view.press({ text: '下一步' })
    assert.ok(tree().includes('2 项将设为「已完成」'))
    assert.equal(asked, null, 'nothing is written before confirming')
    await view.press({ text: '确认（2）' })
    assert.deepEqual(asked, { ids: ['i1', 'i3'], status: 'done' })
    assert.ok(tree().includes('完成 1，失败 1'))
    assert.ok(tree().includes('Dark mode contrast：422 invalid status'))
  })

  test('a token the server rejects is named on top of the tabs', async () => {
    view = await mount(panel, { host: host({ 'state.get': () => ({ ...STATE, conn: 'auth', message: '401 invalid token' }) }) })
    assert.ok(tree().includes('token 无效'))
  })
})

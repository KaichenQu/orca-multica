// The Multica panel: inbox tree, status tabs, issue detail, connect form.
import {
  atom,
  Box,
  Button,
  Callout,
  Checkbox,
  Collapsible,
  Field,
  Heading,
  host,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  Row,
  Select,
  set,
  Skeleton,
  Stack,
  Tab,
  Tabs,
  Text,
  Textarea,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import type { Detail, Filters, GroupBy, Listing, Outcome, Section, State, TreeNode } from './protocol'
import { age } from './tree'

export const STATUS: Record<string, { mark: string; tone?: Tone; label: string }> = {
  in_review: { mark: '◑', tone: 'accent', label: '待复核' },
  in_progress: { mark: '◐', tone: 'warning', label: '处理中' },
  todo: { mark: '○', label: '待办' },
  blocked: { mark: '⊘', tone: 'danger', label: '阻塞' },
  done: { mark: '●', tone: 'success', label: '已完成' },
  backlog: { mark: '◌', label: '待规划' },
  cancelled: { mark: '⊘', label: '已取消' }
}
const TABS = ['in_review', 'in_progress', 'todo', 'blocked', 'done']
const FILTERS: [field: string, name: string][] = [
  ['assignee', '经办人'],
  ['label', '标签']
]
const statusOptions = Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))

export const state = atom<State | null>(null)
export const inbox = atom<Listing | null>(null)
export const listing = atom<Listing | null>(null)
export const tab = atom('tab', 'inbox', { persist: 'plugin' })
export const closed = atom<string[]>('closed', [], { persist: 'plugin' })
export const text = atom('text', '', { persist: 'plugin' })
export const filters = atom<Filters>('filters', {}, { persist: 'plugin' })
export const groupBy = atom<GroupBy>('groupBy', 'parent', { persist: 'plugin' })
const openId = atom<string | null>(null)
const openNote = atom('')
const detail = atom<Detail | null>(null)
const settingsOpen = atom(false)
const form = atom<{ serverUrl?: string; workspace?: string; token?: string }>({})
const notice = atom<{ tone: Tone; text: string } | null>(null)
const busy = atom(false)
const selecting = atom(false)
const picked = atom<string[]>([])
const action = atom('status:done')
const batchText = atom('')
const confirming = atom(false)
const outcomes = atom<Outcome[] | null>(null)
const draft = atom({ status: '', assignee: '', comment: '' })

const errorText = (e: unknown) => (e as Error).message || String(e)

async function run<T>(work: () => Promise<T>, done?: string): Promise<T | undefined> {
  set(busy, true)
  try {
    const out = await work()
    set(notice, done ? { tone: 'success', text: done } : null)
    return out
  } catch (e) {
    set(notice, { tone: 'danger', text: errorText(e) })
  } finally {
    set(busy, false)
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
async function loadTab(): Promise<void> {
  const status = read(tab)
  if (status === 'inbox' || read(state)?.conn !== 'ok') return
  try {
    set(listing, await plugin.request('issues.query', { status, text: read(text), filters: read(filters), groupBy: read(groupBy) }))
  } catch (e) {
    set(listing, { sections: [], total: 0, error: errorText(e) })
  }
}

async function openIssue(id: string, note = ''): Promise<void> {
  set(openId, id)
  set(openNote, note)
  set(detail, null)
  set(draft, { status: '', assignee: '', comment: '' })
  await reloadDetail()
}
async function reloadDetail(): Promise<void> {
  const id = read(openId)
  if (!id) return
  try {
    const d = await plugin.request('issue.get', { id })
    if (read(openId) === id) set(detail, d)
  } catch (e) {
    set(notice, { tone: 'danger', text: errorText(e) })
  }
}

/** One write, single issue or batch; failures come back per issue. */
async function write(ids: string[], what: string): Promise<Outcome[] | undefined> {
  const [kind, value] = [what.slice(0, what.indexOf(':')), what.slice(what.indexOf(':') + 1)]
  const out = await run(() =>
    kind === 'comment'
      ? plugin.request('issues.comment', { ids, text: value })
      : plugin.request('issues.update', kind === 'status' ? { ids, status: value } : { ids, assignee: value })
  )
  if (out) {
    const failed = out.filter((o) => o.error)
    set(notice, failed.length ? { tone: 'danger', text: `${failed.length} 个失败：${failed[0].error}` } : { tone: 'success', text: '已保存' })
  }
  return out
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('state', (s) => {
      const was = read(state)?.conn
      set(state, s)
      if (s.conn === 'ok' && was !== 'ok') void loadTab()
    }),
    plugin.on('inbox', (l) => set(inbox, l)),
    plugin.on('stale', () => {
      void loadTab()
      void reloadDetail()
    })
  )
  void plugin.request('state.get').then((s) => {
    set(state, s)
    if (s.conn === 'off') set(settingsOpen, true)
    void loadTab()
  })
  void plugin.request('inbox.get').then((l) => set(inbox, l))
}

function Mark({ status }: { status: string }) {
  const s = STATUS[status]
  return s ? (
    <Text tone={s.tone} muted={!s.tone}>
      {s.mark}
    </Text>
  ) : (
    <Text muted>·</Text>
  )
}

function NodeRow({ node, depth, now }: { node: TreeNode; depth: number; now: number }) {
  const shut = read(closed).includes(node.key)
  const toggle = () => update(closed, (c) => (shut ? c.filter((k) => k !== node.key) : [...c, node.key]))
  const id = node.issueId
  return (
    <Stack gap="none">
      <Row gap="xs" align="center">
        {depth ? <Box width={depth * 16} shrink={false} /> : null}
        {node.children.length ? (
          <IconButton icon={shut ? 'expand' : 'collapse'} label={`${shut ? '展开' : '收起'} ${node.title}`} variant="ghost" size="xs" onPress={toggle} />
        ) : (
          <Box width={24} shrink={false} />
        )}
        <Box grow>
          {read(selecting) && id ? (
            <Checkbox label={node.title} checked={read(picked).includes(id)} onChange={(on) => update(picked, (p) => (on ? [...p, id] : p.filter((x) => x !== id)))} />
          ) : (
            <List label={node.title}>
              <ListItem onPress={() => id && openIssue(id, node.note)}>
                <Row gap="xs" align="center">
                  <Mark status={node.status} />
                  <Box grow>
                    <Text truncate weight={node.unread ? 'semibold' : 'regular'} muted={node.dim}>
                      {node.title}
                    </Text>
                  </Box>
                  {node.unreadCount ? (
                    <Text tone="danger" size="xs">
                      ●
                    </Text>
                  ) : node.at ? (
                    <Text muted size="xs">
                      {age(node.at, now)}
                    </Text>
                  ) : null}
                </Row>
              </ListItem>
            </List>
          )}
        </Box>
      </Row>
      {shut ? null : node.children.map((c) => <NodeRow key={c.key} node={c} depth={depth + 1} now={now} />)}
    </Stack>
  )
}

function Tree({ data, empty }: { data: Listing | null; empty: string }) {
  if (!data) return <Skeleton lines={4} label="加载中" />
  const now = Date.now()
  return (
    <Stack gap="sm">
      {data.error ? <Callout tone="danger">{data.error}</Callout> : null}
      {data.sections.length ? null : <Text muted>{empty}</Text>}
      {data.sections.map((s: Section) => (
        <Stack key={s.title} gap="none">
          {s.title ? (
            <Row gap="xs" align="center">
              <Text weight="semibold" size="sm">
                {s.title}
              </Text>
              {s.unreadCount ? <Text tone="danger" size="xs">{String(s.unreadCount)}</Text> : null}
            </Row>
          ) : null}
          {s.nodes.map((n) => (
            <NodeRow key={n.key} node={n} depth={0} now={now} />
          ))}
        </Stack>
      ))}
    </Stack>
  )
}

function IssuesTab({ s }: { s: State }) {
  const data = read(listing)
  const f = read(filters)
  const count = (nodes: TreeNode[]): number => nodes.reduce((n, x) => n + 1 + count(x.children), 0)
  const shown = data?.sections.reduce((n, sec) => n + count(sec.nodes), 0) ?? 0
  const reload = () => void loadTab()
  return (
    <Stack gap="sm">
      <Row gap="xs" align="center">
        <Box grow>
          <Input
            label="搜索"
            labelHidden
            type="search"
            placeholder="搜索标题或编号"
            defaultValue={read(text)}
            onChange={(v) => {
              set(text, v)
              clearTimeout(searchTimer)
              searchTimer = setTimeout(reload, 300)
            }}
          />
        </Box>
        <Select
          label="分组"
          labelHidden
          value={read(groupBy)}
          options={[
            { value: 'parent', label: '按父问题' },
            { value: 'project', label: '按项目' },
            { value: 'label', label: '按标签' }
          ]}
          onChange={(v) => {
            set(groupBy, v as GroupBy)
            reload()
          }}
        />
        <Button size="sm" variant={read(selecting) ? 'solid' : 'outline'} onPress={() => (set(selecting, !read(selecting)), set(picked, []), set(outcomes, null), set(confirming, false))}>
          批量
        </Button>
      </Row>
      <Row gap="sm" wrap>
        {FILTERS.map(([field, name]) => {
          const chosen = f[field] ?? []
          return (
            <Collapsible key={field} title={chosen.length ? `${name}（${chosen.length}）` : name}>
              <Box maxHeight={200} scroll="y">
                {(s.options[field] ?? []).map((o) => (
                  <Checkbox
                    key={o.value}
                    label={o.label}
                    checked={chosen.includes(o.value)}
                    onChange={(on) => {
                      update(filters, (all) => ({ ...all, [field]: on ? [...chosen, o.value] : chosen.filter((v) => v !== o.value) }))
                      reload()
                    }}
                  />
                ))}
              </Box>
            </Collapsible>
          )
        })}
      </Row>
      {read(selecting) ? <BatchBar /> : null}
      {data && data.total > shown ? <Text muted size="xs">{`${shown} / ${data.total}`}</Text> : null}
      <Tree data={data} empty="没有问题" />
    </Stack>
  )
}

function titleOf(id: string): string {
  const find = (nodes: TreeNode[]): string | undefined => nodes.map((node) => (node.key === id ? node.title : find(node.children))).find(Boolean)
  return read(listing)?.sections.map((s) => find(s.nodes)).find(Boolean) ?? id
}

function BatchBar() {
  const ids = read(picked)
  const what = read(action)
  const label = what === 'comment' ? '评论' : `设为「${STATUS[what.slice(7)]?.label}」`
  const done = read(outcomes)
  if (done) {
    const failed = done.filter((o) => o.error)
    return (
      <Callout tone={failed.length ? 'danger' : 'success'} title={`完成 ${done.length - failed.length} 个，失败 ${failed.length} 个`}>
        {failed.map((o) => (
          <Text key={o.id} size="xs">{`${titleOf(o.id)}：${o.error}`}</Text>
        ))}
        <Button size="sm" variant="ghost" onPress={() => (set(outcomes, null), set(picked, failed.map((o) => o.id)))}>
          {failed.length ? '重选失败项' : '继续'}
        </Button>
      </Callout>
    )
  }
  if (read(confirming))
    return (
      <Callout tone="warning" title={`将对 ${ids.length} 个问题${label}`}>
        <Row gap="xs">
          <Button
            size="sm"
            tone="accent"
            disabled={read(busy)}
            onPress={async () => {
              const out = await write(ids, what === 'comment' ? `comment:${read(batchText)}` : what)
              set(confirming, false)
              if (out) set(outcomes, out)
            }}
          >
            {`确认（${ids.length}）`}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => set(confirming, false)}>
            取消
          </Button>
        </Row>
      </Callout>
    )
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center">
        <Text size="sm">{`已选 ${ids.length}`}</Text>
        <Select
          label="批量操作"
          labelHidden
          value={what}
          options={[...TABS.map((t) => ({ value: `status:${t}`, label: `设为${STATUS[t].label}` })), { value: 'comment', label: '评论' }]}
          onChange={(v) => set(action, v)}
        />
        <Button size="sm" disabled={!ids.length || (what === 'comment' && !read(batchText).trim())} onPress={() => set(confirming, true)}>
          下一步
        </Button>
      </Row>
      {what === 'comment' ? <Textarea label="批量评论" labelHidden rows={2} value={read(batchText)} onChange={(v) => set(batchText, v)} /> : null}
    </Stack>
  )
}

function DetailView({ s }: { s: State }) {
  const d = read(detail)
  const dr = read(draft)
  const back = () => (set(openId, null), set(detail, null))
  if (!d)
    return (
      <Stack gap="sm">
        <Button size="sm" variant="ghost" onPress={back}>
          返回
        </Button>
        <Skeleton lines={6} label="加载中" />
      </Stack>
    )
  const note = read(openNote)
  const after = async (out: Outcome[] | undefined) => {
    if (out && !out.some((o) => o.error)) {
      set(draft, { status: '', assignee: '', comment: '' })
      await reloadDetail()
    }
  }
  return (
    <Stack gap="sm">
      <Row gap="xs" wrap>
        <Button size="sm" variant="ghost" onPress={back}>
          返回
        </Button>
        {s.canOpenApp ? (
          <Button size="sm" variant="outline" icon="open-external" onPress={() => run(() => plugin.request('issue.openApp', { id: d.id }))}>
            在 Multica 中打开
          </Button>
        ) : null}
        <Button size="sm" variant="outline" icon="globe" onPress={() => run(() => host.call('shell.openExternal', { url: d.webUrl }))}>
          在浏览器中打开
        </Button>
      </Row>
      <Heading level={2}>{d.title}</Heading>
      <KeyValue
        items={[
          { label: '编号', value: d.identifier, code: true },
          { label: '状态', value: STATUS[d.status]?.label ?? d.status, tone: STATUS[d.status]?.tone },
          { label: '经办人', value: d.assigneeName || '未分配' },
          { label: '更新', value: `${age(d.updatedAt, Date.now())}前` },
          ...(note ? [{ label: '最新通知', value: note }] : [])
        ]}
      />
      <Collapsible title="描述" defaultOpen={!!d.description}>
        {d.description ? <Markdown content={d.description} /> : <Text muted>无</Text>}
      </Collapsible>
      <Collapsible title={`评论 ${d.comments.length}`} defaultOpen>
        <Stack gap="sm">
          {d.comments.map((c, i) => (
            <Stack key={`${c.at}-${i}`} gap="none">
              <Text size="xs" muted>{`${c.author || '未知'} · ${age(c.at, Date.now())}前`}</Text>
              <Markdown content={c.content} />
            </Stack>
          ))}
        </Stack>
      </Collapsible>
      <Row gap="xs" align="end">
        <Box grow>
          <Select label="设置状态" value={dr.status || d.status} options={statusOptions} onChange={(v) => update(draft, (x) => ({ ...x, status: v }))} />
        </Box>
        <Button size="sm" disabled={!dr.status || dr.status === d.status || read(busy)} onPress={async () => after(await write([d.id], `status:${dr.status}`))}>
          应用
        </Button>
      </Row>
      <Row gap="xs" align="end">
        <Box grow>
          <Select
            label="经办人"
            value={dr.assignee || d.assignee || 'none'}
            options={s.options.assignee ?? []}
            onChange={(v) => update(draft, (x) => ({ ...x, assignee: v }))}
          />
        </Box>
        <Button size="sm" disabled={!dr.assignee || read(busy)} onPress={async () => after(await write([d.id], `assignee:${dr.assignee === 'none' ? '' : dr.assignee}`))}>
          应用
        </Button>
      </Row>
      <Textarea label="添加评论" rows={3} value={dr.comment} onChange={(v) => update(draft, (x) => ({ ...x, comment: v }))} />
      <Row>
        <Button size="sm" disabled={!dr.comment.trim() || read(busy)} onPress={async () => after(await write([d.id], `comment:${dr.comment}`))}>
          发表评论
        </Button>
      </Row>
    </Stack>
  )
}

function ConnectView({ s }: { s: State }) {
  const f = read(form)
  const save = async () => {
    const next = await run(() => plugin.request('connect', { serverUrl: f.serverUrl ?? s.serverUrl, workspace: f.workspace ?? s.workspaceSetting, token: f.token }))
    set(form, {})
    if (next) {
      set(state, next)
      if (next.conn === 'ok') set(settingsOpen, false)
    }
  }
  return (
    <Stack gap="sm">
      <Heading level={2}>连接 Multica</Heading>
      <Input label="Server URL" defaultValue={s.serverUrl} onChange={(v) => update(form, (x) => ({ ...x, serverUrl: v }))} />
      <Field label="工作区" description="留空：token 唯一的工作区">
        <Input label="工作区" labelHidden placeholder="slug 或 ID" defaultValue={s.workspaceSetting} onChange={(v) => update(form, (x) => ({ ...x, workspace: v }))} />
      </Field>
      <Input label="Token" type="password" placeholder={s.conn === 'off' ? 'mul_…' : '已保存；填写即替换'} value={f.token ?? ''} onChange={(v) => update(form, (x) => ({ ...x, token: v }))} />
      <Row gap="xs">
        <Button tone="accent" disabled={read(busy) || (s.conn === 'off' && !f.token?.trim())} onPress={save}>
          保存并连接
        </Button>
        {s.conn !== 'off' ? (
          <Button variant="ghost" onPress={() => set(settingsOpen, false)}>
            返回
          </Button>
        ) : null}
        {s.conn !== 'off' ? (
          <Button variant="ghost" tone="danger" onPress={() => run(async () => set(state, await plugin.request('disconnect')))}>
            删除 token
          </Button>
        ) : null}
      </Row>
    </Stack>
  )
}

export default function Panel() {
  const s = read(state)
  const n = read(notice)
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading>Multica</Heading>
        <Row gap="none">
          <IconButton icon="refresh" label="刷新" variant="ghost" size="sm" disabled={!s || s.conn === 'off'} onPress={() => run(async () => set(state, await plugin.request('refresh')))} />
          <IconButton icon="settings" label="连接设置" variant="ghost" size="sm" onPress={() => set(settingsOpen, !read(settingsOpen))} />
        </Row>
      </Row>
      {n ? (
        <Callout tone={n.tone}>
          <Row justify="between" align="center">
            <Text size="sm">{n.text}</Text>
            <IconButton icon="close" label="关闭" variant="ghost" size="xs" onPress={() => set(notice, null)} />
          </Row>
        </Callout>
      ) : null}
      {!s ? (
        <Skeleton lines={4} label="加载中" />
      ) : read(settingsOpen) || s.conn === 'off' ? (
        <ConnectView s={s} />
      ) : read(openId) ? (
        <DetailView s={s} />
      ) : (
        <Stack gap="sm">
          {s.conn === 'auth' || s.conn === 'error' ? (
            <Callout tone="danger" title={s.conn === 'auth' ? '认证失败' : '连接失败'}>
              {s.message}
            </Callout>
          ) : null}
          <Tabs
            label="视图"
            value={read(tab)}
            onChange={(v) => {
              set(tab, v)
              set(listing, null)
              set(selecting, false)
              void loadTab()
            }}
          >
            <Tab value="inbox" label={`收件箱 ${s.unread}`}>
              <Tree data={read(inbox)} empty="收件箱为空" />
            </Tab>
            {TABS.map((t) => (
              <Tab key={t} value={t} label={s.counts[t] === undefined ? STATUS[t].label : `${STATUS[t].label} ${s.counts[t]}`}>
                <IssuesTab s={s} />
              </Tab>
            ))}
          </Tabs>
        </Stack>
      )}
    </Stack>
  )
}

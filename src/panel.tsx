// The Multica panel: inbox tree, issues by status, issue detail, connect form.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Collapsible,
  EmptyState,
  Field,
  Heading,
  host,
  IconButton,
  Input,
  List,
  ListItem,
  Markdown,
  plugin,
  Progress,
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
  Toolbar,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import { BUILT_IN, type Detail, type Filters, type GroupBy, type Head, type Listing, type News, type Outcome, type Section, type State, type TreeNode } from './protocol'
import { age, shortName } from './tree'

/** Names come from the server's catalog; built-in keys keep their own tone, custom ones their category's. */
const TONE: Record<string, Tone> = { in_progress: 'warning', in_review: 'accent', blocked: 'danger', done: 'success', cancelled: 'danger' }
const BY_CATEGORY: Record<string, Tone> = { started: 'warning', done: 'success', closed: 'danger' }
function look(key: string): { name: string; tone?: Tone } {
  const st = read(state)?.statuses.find((x) => x.key === key) ?? BUILT_IN.find((x) => x.key === key)
  return { name: st?.name ?? key, tone: TONE[key] ?? BY_CATEGORY[st?.category ?? ''] }
}
const BADGE: Record<string, Tone> = { '@你': 'accent', 通过: 'success', 需补充: 'warning' }
const FILTERS: [field: string, name: string][] = [
  ['assignee', '经办人'],
  ['label', '标签']
]

export const state = atom<State | null>(null)
export const inbox = atom<Listing | null>(null)
export const listing = atom<Listing | null>(null)
export const tab = atom('tab', 'inbox', { persist: 'plugin' })
export const status = atom('status', 'in_review', { persist: 'plugin' })
export const closed = atom<string[]>('closed', [], { persist: 'plugin' })
export const text = atom('text', '', { persist: 'plugin' })
export const filters = atom<Filters>('filters', {}, { persist: 'plugin' })
export const groupBy = atom<GroupBy>('groupBy', 'parent', { persist: 'plugin' })
export const view = atom('inboxView', { unread: false, mention: false, project: '' }, { persist: 'plugin' })
const openId = atom<string | null>('openId', null, { persist: 'plugin' })
const openNews = atom<News | null>(null)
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
const comment = atom('')

const errorText = (e: unknown) => (e as Error).message || String(e)

async function run<T>(work: () => Promise<T>): Promise<T | undefined> {
  set(busy, true)
  try {
    const out = await work()
    set(notice, null)
    return out
  } catch (e) {
    set(notice, { tone: 'danger', text: errorText(e) })
  } finally {
    set(busy, false)
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
async function loadTab(): Promise<void> {
  if (read(tab) === 'inbox' || read(state)?.conn !== 'ok') return
  try {
    set(listing, await plugin.request('issues.query', { status: read(status), text: read(text), filters: read(filters), groupBy: read(groupBy) }))
  } catch (e) {
    set(listing, { sections: [], total: 0, error: errorText(e) })
  }
}
/** A new query shows other issues, so a batch selection made on the old one is dropped. */
function requery(change: () => void, delayMs = 0): void {
  change()
  set(picked, [])
  set(confirming, false)
  set(outcomes, null)
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => void loadTab(), delayMs)
}

async function openIssue(id: string, news: News | null = null): Promise<void> {
  set(openId, id)
  set(openNews, news)
  set(detail, null)
  set(comment, '')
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
  const failed = out?.filter((o) => o.error) ?? []
  if (failed.length) set(notice, { tone: 'danger', text: `${failed.length} 个失败：${failed[0].error}` })
  return out
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('state', (s) => {
      const was = read(state)?.conn
      set(state, s)
      if (s.conn === 'ok' && was !== 'ok') {
        void loadTab()
        void reloadDetail()
      }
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
    // The issue open before a reload comes back once the worker is connected.
    if (s.conn === 'ok') void reloadDetail()
  })
  void plugin.request('inbox.get').then((l) => set(inbox, l))
}

/** Not started is hollow, so the shape tells it apart where tones are close. */
function Mark({ status: key }: { status: string }) {
  const l = look(key)
  return (
    <Box shrink={false}>
      <Text size="xs" tone={l.tone} muted={!l.tone}>
        {l.tone ? '●' : '○'}
      </Text>
    </Box>
  )
}

const names = (nodes: TreeNode[], parent: string) => nodes.map((n) => shortName(n.title, nodes.map((x) => x.title), parent))
const parents = (nodes: TreeNode[]): string[] => nodes.flatMap((n) => (n.children.length ? [n.key, ...parents(n.children)] : []))

function NodeRow({ node, name, depth, now }: { node: TreeNode; name: string; depth: number; now: number }) {
  const shut = read(closed).includes(node.key)
  const toggle = () => update(closed, (c) => (shut ? c.filter((k) => k !== node.key) : [...c, node.key]))
  const id = node.issueId
  return (
    <Stack gap="none">
      <Row gap="xs" align="center">
        {depth ? <Box width={depth * 16} shrink={false} /> : null}
        {node.children.length ? (
          <IconButton icon={shut ? 'expand' : 'collapse'} label={`${shut ? '展开' : '收起'} ${name}`} variant="ghost" size="xs" onPress={toggle} />
        ) : (
          <Box width={24} shrink={false} />
        )}
        <Box grow>
          {read(selecting) && id ? (
            <Checkbox label={name} checked={read(picked).includes(id)} onChange={(on) => update(picked, (p) => (on ? [...p, id] : p.filter((x) => x !== id)))} />
          ) : (
            <List label={node.title}>
              <ListItem
                onPress={() => {
                  if (!id) return
                  // Only inbox rows are ever unread; the issues tab and sub-issue lists read nothing.
                  if (node.unread) void plugin.request('inbox.read', { id }).catch((e) => set(notice, { tone: 'warning', text: errorText(e) }))
                  void openIssue(id, node.news)
                }}
              >
                <Row gap="xs" align="center">
                  <Mark status={node.status} />
                  <Box grow minWidth={0}>
                    <Text truncate weight={node.unread ? 'semibold' : 'regular'} muted={node.dim}>
                      {name}
                    </Text>
                  </Box>
                  {node.badge ? (
                    <Box shrink={false}>
                      <Text size="xs" weight="medium" tone={BADGE[node.badge] ?? 'neutral'} muted={!BADGE[node.badge]}>
                        {node.badge}
                      </Text>
                    </Box>
                  ) : null}
                  {node.progress ? <Done of={node.progress} /> : null}
                  {/* The name gives way; the mark or age keeps its width on one line. */}
                  <Box shrink={false}>
                    {/* An open parent leaves its children's dots to them; folded, it carries them. */}
                    {node.unread || (shut && node.unreadCount) ? (
                      <Text tone="danger" size="xs">
                        ●
                      </Text>
                    ) : node.at ? (
                      <Text muted size="xs">
                        {age(node.at, now)}
                      </Text>
                    ) : null}
                  </Box>
                </Row>
              </ListItem>
            </List>
          )}
        </Box>
      </Row>
      {shut ? null : names(node.children, name).map((n, i) => <NodeRow key={node.children[i].key} node={node.children[i]} name={n} depth={depth + 1} now={now} />)}
    </Stack>
  )
}

function Tree({ data, empty }: { data: Listing | null; empty: string }) {
  if (!data) return <Skeleton lines={4} label="加载中" />
  const now = Date.now()
  return (
    <Stack gap="sm">
      {data.error ? <Callout tone="danger">{data.error}</Callout> : null}
      {data.sections.length || data.error ? null : <EmptyState title={empty} icon="check" />}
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
          {names(s.nodes, '').map((n, i) => (
            <NodeRow key={s.nodes[i].key} node={s.nodes[i]} name={n} depth={0} now={now} />
          ))}
        </Stack>
      ))}
    </Stack>
  )
}

/** Sub-issues done of all, as a bar and n/m. */
function Done({ of: [done, total] }: { of: [number, number] }) {
  return (
    <Box direction="row" gap="xs" align="center" shrink={false}>
      <Box width={32}>
        <Progress label="子项进度" labelHidden value={Math.round((done / total) * 100)} />
      </Box>
      <Text muted size="xs">{`${done}/${total}`}</Text>
    </Box>
  )
}

function InboxTab() {
  const data = read(inbox)
  const v = read(view)
  // A row shows when it matches, or when anything under it does.
  const keep = (n: TreeNode): TreeNode[] => {
    const children = n.children.flatMap(keep)
    return children.length || (!n.dim && (!v.unread || n.unread) && (!v.mention || n.mention)) ? [{ ...n, children }] : []
  }
  const shown = data && {
    ...data,
    sections: data.sections.filter((sec) => !v.project || sec.title === v.project).map((sec) => ({ ...sec, nodes: sec.nodes.flatMap(keep) })).filter((sec) => sec.nodes.length)
  }
  const folded = read(closed).length > 0
  const filtering = v.unread || v.mention || !!v.project
  const projects = [...new Set([...(data?.sections.map((sec) => sec.title) ?? []), v.project].filter(Boolean))]
  return (
    <Stack gap="sm">
      {data && !data.sections.length && !filtering ? null : (
      <Toolbar label="收件箱筛选" gap="xs">
        <Button size="sm" variant={v.unread ? 'solid' : 'ghost'} tooltip="只看未读" onPress={() => update(view, (x) => ({ ...x, unread: !x.unread }))}>
          未读
        </Button>
        <Button size="sm" variant={v.mention ? 'solid' : 'ghost'} tooltip="只看提到我的" onPress={() => update(view, (x) => ({ ...x, mention: !x.mention }))}>
          @我
        </Button>
        <Select
          label="项目"
          labelHidden
          value={v.project || '*'}
          options={[{ value: '*', label: '全部项目' }, ...projects.map((p) => ({ value: p, label: p }))]}
          onChange={(p) => update(view, (x) => ({ ...x, project: p === '*' ? '' : p }))}
        />
        <Box grow />
        <IconButton
          icon={folded ? 'add' : 'remove'}
          label={folded ? '全部展开' : '全部收起'}
          variant="ghost"
          size="sm"
          onPress={() => set(closed, folded ? [] : (data?.sections.flatMap((sec) => parents(sec.nodes)) ?? []))}
        />
      </Toolbar>
      )}
      <Tree data={shown} empty={filtering ? '没有符合的' : '收件箱为空'} />
    </Stack>
  )
}

function IssuesTab({ s }: { s: State }) {
  const data = read(listing)
  const f = read(filters)
  const count = (nodes: TreeNode[]): number => nodes.reduce((n, x) => n + 1 + count(x.children), 0)
  const shown = data?.sections.reduce((n, sec) => n + count(sec.nodes), 0) ?? 0
  const statuses = s.statuses.filter((st) => !st.archived || s.counts[st.key])
  return (
    <Stack gap="sm">
      <Select
        label="状态"
        labelHidden
        value={read(status)}
        options={statuses.map((st) => ({ value: st.key, label: `${look(st.key).name} ${s.counts[st.key] ?? ''}`.trim() }))}
        onChange={(v) => requery(() => set(status, v))}
      />
      <Row gap="xs" align="center">
        <Box grow>
          <Input label="搜索" labelHidden type="search" placeholder="标题或编号" defaultValue={read(text)} onChange={(v) => requery(() => set(text, v), 300)} />
        </Box>
        <Select
          label="分组"
          labelHidden
          value={read(groupBy)}
          options={[
            { value: 'parent', label: '父问题' },
            { value: 'project', label: '项目' },
            { value: 'label', label: '标签' }
          ]}
          onChange={(v) => requery(() => set(groupBy, v as GroupBy))}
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
                    onChange={(on) => requery(() => update(filters, (all) => ({ ...all, [field]: on ? [...chosen, o.value] : chosen.filter((v) => v !== o.value) })))}
                  />
                ))}
              </Box>
            </Collapsible>
          )
        })}
      </Row>
      {read(selecting) ? <BatchBar s={s} /> : null}
      {data && data.total > shown ? <Text muted size="xs">{`${shown} / ${data.total}`}</Text> : null}
      <Tree data={data} empty="没有问题" />
    </Stack>
  )
}

function titleOf(id: string): string {
  const find = (nodes: TreeNode[]): string | undefined => nodes.map((node) => (node.key === id ? node.title : find(node.children))).find(Boolean)
  return read(listing)?.sections.map((s) => find(s.nodes)).find(Boolean) ?? id
}

function BatchBar({ s }: { s: State }) {
  const ids = read(picked)
  const what = read(action)
  const label = what === 'comment' ? '评论' : `设为「${look(what.slice(7)).name}」`
  const done = read(outcomes)
  if (done) {
    const failed = done.filter((o) => o.error)
    return (
      <Callout tone={failed.length ? 'danger' : 'success'} title={`完成 ${done.length - failed.length}，失败 ${failed.length}`}>
        {failed.map((o) => (
          <Text key={o.id} size="xs">{`${titleOf(o.id)}：${o.error}`}</Text>
        ))}
        <Button size="sm" variant="ghost" onPress={() => (set(outcomes, null), set(picked, failed.map((o) => o.id)))}>
          {failed.length ? '选中失败项' : '继续'}
        </Button>
      </Callout>
    )
  }
  if (read(confirming))
    return (
      <Callout tone="warning" title={`${ids.length} 项将${label}`}>
        {what === 'comment' ? <Text size="sm">{`评论和在 Multica 里写的一样，可能让这 ${ids.length} 项的经办智能体各开始一次运行。`}</Text> : null}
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
        <Text size="sm">{`${ids.length} 项`}</Text>
        <Select
          label="操作"
          labelHidden
          value={what}
          options={[...s.statuses.filter((st) => !st.archived).map((st) => ({ value: `status:${st.key}`, label: `设为${look(st.key).name}` })), { value: 'comment', label: '评论' }]}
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

const back = () => (set(openId, null), set(detail, null))

/** Where a marked line may wrap: a Latin word with its trailing space, else one character; spaces kept as no-break. */
const units = (s: string) => (s.match(/[\w.,:;!?'"%/+()-]+ ?|./gsu) ?? []).map((u) => u.replace(/ /g, ' '))

/**
 * A line of a result: `==phrase==` on a highlighter tint, `**bold**` bold. Text has no background, so a
 * marked line is a wrapping row of small pieces, the tinted ones in Boxes, and still flows like text.
 */
function Marked({ line }: { line: string }) {
  const parts = line.split(/(==[^=]+==|\*\*[^*]+\*\*)/).filter(Boolean)
  if (parts.length === 1 && parts[0] === line) return <Text size="sm">{line}</Text>
  return (
    <Box direction="row" wrap>
      {parts.flatMap((p, i) => {
        const mark = p.startsWith('==')
        const bold = p.startsWith('**')
        return units(mark || bold ? p.slice(2, -2) : p).map((u, j) =>
          mark ? (
            <Box key={`${i}.${j}`} background="warning">
              <Text size="sm">{u}</Text>
            </Box>
          ) : (
            <Text key={`${i}.${j}`} size="sm" weight={bold ? 'semibold' : 'regular'}>
              {u}
            </Text>
          )
        )
      })}
    </Box>
  )
}

/** A result in brief: the state badge on its own line, then each line full width. */
function Brief({ head }: { head: Head }) {
  return (
    <Stack gap="sm">
      {head.label ? (
        <Row>
          <Badge tone={BADGE[head.label] ?? 'neutral'}>{head.label}</Badge>
        </Row>
      ) : null}
      {head.lines.map((l, i) => (
        <Marked key={i} line={l} />
      ))}
    </Stack>
  )
}

function DetailView({ s }: { s: State }) {
  const d = read(detail)
  if (!d) return <Skeleton lines={6} label="加载中" />
  const st = look(d.status)
  const news = read(openNews) ?? d.news
  const change = async (what: string) => {
    const out = await write([d.id], what)
    if (out && !out.some((o) => o.error)) await reloadDetail()
  }
  return (
    <Stack gap="lg">
      <Row gap="xs" wrap>
        {/* With no known web address the links would point somewhere wrong: setting appUrl brings them back. */}
        {d.webUrl && s.canOpenApp ? (
          <Button size="sm" variant="outline" icon="open-external" onPress={() => run(() => plugin.request('issue.openApp', { id: d.id }))}>
            应用打开
          </Button>
        ) : null}
        {d.webUrl ? (
          <Button size="sm" variant="outline" icon="globe" onPress={() => run(() => host.call('shell.openExternal', { url: d.webUrl }))}>
            网页打开
          </Button>
        ) : null}
        <Box grow />
        {read(tab) === 'inbox' ? (
          <Button size="sm" variant="ghost" onPress={() => run(() => plugin.request('inbox.unread', { id: d.id }).then(back))}>
            标为未读
          </Button>
        ) : null}
      </Row>
      <Stack gap="xs">
        <Heading level={1}>{d.title}</Heading>
        {/* Status and assignee are shown once, by the controls that change them. */}
        <Row gap="xs" align="center" wrap>
          <Text muted size="xs">
            {d.identifier}
          </Text>
          <Mark status={d.status} />
          <Select
            label="状态"
            labelHidden
            value={d.status}
            options={[
              ...s.statuses.filter((x) => !x.archived || x.key === d.status).map((x) => ({ value: x.key, label: look(x.key).name })),
              ...(s.statuses.some((x) => x.key === d.status) ? [] : [{ value: d.status, label: st.name }])
            ]}
            disabled={read(busy)}
            onChange={(v) => void change(`status:${v}`)}
          />
          <Select
            label="经办人"
            labelHidden
            value={d.assignee || 'none'}
            options={s.options.assignee ?? []}
            disabled={read(busy)}
            onChange={(v) => void change(`assignee:${v === 'none' ? '' : v}`)}
          />
        </Row>
      </Stack>
      {d.conclusion ? <Brief head={d.conclusion} /> : null}
      {d.children.length ? (
        <Stack gap="xs">
          {d.progress ? (
            <Row justify="end">
              <Done of={d.progress} />
            </Row>
          ) : null}
          <Tree data={{ sections: [{ title: '', unreadCount: 0, latest: 0, nodes: d.children }], total: d.children.length, error: null }} empty="" />
        </Stack>
      ) : null}
      {news?.lines.length ? (
        <Stack gap="sm">
          <Text muted size="xs">{`${news.actor || '未知'} · ${age(news.at, Date.now())}前`}</Text>
          <Brief head={news} />
        </Stack>
      ) : null}
      <Collapsible title={`评论 ${d.comments.length}`}>
        <Stack gap="sm">
          {d.comments.map((c, i) => (
            <Stack key={`${c.at}-${i}`} gap="none">
              <Text size="xs" muted>{`${c.author || '未知'} · ${age(c.at, Date.now())}前`}</Text>
              <Markdown content={c.content} />
            </Stack>
          ))}
        </Stack>
      </Collapsible>
      <Textarea label="评论" labelHidden placeholder="评论" rows={2} value={read(comment)} onChange={(v) => set(comment, v)} />
      <Row>
        <Button
          size="sm"
          disabled={!read(comment).trim() || read(busy)}
          onPress={async () => {
            await change(`comment:${read(comment)}`)
            set(comment, '')
          }}
        >
          发送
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
      <Heading level={2}>连接</Heading>
      {s.conn === 'off' && s.message ? <Callout tone="warning">{s.message}</Callout> : null}
      <Input label="Server URL" defaultValue={s.serverUrl} onChange={(v) => update(form, (x) => ({ ...x, serverUrl: v }))} />
      <Field label="工作区" description="留空：token 唯一的工作区">
        <Input label="工作区" labelHidden placeholder="slug 或 ID" defaultValue={s.workspaceSetting} onChange={(v) => update(form, (x) => ({ ...x, workspace: v }))} />
      </Field>
      <Input label="Token" type="password" placeholder={s.conn === 'off' ? 'mul_…' : '已保存；填写即替换'} value={f.token ?? ''} onChange={(v) => update(form, (x) => ({ ...x, token: v }))} />
      <Row gap="xs">
        <Button tone="accent" disabled={read(busy) || (s.conn === 'off' && !f.token?.trim())} onPress={save}>
          连接
        </Button>
        {s.conn !== 'off' ? (
          <Button variant="ghost" onPress={() => set(settingsOpen, false)}>
            返回
          </Button>
        ) : null}
        {s.conn !== 'off' ? (
          <Button variant="ghost" tone="danger" onPress={() => run(async () => set(state, await plugin.request('disconnect')))}>
            断开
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
        <Row gap="xs" align="center">
          {/* Orca's icon set has no left chevron, so the back control is a ghost button with the glyph. */}
          {s && read(openId) && !read(settingsOpen) && s.conn !== 'off' ? (
            <Button size="sm" variant="ghost" tooltip="返回" onPress={back}>
              ‹
            </Button>
          ) : null}
          <Heading>Multica Inbox</Heading>
        </Row>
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
            <Callout tone="danger" title={s.conn === 'auth' ? 'token 无效' : '无法连接'}>
              {s.message}
            </Callout>
          ) : null}
          <Tabs
            label="视图"
            value={read(tab)}
            onChange={(v) => {
              set(listing, null)
              set(selecting, false)
              requery(() => set(tab, v))
            }}
          >
            <Tab value="inbox" label={`收件箱 ${s.unread}`}>
              <InboxTab />
            </Tab>
            <Tab value="issues" label="问题">
              <IssuesTab s={s} />
            </Tab>
          </Tabs>
        </Stack>
      )}
    </Stack>
  )
}

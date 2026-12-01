// Made-up data for the panel tests and `orca plugin check`.
import { digest, head } from './multica'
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
  news: null,
  badge: '',
  mention: false,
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

const news = (actor: string, min: number, ...lines: string[]) => ({ actor, at: ago(min), label: '', lines })
// Titles shaped like real ones: long Chinese sentences, some with a 【】 or colon lead-in.
export const INBOX: Listing = {
  sections: buildTree(
    [
      item('epic', '【支付改造】回调、对账与退款三条链路统一到新的结算服务', { dim: true, at: 0, status: 'in_progress' }),
      item('hook', '【支付改造】回调重试：失败后按指数退避重试，超过上限转人工并通知值班', {
        parentId: 'epic',
        status: 'in_review',
        at: ago(5),
        unread: true,
        mention: true,
        badge: '@你',
        news: news('Builder', 5, '重试已加退避', '上限 5 次', '失败转人工')
      }),
      item('refund', '退款接口：部分退款的金额校验与幂等键处理和支付保持一致', { parentId: 'epic', status: 'in_progress', at: ago(40), unread: true, badge: '需补充', news: news('Reviewer', 40, '缺少重复请求的用例。') }),
      item('doc', '对账手册：补上仪表盘链接，并写清每日对账失败的排查步骤', { parentId: 'epic', status: 'done', at: ago(180), badge: '', news: news('Alice', 180, '链接已补。') }),
      item('ci', '登录测试偶发失败（2026-11-28）', { groups: ['未归项目'], status: 'blocked', at: ago(2 * 1440), unread: true, badge: '转交', news: news('Builder', 2880, '缺复现步骤。') }),
      item('cleanup', '库存盘点与货架标签对齐，删掉不再销售的商品和过期的促销说明', { groups: ['未归项目'], status: 'todo', at: ago(3 * 1440), news: news('Alice', 4320, '已列出待删清单。') })
    ],
    new Map([['epic', [2, 5]]])
  ),
  total: 5,
  error: null
}

export const LISTING: Listing = {
  sections: buildTree(
    [
      item('i1', '【结算服务】接入新的对账接口，旧接口保留一个版本后下线', { status: 'in_review', groups: [''] }),
      item('i2', '对账接口：分页参数与旧接口对齐', { status: 'in_review', parentId: 'i1', groups: [''], at: ago(10) }),
      item('i3', '深色主题下表格分隔线对比度不足，需要换成主题自带的颜色', { status: 'in_review', groups: [''], at: ago(90) }),
      item('i4', '发布说明：本周三个修复和一个新开关', { status: 'qa_check', groups: [''], at: ago(200) })
    ],
    new Map([['i1', [0, 1]]])
  ),
  total: 12,
  error: null
}

// Descriptions and comments of real length and shape: the result block on top, then the rest.
const DESCRIPTION = `==已完成==
1. 支付回调失败后按指数退避重试，超过 5 次转人工处理。
2. 退避从 30 秒起翻倍，==高峰期不会压垮第三方==，也不会丢单。
3. 请在预发环境确认值班群能收到带订单号的通知。

## 背景

支付回调目前失败即丢，月底对账时才发现漏单，需要人工补单。这次把回调重试统一到结算服务里。

## 验收标准

| 项 | 方法 | 结果 |
| --- | --- | --- |
| 退避间隔 | 单元测试 | 通过 |
| 转人工 | 预发环境演练 | 通过 |`
const DESCRIPTION_OLD = `==通过== **回调失败后按指数退避重试，超过 5 次转人工。值班群会收到带订单号的通知。对账与退款不受影响。月底再复查一次。**

## 背景

支付回调目前失败即丢，月底对账时才发现漏单。`
const COMMENT = `1. 退避上限改成 5 次，间隔从 30 秒起翻倍。
2. 转人工后值班群会收到==带订单号==的通知。
3. 对账报表加了重试次数一列，截图在附件里。`
const COMMENT_OLD = `已按评审意见改完
- 退避上限改成 5 次
- 值班通知带上订单号`

export const DETAIL: Detail = {
  id: 'hook',
  identifier: 'ACME-12',
  title: '【支付改造】回调重试：失败后按指数退避重试，超过上限转人工并通知值班',
  status: 'in_review',
  assignee: 'agent:a1',
  assigneeName: 'Builder',
  updatedAt: ago(5),
  conclusion: head(DESCRIPTION),
  children: buildTree([item('k1', '退避参数', { status: 'done', groups: [''] }), item('k2', '告警接入', { status: 'in_progress', groups: [''] })]).flatMap((s) => s.nodes),
  progress: [1, 2],
  news: { actor: 'Builder', at: ago(5), ...digest(COMMENT) },
  comments: [
    { author: 'Builder', at: ago(5), content: COMMENT },
    { author: 'Alice', at: ago(90), content: '退避上限 3 次太少了，月底高峰时第三方回调本身就慢，建议放到 5 次，并且转人工时要带上订单号，不然值班的人还要再去查一遍。' }
  ],
  webUrl: 'https://multica.example/acme/issues/ACME-12'
}

/** The older result shape: state and a bold paragraph, and a comment with bullets. */
export const DETAIL_OLD: Detail = { ...DETAIL, conclusion: head(DESCRIPTION_OLD), news: { actor: 'Alice', at: ago(90), ...digest(COMMENT_OLD) } }

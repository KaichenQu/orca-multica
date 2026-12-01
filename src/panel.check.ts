// Scenarios `orca plugin check` renders; the requests stand in for the worker.
import { defineCheck } from 'orca/testing'
import { DETAIL, DETAIL_EN, DETAIL_OLD, INBOX, INBOX_EN, LISTING, OFF, STATE } from './fixtures'

const EMPTY = { sections: [], total: 0, error: null }

const worker = (state = STATE) => ({
  'state.get': state,
  'inbox.get': INBOX,
  'issues.query': LISTING,
  'issue.get': DETAIL
})

export default defineCheck({
  connect: { requests: worker(OFF) },
  inbox: { requests: worker() },
  inboxCollapsed: { requests: worker(), persisted: { plugin: { closed: ['epic'] } } },
  issues: { requests: worker(), persisted: { plugin: { tab: 'issues' } } },
  byLabel: { requests: worker(), persisted: { plugin: { tab: 'issues', groupBy: 'label' } } },
  authError: { requests: worker({ ...STATE, conn: 'auth', message: '401 invalid token' }) },
  unreadOnly: { requests: worker(), persisted: { plugin: { inboxView: { unread: true, mention: false, project: '' } } } },
  detail: { requests: worker(), persisted: { plugin: { openId: 'hook' } } },
  detailOld: { requests: { ...worker(), 'issue.get': DETAIL_OLD }, persisted: { plugin: { openId: 'hook' } } },
  // The catalog pictures: English sample data.
  listingInbox: { requests: { ...worker({ ...STATE, unread: 4 }), 'inbox.get': INBOX_EN } },
  listingDetail: { requests: { ...worker(), 'issue.get': DETAIL_EN }, persisted: { plugin: { openId: 'hook' } } },
  empty: { requests: { ...worker({ ...STATE, unread: 0 }), 'inbox.get': EMPTY } }
})

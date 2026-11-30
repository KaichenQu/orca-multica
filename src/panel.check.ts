// Scenarios `orca plugin check` renders; the requests stand in for the worker.
import { defineCheck } from 'orca/testing'
import { DETAIL, INBOX, LISTING, OFF, STATE } from './fixtures'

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
  statusTab: { requests: worker(), persisted: { plugin: { tab: 'in_review' } } },
  byLabel: { requests: worker(), persisted: { plugin: { tab: 'in_review', groupBy: 'label' } } },
  authError: { requests: worker({ ...STATE, conn: 'auth', message: '401 invalid token' }) }
})

import { assert, describe, test } from 'orca/testing'
import { builtIns, setLocale, t } from './i18n'
import { age } from './tree'

describe('i18n', () => {
  test('any zh locale reads Chinese, every other one English', () => {
    const now = Date.now()
    const read = (locale: string) => (setLocale(locale), [t.inboxTab(3), age(now - 3 * 3600_000, now), builtIns().find((s) => s.key === 'in_review')?.name])
    assert.deepEqual(read('zh-CN'), ['收件箱 3', '3 小时', '审核中'])
    assert.deepEqual(read('zh'), ['收件箱 3', '3 小时', '审核中'])
    assert.deepEqual(read('en-GB'), ['Inbox 3', '3 h', 'In Review'])
    assert.deepEqual(read('fr-FR'), ['Inbox 3', '3 h', 'In Review'])
    assert.equal(setLocale('de'), false, 'English to English is no change')
    assert.equal(setLocale('zh-TW'), true)
    setLocale('en')
  })
})

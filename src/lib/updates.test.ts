import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  channelLabel,
  dismissUpdateVersion,
  formatMegabytes,
  getUpdateChannel,
  isUpdateDismissed,
  setUpdateChannel,
  updateKey,
} from './updates.ts'

function mockStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
  }
}

test('update channel defaults to stable, toggles to beta and back, and clears dismissal on switch', t => {
  const storage = mockStorage()
  const prevStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  t.after(() => { Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage }) })

  assert.equal(getUpdateChannel(), 'stable')
  assert.equal(channelLabel('stable'), 'Estável')
  assert.equal(channelLabel('beta'), 'Beta')
  assert.equal(formatMegabytes(26 * 1048576), '26.0 MB')

  const key = updateKey({
    channel: 'stable',
    installedVersion: '1.3.0',
    installedVersionCode: 10,
    installedChannel: 'stable',
    status: 'available',
    checkedAt: Date.now(),
    remote: {
      channel: 'stable',
      version: '1.4.0',
      versionCode: 11,
      title: 'Stormusic 1.4.0',
      notes: ['Melhoria'],
      apkUrl: 'https://github.com/Thomas4ugust0/Stormusic/releases/download/channel-stable/Stormusic-stable.apk',
    },
  })
  dismissUpdateVersion(key)
  assert.equal(isUpdateDismissed(key), true)

  setUpdateChannel('beta')
  assert.equal(getUpdateChannel(), 'beta')
  assert.equal(isUpdateDismissed(key), false)

  setUpdateChannel('stable')
  assert.equal(getUpdateChannel(), 'stable')
})

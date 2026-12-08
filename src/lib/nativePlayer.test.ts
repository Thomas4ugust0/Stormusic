import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NativePlayer, type NativeSnapshot } from './nativePlayer.ts'
import type { Track } from './data.ts'

const track = (ytId: string): Track => ({ ytId, id: 'yt:' + ytId, title: ytId, artist: 'Artist', genre: 'rock', sub: '', dur: 180, moods: [], energy: 0.5 })
const a = track('abcdefghijk'), b = track('12345678901')
const snapshot = (id = a.ytId): NativeSnapshot => ({ status: 'playing', wantPlay: true, trackId: id, position: 12, duration: 180, tracks: [a, b], index: id === a.ytId ? 0 : 1, ended: false, history: {}, error: '' })

test('native adapter hands queue to service, ignores stale snapshots, follows autonomous transitions and survives UI teardown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: Record<string, any>[] = []
  const window = Object.assign(new EventTarget(), { StormusicNative: { postMessage: (raw: string) => requests.push(JSON.parse(raw)) } })
  const document = Object.assign(new EventTarget(), { hidden: false })
  Object.assign(globalThis, { window, document })
  const updates: NativeSnapshot[] = [], warnings: string[] = []
  let ended = 0
  const player = new NativePlayer({ state: () => {}, time: () => {}, source: () => {}, warning: text => warnings.push(text), ended: () => ended++ }, value => updates.push(value))
  t.after(() => { player.destroy(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })
  const respond = async (request: Record<string, any>, payload: NativeSnapshot) => {
    window.dispatchEvent(new CustomEvent('stormusic-native', { detail: { requestId: request.requestId, payload } }))
    await Promise.resolve(); await Promise.resolve()
  }
  assert.equal(requests[0].type, 'snapshot')
  player.setQueue([a, b], a.ytId)
  player.intent(true, true)
  const loading = player.load(a.ytId, () => { throw Error('Native playback must not resolve audio in JS') })
  assert.equal(requests[1].type, 'queue'); assert.equal(requests[1].selected, a.ytId)
  assert.deepEqual(requests[1].tracks, [a, b])
  await respond(requests[0], snapshot(b.ytId))
  assert.equal(updates.length, 0, 'old snapshot must not overwrite a newer queue selection')
  await respond(requests[1], snapshot()); await loading
  assert.equal(player.state.trackId, a.ytId)
  const before = requests.length
  await player.load(a.ytId, null)
  assert.equal(requests.length, before, 'same track from service must not restart playback')
  t.mock.timers.tick(1000)
  await respond(requests.at(-1)!, snapshot(b.ytId))
  assert.equal(player.state.trackId, b.ytId); assert.equal(updates.at(-1)?.index, 1)
  player.audio.currentTime = 40
  assert.equal(requests.at(-1)?.type, 'seek'); assert.equal(requests.at(-1)?.position, 40)
  await respond(requests.at(-1)!, { ...snapshot(b.ytId), position: 40 })
  assert.equal(player.audio.currentTime, 40)
  t.mock.timers.tick(1000)
  await respond(requests.at(-1)!, { ...snapshot(b.ytId), ended: true })
  assert.equal(ended, 1)
  t.mock.timers.tick(1000)
  await respond(requests.at(-1)!, { ...snapshot(b.ytId), ended: true })
  assert.equal(ended, 1, 'queue exhaustion reported once')
  const count = requests.length
  player.destroy(); t.mock.timers.tick(15000)
  assert.equal(requests.length, count, 'teardown must neither pause the service nor continue polling')
  assert.deepEqual(warnings, [])
})

test('pause during initial native load wins over the late play response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: Record<string, any>[] = []
  const window = Object.assign(new EventTarget(), { StormusicNative: { postMessage: (raw: string) => requests.push(JSON.parse(raw)) } })
  Object.assign(globalThis, { window, document: Object.assign(new EventTarget(), { hidden: false }) })
  const player = new NativePlayer({ state: () => {}, time: () => {}, source: () => {}, warning: () => {}, ended: () => {} }, () => {})
  t.after(() => { player.destroy(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })
  const respond = async (request: Record<string, any>, payload: NativeSnapshot) => {
    window.dispatchEvent(new CustomEvent('stormusic-native', { detail: { requestId: request.requestId, payload } }))
    await Promise.resolve(); await Promise.resolve()
  }
  player.setQueue([a, b], a.ytId); player.intent(true, true)
  const loading = player.load(a.ytId, null)
  player.intent(false)
  assert.equal(requests[2].type, 'pause')
  await respond(requests[2], { ...snapshot(), status: 'paused', wantPlay: false })
  await respond(requests[1], snapshot()); await loading
  await respond(requests[0], snapshot())
  assert.equal(player.state.wantPlay, false)
  assert.equal(player.state.status, 'paused')
})

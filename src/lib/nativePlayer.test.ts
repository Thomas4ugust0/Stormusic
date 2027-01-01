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

test('delta snapshots preserve cached queue/history, use onmessage bridge, skip redundant state callbacks and avoid syncPolicy echo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: Record<string, any>[] = []
  const bridge: { postMessage: (raw: string) => void; onmessage?: (event: MessageEvent<string>) => void } = {
    postMessage: (raw: string) => requests.push(JSON.parse(raw)),
  }
  const window = Object.assign(new EventTarget(), { StormusicNative: bridge })
  Object.assign(globalThis, { window, document: Object.assign(new EventTarget(), { hidden: false }) })
  const states: any[] = [], snapshots: NativeSnapshot[] = []
  const player = new NativePlayer(
    { state: s => states.push(s), time: () => {}, source: () => {}, warning: () => {}, ended: () => {} },
    snap => snapshots.push(snap),
  )
  t.after(() => { player.destroy(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })

  const respondMessage = async (req: Record<string, any>, payload: Record<string, unknown>, playShortcutId?: number) => {
    bridge.onmessage!(new MessageEvent('message', {
      data: JSON.stringify({ requestId: req.requestId, ...(playShortcutId ? { playShortcutId } : {}), payload }),
    }))
    await Promise.resolve(); await Promise.resolve()
  }

  const now = Date.now()
  // Initial full snapshot with version markers
  await respondMessage(requests[0], {
    ...snapshot(a.ytId),
    history: { [a.ytId]: { at: now, startedAt: now - 5000, seconds: 5, track: a } },
    queueVersion: 1,
    historyVersion: 2,
    feedbackVersion: 0,
    unplayableVersion: 1,
    unplayableIds: [],
  })
  assert.equal(states.length, 1)
  assert.equal(snapshots[0].tracksChanged, true)
  assert.equal(snapshots[0].historyChanged, true)

  // Calling syncPolicy with history already reported by native must NOT echo a redundant syncPolicy command
  const beforeSync = requests.length
  player.syncPolicy(1, [{ id: a.ytId, at: now, title: a.title, artist: a.artist }])
  assert.equal(requests.length, beforeSync + 1, 'initial repeatDays policy sync runs once')
  assert.deepEqual(requests.at(-1)!.recent, [], 'already-known native history is not echoed back')
  await respondMessage(requests.at(-1)!, {
    status: 'playing', wantPlay: true, trackId: a.ytId, position: 13, duration: 180, index: 0, ended: false, error: '',
    queueVersion: 1, historyVersion: 2, feedbackVersion: 0, unplayableVersion: 1,
  })
  // Calling syncPolicy again with same repeatDays and no novel entries sends zero commands
  const afterFirstSync = requests.length
  player.syncPolicy(1, [{ id: a.ytId, at: now, title: a.title, artist: a.artist }])
  assert.equal(requests.length, afterFirstSync)

  // Next 1s poll sends known versions and receives a tiny delta snapshot without tracks/history
  t.mock.timers.tick(1000)
  const pollReq = requests.at(-1)!
  assert.equal(pollReq.type, 'snapshot')
  assert.equal(pollReq.knownQueue, 1)
  assert.equal(pollReq.knownHistory, 2)
  assert.equal(pollReq.knownFeedback, 0)
  assert.equal(pollReq.knownUnplayable, 1)
  await respondMessage(pollReq, {
    status: 'playing', wantPlay: true, trackId: a.ytId, position: 14, duration: 180, index: 0, ended: false, error: '',
    queueVersion: 1, historyVersion: 2, feedbackVersion: 0, unplayableVersion: 1,
  })
  assert.equal(states.length, 1, 'steady playback poll must not re-fire hooks.state')
  const latest = snapshots.at(-1)!
  assert.equal(latest.tracksChanged, false)
  assert.equal(latest.historyChanged, false)
  assert.equal(latest.tracks.length, 2, 'cached tracks remain populated on delta snapshot')
  assert.equal(player.position, 14)
})

test('deferred radio queue syncs seamlessly when radio resolves before initial native load returns', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: Record<string, any>[] = []
  const window = Object.assign(new EventTarget(), { StormusicNative: { postMessage: (raw: string) => requests.push(JSON.parse(raw)) } })
  Object.assign(globalThis, { window, document: Object.assign(new EventTarget(), { hidden: false }) })
  const snapshots: NativeSnapshot[] = []
  const player = new NativePlayer({ state: () => {}, time: () => {}, source: () => {}, warning: () => {}, ended: () => {} }, s => snapshots.push(s))
  t.after(() => { player.destroy(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })
  const respond = async (request: Record<string, any>, payload: NativeSnapshot) => {
    window.dispatchEvent(new CustomEvent('stormusic-native', { detail: { requestId: request.requestId, payload } }))
    await Promise.resolve(); await Promise.resolve()
  }

  // Initial playRadio starts with [a] and allowSelectedRepeatNext
  player.allowSelectedRepeatNext = true
  player.setQueue([a], a.ytId)
  player.intent(true, true)
  const loading = player.load(a.ytId, null)
  assert.equal(requests[1].type, 'queue')
  assert.equal(requests[1].allowSelectedRepeat, true)
  assert.equal(requests[1].tracks.length, 1)

  // Before native responds to load([a]), cached radio populates [a, b]
  player.setQueue([a, b], a.ytId)

  // Now native responds to the initial 1-track load
  await respond(requests[1], { ...snapshot(a.ytId), tracks: [a] })
  await loading

  // Must NOT revert UI to 1 track and must immediately dispatch preserve:true with [a, b]
  assert.equal(snapshots.at(-1)?.tracksChanged, false)
  assert.equal(snapshots.at(-1)?.tracks.length, 2)
  const preserveReq = requests.at(-1)!
  assert.equal(preserveReq.type, 'queue')
  assert.equal(preserveReq.preserve, true)
  assert.equal(preserveReq.tracks.length, 2)
})

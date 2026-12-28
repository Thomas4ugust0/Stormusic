import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Player } from './player.ts'

class FakeAudio {
  preload = ''; src = ''; dataset: Record<string, string> = {}; paused = true; ended = false
  duration = 180; currentTime = 0; readyState = 4; plays = 0; reject = false
  onplaying?: () => void; onpause?: () => void; onwaiting?: () => void; ontimeupdate?: () => void; onended?: () => void
  async play() { this.plays++; if (this.reject) throw new Error('NotAllowedError'); this.paused = false; this.onplaying?.() }
  pause() { if (!this.paused) { this.paused = true; queueMicrotask(() => this.onpause?.()) } }
  load() {}
  removeAttribute(name: string) { if (name === 'src') this.src = '' }
}
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done }); return { resolve, promise } }
const source = (url: string) => ({ url, source: 'fixture' })
test('adapter rejects stale loads, respects pause, and handles autoplay rejection and external pause', async t => {
  t.mock.method(globalThis, 'setTimeout', setTimeout)
  Object.assign(globalThis, { Audio: FakeAudio })
  const warnings: string[] = []
  const player = new Player({ state: () => {}, source: () => {}, time: () => {}, ended: () => {}, warning: message => warnings.push(message) })
  t.after(() => player.destroy())
  player.intent(true)
  const first = deferred<ReturnType<typeof source>>()
  const loading = player.load('first', () => first.promise)
  player.intent(false); first.resolve(source('first')); await loading
  assert.equal((player.audio as unknown as FakeAudio).plays, 0)
  const stale = deferred<ReturnType<typeof source>>()
  const old = player.load('old', () => stale.promise)
  await player.load('new', async () => source('new'))
  stale.resolve(source('old')); await old
  assert.equal(player.audio.src, 'new')
  const audio = player.audio as unknown as FakeAudio
  audio.reject = true; player.intent(true); await new Promise(done => setImmediate(done))
  assert.equal(player.state.wantPlay, false); assert.equal(player.state.status, 'paused'); assert.equal(warnings.length, 1)
  audio.reject = false; player.intent(true); await new Promise(done => setImmediate(done))
  assert.equal(player.state.status, 'playing')
  audio.pause(); await new Promise(done => setImmediate(done))
  assert.equal(player.state.wantPlay, false)
})
test('prepared audio swaps without resolving twice; waiting advance fires once and is cancelled by pause', async t => {
  Object.assign(globalThis, { Audio: FakeAudio })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let advances = 0
  const player = new Player({ state: () => {}, source: () => {}, time: () => {}, warning: () => {}, ended: () => advances++ })
  t.after(() => player.destroy())
  player.intent(true); await player.load('first', async () => source('first'))
  const old = player.audio
  await player.prepare('next', async () => source('next'))
  await player.load('next', async () => { throw new Error('must use reserve') })
  assert.notEqual(player.audio, old); assert.equal(player.audio.src, 'next'); assert.equal(player.state.status, 'playing')
  const audio = player.audio as unknown as FakeAudio
  audio.onwaiting?.(); t.mock.timers.tick(4999); assert.equal(advances, 0)
  player.intent(false); t.mock.timers.tick(1); assert.equal(advances, 0)
  player.intent(true); audio.onwaiting?.(); t.mock.timers.tick(5000); assert.equal(advances, 1)
  audio.onended?.(); assert.equal(advances, 1)
})


test('background playback skips timer-based crossfade and keeps the prepared handoff', async t => {
  Object.assign(globalThis, { Audio: FakeAudio })
  const document = Object.assign(new EventTarget(), { hidden: false })
  Object.assign(globalThis, { document })
  const advances: (boolean | undefined)[] = []
  const player = new Player({ state: () => {}, source: () => {}, time: () => {}, warning: () => {}, ended: fade => advances.push(fade) })
  t.after(() => { player.destroy(); Reflect.deleteProperty(globalThis, 'document') })
  player.intent(true); await player.load('first', async () => source('first'))
  await player.prepare('next', async () => source('next'))
  const audio = player.audio as unknown as FakeAudio
  document.hidden = true; document.dispatchEvent(new Event('visibilitychange'))
  audio.currentTime = 177; audio.ontimeupdate?.()
  assert.deepEqual(advances, [])
  audio.currentTime = 179.9; audio.ontimeupdate?.()
  assert.deepEqual(advances, [false])
  await player.load('next', async () => { throw Error('must use prepared audio') })
  assert.equal(player.audio.src, 'next')
  assert.equal(player.audio.volume, 1)
  assert.equal(player.fadeTimer, undefined)
})

test('enabling and disabling effects mid-track preserves playback, position and audible gain', async t => {
  Object.assign(globalThis, { Audio: FakeAudio })
  const param = () => ({ value: 0, setTargetAtTime(value: number) { this.value = value }, setValueAtTime(value: number) { this.value = value }, cancelScheduledValues() {} })
  const node = () => ({ connect(next: unknown) { return next }, gain: param(), frequency: param(), Q: param(), type: '', fftSize: 1024, getFloatTimeDomainData() {} })
  class Context {
    currentTime = 0; state = 'running'; destination = node()
    createMediaElementSource() { return node() }
    createAnalyser() { return node() }
    createBiquadFilter() { return node() }
    createGain() { return node() }
    async resume() { this.state = 'running' }
    async close() { this.state = 'closed' }
  }
  Object.assign(globalThis, { AudioContext: Context })
  const player = new Player({ state: () => {}, time: () => {}, source: () => {}, warning: () => {}, ended: () => {} })
  t.after(() => { player.destroy(); Reflect.deleteProperty(globalThis, 'AudioContext') })
  player.intent(true); await player.load('effects', async () => source('/api/audio?id=effects0001'))
  const audio = player.audio as unknown as FakeAudio
  audio.currentTime = 42
  player.setAudioSettings({ normalize: true, eq: 'voz', crossfade: 0 })
  assert.equal(player.audio, audio); assert.equal(audio.currentTime, 42); assert.equal(audio.paused, false)
  assert.ok(player.effects.context)
  assert.equal(player.effects.fades[player.active].gain.value, 1)
  player.setAudioSettings({ normalize: false, eq: 'neutro', crossfade: 0 })
  assert.equal(audio.paused, false); assert.equal(audio.plays, 1); assert.equal(audio.currentTime, 42)
  assert.equal(player.effects.level[player.active].gain.value, 1)
  assert.equal(player.effects.timer, undefined)
})

test('player silently retries transient failures and delegates permanent failures without stopping or warning', async t => {
  Object.assign(globalThis, { Audio: FakeAudio })
  const warnings: string[] = []
  const failed: { id: string; permanent: boolean }[] = []
  const preparedFailed: string[] = []
  const player = new Player({
    state: () => {},
    time: () => {},
    source: () => {},
    ended: () => {},
    warning: message => warnings.push(message),
    trackFailed: (id, _message, permanent) => failed.push({ id, permanent }),
    prepareFailed: id => preparedFailed.push(id),
  })
  t.after(() => player.destroy())

  // 1. Transient resolve error retries automatically with forceRefresh = true and plays cleanly
  player.intent(true)
  let resolveAttempts = 0
  await player.load('transient01', async (forceRefresh) => {
    resolveAttempts++
    if (!forceRefresh) throw new Error('Conexão temporariamente instável')
    return source('recovered-url')
  })
  assert.equal(resolveAttempts, 2)
  assert.equal(player.state.status, 'playing')
  assert.equal(player.audio.src, 'recovered-url')
  assert.deepEqual(warnings, [])
  assert.deepEqual(failed, [])

  // 2. Media element onerror silently refreshes once and continues playing
  const audio = player.audio as unknown as FakeAudio & { onerror?: () => void }
  resolveAttempts = 0
  let refreshedUrl = 'refreshed-media-url'
  await player.load('mediaerr001', async (forceRefresh) => {
    resolveAttempts++
    return source(forceRefresh ? refreshedUrl : 'stale-url')
  })
  assert.equal(resolveAttempts, 1)
  ;(player.audio as unknown as { onerror?: () => void }).onerror?.()
  await new Promise(done => setImmediate(done))
  assert.equal(resolveAttempts, 2)
  assert.equal(player.audio.src, refreshedUrl)
  assert.equal(player.state.status, 'playing')
  assert.deepEqual(warnings, [])

  // 3. Permanent failure keeps wantPlay=true, emits no warning, and delegates to trackFailed
  await player.load('permanent01', async () => { throw new Error('Faixa indisponível.') })
  assert.equal(player.state.wantPlay, true)
  assert.deepEqual(warnings, [])
  assert.deepEqual(failed, [{ id: 'permanent01', permanent: true }])

  // 4. prepare() proactively flags permanently unavailable upcoming tracks
  await player.prepare('brokennext1', async () => { throw new Error('Faixa privada ou indisponível.') })
  assert.deepEqual(preparedFailed, ['brokennext1'])

  // 5. Timeout errors fail fast without doubling latency via a second resolve attempt
  let timeoutAttempts = 0
  await player.load('slowtrack01', async () => {
    timeoutAttempts++
    throw new Error('Resolução demorou demais. Tente novamente.')
  })
  assert.equal(timeoutAttempts, 1)
  assert.deepEqual(failed.at(-1), { id: 'slowtrack01', permanent: false })

  // 6. Audience/live rejections are treated as permanent and never retried
  let audienceAttempts = 0
  await player.load('livetrack01', async () => {
    audienceAttempts++
    throw new Error('Faixa ao vivo ou com plateia ignorada.')
  })
  assert.equal(audienceAttempts, 1)
  assert.deepEqual(failed.at(-1), { id: 'livetrack01', permanent: true })
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AudioEffects,
  EQ_BAND_FREQUENCIES,
  EQ_PRESETS,
  eqAutoPreampDb,
  formatAudioQualityBadge,
  linearGainFromDb,
  normalizeAudioSettings,
} from './audioEffects.ts'
import { NativePlayer, type NativeSnapshot } from './nativePlayer.ts'

test('normalizeAudioSettings migrates legacy presets, syncs loudnessMode and clamps 10-band EQ', () => {
  const legacyFlat = normalizeAudioSettings({ normalize: false, eq: 'neutro', crossfade: 3 })
  assert.equal(legacyFlat.loudnessMode, 'off')
  assert.equal(legacyFlat.normalize, false)
  assert.equal(legacyFlat.eq, 'puro')
  assert.deepEqual(legacyFlat.eqBands, EQ_PRESETS.puro)
  assert.equal(legacyFlat.crossfade, 3)

  const legacyBass = normalizeAudioSettings({ normalize: true, eq: 'grave', crossfade: 5 })
  assert.equal(legacyBass.loudnessMode, 'normal')
  assert.equal(legacyBass.eq, 'graves')
  assert.deepEqual(legacyBass.eqBands, EQ_PRESETS.graves)

  const custom = normalizeAudioSettings({
    normalize: true,
    loudnessMode: 'loud',
    eq: 'personalizado',
    eqBands: [15, -14, 2.3, Number.NaN, 4.5],
    crossfeed: true,
    truePeakLimiter: true,
    crossfade: 0,
  })
  assert.equal(custom.loudnessMode, 'loud')
  assert.equal(custom.eqBands.length, EQ_BAND_FREQUENCIES.length)
  assert.equal(custom.eqBands[0], 9)
  assert.equal(custom.eqBands[1], -9)
  assert.equal(custom.eqBands[2], 2.5)
  assert.equal(custom.eqBands[3], 0)
  assert.equal(custom.eqBands[4], 4.5)
  assert.equal(custom.crossfeed, true)
  assert.equal(eqAutoPreampDb(custom.eqBands), -6.75)
})

test('formatAudioQualityBadge formats codec, kbps, sample rate and float output cleanly', () => {
  assert.equal(
    formatAudioQualityBadge({ codec: 'Opus', bitrate: 133800, sampleRate: 48000, floatOutput: true }, false),
    'Opus · 134 kbps · 48 kHz · 32-bit Float',
  )
  assert.equal(
    formatAudioQualityBadge({ codec: 'Opus', bitrate: 133, sampleRate: 48000, floatOutput: true }, true),
    'Opus · 133 kbps · 48 kHz',
  )
  assert.equal(
    formatAudioQualityBadge({ codec: 'AAC', bitrate: 129, sampleRate: 44100, floatOutput: false }, false),
    'AAC · 129 kbps · 44.1 kHz',
  )
  assert.equal(formatAudioQualityBadge(null), '')
})

test('AudioEffects builds 10-band EQ, crossfeed, true-peak limiter and Spotify-calibrated LUFS gain', () => {
  const param = (initial = 0) => ({
    value: initial,
    setTargetAtTime(v: number) { this.value = v },
    setValueAtTime(v: number) { this.value = v },
    cancelScheduledValues() {},
  })
  const makeNode = () => ({
    connect(next: unknown) { return next },
    gain: param(1),
    frequency: param(0),
    Q: param(1),
    threshold: param(-1),
    knee: param(3),
    ratio: param(20),
    attack: param(0.002),
    release: param(0.12),
    type: '',
    fftSize: 1024,
    getFloatTimeDomainData() {},
  })
  class FakeAudioContext {
    currentTime = 0
    sampleRate = 48000
    state = 'running'
    destination = makeNode()
    createMediaElementSource() { return makeNode() }
    createAnalyser() { return makeNode() }
    createBiquadFilter() { return makeNode() }
    createGain() { return makeNode() }
    createChannelSplitter() { return makeNode() }
    createChannelMerger() { return makeNode() }
    createDynamicsCompressor() { return makeNode() }
    async resume() { this.state = 'running' }
    async close() { this.state = 'closed' }
  }
  Object.assign(globalThis, { AudioContext: FakeAudioContext })
  const elements = [{ paused: false, volume: 1 }, { paused: true, volume: 1 }] as unknown as HTMLAudioElement[]
  const effects = new AudioEffects(elements, { normalize: true, loudnessMode: 'normal', eq: 'puro', crossfade: 0 })
  try {
    effects.ensure('/api/audio?id=test1234567')
    assert.equal(effects.bands[0].length, 10)
    assert.equal(effects.limiters.length, 2)
    assert.ok(effects.crossfeeds[0])

    // Authoritative YouTube loudnessDb (+6 dB above -14 LUFS) -> exact -6 dB gain in Normal mode
    effects.setTrackLoudness(0, 6)
    assert.ok(Math.abs(effects.level[0].gain.value - linearGainFromDb(-6)) < 1e-6)

    // Switching to Loud (-11 LUFS) lifts gain by +3 dB -> -3 dB total
    effects.configure({ normalize: true, loudnessMode: 'loud', eq: 'puro', crossfeed: true, truePeakLimiter: true, crossfade: 0 })
    assert.ok(Math.abs(effects.level[0].gain.value - linearGainFromDb(-3)) < 1e-6)
    assert.equal(effects.crossfeeds[0]!.crossLtoR.gain.value, 0.28)
    assert.equal(effects.crossfeeds[0]!.invL.gain.value, -0.28)
    assert.equal(effects.crossfeeds[0]!.directL.gain.value, 1)

    // Switching to Off preserves master 0 dB unity and disables crossfeed
    effects.configure({ normalize: false, loudnessMode: 'off', eq: 'puro', crossfeed: false, truePeakLimiter: true, crossfade: 0 })
    assert.equal(effects.level[0].gain.value, 1)
    assert.equal(effects.crossfeeds[0]!.crossLtoR.gain.value, 0)
    assert.equal(effects.limiters[0].threshold.value, -0.3)
  } finally {
    effects.destroy()
    Reflect.deleteProperty(globalThis, 'AudioContext')
  }
})

test('NativePlayer syncs audioSettings to Android service and exposes live audioQuality', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests: Record<string, any>[] = []
  const window = Object.assign(new EventTarget(), { StormusicNative: { postMessage: (raw: string) => requests.push(JSON.parse(raw)) } })
  const document = Object.assign(new EventTarget(), { hidden: false })
  Object.assign(globalThis, { window, document })
  const sources: any[] = []
  const player = new NativePlayer(
    { state: () => {}, time: () => {}, source: s => sources.push(s), warning: () => {}, ended: () => {} },
    () => {},
  )
  t.after(() => { player.destroy(); Reflect.deleteProperty(globalThis, 'window'); Reflect.deleteProperty(globalThis, 'document') })

  const respond = async (req: Record<string, any>, payload: Partial<NativeSnapshot>) => {
    window.dispatchEvent(new CustomEvent('stormusic-native', { detail: { requestId: req.requestId, payload } }))
    await Promise.resolve(); await Promise.resolve()
  }

  await respond(requests[0], {
    status: 'playing',
    wantPlay: true,
    trackId: 'J7p4bzqLvCw',
    position: 5,
    duration: 200,
    tracks: [],
    index: 0,
    ended: false,
    error: '',
    history: {},
    audioQuality: { codec: 'Opus', bitrate: 133, sampleRate: 48000, bitDepth: 32, floatOutput: true, source: 'Motor Android' },
  })
  assert.equal(sources.at(-1)?.codec, 'Opus')
  assert.equal(sources.at(-1)?.quality?.floatOutput, true)

  const before = requests.length
  player.setAudioSettings({ normalize: true, loudnessMode: 'loud', eq: 'estudio', crossfeed: true, truePeakLimiter: true, crossfade: 0 })
  assert.equal(requests.length, before + 1)
  assert.equal(requests.at(-1)?.type, 'audioSettings')
  assert.equal(requests.at(-1)?.settings?.loudnessMode, 'loud')
  assert.equal(requests.at(-1)?.settings?.eq, 'estudio')
  assert.equal(requests.at(-1)?.settings?.crossfeed, true)

  // Identical settings update is deduplicated
  player.setAudioSettings({ normalize: true, loudnessMode: 'loud', eq: 'estudio', crossfeed: true, truePeakLimiter: true, crossfade: 0 })
  assert.equal(requests.length, before + 1)
})

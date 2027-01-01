export type LoudnessMode = 'off' | 'normal' | 'loud' | 'quiet'
export type CanonicalEqPreset = 'puro' | 'estudio' | 'graves' | 'voz' | 'brilho' | 'acustico' | 'carro' | 'personalizado'
export type EqPreset = CanonicalEqPreset | 'neutro' | 'grave'

export type AudioQualityInfo = {
  codec?: string
  bitrate?: number
  sampleRate?: number
  bitDepth?: number
  floatOutput?: boolean
  source?: string
  loudnessDb?: number | null
}

export type AudioSettings = {
  normalize: boolean
  loudnessMode?: LoudnessMode
  eq: EqPreset
  eqBands?: number[]
  crossfeed?: boolean
  truePeakLimiter?: boolean
  crossfade: number
}

export type NormalizedAudioSettings = {
  normalize: boolean
  loudnessMode: LoudnessMode
  eq: CanonicalEqPreset
  eqBands: number[]
  crossfeed: boolean
  truePeakLimiter: boolean
  crossfade: number
}

export const EQ_BAND_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const
export const EQ_BAND_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'] as const
export const EQ_MIN_DB = -9
export const EQ_MAX_DB = 9

export const EQ_PRESETS: Record<CanonicalEqPreset, number[]> = {
  puro: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  estudio: [1.5, 1.0, 0.5, 0, -0.5, 0, 0.5, 1.2, 1.5, 1.0],
  graves: [4.0, 3.5, 2.0, 0.5, -0.5, -0.5, 0, 0.5, 1.0, 0.5],
  voz: [-1.5, -1.0, -0.5, 0.5, 1.5, 2.5, 2.5, 1.5, 0.5, 0],
  brilho: [-0.5, 0, 0, 0, 0, 0.5, 1.5, 2.5, 3.0, 2.5],
  acustico: [1.5, 1.0, 0.5, 0, 0.5, 1.0, 1.5, 1.5, 1.0, 1.5],
  carro: [3.0, 2.0, 0.5, -1.0, -0.5, 0.5, 1.5, 2.0, 2.0, 1.5],
  personalizado: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
}

export const EQ_PRESET_LABELS: Record<CanonicalEqPreset, string> = {
  puro: 'Som Puro (Flat)',
  estudio: 'Estúdio',
  graves: 'Graves Limpos',
  voz: 'Voz & Clareza',
  brilho: 'Brilho & Detalhe',
  acustico: 'Acústico',
  carro: 'Carro / Bluetooth',
  personalizado: 'Personalizado',
}

export const LOUDNESS_OPTIONS: { id: LoudnessMode; label: string; lufs: string; detail: string }[] = [
  { id: 'off', label: 'Original', lufs: 'Master', detail: 'Sem alteração de ganho; preserva 100% da dinâmica original.' },
  { id: 'quiet', label: 'Suave', lufs: '-16 LUFS', detail: 'Volume relaxado com máxima folga dinâmica para ouvir à noite.' },
  { id: 'normal', label: 'Normal', lufs: '-14 LUFS', detail: 'Padrão Spotify Normal com teto -1 dBTP e zero distorção.' },
  { id: 'loud', label: 'Alto', lufs: '-11 LUFS', detail: 'Mais impacto e presença, padrão Spotify Alto com limiter suave.' },
]

export const AUDIO_SETTINGS_KEY = 'ytm.audioSettingsV3'
export const LEGACY_AUDIO_SETTINGS_KEY = 'ytm.audioSettingsV2'

export const defaultAudioSettings: NormalizedAudioSettings = {
  normalize: true,
  loudnessMode: 'normal',
  eq: 'puro',
  eqBands: [...EQ_PRESETS.puro],
  crossfeed: false,
  truePeakLimiter: true,
  crossfade: 5,
}

export function canonicalEqPreset(raw: unknown): CanonicalEqPreset {
  const key = String(raw || 'puro').trim().toLowerCase()
  if (key === 'neutro' || key === 'puro') return 'puro'
  if (key === 'grave' || key === 'graves') return 'graves'
  if (key in EQ_PRESETS) return key as CanonicalEqPreset
  return 'puro'
}

export function canonicalLoudnessMode(raw: unknown, fallbackNormalize = true): LoudnessMode {
  const key = String(raw || '').trim().toLowerCase()
  if (key === 'off' || key === 'normal' || key === 'loud' || key === 'quiet') return key
  return fallbackNormalize ? 'normal' : 'off'
}

export function sanitizeEqBands(preset: CanonicalEqPreset, rawBands?: unknown): number[] {
  if (preset !== 'personalizado') return [...EQ_PRESETS[preset]]
  const out = new Array<number>(EQ_BAND_FREQUENCIES.length).fill(0)
  if (Array.isArray(rawBands)) {
    for (let i = 0; i < Math.min(out.length, rawBands.length); i++) {
      const value = Number(rawBands[i])
      if (Number.isFinite(value)) {
        out[i] = Math.round(Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, value)) * 2) / 2
      }
    }
  }
  return out
}

export function normalizeAudioSettings(input?: Partial<AudioSettings> | null): NormalizedAudioSettings {
  const raw = input || {}
  const loudnessMode = raw.loudnessMode !== undefined
    ? canonicalLoudnessMode(raw.loudnessMode, raw.normalize ?? true)
    : canonicalLoudnessMode(undefined, typeof raw.normalize === 'boolean' ? raw.normalize : true)
  const eq = canonicalEqPreset(raw.eq)
  const eqBands = sanitizeEqBands(eq, raw.eqBands)
  const crossfade = Number.isInteger(raw.crossfade) && raw.crossfade! >= 0 && raw.crossfade! <= 8
    ? raw.crossfade!
    : defaultAudioSettings.crossfade
  return {
    normalize: loudnessMode !== 'off',
    loudnessMode,
    eq,
    eqBands,
    crossfeed: raw.crossfeed === true,
    truePeakLimiter: raw.truePeakLimiter !== false,
    crossfade,
  }
}

export function getAudioSettings(): NormalizedAudioSettings {
  try {
    const current = localStorage.getItem(AUDIO_SETTINGS_KEY)
    if (current) return normalizeAudioSettings(JSON.parse(current))
    const legacy = localStorage.getItem(LEGACY_AUDIO_SETTINGS_KEY) || localStorage.getItem('ytm.audioSettings')
    if (legacy) {
      const saved = JSON.parse(legacy)
      return normalizeAudioSettings({
        // Upgrade v1.4 users cleanly to Normal (-14 LUFS) while keeping their EQ & crossfade choices.
        loudnessMode: 'normal',
        eq: canonicalEqPreset(saved.eq),
        crossfade: saved.crossfade,
      })
    }
    return { ...defaultAudioSettings, eqBands: [...defaultAudioSettings.eqBands] }
  } catch {
    return { ...defaultAudioSettings, eqBands: [...defaultAudioSettings.eqBands] }
  }
}

export function saveAudioSettings(settings: AudioSettings) {
  try {
    localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(normalizeAudioSettings(settings)))
  } catch { /* playback continues */ }
}

export function hasActiveEqBands(bands: readonly number[]): boolean {
  return bands.some(value => Math.abs(value) > 0.05)
}

export function eqAutoPreampDb(bands: readonly number[]): number {
  let maxComposite = 0
  for (let i = 0; i < bands.length; i++) {
    const left = i > 0 && bands[i - 1] > 0 ? bands[i - 1] * 0.45 : 0
    const right = i + 1 < bands.length && bands[i + 1] > 0 ? bands[i + 1] * 0.45 : 0
    const center = Math.max(0, bands[i])
    const combined = center + left + right
    if (combined > maxComposite) maxComposite = combined
  }
  return maxComposite > 0.1 ? -Math.min(EQ_MAX_DB, maxComposite) : 0
}

export function loudnessOffsetDb(mode: LoudnessMode): number {
  if (mode === 'loud') return 3.0
  if (mode === 'quiet') return -2.0
  return 0.0
}

export function linearGainFromDb(db: number): number {
  return Math.pow(10, Math.max(-30, Math.min(18, db)) / 20)
}

export function formatAudioQualityBadge(quality?: AudioQualityInfo | null, compact = false): string {
  if (!quality) return ''
  const parts: string[] = []
  if (quality.codec) parts.push(quality.codec)
  const kbps = quality.bitrate ? (quality.bitrate > 1000 ? Math.round(quality.bitrate / 1000) : Math.round(quality.bitrate)) : 0
  if (kbps > 0) parts.push(`${kbps} kbps`)
  if (quality.sampleRate && quality.sampleRate > 0) {
    const khz = quality.sampleRate % 1000 === 0
      ? `${quality.sampleRate / 1000} kHz`
      : `${(quality.sampleRate / 1000).toFixed(1)} kHz`
    parts.push(khz)
  }
  if (!compact && quality.floatOutput) parts.push('32-bit Float')
  return parts.join(' · ')
}

type CrossfeedNodes = {
  directL: GainNode
  directR: GainNode
  invL: GainNode
  invR: GainNode
  crossLtoR: GainNode
  crossRtoL: GainNode
}

/** 32-bit Float Web Audio studio DSP chain attached once per reusable media element. */
export class AudioEffects {
  context: AudioContext | null = null
  analyser: AnalyserNode[] = []
  level: GainNode[] = []
  fades: GainNode[] = []
  limiters: DynamicsCompressorNode[] = []
  crossfeeds: (CrossfeedNodes | null)[] = []
  private volume = 1
  private readonly fadeLevels = [1, 1]
  private readonly trackLoudnessDb: (number | null)[] = [null, null]
  bands: BiquadFilterNode[][] = []
  samples: Float32Array[] = []
  timer: ReturnType<typeof setInterval> | undefined
  settings: NormalizedAudioSettings
  elements: HTMLAudioElement[]

  constructor(elements: HTMLAudioElement[], settings: AudioSettings = getAudioSettings()) {
    this.elements = elements
    this.settings = normalizeAudioSettings(settings)
  }

  get enabled() {
    return this.settings.loudnessMode !== 'off'
      || hasActiveEqBands(this.settings.eqBands)
      || this.settings.crossfeed
  }

  ensure(url: string) {
    if (!this.enabled || this.context || typeof AudioContext === 'undefined') return
    // A remote media element without CORS becomes silent when connected to Web Audio.
    if (!url.startsWith('blob:') && !url.startsWith('/') && !(typeof location !== 'undefined' && url.startsWith(location.origin + '/'))) return
    const context = new AudioContext()
    this.context = context
    for (const element of this.elements) {
      const source = context.createMediaElementSource(element)
      const analyser = context.createAnalyser(); analyser.fftSize = 1024
      const eqFilters: BiquadFilterNode[] = EQ_BAND_FREQUENCIES.map((freq, idx) => {
        const filter = context.createBiquadFilter()
        filter.type = idx === 0 ? 'lowshelf' : (idx === EQ_BAND_FREQUENCIES.length - 1 ? 'highshelf' : 'peaking')
        filter.frequency.value = Math.min(freq, (context.sampleRate || 48000) * 0.45)
        if (filter.type === 'peaking') filter.Q.value = 1.41421356
        return filter
      })
      const level = context.createGain()
      const fade = context.createGain(); fade.gain.value = 0

      let tail: AudioNode = source.connect(analyser)
      for (const filter of eqFilters) tail = tail.connect(filter)

      let cfNodes: CrossfeedNodes | null = null
      if (typeof context.createChannelSplitter === 'function' && typeof context.createChannelMerger === 'function') {
        const splitter = context.createChannelSplitter(2)
        const merger = context.createChannelMerger(2)
        const directL = context.createGain(); directL.gain.value = 1
        const directR = context.createGain(); directR.gain.value = 1
        const lpL = context.createBiquadFilter(); lpL.type = 'lowpass'; lpL.frequency.value = 700; lpL.Q.value = 0.707
        const lpR = context.createBiquadFilter(); lpR.type = 'lowpass'; lpR.frequency.value = 700; lpR.Q.value = 0.707
        const invL = context.createGain(); invL.gain.value = 0
        const invR = context.createGain(); invR.gain.value = 0
        const crossLtoR = context.createGain(); crossLtoR.gain.value = 0
        const crossRtoL = context.createGain(); crossRtoL.gain.value = 0
        tail.connect(splitter)
        splitter.connect(directL, 0); directL.connect(merger, 0, 0)
        splitter.connect(directR, 1); directR.connect(merger, 0, 1)
        // Zero-coloration BS2B: outL = L + c*(lowR - lowL), outR = R + c*(lowL - lowR)
        splitter.connect(lpL, 0); lpL.connect(invL); invL.connect(merger, 0, 0)
        lpL.connect(crossLtoR); crossLtoR.connect(merger, 0, 1)
        splitter.connect(lpR, 1); lpR.connect(invR); invR.connect(merger, 0, 1)
        lpR.connect(crossRtoL); crossRtoL.connect(merger, 0, 0)
        tail = merger
        cfNodes = { directL, directR, invL, invR, crossLtoR, crossRtoL }
      }

      tail = tail.connect(level)
      if (typeof context.createDynamicsCompressor === 'function') {
        const limiter = context.createDynamicsCompressor()
        limiter.threshold.value = -1.0
        limiter.knee.value = 3.0
        limiter.ratio.value = 20.0
        limiter.attack.value = 0.002
        limiter.release.value = 0.12
        tail = tail.connect(limiter)
        this.limiters.push(limiter)
      }
      tail.connect(fade).connect(context.destination)

      this.analyser.push(analyser)
      this.level.push(level)
      this.fades.push(fade)
      this.bands.push(eqFilters)
      this.crossfeeds.push(cfNodes)
      this.samples.push(new Float32Array(analyser.fftSize))
    }
    this.configure(this.settings)
  }

  private targetGainFor(index: number): number {
    const preampDb = hasActiveEqBands(this.settings.eqBands) ? eqAutoPreampDb(this.settings.eqBands) : 0
    if (this.settings.loudnessMode === 'off') {
      return preampDb === 0 ? 1 : linearGainFromDb(preampDb)
    }
    const sourceDb = this.trackLoudnessDb[index]
    if (typeof sourceDb === 'number' && Number.isFinite(sourceDb)) {
      return linearGainFromDb(-sourceDb + loudnessOffsetDb(this.settings.loudnessMode) + preampDb)
    }
    return preampDb === 0 ? 1 : linearGainFromDb(preampDb)
  }

  setTrackLoudness(index: number, loudnessDb?: number | null) {
    this.trackLoudnessDb[index] = typeof loudnessDb === 'number' && Number.isFinite(loudnessDb) ? loudnessDb : null
    if (!this.context || !this.level[index]) return
    const now = this.context.currentTime
    const gain = this.level[index].gain
    gain.cancelScheduledValues(now)
    gain.setValueAtTime(this.targetGainFor(index), now)
  }

  configure(settings: AudioSettings) {
    this.settings = normalizeAudioSettings(settings)
    if (!this.context) return
    const needRmsFallback = this.settings.loudnessMode !== 'off'
    if (needRmsFallback && !this.timer) this.timer = setInterval(() => this.adjustLevels(), 1000)
    if (!needRmsFallback) { clearInterval(this.timer); this.timer = undefined }

    const now = this.context.currentTime
    for (const filters of this.bands) {
      filters.forEach((filter, i) => filter.gain.setTargetAtTime(this.settings.eqBands[i] ?? 0, now, 0.06))
    }
    for (const cf of this.crossfeeds) {
      if (!cf) continue
      const cross = this.settings.crossfeed ? 0.28 : 0.0
      cf.directL.gain.setTargetAtTime(1.0, now, 0.05)
      cf.directR.gain.setTargetAtTime(1.0, now, 0.05)
      cf.invL.gain.setTargetAtTime(-cross, now, 0.05)
      cf.invR.gain.setTargetAtTime(-cross, now, 0.05)
      cf.crossLtoR.gain.setTargetAtTime(cross, now, 0.05)
      cf.crossRtoL.gain.setTargetAtTime(cross, now, 0.05)
    }
    const limiterThreshold = !this.settings.truePeakLimiter
      ? 0.0
      : (this.settings.loudnessMode === 'off' ? -0.3 : (this.settings.loudnessMode === 'quiet' ? -2.0 : -1.0))
    const limiterRatio = this.settings.truePeakLimiter ? 20.0 : 1.0
    for (const limiter of this.limiters) {
      limiter.threshold.setTargetAtTime(limiterThreshold, now, 0.05)
      limiter.ratio.setTargetAtTime(limiterRatio, now, 0.05)
    }
    this.level.forEach((gain, index) => {
      gain.gain.setTargetAtTime(this.targetGainFor(index), now, 0.12)
    })
  }

  adjustLevels() {
    if (!this.context || this.settings.loudnessMode === 'off' || this.context.state !== 'running') return
    const now = this.context.currentTime
    const preamp = linearGainFromDb(hasActiveEqBands(this.settings.eqBands) ? eqAutoPreampDb(this.settings.eqBands) : 0)
    // Calibrated RMS targets approximating -14 / -11 / -16 LUFS only when source loudnessDb is absent.
    const rmsTarget = this.settings.loudnessMode === 'loud' ? 0.24 : (this.settings.loudnessMode === 'quiet' ? 0.13 : 0.17)
    this.elements.forEach((element, i) => {
      if (element.paused) return
      // Tracks with an authoritative loudnessDb tag use static studio gain — never RMS pumping.
      if (typeof this.trackLoudnessDb[i] === 'number' && Number.isFinite(this.trackLoudnessDb[i])) return
      const samples = this.samples[i]
      this.analyser[i].getFloatTimeDomainData(samples as Float32Array<ArrayBuffer>)
      let power = 0
      for (const sample of samples) power += sample * sample
      const rms = Math.sqrt(power / samples.length)
      if (rms < 0.02) return
      const target = Math.max(0.45, Math.min(1.4, rmsTarget / rms)) * preamp
      this.level[i].gain.setTargetAtTime(target, now, 2.5)
    })
  }

  setVolume(volume: number) {
    this.volume = volume
    this.fadeLevels.forEach((value, index) => this.setFade(index, value))
  }

  setFade(index: number, value: number) {
    this.fadeLevels[index] = value
    const gainValue = value * this.volume
    if (this.context) {
      const gain = this.fades[index].gain
      gain.cancelScheduledValues(this.context.currentTime)
      gain.setValueAtTime(gainValue, this.context.currentTime)
      this.elements[index].volume = 1
    } else this.elements[index].volume = gainValue
  }

  resetLevel(index: number) {
    if (!this.context || !this.level[index]) return
    const gain = this.level[index].gain
    gain.cancelScheduledValues(this.context.currentTime)
    gain.setValueAtTime(this.targetGainFor(index), this.context.currentTime)
  }

  resume() { if (this.context && this.context.state !== 'running') void this.context.resume().catch(() => {}) }
  destroy() { clearInterval(this.timer); void this.context?.close().catch(() => {}); this.context = null }
}

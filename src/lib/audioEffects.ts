export type EqPreset = 'neutro' | 'voz' | 'grave' | 'brilho'
export type AudioSettings = { normalize: boolean; eq: EqPreset; crossfade: number }
export const AUDIO_SETTINGS_KEY = 'ytm.audioSettingsV2'
export const defaultAudioSettings: AudioSettings = { normalize: false, eq: 'neutro', crossfade: 5 }
export function getAudioSettings(): AudioSettings {
  try {
    const current = localStorage.getItem(AUDIO_SETTINGS_KEY)
    // The previous version silently enabled processing and persisted that default.
    // Keep the transition duration, then start the cleaner direct playback path.
    const saved = JSON.parse(current || localStorage.getItem('ytm.audioSettings') || '{}')
    return {
      normalize: current && typeof saved.normalize === 'boolean' ? saved.normalize : false,
      eq: current && ['neutro', 'voz', 'grave', 'brilho'].includes(saved.eq) ? saved.eq : 'neutro',
      crossfade: Number.isInteger(saved.crossfade) && saved.crossfade >= 0 && saved.crossfade <= 8 ? saved.crossfade : 5,
    }
  } catch { return { ...defaultAudioSettings } }
}
export function saveAudioSettings(settings: AudioSettings) {
  try { localStorage.setItem(AUDIO_SETTINGS_KEY, JSON.stringify(settings)) } catch { /* playback continues */ }
}

const presets: Record<EqPreset, [number, number, number]> = {
  neutro: [0, 0, 0], voz: [-1.5, 2, 0.5], grave: [2, -0.5, 0], brilho: [-0.5, 0, 2],
}

/** Processing is attached once to each reusable media element. */
export class AudioEffects {
  context: AudioContext | null = null
  analyser: AnalyserNode[] = []
  level: GainNode[] = []
  fades: GainNode[] = []
  private volume = 1
  private readonly fadeLevels = [1, 1]
  bands: BiquadFilterNode[][] = []
  samples: Float32Array[] = []
  timer: ReturnType<typeof setInterval> | undefined
  settings: AudioSettings
  elements: HTMLAudioElement[]

  constructor(elements: HTMLAudioElement[], settings = getAudioSettings()) { this.elements = elements; this.settings = settings }

  get enabled() { return this.settings.normalize || this.settings.eq !== 'neutro' }

  ensure(url: string) {
    if (!this.enabled || this.context || typeof AudioContext === 'undefined') return
    // A remote media element without CORS becomes silent when connected to Web Audio.
    if (!url.startsWith('blob:') && !url.startsWith('/') && !(typeof location !== 'undefined' && url.startsWith(location.origin + '/'))) return
    const context = new AudioContext()
    this.context = context
    for (const element of this.elements) {
      const source = context.createMediaElementSource(element)
      const analyser = context.createAnalyser(); analyser.fftSize = 1024
      const low = context.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 180
      const mid = context.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1200; mid.Q.value = 0.8
      const high = context.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 4200
      const level = context.createGain()
      const fade = context.createGain(); fade.gain.value = 0
      source.connect(analyser).connect(low).connect(mid).connect(high).connect(level).connect(fade).connect(context.destination)
      this.analyser.push(analyser); this.level.push(level); this.fades.push(fade); this.bands.push([low, mid, high]); this.samples.push(new Float32Array(analyser.fftSize))
    }
    this.configure(this.settings)
  }

  configure(settings: AudioSettings) {
    this.settings = settings
    if (!this.context) return
    if (settings.normalize && !this.timer) this.timer = setInterval(() => this.adjustLevels(), 1000)
    if (!settings.normalize) { clearInterval(this.timer); this.timer = undefined }
    const now = this.context.currentTime
    for (const filters of this.bands) filters.forEach((filter, i) => filter.gain.setTargetAtTime(presets[settings.eq][i], now, 0.08))
    if (!settings.normalize) for (const gain of this.level) gain.gain.setTargetAtTime(settings.eq === 'neutro' ? 1 : 0.8, now, 0.3)
  }

  adjustLevels() {
    if (!this.context || !this.settings.normalize || this.context.state !== 'running') return
    const now = this.context.currentTime
    this.elements.forEach((element, i) => {
      if (element.paused) return
      const samples = this.samples[i]
      this.analyser[i].getFloatTimeDomainData(samples as Float32Array<ArrayBuffer>)
      let power = 0
      for (const sample of samples) power += sample * sample
      const rms = Math.sqrt(power / samples.length)
      if (rms < 0.02) return
      // Attenuate loud tracks only; amplification also raises recording noise.
      const target = Math.max(0.55, Math.min(1, 0.14 / rms)) * (this.settings.eq === 'neutro' ? 1 : 0.8)
      this.level[i].gain.setTargetAtTime(target, now, 3)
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
    if (!this.context) return
    const gain = this.level[index].gain
    gain.cancelScheduledValues(this.context.currentTime)
    gain.setValueAtTime(this.settings.eq === 'neutro' ? 1 : 0.8, this.context.currentTime)
  }

  resume() { if (this.context && this.context.state !== 'running') void this.context.resume().catch(() => {}) }
  destroy() { clearInterval(this.timer); void this.context?.close().catch(() => {}); this.context = null }
}

import { initialPlayer, reduce, type PlayerEvent, type PlayerState } from './playerMachine.ts'
import { AudioEffects, type AudioQualityInfo, type AudioSettings } from './audioEffects.ts'
import { isPermanentTrackFailure } from './listeningPolicy.ts'

type Source = {
  url: string
  duration?: number
  source: string
  codec?: string
  bitrate?: number
  sampleRate?: number
  loudnessDb?: number | null
  quality?: AudioQualityInfo
}
export type ResolveTrackFn = (forceRefresh?: boolean) => Promise<Source>
export type PlayerHooks = {
  state: (state: PlayerState) => void
  time: (time: number, duration: number) => void
  ended: (crossfade?: boolean) => void
  warning: (message: string) => void
  source: (value: Source) => void
  trackFailed?: (id: string, message: string, permanent: boolean) => void
  prepareFailed?: (id: string, message: string) => void
}
const STALL_TIMEOUT_MS = 5000
const isTimeoutMessage = (message: string) => /demorou demais|timeout|timed out|tempo esgotado|abort/i.test(message)

/** Owns both audio elements. React never resolves or starts a stale element. */
export class Player {
  state = initialPlayer
  elements: HTMLAudioElement[]
  active = 0
  prepared: { id: string; source: Source } | null = null
  preparing = ''
  generation = 0
  advancing = false
  internalPauses = new WeakMap<HTMLAudioElement, number>()
  waiting: ReturnType<typeof setTimeout> | undefined
  tapAt = 0
  endedAt = 0
  effects: AudioEffects
  crossfadePending = false
  fadeTimer: ReturnType<typeof setInterval> | undefined
  fadingFrom: HTMLAudioElement | null = null
  currentResolver: ResolveTrackFn | null = null
  retriedTrack = ''
  hooks: PlayerHooks
  visibilityChanged = () => {
    if (document.hidden) { this.crossfadePending = false; this.stopFade() }
  }
  constructor(hooks: PlayerHooks) {
    this.hooks = hooks
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.visibilityChanged)
    this.elements = [new Audio(), new Audio()]
    this.effects = new AudioEffects(this.elements)
    this.effects.setFade(0, 1); this.effects.setFade(1, 0)
    for (const element of this.elements) {
      element.preload = 'auto'
      element.onplaying = () => {
        if (element !== this.audio) return
        if (!this.state.wantPlay) { this.pause(element); return }
        this.clearWaiting(); this.dispatch({ type: 'AUDIO_PLAYING' })
        this.measure('tap_to_playing_ms', this.tapAt); this.tapAt = 0
        this.measure('gap_ms', this.endedAt); this.endedAt = 0
      }
      element.onpause = () => { const pending = this.internalPauses.get(element) || 0; if (pending) { this.internalPauses.set(element, pending - 1); return } if (element === this.audio && !element.ended && element.dataset.ready === '1' && element.paused) this.dispatch({ type: 'AUDIO_PAUSED' }) }
      element.onwaiting = () => {
        if (element !== this.audio || !this.state.wantPlay) return
        this.dispatch({ type: 'AUDIO_WAITING' }); this.armWaiting()
      }
      element.ontimeupdate = () => {
        if (element !== this.audio) return
        this.hooks.time(element.currentTime, element.duration)
        if ('mediaSession' in navigator && Number.isFinite(element.duration) && element.duration > 0) {
          try { navigator.mediaSession.setPositionState({ duration: element.duration, playbackRate: 1, position: Math.min(element.duration, element.currentTime) }) } catch { /* platform support */ }
        }
        const remaining = element.duration - element.currentTime
        if (this.state.wantPlay && this.prepared && this.elements[1 - this.active].readyState >= 3 && Number.isFinite(remaining) && (typeof document === 'undefined' || !document.hidden) && this.effects.settings.crossfade > 0 && remaining <= this.effects.settings.crossfade + 0.3 && remaining > 0.25) {
          this.advance(true)
        } else if (this.state.wantPlay && this.prepared && this.elements[1 - this.active].readyState >= 3 && remaining <= 0.25) {
          this.endedAt = performance.now(); this.advance()
        }
      }
      element.onended = () => { if (element !== this.audio) return; this.endedAt = performance.now(); this.dispatch({ type: 'AUDIO_ENDED' }); this.advance() }
      element.onerror = () => {
        if (element === this.audio && element.dataset.ready === '1') {
          void this.handleMediaError(element)
        }
      }
    }
  }
  async handleMediaError(element: HTMLAudioElement) {
    this.clearWaiting()
    const id = this.state.trackId
    const requestId = this.state.requestId
    if (id && this.currentResolver && this.retriedTrack !== id) {
      this.retriedTrack = id
      element.dataset.ready = '0'
      try {
        const refreshed = await this.currentResolver(true)
        if (requestId !== this.state.requestId || element !== this.audio) return
        element.src = refreshed.url
        this.effects.ensure(refreshed.url)
        this.effects.setTrackLoudness(this.active, refreshed.loudnessDb)
        this.effects.setFade(this.active, 1)
        element.dataset.ready = '1'
        this.hooks.source(refreshed)
        this.dispatch({ type: 'RESOLVED', requestId })
        if (this.state.wantPlay) await this.play()
        return
      } catch (error) {
        if (requestId !== this.state.requestId) return
        const message = error instanceof Error ? error.message : 'Falha na reprodução'
        if (this.hooks.trackFailed) {
          this.hooks.trackFailed(id, message, isPermanentTrackFailure(message))
          return
        }
      }
    }
    if (id && this.hooks.trackFailed) {
      this.hooks.trackFailed(id, 'Falha na reprodução', false)
      return
    }
    this.dispatch({ type: 'AUDIO_ERROR' })
  }
  pause(element: HTMLAudioElement) { if (!element.paused) this.internalPauses.set(element, (this.internalPauses.get(element) || 0) + 1); element.pause() }
  advance(crossfade = false) { if (this.advancing) return; this.advancing = true; this.crossfadePending = crossfade; this.hooks.ended(crossfade) }
  get audio() { return this.elements[this.active] }
  setVolume(volume: number) { this.effects.setVolume(volume) }
  dispatch(event: PlayerEvent) { this.state = reduce(this.state, event); this.hooks.state(this.state); if ('mediaSession' in navigator) navigator.mediaSession.playbackState = this.state.status === 'playing' ? 'playing' : 'paused' }
  intent(play: boolean, defer = false) {
    if (play) this.tapAt = performance.now()
    this.dispatch({ type: play ? 'USER_PLAY' : 'USER_PAUSE' })
    if (!play) { this.clearWaiting(); this.stopFade(); this.pause(this.audio) }
    else {
      try { if (localStorage.getItem('ytm.mode') !== 'audioflow') this.effects.ensure('/api/audio') } catch { /* Web Audio is optional. */ }
      this.effects.resume(); if (!defer && this.audio.dataset.ready === '1') void this.play()
    }
  }
  async play() {
    const element = this.audio, requestId = this.state.requestId
    try { this.effects.resume(); await element.play(); if (!this.state.wantPlay || element !== this.audio) this.pause(element) }
    catch (error) {
      if (element !== this.audio || requestId !== this.state.requestId) return
      const name = error instanceof Error ? error.name : ''
      const message = error instanceof Error ? error.message : ''
      if (name === 'AbortError') return
      if (name === 'NotAllowedError' || message.includes('NotAllowedError')) {
        this.dispatch({ type: 'USER_PAUSE' })
        this.hooks.warning('Toque em reproduzir para iniciar o áudio.')
        return
      }
      if (this.state.trackId && this.hooks.trackFailed) {
        this.hooks.trackFailed(this.state.trackId, message || 'Falha na reprodução', false)
        return
      }
      this.dispatch({ type: 'USER_PAUSE' })
    }
  }
  async load(id: string, resolve: ResolveTrackFn) {
    const old = this.audio
    const crossfade = this.crossfadePending && this.prepared?.id === id && this.state.wantPlay && !old.paused
    this.crossfadePending = false; this.advancing = false; this.clearWaiting(); this.stopFade(); this.dispatch({ type: 'TRACK_CHANGE', trackId: id })
    this.currentResolver = resolve
    this.retriedTrack = ''
    const requestId = this.state.requestId
    old.dataset.ready = '0'
    if (this.prepared?.id === id) {
      const source = this.prepared.source; this.prepared = null; this.preparing = ''; this.generation++
      this.active = 1 - this.active
      const incoming = this.audio
      if (!crossfade) { this.pause(old); old.removeAttribute('src'); old.load() }
      else this.fadingFrom = old
      this.effects.ensure(source.url)
      this.effects.setTrackLoudness(this.active, source.loudnessDb)
      this.effects.setFade(this.active, crossfade ? 0 : 1)
      this.audio.dataset.ready = '1'; this.hooks.source(source); this.dispatch({ type: 'RESOLVED', requestId })
      if (this.state.wantPlay) await this.play()
      if (requestId !== this.state.requestId || this.audio !== incoming) return
      if (crossfade) {
        if (this.state.wantPlay && !old.paused && !old.ended) this.startFade(old)
        else this.stopFade()
      }
      return
    }
    this.generation++; this.prepared = null; this.preparing = ''
    this.pause(old); old.removeAttribute('src'); old.load()
    try {
      let source: Source
      try {
        source = await resolve(false)
      } catch (firstError) {
        if (requestId !== this.state.requestId) return
        const firstMsg = firstError instanceof Error ? firstError.message : ''
        if (isPermanentTrackFailure(firstMsg) || isTimeoutMessage(firstMsg)) throw firstError
        this.retriedTrack = id
        source = await resolve(true)
      }
      if (requestId !== this.state.requestId) return
      this.audio.src = source.url; this.effects.ensure(source.url); this.effects.setTrackLoudness(this.active, source.loudnessDb); this.effects.setFade(this.active, 1)
      this.audio.dataset.ready = '1'; this.hooks.source(source)
      this.dispatch({ type: 'RESOLVED', requestId })
      if (this.state.wantPlay) {
        this.armWaiting()
        await this.play()
      }
    } catch (error) {
      if (requestId !== this.state.requestId) return
      const message = error instanceof Error ? error.message : 'Não foi possível tocar a faixa.'
      if (this.hooks.trackFailed) {
        this.hooks.trackFailed(id, message, isPermanentTrackFailure(message))
        return
      }
      this.dispatch({ type: 'RESOLVE_FAILED', requestId })
    }
  }
  async prepare(id: string, resolve: ResolveTrackFn) {
    // The inactive element still carries the outgoing song until the overlap ends.
    if (this.fadingFrom || this.crossfadePending) return
    if (this.prepared?.id === id || this.preparing === id) return
    this.preparing = id; this.prepared = null
    const generation = ++this.generation, element = this.elements[1 - this.active]
    element.dataset.ready = '0'; this.pause(element); element.removeAttribute('src'); element.load()
    try { const source = await resolve(false); if (generation !== this.generation || element === this.audio) return; element.src = source.url; element.load(); this.prepared = { id, source } }
    catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (isPermanentTrackFailure(message)) this.hooks.prepareFailed?.(id, message)
    }
    finally { if (generation === this.generation) this.preparing = '' }
  }
  armWaiting() {
    this.clearWaiting()
    const expectedId = this.state.requestId
    this.waiting = setTimeout(() => {
      if (!this.state.wantPlay || this.state.requestId !== expectedId || this.state.status === 'playing') return
      this.advance()
    }, STALL_TIMEOUT_MS)
  }
  clearWaiting() { clearTimeout(this.waiting); this.waiting = undefined }
  setAudioSettings(settings: AudioSettings) {
    this.effects.configure(settings)
    if (this.effects.enabled && !this.effects.context && this.audio.src) {
      this.stopFade()
      try {
        this.effects.ensure(this.audio.src)
        this.effects.setFade(this.active, 1); this.effects.setFade(1 - this.active, 0)
        this.effects.resume()
      } catch { this.hooks.warning('Efeitos de áudio indisponíveis nesta fonte.') }
    }
    if (!settings.crossfade) { this.crossfadePending = false; this.stopFade() }
  }
  release(element: HTMLAudioElement) { this.pause(element); element.removeAttribute('src'); element.load(); this.effects.setFade(this.elements.indexOf(element), 0) }
  stopFade() { clearInterval(this.fadeTimer); this.fadeTimer = undefined; if (this.fadingFrom) { this.release(this.fadingFrom); this.fadingFrom = null } this.effects.setFade(this.active, 1) }
  startFade(old: HTMLAudioElement) {
    const incoming = this.active, outgoing = 1 - incoming
    const started = performance.now()
    const remaining = Number.isFinite(old.duration) ? old.duration - old.currentTime - 0.05 : this.effects.settings.crossfade
    const duration = Math.max(0.2, Math.min(this.effects.settings.crossfade, remaining)) * 1000
    if (!duration) { this.stopFade(); return }
    this.fadeTimer = setInterval(() => {
      const progress = Math.min(1, (performance.now() - started) / duration)
      // Linear amplitudes keep the combined peak bounded during the overlap.
      this.effects.setFade(outgoing, 1 - progress)
      this.effects.setFade(incoming, progress)
      if (progress >= 1) this.stopFade()
    }, 50)
  }
  measure(kind: string, start: number) {
    if (!start) return
    try { const values = JSON.parse(localStorage.getItem('ytm.playerMetrics') || '[]'); values.push({ kind, id: this.state.trackId, at: Date.now(), ms: Math.round(performance.now() - start) }); localStorage.setItem('ytm.playerMetrics', JSON.stringify(values.slice(-200))) } catch { /* Metrics never interrupt playback. */ }
  }
  destroy() { if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.visibilityChanged); this.generation++; this.state = { ...this.state, requestId: this.state.requestId + 1 }; this.clearWaiting(); this.stopFade(); for (const element of this.elements) { element.dataset.ready = '0'; this.pause(element); element.removeAttribute('src'); element.load() } this.effects.destroy() }
}

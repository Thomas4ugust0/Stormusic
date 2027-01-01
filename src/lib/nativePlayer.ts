import { initialPlayer, type PlayerState } from './playerMachine.ts'
import type { Track } from './data.ts'
import type { PlayerHooks } from './player.ts'
import { normalizeAudioSettings, type AudioQualityInfo, type AudioSettings, type NormalizedAudioSettings } from './audioEffects.ts'
import { getRepeatDays } from './listeningPolicy.ts'

export type NativeVote = { kind: 'like' | 'dislike' | 'unlike'; track: Track }
export type NativeSnapshot = {
  feedback?: { revision: number; votes: Record<string, NativeVote & { at: number; revision: number }> }
  status: PlayerState['status']; wantPlay: boolean; trackId: string; position: number; duration: number
  tracks: Track[]; index: number; ended: boolean; error: string; commandError?: string
  playShortcutId?: number
  unplayableIds?: string[]
  history: Record<string, { at: number; startedAt: number; seconds: number; track: Track }>
  audioQuality?: AudioQualityInfo
  audioSettings?: NormalizedAudioSettings
  queueVersion?: number
  historyVersion?: number
  feedbackVersion?: number
  unplayableVersion?: number
  audioSettingsVersion?: number
  tracksChanged?: boolean
  historyChanged?: boolean
  feedbackChanged?: boolean
  unplayableChanged?: boolean
  audioSettingsChanged?: boolean
}
type NativeBridge = {
  postMessage: (value: string) => void
  onmessage?: (event: MessageEvent<string>) => void
}
declare global { interface Window { StormusicNative?: NativeBridge } }
export const hasNativePlayer = () => typeof window !== 'undefined' && !!window.StormusicNative?.postMessage

type RawNativeResponse = {
  requestId?: number
  playShortcutId?: number
  payload?: Partial<NativeSnapshot> & { commandError?: string }
}

let nextRequest = 0
const pendingNative = new Map<number, (response: RawNativeResponse) => void>()
let boundNativeWindow: Window | null = null
let boundNativeBridge: NativeBridge | null = null

function dispatchNativeResponse(data: RawNativeResponse | null | undefined) {
  if (!data || typeof data.requestId !== 'number') return
  const handler = pendingNative.get(data.requestId)
  if (!handler) return
  handler(data)
}

function ensureNativeListeners() {
  if (typeof window === 'undefined') return
  if (boundNativeWindow !== window) {
    boundNativeWindow = window
    window.addEventListener('stormusic-native', (event: Event) => {
      dispatchNativeResponse((event as CustomEvent).detail as RawNativeResponse)
    })
  }
  const bridge = window.StormusicNative
  if (bridge && (boundNativeBridge !== bridge || !bridge.onmessage)) {
    boundNativeBridge = bridge
    bridge.onmessage = (event: MessageEvent<string>) => {
      try {
        dispatchNativeResponse(JSON.parse(event.data) as RawNativeResponse)
      } catch { /* ignore malformed bridge payload */ }
    }
  }
}

export function nativeRequest(command: Record<string, unknown>): Promise<Partial<NativeSnapshot>> {
  return new Promise((resolve, reject) => {
    ensureNativeListeners()
    const requestId = ++nextRequest
    const cleanup = () => { clearTimeout(timer); pendingNative.delete(requestId) }
    const timer = setTimeout(() => { cleanup(); reject(new Error('O serviço Android não respondeu. Reabra o app.')) }, 10000)
    pendingNative.set(requestId, data => {
      cleanup()
      const payload = data.payload
      if (!payload) { reject(new Error('Resposta inválida do serviço Android.')); return }
      if (data.playShortcutId && !payload.playShortcutId) payload.playShortcutId = data.playShortcutId
      if (payload.commandError) reject(new Error(payload.commandError))
      else resolve(payload)
    })
    try {
      if (!window.StormusicNative) throw new Error('Player Android indisponível.')
      window.StormusicNative.postMessage(JSON.stringify({ ...command, requestId }))
    } catch (error) { cleanup(); reject(error) }
  })
}

/** Same controls as the web player; native service owns audio and autonomous transitions. */
export class NativePlayer {
  state = initialPlayer
  audio: HTMLAudioElement
  tracks: Track[] = []
  hooks: PlayerHooks
  position = 0
  duration = 0
  ended = false
  pendingTrack = ''
  deferredQueue: { selected: string; tracks: Track[] } | null = null
  disposed = false
  appliedSignature = ''
  repeatDays = getRepeatDays()
  ignoreRepeatNext = false
  allowSelectedRepeatNext = false
  feedbackRevision = 0
  feedbackSignature = ''
  policySignature = ''
  received = 0
  mutation = 0
  pollGeneration = 0
  sent = 0
  lastError = ''
  knownQueueVersion = -1
  knownHistoryVersion = -1
  knownFeedbackVersion = -1
  knownUnplayableVersion = -1
  knownAudioSettingsVersion = -1
  cachedTracks: Track[] = []
  cachedHistory: NativeSnapshot['history'] = {}
  cachedFeedback: NativeSnapshot['feedback'] = undefined
  cachedUnplayableIds: string[] = []
  cachedAudioSettings: NormalizedAudioSettings | undefined = undefined
  audioSettingsSignature = ''
  lastQualitySignature = ''
  knownNativeHistoryAt = new Map<string, number>()
  hasDeliveredState = false
  timer: ReturnType<typeof setTimeout> | undefined
  onSnapshot: (snapshot: NativeSnapshot) => void
  visibility = () => { if (!document.hidden) { clearTimeout(this.timer); void this.poll() } }

  constructor(hooks: PlayerHooks, onSnapshot: (snapshot: NativeSnapshot) => void) {
    this.hooks = hooks; this.onSnapshot = onSnapshot
    const self = this
    this.audio = {
      get currentTime() { return self.position },
      set currentTime(position: number) { void self.command({ type: 'seek', position }) },
      get duration() { return self.duration },
      get ended() { return self.ended },
      get paused() { return self.state.status !== 'playing' },
    } as HTMLAudioElement
    document.addEventListener('visibilitychange', this.visibility)
    void this.poll()
  }
  signature(tracks: Track[]) { return tracks.map(track => track.ytId).join(',') }
  async command(command: Record<string, unknown>) {
    const sequence = ++this.sent
    if (command.type !== 'snapshot') this.mutation = sequence
    const requestPayload: Record<string, unknown> = { ...command }
    if (this.knownQueueVersion >= 0) requestPayload.knownQueue = this.knownQueueVersion
    if (this.knownHistoryVersion >= 0) requestPayload.knownHistory = this.knownHistoryVersion
    if (this.knownFeedbackVersion >= 0) requestPayload.knownFeedback = this.knownFeedbackVersion
    if (this.knownUnplayableVersion >= 0) requestPayload.knownUnplayable = this.knownUnplayableVersion
    if (this.knownAudioSettingsVersion >= 0) requestPayload.knownAudioSettings = this.knownAudioSettingsVersion
    try {
      const raw = await nativeRequest(requestPayload)
      if (this.disposed || sequence < this.received || sequence < this.mutation) return
      this.received = sequence

      const tracksChanged = Array.isArray(raw.tracks)
      const historyChanged = raw.history !== undefined
      const feedbackChanged = raw.feedback !== undefined
      const unplayableChanged = Array.isArray(raw.unplayableIds)
      const audioSettingsChanged = raw.audioSettings !== undefined

      if (tracksChanged) {
        this.cachedTracks = raw.tracks!
        this.appliedSignature = this.signature(this.cachedTracks)
      }
      if (historyChanged) {
        this.cachedHistory = raw.history!
        for (const [id, ev] of Object.entries(this.cachedHistory)) {
          if (ev?.at && ev.at > (this.knownNativeHistoryAt.get(id) ?? 0)) {
            this.knownNativeHistoryAt.set(id, ev.at)
          }
        }
      }
      if (feedbackChanged) {
        this.cachedFeedback = raw.feedback
        if (raw.feedback) this.feedbackRevision = raw.feedback.revision
      }
      if (unplayableChanged) {
        this.cachedUnplayableIds = raw.unplayableIds!
      }
      if (audioSettingsChanged) {
        this.cachedAudioSettings = normalizeAudioSettings(raw.audioSettings)
        this.audioSettingsSignature = JSON.stringify({
          loudnessMode: this.cachedAudioSettings.loudnessMode,
          eq: this.cachedAudioSettings.eq,
          eqBands: this.cachedAudioSettings.eqBands,
          crossfeed: this.cachedAudioSettings.crossfeed,
          truePeakLimiter: this.cachedAudioSettings.truePeakLimiter,
        })
      }
      if (typeof raw.queueVersion === 'number') this.knownQueueVersion = raw.queueVersion
      if (typeof raw.historyVersion === 'number') this.knownHistoryVersion = raw.historyVersion
      if (typeof raw.feedbackVersion === 'number') {
        this.knownFeedbackVersion = raw.feedbackVersion
        this.feedbackRevision = raw.feedbackVersion
      }
      if (typeof raw.unplayableVersion === 'number') this.knownUnplayableVersion = raw.unplayableVersion
      if (typeof raw.audioSettingsVersion === 'number') this.knownAudioSettingsVersion = raw.audioSettingsVersion

      const snapshot: NativeSnapshot = {
        status: raw.status ?? 'paused',
        wantPlay: !!raw.wantPlay,
        trackId: raw.trackId ?? '',
        position: raw.position ?? 0,
        duration: raw.duration ?? 0,
        tracks: this.cachedTracks,
        index: raw.index ?? 0,
        ended: !!raw.ended,
        error: raw.error ?? '',
        playShortcutId: raw.playShortcutId,
        feedback: this.cachedFeedback,
        unplayableIds: this.cachedUnplayableIds,
        history: this.cachedHistory,
        audioQuality: raw.audioQuality,
        audioSettings: this.cachedAudioSettings,
        queueVersion: raw.queueVersion,
        historyVersion: raw.historyVersion,
        feedbackVersion: raw.feedbackVersion,
        unplayableVersion: raw.unplayableVersion,
        audioSettingsVersion: raw.audioSettingsVersion,
        tracksChanged,
        historyChanged,
        feedbackChanged,
        unplayableChanged,
        audioSettingsChanged,
      }

      const prevState = this.state
      const changed = prevState.trackId !== (snapshot.trackId || null)
      const stateChanged = !this.hasDeliveredState
        || prevState.status !== snapshot.status
        || prevState.wantPlay !== snapshot.wantPlay
        || changed
      this.state = { status: snapshot.status, wantPlay: snapshot.wantPlay, trackId: snapshot.trackId || null, requestId: sequence }
      // If the UI updated the queue (e.g. cached radio results) while initial load(selected) was still in-flight,
      // flush the newer queue now instead of reverting the UI back to the 1-track placeholder snapshot.
      if (this.deferredQueue && this.deferredQueue.selected === snapshot.trackId) {
        const pendingSync = this.deferredQueue
        this.deferredQueue = null
        if (this.signature(pendingSync.tracks) !== this.appliedSignature) {
          snapshot.tracks = pendingSync.tracks
          snapshot.tracksChanged = false
          this.tracks = pendingSync.tracks
          void this.command({
            type: 'queue',
            tracks: pendingSync.tracks,
            selected: pendingSync.selected,
            expected: pendingSync.selected,
            preserve: true,
            repeatDays: getRepeatDays(),
          })
        }
      }
      const finished = snapshot.ended && !this.ended
      this.position = snapshot.position; this.duration = snapshot.duration; this.ended = snapshot.ended
      if (stateChanged) {
        this.hasDeliveredState = true
        this.hooks.state(this.state)
      }
      this.onSnapshot(snapshot)
      const qualitySig = snapshot.audioQuality ? JSON.stringify(snapshot.audioQuality) : ''
      if (changed || (qualitySig && qualitySig !== this.lastQualitySignature)) {
        this.lastQualitySignature = qualitySig
        this.hooks.source({
          source: snapshot.audioQuality?.source || 'Player Android',
          url: '',
          duration: snapshot.duration,
          codec: snapshot.audioQuality?.codec,
          bitrate: snapshot.audioQuality?.bitrate,
          sampleRate: snapshot.audioQuality?.sampleRate,
          loudnessDb: snapshot.audioQuality?.loudnessDb,
          quality: snapshot.audioQuality,
        })
      }
      // Listening history comes from the service, including time while JS was suspended.
      this.hooks.time(snapshot.position, snapshot.duration)
      if (snapshot.error && snapshot.error !== this.lastError) {
        this.lastError = snapshot.error
      } else if (!snapshot.error) {
        this.lastError = ''
      }
      if (finished) this.hooks.ended()
    } catch {
      /* Service errors recover automatically on next command/poll without disrupting the user. */
    }
  }
  async poll() {
    if (this.disposed) return
    const generation = ++this.pollGeneration
    await this.command({ type: 'snapshot' })
    if (!this.disposed && generation === this.pollGeneration) {
      const interval = document.hidden
        ? 15000
        : (this.state.status === 'playing' || this.state.status === 'buffering' || this.state.wantPlay ? 1000 : 2500)
      this.timer = setTimeout(() => void this.poll(), interval)
    }
  }
  setQueue(tracks: Track[], selected: string | undefined) {
    this.tracks = tracks
    const days = getRepeatDays()
    if (selected && this.pendingTrack === selected && this.state.trackId !== selected) {
      this.deferredQueue = { selected, tracks }
      return
    }
    if (selected && this.state.trackId === selected && (this.signature(tracks) !== this.appliedSignature || days !== this.repeatDays)) {
      this.deferredQueue = null
      this.repeatDays = days
      void this.command({ type: 'queue', tracks, selected, expected: selected, preserve: true, repeatDays: getRepeatDays() })
    }
  }
  syncPolicy(days: number, recent: { id: string; at: number; title: string; artist: string }[]) {
    const normalized = Math.max(0, Math.min(10, Math.floor(days)))
    // Send only entries that native hasn't already recorded at the same or newer timestamp.
    const novel = recent.filter(item => {
      const known = this.knownNativeHistoryAt.get(item.id) ?? 0
      return item.at > known
    })
    const daysChanged = normalized !== this.repeatDays || this.policySignature === ''
    if (!daysChanged && !novel.length) return
    const signature = `${normalized}|${novel.map(item => `${item.id}:${Math.floor(item.at / 60000)}`).join(',')}`
    if (signature === this.policySignature) return
    this.policySignature = signature
    this.repeatDays = normalized
    for (const item of novel) {
      this.knownNativeHistoryAt.set(item.id, item.at)
    }
    void this.command({ type: 'syncPolicy', repeatDays: normalized, recent: novel })
  }
  syncFeedback(votes: NativeVote[]) {
    const signature = JSON.stringify(votes.map(vote => [vote.track.ytId, vote.kind]).sort())
    if (signature === this.feedbackSignature) return
    this.feedbackSignature = signature
    if (!votes.length) return
    void this.command({ type: 'feedbackSync', revision: this.feedbackRevision, votes })
  }
  intent(play: boolean, defer = false) {
    this.state = { ...this.state, wantPlay: play }
    this.hasDeliveredState = true
    this.hooks.state(this.state)
    if (!defer && (this.state.trackId || this.pendingTrack)) void this.command({ type: play ? 'play' : 'pause' })
  }
  async load(id: string, _resolve: unknown) {
    if (this.pendingTrack === id) return
    if (this.state.trackId === id && this.state.status !== 'error' && !this.ended) return
    this.pendingTrack = id
    const ignoreRepeat = this.ignoreRepeatNext
    const allowSelectedRepeat = this.allowSelectedRepeatNext
    this.ignoreRepeatNext = false
    this.allowSelectedRepeatNext = false
    await this.command({
      type: 'queue',
      tracks: this.tracks,
      selected: id,
      play: this.state.wantPlay,
      repeatDays: getRepeatDays(),
      ...(ignoreRepeat ? { ignoreRepeat: true } : {}),
      ...(allowSelectedRepeat ? { allowSelectedRepeat: true } : {}),
    })
    if (this.pendingTrack === id) this.pendingTrack = ''
  }
  async prepare(_id: string, _resolve: unknown) { /* Native playlist handles next-track loading. */ }
  setAudioSettings(settings: AudioSettings) {
    const normalized = normalizeAudioSettings(settings)
    const payload = {
      loudnessMode: normalized.loudnessMode,
      eq: normalized.eq,
      eqBands: normalized.eqBands,
      crossfeed: normalized.crossfeed,
      truePeakLimiter: normalized.truePeakLimiter,
    }
    const signature = JSON.stringify(payload)
    if (signature === this.audioSettingsSignature) return
    this.audioSettingsSignature = signature
    this.cachedAudioSettings = normalized
    void this.command({ type: 'audioSettings', settings: payload })
  }
  destroy() { this.disposed = true; clearTimeout(this.timer); document.removeEventListener('visibilitychange', this.visibility) }
}

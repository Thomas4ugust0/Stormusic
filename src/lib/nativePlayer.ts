import { initialPlayer, type PlayerState } from './playerMachine.ts'
import type { Track } from './data.ts'
import type { PlayerHooks } from './player.ts'
import type { AudioSettings } from './audioEffects.ts'
import { getRepeatDays } from './listeningPolicy.ts'

export type NativeVote = { kind: 'like' | 'dislike' | 'unlike'; track: Track }
export type NativeSnapshot = {
  feedback?: { revision: number; votes: Record<string, NativeVote & { at: number; revision: number }> }
  status: PlayerState['status']; wantPlay: boolean; trackId: string; position: number; duration: number
  tracks: Track[]; index: number; ended: boolean; error: string; commandError?: string
  playShortcutId?: number
  unplayableIds?: string[]
  history: Record<string, { at: number; startedAt: number; seconds: number; track: Track }>
}
declare global { interface Window { StormusicNative?: { postMessage: (value: string) => void } } }
export const hasNativePlayer = () => typeof window !== 'undefined' && !!window.StormusicNative?.postMessage
let nextRequest = 0
export function nativeRequest(command: Record<string, unknown>): Promise<NativeSnapshot> {
  return new Promise((resolve, reject) => {
    const requestId = ++nextRequest
    const cleanup = () => { clearTimeout(timer); window.removeEventListener('stormusic-native', receive) }
    const receive = (event: Event) => {
      const data = (event as CustomEvent).detail
      if (data?.requestId !== requestId) return
      cleanup()
      if (data.payload?.commandError) reject(new Error(data.payload.commandError))
      else resolve(data.payload)
    }
    const timer = setTimeout(() => { cleanup(); reject(new Error('O serviço Android não respondeu. Reabra o app.')) }, 10000)
    window.addEventListener('stormusic-native', receive)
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
  disposed = false
  appliedSignature = ''
  repeatDays = getRepeatDays()
  ignoreRepeatNext = false
  feedbackRevision = 0
  feedbackSignature = ''
  policySignature = ''
  received = 0
  mutation = 0
  pollGeneration = 0
  sent = 0
  lastError = ''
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
    try {
      const snapshot = await nativeRequest(command)
      if (this.disposed || sequence < this.received || sequence < this.mutation) return
      this.received = sequence
      if (snapshot.feedback) this.feedbackRevision = snapshot.feedback.revision
      const changed = this.state.trackId !== snapshot.trackId
      this.state = { status: snapshot.status, wantPlay: snapshot.wantPlay, trackId: snapshot.trackId || null, requestId: sequence }
      const finished = snapshot.ended && !this.ended
      this.position = snapshot.position; this.duration = snapshot.duration; this.ended = snapshot.ended
      this.appliedSignature = this.signature(snapshot.tracks)
      this.hooks.state(this.state)
      this.onSnapshot(snapshot)
      if (changed) this.hooks.source({ source: 'Player Android', url: '', duration: snapshot.duration })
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
    if (!this.disposed && generation === this.pollGeneration) this.timer = setTimeout(() => void this.poll(), document.hidden ? 15000 : 1000)
  }
  setQueue(tracks: Track[], selected: string | undefined) {
    this.tracks = tracks
    const days = getRepeatDays()
    if (selected && this.state.trackId === selected && (this.signature(tracks) !== this.appliedSignature || days !== this.repeatDays)) {
      this.repeatDays = days
      void this.command({ type: 'queue', tracks, selected, expected: selected, preserve: true, repeatDays: getRepeatDays() })
    }
  }
  syncPolicy(days: number, recent: { id: string; at: number; title: string; artist: string }[]) {
    const normalized = Math.max(0, Math.min(10, Math.floor(days)))
    const signature = `${normalized}|${recent.map(item => `${item.id}:${item.at}`).join(',')}`
    if (signature === this.policySignature) return
    this.policySignature = signature
    this.repeatDays = normalized
    void this.command({ type: 'syncPolicy', repeatDays: normalized, recent })
  }
  syncFeedback(votes: NativeVote[]) {
    const signature = JSON.stringify(votes.map(vote => [vote.track.ytId, vote.kind]).sort())
    if (signature === this.feedbackSignature) return
    this.feedbackSignature = signature
    void this.command({ type: 'feedbackSync', revision: this.feedbackRevision, votes })
  }
  intent(play: boolean, defer = false) {
    this.state = { ...this.state, wantPlay: play }
    this.hooks.state(this.state)
    if (!defer && (this.state.trackId || this.pendingTrack)) void this.command({ type: play ? 'play' : 'pause' })
  }
  async load(id: string, _resolve: unknown) {
    if (this.pendingTrack === id) return
    if (this.state.trackId === id && this.state.status !== 'error' && !this.ended) return
    this.pendingTrack = id
    const ignoreRepeat = this.ignoreRepeatNext
    this.ignoreRepeatNext = false
    await this.command({
      type: 'queue',
      tracks: this.tracks,
      selected: id,
      play: this.state.wantPlay,
      repeatDays: getRepeatDays(),
      ...(ignoreRepeat ? { ignoreRepeat: true } : {}),
    })
    if (this.pendingTrack === id) this.pendingTrack = ''
  }
  async prepare(_id: string, _resolve: unknown) { /* Native playlist handles next-track loading. */ }
  setAudioSettings(_settings: AudioSettings) { /* Web effects are not displayed in native mode. */ }
  destroy() { this.disposed = true; clearTimeout(this.timer); document.removeEventListener('visibilitychange', this.visibility) }
}

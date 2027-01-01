import { flushDownloadDeletes } from './lib/downloadActions'
import DesktopPlayer, { DesktopUpdates, DesktopVolume } from './components/DesktopPlayer'
import {
  getRepeatDays,
  getRepeatIntervalDays,
  isRepeatLimitEnabled,
  setRepeatDays,
  setRepeatLimitEnabled,
  rememberRemovedDownloads,
  isDownloadRemoved,
  isUnplayable,
  isPermanentTrackFailure,
  markUnplayableBatch,
} from './lib/listeningPolicy'
import { eligibleTracks, explicitVotes, flushTaste, markPlayed, recentPlayedSummary, reloadTaste } from './lib/taste'
import Downloads from './components/Downloads'
import Lyrics from './components/Lyrics'
import WaveformProgress from './components/WaveformProgress'
import { Player, type PlayerHooks } from './lib/player'
import { NativePlayer, hasNativePlayer, type NativeSnapshot } from './lib/nativePlayer'
import { getAudioSettings, saveAudioSettings, type AudioSettings, type EqPreset } from './lib/audioEffects'
import { isUnwantedTrack } from './lib/musicFilter'
import { initialPlayer } from './lib/playerMachine'
import { buildPlan, type DailyPlan } from './lib/dailyPlan'
import { libraryRequest, sendPlan, type Library as ServerLibrary } from './lib/libraryClient'
import { mirrorLibrary } from './lib/offline'
import { tasteEvents } from './lib/taste'
import LocalEngine, { AndroidUpdates, UpdateSheet } from './components/LocalEngine'
import {
  channelLabel,
  checkAppUpdate,
  dismissUpdateVersion,
  getAppInstallStatus,
  getUpdateChannel,
  hasAppUpdater,
  isUpdateDismissed,
  startAppInstall,
  updateKey,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateInstallStatus,
} from './lib/updates'
import ProfilePanel from './components/ProfilePanel'
import ProfileTransfer from './components/ProfileTransfer'
import PlaylistView from './components/PlaylistView'
import AddToPlaylistModal from './components/AddToPlaylistModal'
import SpotifyImportModal, { type SpotifyImportResult } from './components/SpotifyImportModal'
import Confirm from './components/Confirm'
import { backupTaste } from './lib/safety'
import { getMode } from './lib/stream'
import { rememberDuration, knownDuration, rememberTrackInfo, artistCompactKey, artistKey, titleKey, sameSong, rememberArtistSeed } from './lib/taste'
import { loadSpotifyTaste } from './lib/spotifyImport'
import {
  getSpotifySyncStatus,
  kickSpotifySync,
  pauseSpotifySync,
  resumeSpotifySync,
  retryUnmatchedSpotifyLikes,
  setSpotifySyncOnline,
  subscribeSpotifyLikesAdded,
  subscribeSpotifySync,
  type SpotifySyncStatus,
} from './lib/spotifySync'
import { createPlaylist, listPlaylists, playlistStats, resolvedPlaylistTracks, restorePlaylist } from './lib/playlists'
import { trackAmbient } from './lib/artworkColor'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  DownloadIcon,
  ExploreIcon,
  HomeIcon,
  LibraryIcon,
  LyricsIcon,
  NextIcon,
  OfflineIcon,
  PauseIcon,
  PhoneIcon,
  PlayIcon,
  PlaylistAddIcon,
  PlaylistIcon,
  PlusIcon,
  PrevIcon,
  QueueIcon,
  RefreshIcon,
  ShuffleIcon,
  ThumbDownIcon,
  ThumbUpIcon,
  TrashIcon,
  UploadIcon,
  UserIcon,
  WaveIcon,
} from './components/Icons'
import { TRACKS, GENRES, ARTISTS, MOODS, thumb, fmt, type Track, type Mood } from './lib/data'
import { buildBlock, type Profile, type Feedback } from './lib/supermix'
import { generateSupermix, savedMix, radioFrom, extendRadio, createRadioSession, extend, record, recordPlayback, likedTracks, isLiked, hitToTrack, type Mix as MixT, type RadioSession } from './lib/taste'
import { absorbSupermixHarvest, getGenrePlaylist, loadGenrePlaylist, purgeUnplayableFromGenrePlaylists, syncUserGenrePlaylists } from './lib/genrePlaylists'
import { offlineTracks, offlineState, isOffline, storageInfo } from './lib/offline'
import { resolveAudio, prefetch, invalidate, getRelay, setRelay, getAudioFlow, setAudioFlow, testAudioFlow, afFromHost, lastAudioFlowError, localRequest, cachedSearch, searchMusic, searchArtists, type AudioFlowCfg } from './lib/stream'

const load = <T,>(k: string, d: T): T => { try { return JSON.parse(localStorage.getItem(k) ?? '') as T } catch { return d } }
function useStoredRef<T>(key: string, fallback: T) {
  const [initial] = useState(() => load(key, fallback))
  return useRef(initial)
}
const NATIVE = hasNativePlayer()
const EMPTY_LIB_TRACKS: ServerLibrary['tracks'] = []
const BRAND = '#e50c16'

class PlaybackClock {
  time = 0
  dur = 0
  private listeners = new Set<() => void>()
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }
  set(time: number, dur?: number) {
    const nextDur = dur !== undefined && Number.isFinite(dur) && dur > 0 ? dur : this.dur
    if (Math.abs(time - this.time) < 0.05 && nextDur === this.dur) return
    this.time = time
    this.dur = nextDur
    for (const fn of this.listeners) fn()
  }
  setDuration(dur: number) {
    const nextDur = Number.isFinite(dur) && dur > 0 ? dur : 0
    if (nextDur === this.dur) return
    this.dur = nextDur
    for (const fn of this.listeners) fn()
  }
  resetTime() {
    if (this.time === 0) return
    this.time = 0
    for (const fn of this.listeners) fn()
  }
}

function usePlaybackClock(clock: PlaybackClock) {
  const [, setTick] = useState(0)
  useEffect(() => clock.subscribe(() => setTick(t => t + 1)), [clock])
  return { time: clock.time, dur: clock.dur }
}

const MiniProgressBar = memo(function MiniProgressBar({ clock }: { clock: PlaybackClock }) {
  const { time, dur } = usePlaybackClock(clock)
  const ratio = dur > 0 ? Math.max(0, Math.min(1, time / dur)) : 0
  return (
    <div className="h-[2.5px] bg-white/15 overflow-hidden">
      <div
        className="h-full w-full bg-white origin-left transition-transform duration-150"
        style={{ transform: `scaleX(${ratio})` }}
      />
    </div>
  )
})

const FullSeekBar = memo(function FullSeekBar({
  clock,
  fallbackDur,
  source,
  onSeek,
}: {
  clock: PlaybackClock
  fallbackDur: number
  source: string
  onSeek: (position: number) => void
}) {
  const { time, dur } = usePlaybackClock(clock)
  const pct = dur ? Math.min(100, (time / dur) * 100) : 0
  return (
    <div className="mt-5">
      <input
        type="range"
        aria-label="Posição na música"
        className="seek-slider w-full"
        min={0}
        max={dur || 1}
        step={0.5}
        value={time}
        style={{ ['--p' as string]: pct + '%' }}
        onChange={(e) => onSeek(+e.target.value)}
      />
      <div className="flex items-center justify-between text-[12px] tabular-nums text-white/50 mt-1.5">
        <span>{fmt(time)}</span>
        <span className="truncate mx-3 text-white/45">{source}</span>
        <span>{fmt(dur || fallbackDur)}</span>
      </div>
    </div>
  )
})

function DesktopPlayerWithClock({
  clock,
  ...props
}: Omit<Parameters<typeof DesktopPlayer>[0], 'time' | 'duration'> & { clock: PlaybackClock }) {
  const { time, dur } = usePlaybackClock(clock)
  return <DesktopPlayer {...props} time={time} duration={dur} />
}
const DESKTOP_VOLUME_KEY = 'ytm.desktopVolume'
const OFFLINE_TARGET_SECONDS = 120 * 60
const DEFAULT_TRACK_DURATION = 210
const totalDuration = (tracks: Track[]) => tracks.reduce((seconds, track) => seconds + (track.dur > 0 ? track.dur : DEFAULT_TRACK_DURATION), 0)
const downloadedTracks = (library: ServerLibrary | null) => (library?.tracks || [])
  .filter(track => track.status === 'done')
  .map(track => ({ ...hitToTrack(track), dur: track.duration || knownDuration(track.id) }))
const ago = (at: number) => { const m = Math.round((Date.now() - at) / 60000); return m < 60 ? `há ${Math.max(1, m)} min` : `há ${Math.round(m / 60)}h` }

const MixHero = memo(function MixHero({
  size = 'lg',
  preview,
  mood,
  mixBusy,
  onPlay,
  onRefresh,
}: {
  size?: 'lg'
  preview: Track[]
  mood: Mood | 'all'
  mixBusy: boolean
  onPlay: () => void
  onRefresh: () => void
}) {
  return (
    <div
      className="group relative w-full aspect-[16/11] rounded-2xl overflow-hidden bg-[#141418]"
      data-size={size}
    >
      <div className="absolute inset-0 grid grid-cols-2 grid-rows-2 transition-transform duration-500 ease-out group-hover:scale-[1.03]">
        {preview.slice(0, 4).map((t) => <img key={t.id} src={thumb(t)} alt="" decoding="async" className="w-full h-full object-cover" />)}
      </div>
      <div className="absolute inset-0 bg-gradient-to-t from-[#0a0a0c] via-[#0a0a0c]/60 to-black/15" />
      <div className="absolute inset-x-0 bottom-0 p-4 sm:p-5 flex items-end justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[26px] sm:text-[30px] font-bold tracking-[-0.025em] leading-[1.1] text-white">
            Supermix{mood !== 'all' ? ` • ${MOODS.find((m) => m.id === mood)!.label}` : ''}
          </div>
          <div className="text-[13px] text-white/70 mt-1.5 truncate">
            {[...new Set(preview.map((t) => t.artist))].slice(0, 4).join(', ')}
            {preview.length > 0 ? ' e mais' : ''}
          </div>
          <div className="flex items-center gap-2.5 mt-3.5">
            <button
              type="button"
              onClick={onPlay}
              className="pressable h-10 px-5 rounded-full bg-white text-[#0a0a0c] hover:bg-white/90 font-semibold inline-flex items-center gap-2 text-[14px]"
            >
              <PlayIcon size={16} /> Tocar
            </button>
            <button
              type="button"
              disabled={mixBusy}
              onClick={onRefresh}
              aria-label="Atualizar Supermix"
              className="pressable h-10 px-3.5 rounded-full bg-white/[0.14] hover:bg-white/[0.2] text-white/90 inline-flex items-center gap-1.5 text-[13px] font-medium disabled:opacity-40"
            >
              <RefreshIcon size={14} className={mixBusy ? 'animate-spin' : ''} /> Atualizar
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})

function Logo() {
  return (
    <div className="flex items-center gap-2">
      <svg viewBox="168.6 311.0 686.4 862.5" className="h-8 w-auto shrink-0" role="img" aria-label="Stormusic">
        <path fill="#E50C16" d="M512 311 L855 509.5 L855 975 L512 1173.5 L168.6 974 L168.6 509.2 Z"/>
        <path fill="#fff" d="M505.3 489 L855 699.2 L855 748.8 L505.3 537.5 Z"/>
        <path fill="#fff" d="M505.3 406.2 L855 615 L855 665.2 L505.3 454.8 Z"/>
        <path fill="#fff" d="M168.6 747 L514.5 955 L514.5 1003.5 L168.6 796.2 Z"/>
        <path fill="#fff" d="M168.6 829.2 L514.5 1037.5 L514.5 1085.2 L168.6 879 Z"/>
        <path fill="#fff" d="M450 648.1 Q450 632.2 463.6 640.3 L619.5 733.6 Q632.6 741.4 619.5 749.1 L463.5 840.2 Q450 848.1 450 832.4 Z"/>
      </svg>
      <span className="font-semibold tracking-tight text-[19px] leading-none text-white">Stormusic</span>
    </div>
  )
}

function EqBars({ paused }: { paused?: boolean }) {
  return (
    <span className="eq-bars shrink-0" data-paused={paused ? 'true' : 'false'} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  )
}

type ArtistOption = { name: string; subtitle?: string; image?: string | null; seed?: Track }

function Onboarding({ onDone, onImported, onOpenSpotify, online }: {
  onDone: (p: Profile) => void
  onImported: () => void
  onOpenSpotify: () => void
  online: boolean
}) {
  const [step, setStep] = useState(0)
  const [p, setP] = useState<Profile>({ genres: [], subs: [], artists: [] })
  const [artistQuery, setArtistQuery] = useState('')
  const [searchedArtists, setSearchedArtists] = useState<ArtistOption[]>([])
  const [searchingArtists, setSearchingArtists] = useState(false)
  const [seedMap, setSeedMap] = useState<Record<string, Track>>({})
  const submitArtistSearch = useRef<(() => void) | null>(null)

  const catalogArtistNames = useMemo(() => new Set(ARTISTS.map(a => a.name)), [])

  const tog = (k: keyof Profile, v: string) => setP((x) => {
    const values = x[k].includes(v) ? x[k].filter(y => y !== v) : [...x[k], v]
    if (k !== 'genres') return { ...x, [k]: values }
    const validSubs = GENRES.filter(g => values.includes(g.id)).flatMap(g => g.subs)
    const validCatalogArtists = new Set(ARTISTS.filter(a => values.includes(a.genre)).map(a => a.name))
    return {
      genres: values,
      subs: x.subs.filter(s => validSubs.includes(s)),
      // Keep custom searched artists intact even when adjusting genres.
      artists: x.artists.filter(a => validCatalogArtists.has(a) || !catalogArtistNames.has(a)),
    }
  })

  const toggleArtistOption = (name: string, seed?: Track) => {
    const clean = name.trim()
    if (!clean) return
    const key = artistKey(clean)
    const existing = p.artists.find(a => artistKey(a) === key)
    if (existing) {
      setP(x => ({ ...x, artists: x.artists.filter(a => a !== existing) }))
      return
    }
    if (seed) {
      setSeedMap(prev => ({ ...prev, [key]: seed }))
      rememberArtistSeed(clean, seed)
    }
    setP(x => ({ ...x, artists: [...x.artists, clean] }))
  }

  const trimmedArtistQuery = artistQuery.trim()
  useEffect(() => {
    if (step !== 2 || trimmedArtistQuery.length < 2) {
      setSearchedArtists([])
      setSearchingArtists(false)
      return
    }
    const qLow = trimmedArtistQuery.toLowerCase()
    const qCompact = qLow.replace(/[^a-z0-9]+/g, '')
    const localMatches: ArtistOption[] = ARTISTS
      .filter(a => {
        const low = a.name.toLowerCase()
        return low.includes(qLow) || (qCompact.length >= 2 && low.replace(/[^a-z0-9]+/g, '').includes(qCompact))
      })
      .map(a => ({ name: a.name, seed: TRACKS.find(t => t.artist === a.name) }))

    if (!online) {
      setSearchedArtists(localMatches)
      setSearchingArtists(false)
      return
    }

    let alive = true
    setSearchingArtists(true)
    const runSearch = () => {
      clearTimeout(timer)
      submitArtistSearch.current = null
      void (async () => {
        const byKey = new Map<string, ArtistOption>()
        const pushOption = (opt: ArtistOption) => {
          const k = artistKey(opt.name)
          if (!opt.name.trim() || !k) return
          const existing = byKey.get(k)
          if (!existing) byKey.set(k, opt)
          else if (!existing.image && opt.image) byKey.set(k, { ...existing, image: opt.image, subtitle: existing.subtitle || opt.subtitle })
        }

        // Primary: dedicated YTM + Deezer artist directory (finds major & independent bands accurately).
        try {
          const hits = await searchArtists(trimmedArtistQuery, 12)
          for (const hit of hits) {
            pushOption({ name: hit.name, subtitle: hit.subtitle, image: hit.image })
          }
        } catch { /* fall through to song-based extraction */ }

        for (const item of localMatches) pushOption(item)

        // Secondary fallback: extract artist names from song search if directory returned sparse results.
        if (byKey.size < 3) {
          try {
            const songHits = await searchMusic(trimmedArtistQuery)
            for (const hit of songHits) {
              if (isUnwantedTrack(hit.title, hit.artist, '', hit.album || '', hit.id) || isUnplayable(hit.id)) continue
              const track = hitToTrack(hit)
              const primaryArtist = (track.artist || '').split(/,|&| feat\.?| ft\.?/i)[0].trim()
              if (!primaryArtist || primaryArtist === 'Artista') continue
              pushOption({ name: primaryArtist, seed: track })
              if (byKey.size >= 12) break
            }
          } catch { /* keep whatever we found */ }
        }

        if (alive) setSearchedArtists([...byKey.values()].slice(0, 12))
      })().finally(() => {
        if (alive) setSearchingArtists(false)
      })
    }
    const timer = setTimeout(runSearch, 240)
    submitArtistSearch.current = runSearch

    return () => { alive = false; clearTimeout(timer); submitArtistSearch.current = null }
  }, [step, trimmedArtistQuery, online])

  const subs = GENRES.filter((g) => p.genres.includes(g.id))
  const suggestedArtists: ArtistOption[] = useMemo(
    () => ARTISTS.filter((a) => p.genres.includes(a.genre)).map(a => ({ name: a.name, seed: TRACKS.find(x => x.artist === a.name) })),
    [p.genres],
  )
  const visibleArtists = trimmedArtistQuery.length >= 2 ? searchedArtists : suggestedArtists
  const exactArtistInList = trimmedArtistQuery.length >= 2 && visibleArtists.some(a => artistKey(a.name) === artistKey(trimmedArtistQuery))
  const exactArtistSelected = trimmedArtistQuery.length >= 2 && p.artists.some(a => artistKey(a) === artistKey(trimmedArtistQuery))

  const can = step === 0 ? p.genres.length > 0 : step === 1 ? p.subs.length > 0 : p.artists.length > 0
  const titles = ['Quais gêneros você curte?', 'Refine seus subgêneros', 'Escolha seus artistas']
  const subtitles = [
    'Seu Supermix nasce diretamente destas escolhas.',
    'Ajuste os estilos que mais combinam com você.',
    'Pesquise qualquer artista ou escolha entre as sugestões.',
  ]
  return (
    <div className="h-full flex flex-col bg-[#0a0a0c] pt-safe">
      <div className="px-5 pt-6">
        <Logo />
        <div className="flex gap-2 mt-6">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-1 flex-1 rounded-full overflow-hidden bg-white/10">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: i <= step ? '100%' : '0%', background: BRAND }}
              />
            </div>
          ))}
        </div>
        <h1 className="text-[26px] font-bold tracking-[-0.025em] leading-[1.15] mt-6">{titles[step]}</h1>
        <p className="text-white/60 text-[14px] mt-1.5">{subtitles[step]}</p>
      </div>
      <div key={step} className="tab-enter flex-1 overflow-y-auto no-scrollbar px-5 py-6">
        {step === 0 && (
          <button
            type="button"
            onClick={onOpenSpotify}
            className="pressable mb-3 w-full rounded-2xl bg-[#1ed760]/12 hover:bg-[#1ed760]/18 border border-[#1ed760]/25 p-4 text-left flex items-center gap-3.5"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#1ed760]/20 text-[#1ed760]">
              <UploadIcon size={20} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold text-white">Trazer meu perfil e playlists do Spotify</span>
              <span className="block text-[12px] text-white/65 mt-0.5">Use o .zip de "Baixe seus dados" ou links de playlists públicas</span>
            </span>
          </button>
        )}
        {step === 0 && <ProfileTransfer importingOnly onImported={onImported} />}
        {step === 0 && (
          <div className="grid grid-cols-2 gap-3">
            {GENRES.map((g) => {
              const on = p.genres.includes(g.id)
              return (
                <button
                  key={g.id}
                  onClick={() => tog('genres', g.id)}
                  className="pressable relative h-24 rounded-2xl p-3.5 text-left font-bold text-[17px] tracking-[-0.015em] overflow-hidden"
                  style={{
                    background: `linear-gradient(145deg, ${g.color}cc, #141418 92%)`,
                    boxShadow: on ? 'inset 0 0 0 2px #ffffff' : 'inset 0 0 0 1px rgba(255,255,255,0.08)',
                  }}
                >
                  <span className="relative z-10">{g.label}</span>
                  {on && (
                    <span className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full bg-white text-[#0a0a0c] grid place-items-center">
                      <CheckIcon size={14} />
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        )}
        {step === 1 && subs.map((g) => (
          <div key={g.id} className="mb-6">
            <h2 className="text-[14px] font-semibold text-white/70 mb-2.5">{g.label}</h2>
            <div className="flex flex-wrap gap-2">
              {g.subs.map((s) => {
                const on = p.subs.includes(s)
                return (
                  <button
                    key={s}
                    onClick={() => tog('subs', s)}
                    className={`pressable h-10 px-4 rounded-full text-[14px] font-medium transition-colors ${on ? 'bg-white text-[#0a0a0c]' : 'bg-white/[0.08] text-white/85 hover:bg-white/[0.14]'}`}
                  >
                    {s}
                  </button>
                )
              })}
            </div>
          </div>
        ))}
        {step === 2 && (
          <div className="space-y-4">
            <div className="flex items-center gap-2.5 h-11 px-3.5 rounded-full bg-[#18181f] border border-white/[0.1] focus-within:border-white/30 transition-colors">
              <ExploreIcon size={17} className="text-white/55 shrink-0" />
              <input
                value={artistQuery}
                onChange={e => setArtistQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    e.currentTarget.blur()
                    submitArtistSearch.current?.()
                  }
                }}
                enterKeyHint="search"
                aria-label="Pesquisar artista favorito"
                placeholder="Pesquisar artista (ex.: Bon Jovi, Djavan…)"
                className="bg-transparent outline-none flex-1 text-[14px] text-white placeholder:text-white/40"
              />
              {searchingArtists && <RefreshIcon size={14} className="animate-spin text-white/60 shrink-0" />}
              {artistQuery && (
                <button
                  type="button"
                  aria-label="Limpar busca de artista"
                  onClick={() => setArtistQuery('')}
                  className="pressable grid h-6 w-6 place-items-center rounded-full bg-white/10 text-white/75 hover:bg-white/20"
                >
                  <CloseIcon size={12} />
                </button>
              )}
            </div>

            {p.artists.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {p.artists.map(name => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => toggleArtistOption(name)}
                    className="pressable inline-flex items-center gap-1.5 h-8 pl-3 pr-2 rounded-full bg-white text-[#0a0a0c] text-[12.5px] font-medium"
                  >
                    <span className="truncate max-w-[160px]">{name}</span>
                    <CloseIcon size={12} className="opacity-65" />
                  </button>
                ))}
              </div>
            )}

            {trimmedArtistQuery.length >= 2 && !exactArtistInList && !exactArtistSelected && (
              <button
                type="button"
                onClick={() => {
                  const seed = searchedArtists[0]?.seed
                  toggleArtistOption(trimmedArtistQuery, seed)
                  setArtistQuery('')
                }}
                className="pressable w-full flex items-center justify-between gap-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] px-3.5 py-2.5 text-left text-[13px]"
              >
                <span className="truncate text-white">Adicionar <strong className="font-semibold">{trimmedArtistQuery}</strong></span>
                <PlusIcon size={16} className="text-white/75 shrink-0" />
              </button>
            )}

            {trimmedArtistQuery.length >= 2 && !searchingArtists && !visibleArtists.length ? (
              <p className="text-[13px] text-white/50 py-2">
                {online ? 'Nenhum artista encontrado na busca. Toque acima para adicionar manualmente.' : 'Sem conexão. Toque acima para adicionar o artista manualmente.'}
              </p>
            ) : (
              <>
                <div className="text-[12px] font-medium text-white/50">
                  {trimmedArtistQuery.length >= 2 ? 'Resultados da busca' : 'Sugestões para seus gêneros'}
                </div>
                <div className="grid grid-cols-3 gap-x-3 gap-y-5">
                  {visibleArtists.map((a) => {
                    const key = artistKey(a.name)
                    const on = p.artists.some(chosen => artistKey(chosen) === key)
                    const artTrack = a.seed || seedMap[key] || TRACKS.find((x) => artistKey(x.artist) === key)
                    const photoUrl = a.image || (artTrack ? thumb(artTrack, 'mq') : null)
                    return (
                      <button key={a.name} type="button" onClick={() => toggleArtistOption(a.name, a.seed)} className="pressable flex flex-col items-center gap-1.5">
                        <div className="relative">
                          {photoUrl ? (
                            <img
                              src={photoUrl}
                              alt=""
                              className={`w-22 h-22 sm:w-24 sm:h-24 rounded-full object-cover bg-[#1a1a20] transition ${on ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0a0a0c]' : 'opacity-85 hover:opacity-100'}`}
                            />
                          ) : (
                            <div className={`w-22 h-22 sm:w-24 sm:h-24 rounded-full bg-[#1a1a20] grid place-items-center text-white/55 transition ${on ? 'ring-2 ring-white ring-offset-2 ring-offset-[#0a0a0c]' : ''}`}>
                              <UserIcon size={28} />
                            </div>
                          )}
                          {on && (
                            <span className="absolute bottom-0 right-0 w-7 h-7 rounded-full grid place-items-center text-white shadow-md" style={{ background: BRAND }}>
                              <CheckIcon size={15} />
                            </span>
                          )}
                        </div>
                        <span className={`text-[12px] text-center leading-tight line-clamp-2 ${on ? 'text-white font-medium' : 'text-white/80'}`}>{a.name}</span>
                        {a.subtitle && trimmedArtistQuery.length >= 2 && (
                          <span className="text-[10.5px] text-white/45 text-center leading-tight line-clamp-1">{a.subtitle.replace(/^Artista\s*•\s*/i, '')}</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <div className="px-5 pb-6 pb-safe flex gap-2.5 border-t border-white/[0.06] pt-3 bg-[#0a0a0c]">
        {step > 0 && (
          <button onClick={() => setStep(step - 1)} className="pressable h-12 px-6 rounded-full bg-white/[0.09] hover:bg-white/[0.14] text-[15px] font-medium">
            Voltar
          </button>
        )}
        <button
          disabled={!can}
          onClick={() => (step < 2 ? setStep(step + 1) : onDone(p))}
          className="pressable h-12 flex-1 rounded-full bg-white text-[#0a0a0c] text-[15px] font-semibold disabled:opacity-30"
        >
          {step < 2 ? 'Continuar' : 'Gerar meu Supermix'}
        </button>
      </div>
    </div>
  )
}

const cleanTrackSub = (t: Track): string => {
  const sub = (t.sub || '').trim()
  if (!sub || /^(m[uú]sica|music|spotify)$/i.test(sub)) return ''
  if (sub.toLowerCase() === t.title.trim().toLowerCase() || sub.toLowerCase() === t.artist.trim().toLowerCase()) return ''
  return sub
}

const Row = memo(function Row({ t, active, playing, onPlay, right, onPrepare, leading, onAddToPlaylist }: {
  t: Track
  active?: boolean
  playing?: boolean
  onPlay: () => void
  right?: React.ReactNode
  onPrepare?: () => void
  leading?: React.ReactNode
  onAddToPlaylist?: () => void
}) {
  const duration = knownDuration(t.ytId, t.dur)
  const subLabel = cleanTrackSub(t)
  if (onAddToPlaylist) {
    return (
      <div className={`track-row w-full flex items-center gap-2 ${active ? 'bg-white/[0.07]' : ''}`}>
        <button
          type="button"
          onPointerDown={onPrepare}
          onClick={onPlay}
          aria-label={`Tocar ${t.title}`}
          className="flex-1 min-w-0 text-left flex items-center gap-3"
        >
          {leading}
          <div className="relative shrink-0">
            <img src={thumb(t, 'mq')} alt="" loading="lazy" decoding="async" className="w-12 h-12 rounded-lg object-cover bg-white/[0.06]" />
            {active && (
              <span className="absolute inset-0 rounded-lg bg-black/50 grid place-items-center">
                <EqBars paused={!playing} />
              </span>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className={`line-clamp-2 text-[15px] font-medium leading-[1.3] ${active ? 'text-[#ff4e6b]' : 'text-white/95'}`}>{t.title}</div>
            <div className="truncate text-[13px] text-white/55 mt-0.5">{t.artist}{subLabel ? ` • ${subLabel}` : ''}</div>
          </div>
          {duration > 0 && <span className="text-white/45 text-[12px] tabular-nums shrink-0">{fmt(duration)}</span>}
          {right}
        </button>
        <button
          type="button"
          aria-label={`Salvar ${t.title} em uma playlist`}
          onClick={onAddToPlaylist}
          className="pressable grid h-8 w-8 shrink-0 place-items-center rounded-full text-white/45 hover:bg-white/[0.1] hover:text-white"
        >
          <PlaylistAddIcon size={17} />
        </button>
      </div>
    )
  }
  return (
    <button
      type="button"
      onPointerDown={onPrepare}
      onClick={onPlay}
      aria-label={`Tocar ${t.title}`}
      className={`track-row w-full text-left flex items-center gap-3 ${active ? 'bg-white/[0.07]' : ''}`}
    >
      {leading}
      <div className="relative shrink-0">
        <img src={thumb(t, 'mq')} alt="" loading="lazy" decoding="async" className="w-12 h-12 rounded-lg object-cover bg-white/[0.06]" />
        {active && (
          <span className="absolute inset-0 rounded-lg bg-black/50 grid place-items-center">
            <EqBars paused={!playing} />
          </span>
        )}
      </div>
      <div className="flex-1 min-w-0">
        <div className={`line-clamp-2 text-[15px] font-medium leading-[1.3] ${active ? 'text-[#ff4e6b]' : 'text-white/95'}`}>{t.title}</div>
        <div className="truncate text-[13px] text-white/55 mt-0.5">{t.artist}{subLabel ? ` • ${subLabel}` : ''}</div>
      </div>
      {duration > 0 && <span className="text-white/45 text-[12px] tabular-nums shrink-0">{fmt(duration)}</span>}
      {right}
    </button>
  )
})

export default function App() {
  const desktop = window.stormusicDesktop
  const [compact, setCompact] = useState(false)
  const [volume, setVolume] = useState(() => {
    const saved = desktop ? load<unknown>(DESKTOP_VOLUME_KEY, 100) : 100
    return typeof saved === 'number' && Number.isInteger(saved) && saved >= 0 && saved <= 100 ? saved : 100
  })
  const [profile, setProfile] = useState<Profile | null>(() => load('ytm.profile', null))
  const [fb, setFb] = useState<Feedback>(() => load('ytm.fb', { liked: [], disliked: [], played: [] }))
  const [repeatEnabled, setRepeatEnabled] = useState(isRepeatLimitEnabled)
  const [repeatInterval, setRepeatInterval] = useState(getRepeatIntervalDays)
  const repeatDays = repeatEnabled ? repeatInterval : 0
  const [mood, setMood] = useState<Mood | 'all'>('all')
  const [tab, setTab] = useState<'home' | 'playlists' | 'explore' | 'library'>('home')
  const [queue, setQueue] = useState<Track[]>([])
  const [idx, setIdx] = useState(0)
  const [playerState, setPlayerState] = useState(initialPlayer)
  const [playShortcutPending, setPlayShortcutPending] = useState(false)
  const lastPlayShortcut = useRef(0)
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(getAudioSettings)
  const player = useRef<Player | NativePlayer | null>(null)
  const playRequested = playerState.wantPlay
  const setPlaying = (value: boolean) => player.current?.intent(value)
  const togglePlay = () => setPlaying(!player.current?.state.wantPlay)
  const clockRef = useRef<PlaybackClock | null>(null)
  if (!clockRef.current) clockRef.current = new PlaybackClock()
  const clock = clockRef.current
  const [full, setFull] = useState(false)
  const dragStartY = useRef<number | null>(null)
  const dragYRef = useRef(0)
  const fullPlayerRef = useRef<HTMLDivElement>(null)
  const [panel, setPanel] = useState<'queue' | 'lyrics' | null>(null)
  const [live, setLive] = useState(true)
  const [source, setSource] = useState('')
  const [toast, setToast] = useState('')
  const [profileOpen, setProfileOpen] = useState(false)
  const [spotifyImportOpen, setSpotifyImportOpen] = useState(false)
  const [spotifySync, setSpotifySync] = useState<SpotifySyncStatus>(() => getSpotifySyncStatus())
  const [playlistsRev, setPlaylistsRev] = useState(0)
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null)
  const [addToPlaylistTrack, setAddToPlaylistTrack] = useState<Track | null>(null)
  const [creatingPlaylist, setCreatingPlaylist] = useState(false)
  const [newPlaylistName, setNewPlaylistName] = useState('')
  const [confirmOnboardingReset, setConfirmOnboardingReset] = useState(false)
  const [undo, setUndo] = useState<{ message: string; action: () => void | Promise<void>; expires: number } | null>(null)
  const undoBusy = useRef(false)
  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo(current => current === undo ? null : current), Math.max(0, undo.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [undo])
  const offerUndo = (message: string, action: () => void | Promise<void>) => setUndo({ message, action, expires: Date.now() + 8000 })
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Track[]>([])
  const [searching, setSearching] = useState(false)
  const [searchErr, setSearchErr] = useState('')
  const [relay, setRelayInput] = useState(getRelay)
  const [relayStatus, setRelayStatus] = useState('')
  const [afCfg, setAfCfg] = useState<AudioFlowCfg>(getAudioFlow)
  const [afStatus, setAfStatus] = useState('')
  const audio = useRef<HTMLAudioElement>(null)
  const cur = queue[idx]
  const [mix, setMix] = useState<MixT | null>(savedMix)
  const [mixBusy, setMixBusy] = useState(false)
  const [mixErr, setMixErr] = useState('')
  const [tasteRev, setTasteRev] = useState(0)
  const [genreRev, setGenreRev] = useState(0)
  const [loadingGenre, setLoadingGenre] = useState<string | null>(null)
  const listen = useRef<{ t: Track; sec: number; last: number; ended: boolean; suppressed?: boolean; recorded?: boolean; marked?: boolean; lastHeardAt?: number } | null>(null)
  const radioSession = useRef<RadioSession | null>(null)
  const radioReqId = useRef(0)
  const radioLoadingRef = useRef(false)
  const allowSelectedRepeatRef = useRef<string | null>(null)
  const [radioUi, setRadioUi] = useState<{ anchorTitle: string; anchorArtist: string; subgenre?: string; loading: boolean } | null>(null)
  const [online, setOnline] = useState(() => navigator.onLine)
  const [library, setLibrary] = useState<ServerLibrary | null>(null)
  const doneTracksKey = useMemo(() => {
    if (!library?.tracks?.length) return ''
    let key = ''
    for (const t of library.tracks) {
      if (t.status === 'done') key += `${t.id}:${t.duration}|`
    }
    return key
  }, [library])
  const nativeDownloadsCache = useRef<{ key: string; list: ServerLibrary['tracks'] }>({ key: '', list: EMPTY_LIB_TRACKS })
  if (NATIVE && doneTracksKey !== nativeDownloadsCache.current.key) {
    nativeDownloadsCache.current = {
      key: doneTracksKey,
      list: (library?.tracks || []).filter(t => t.status === 'done'),
    }
  }
  const nativeDownloads = NATIVE ? nativeDownloadsCache.current.list : EMPTY_LIB_TRACKS
  const nativeDownloadIds = useMemo(() => new Set(nativeDownloads.map(track => track.id)), [doneTracksKey])
  const downloadedList = useMemo(() => downloadedTracks(library), [doneTracksKey])
  const hasDownload = useCallback((id: string) => NATIVE ? nativeDownloadIds.has(id) : isOffline(id), [nativeDownloadIds])
  const [libraryError, setLibraryError] = useState('')
  const [libraryRev, setLibraryRev] = useState(0)
  const dl = library?.summary.running ? library.summary : null
  const currentDownload = library?.tracks.find(t => t.id === library.summary.currentId)
  const dayPlan = useStoredRef<DailyPlan | null>('ytm.dailyPlan', null)
  const planning = useRef(false)
  const planClock = useRef(0)
  const forceNextMix = useRef(false)
  const latest = useRef({ profile, mix, library, fb })
  latest.current = { profile, mix, library, fb }
  const [offRev, setOffRev] = useState(0)
  const [storage, setStorage] = useState<{ used: number; quota: number; persisted: boolean } | null>(null)
  const [installEvt, setInstallEvt] = useState<(Event & { prompt: () => Promise<void> }) | null>(null)
  const [appUpdate, setAppUpdate] = useState<UpdateCheckResult | null>(null)
  const [updateChecking, setUpdateChecking] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [updateInstall, setUpdateInstall] = useState<UpdateInstallStatus | null>(null)
  const [updateSheetOpen, setUpdateSheetOpen] = useState(false)
  const [updateDismissedKey, setUpdateDismissedKey] = useState('')
  const lastUpdateCheckAt = useRef(0)
  const consecutiveWebFailures = useRef(0)
  const loadedTrackId = useRef<string | null>(null)
  const warmedIds = useRef(new Set<string>())
  const healedArtistIds = useRef(new Set<string>())
  const activeIndexRef = useRef(0)
  activeIndexRef.current = idx

  const quarantineTracks = useCallback((ids: string[]) => {
    const unique = [...new Set(ids.filter(Boolean))]
    if (!unique.length) return
    const added = markUnplayableBatch(unique)
    const bad = new Set(unique)
    setHits(current => {
      const nextHits = current.filter(t => !bad.has(t.ytId))
      return nextHits.length === current.length ? current : nextHits
    })
    setQueue(current => {
      const currentIdx = activeIndexRef.current
      if (!current.some((t, i) => i > currentIdx && bad.has(t.ytId))) return current
      return current.filter((t, i) => i <= currentIdx || !bad.has(t.ytId))
    })
    setMix(current => {
      if (!current || !current.tracks.some(t => bad.has(t.ytId))) return current
      const updated = { ...current, tracks: current.tracks.filter(t => !bad.has(t.ytId)) }
      try { localStorage.setItem('ytm.supermix', JSON.stringify(updated)) } catch { /* ignore */ }
      return updated
    })
    if (dayPlan.current && dayPlan.current.tracks.some(t => bad.has(t.ytId))) {
      dayPlan.current = { ...dayPlan.current, tracks: dayPlan.current.tracks.filter(t => !bad.has(t.ytId)) }
      try { localStorage.setItem('ytm.dailyPlan', JSON.stringify(dayPlan.current)) } catch { /* ignore */ }
    }
    purgeUnplayableFromGenrePlaylists(unique)
    if (added.length) {
      setTasteRev(r => r + 1)
      setGenreRev(r => r + 1)
    }
  }, [])

  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false)
    const bip = (e: Event) => { e.preventDefault(); setInstallEvt(e as Event & { prompt: () => Promise<void> }) }
    addEventListener('online', on); addEventListener('offline', off); addEventListener('beforeinstallprompt', bip)
    return () => { removeEventListener('online', on); removeEventListener('offline', off); removeEventListener('beforeinstallprompt', bip) }
  }, [])
  const refreshStorage = () => { void storageInfo().then(setStorage) }
  useEffect(refreshStorage, [offRev])

  const canAutoUpdate = NATIVE || hasAppUpdater()

  const runAppUpdateCheck = useCallback(async (targetChannel?: UpdateChannel) => {
    if (!canAutoUpdate || !navigator.onLine) return
    lastUpdateCheckAt.current = Date.now()
    setUpdateChecking(true)
    setUpdateError('')
    try {
      const result = await checkAppUpdate(targetChannel ?? getUpdateChannel())
      setAppUpdate(result)
      setUpdateDismissedKey(isUpdateDismissed(updateKey(result)) ? updateKey(result) : '')
    } catch (error) {
      setUpdateError(error instanceof Error ? error.message : 'Não foi possível verificar atualizações.')
    } finally {
      setUpdateChecking(false)
    }
  }, [canAutoUpdate])

  const runAppInstall = useCallback(async () => {
    if (!canAutoUpdate || !appUpdate?.remote) return
    setUpdateError('')
    try {
      const status = await startAppInstall(appUpdate.remote)
      setUpdateInstall(status)
    } catch (error) {
      setUpdateError(error instanceof Error ? error.message : 'Não foi possível iniciar a atualização.')
    }
  }, [canAutoUpdate, appUpdate])

  useEffect(() => {
    if (!canAutoUpdate || !online) return
    const timer = setTimeout(() => void runAppUpdateCheck(), 2000)
    const periodic = setInterval(() => void runAppUpdateCheck(), 30 * 60_000)
    const onVisible = () => {
      if (!document.hidden && Date.now() - lastUpdateCheckAt.current >= 15 * 60_000) {
        void runAppUpdateCheck()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      clearInterval(periodic)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [canAutoUpdate, online, runAppUpdateCheck])

  useEffect(() => {
    if (!canAutoUpdate) return
    if (updateInstall?.state !== 'downloading' && updateInstall?.state !== 'verifying') return
    const timer = setInterval(() => {
      void getAppInstallStatus().then(setUpdateInstall).catch(() => {})
    }, 600)
    return () => clearInterval(timer)
  }, [canAutoUpdate, updateInstall?.state])

  const refreshMix = useCallback(async (force = false) => {
    const context = latest.current
    if (!context.profile || planning.current || !navigator.onLine) return
    if (!force && Date.now() - planClock.current < 30000) return
    planning.current = true; planClock.current = Date.now(); setMixBusy(true); setMixErr('')
    try {
      const previous = dayPlan.current
      const downloads = NATIVE ? downloadedTracks(context.library) : []
      const durations = new Map(downloads.map(track => [track.ytId, track.dur]))
      const failed = new Set(context.library?.tracks.filter(track => track.status === 'failed').map(track => track.id))
      const events = tasteEvents()
      const now = Date.now()
      const expectedDuration = (tracks: Track[]) => totalDuration(NATIVE
        ? tracks.filter(track => !failed.has(track.ytId))
        : tracks)
      const makePlan = (candidates: Track[], preferFresh = false) => {
        const withDurations = (tracks: Track[]) => tracks.map(track => ({
          ...track, dur: durations.get(track.ytId) || knownDuration(track.ytId, track.dur),
        }))
        if (!NATIVE) return buildPlan({ previous: preferFresh ? null : previous, events, candidates: withDurations(candidates), now })
        const pending = withDurations(
          preferFresh
            ? candidates
            : [...(previous?.tracks || []), ...candidates],
        )
        const options = { previous: null, events, now, size: 1 }
        const freshPool = pending.filter(track => !failed.has(track.ytId))
        const available = eligibleTracks(
          preferFresh
            ? [...freshPool, ...pending.filter(track => failed.has(track.ytId)), ...downloads]
            : [...downloads, ...freshPool, ...pending.filter(track => failed.has(track.ytId))],
        )
        return buildPlan({ ...options, candidates: available })
      }
      let candidates = force ? [] : (context.mix?.tracks || [])
      let plan = makePlan(candidates, force)
      if (force || (!NATIVE && plan.tracks.length < 25) || expectedDuration(plan.tracks) < OFFLINE_TARGET_SECONDS) {
        try {
          const generated = await generateSupermix(context.profile, 40)
          candidates = generated.tracks
          absorbSupermixHarvest(generated.harvestedByGenre, context.profile)
          setGenreRev(r => r + 1)
        }
        catch {
          if (!candidates.length && context.mix?.tracks?.length) candidates = context.mix.tracks
          setMixErr('Não foi possível buscar novas músicas. O intervalo e as remoções continuam sendo respeitados.')
        }
        plan = makePlan(candidates, force)
        if (NATIVE && (plan.tracks.length < 20 || expectedDuration(plan.tracks) < OFFLINE_TARGET_SECONDS)) {
          plan = makePlan([...candidates, ...buildBlock(context.profile, context.fb, 'all', plan.tracks.map(track => track.id), 40)], force)
        }
      }
      plan.tracks = eligibleTracks(plan.tracks)
      if (!plan.tracks.length) setMixErr('Nenhuma faixa disponível dentro do intervalo escolhido. Busque músicas novas ou ajuste o intervalo.')
      dayPlan.current = plan; localStorage.setItem('ytm.dailyPlan', JSON.stringify(plan))
      const m: MixT = { ...plan, kinds: {}, online: true }; localStorage.setItem('ytm.supermix', JSON.stringify(m)); setMix(m)
      localStorage.setItem('ytm.planPending', '1')
      await sendPlan(plan.tracks, NATIVE ? navigator.onLine : !previous, NATIVE ? getRepeatDays() : undefined)
      localStorage.setItem('ytm.planPending', '0'); setLibraryRev(r => r + 1)
      // Methodical daily sync for the user's chosen genre playlists (piggybacked, serialized, 1x/day).
      if (navigator.onLine) {
        void syncUserGenrePlaylists(context.profile).then(updated => {
          if (updated) setGenreRev(r => r + 1)
        })
      }
    } catch (e) { setMixErr(e instanceof Error ? e.message : 'Não foi possível atualizar o plano.') }
    finally { planning.current = false; setMixBusy(false) }
  }, [])
  useEffect(() => {
    if (!profile) return
    const sync = async () => {
      const previous = dayPlan.current
      if (previous && !NATIVE) {
        try {
          await sendPlan(eligibleTracks(previous.tracks), localStorage.getItem('ytm.planPending') === '1'); localStorage.setItem('ytm.planPending', '0')
        } catch { /* Retry when reconnected. */ }
      }
      const shouldForce = forceNextMix.current
      if (shouldForce) {
        forceNextMix.current = false
        planClock.current = 0
      }
      if (shouldForce || !NATIVE || latest.current.library) void refreshMix(shouldForce)
    }
    void sync()
    const timer = setInterval(() => void refreshMix(), 1800000)
    const hidden = () => { if (document.hidden) void refreshMix() }
    const reconnected = () => { if (NATIVE) planClock.current = 0; void sync() }
    addEventListener('online', reconnected); document.addEventListener('visibilitychange', hidden)
    return () => { clearInterval(timer); removeEventListener('online', reconnected); document.removeEventListener('visibilitychange', hidden) }
  }, [profile, refreshMix])
  useEffect(() => { if (!tasteRev) return; const timer = setTimeout(() => void refreshMix(), 30000); return () => clearTimeout(timer) }, [tasteRev, refreshMix])
  useEffect(() => {
    let disposed = false, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      if (document.hidden || disposed) return
      let delay = 10000
      try {
        await flushDownloadDeletes().catch(() => {})
        const data: ServerLibrary = await (await libraryRequest()).json()
        if (disposed) return
        if (data.removedIds?.length) rememberRemovedDownloads(data.removedIds)
        const brokenIds: string[] = [...(data.unplayableIds || [])]
        for (const t of data.tracks || []) {
          if (t.status === 'failed' && isPermanentTrackFailure(t.error || '')) brokenIds.push(t.id)
        }
        if (brokenIds.length) quarantineTracks(brokenIds)
        setLibrary(prev => {
          if (!prev) return data
          const sameSummary =
            prev.summary.running === data.summary.running &&
            prev.summary.done === data.summary.done &&
            prev.summary.total === data.summary.total &&
            prev.summary.failed === data.summary.failed &&
            prev.summary.bytes === data.summary.bytes &&
            prev.summary.currentId === data.summary.currentId &&
            prev.summary.lastRunAt === data.summary.lastRunAt &&
            prev.summary.lastRunStatus === data.summary.lastRunStatus
          if (!sameSummary || prev.tracks.length !== data.tracks.length) return data
          for (let i = 0; i < data.tracks.length; i++) {
            const a = prev.tracks[i], b = data.tracks[i]
            if (a.id !== b.id || a.status !== b.status || a.percent !== b.percent || a.bytes !== b.bytes || a.error !== b.error) return data
          }
          return prev
        })
        setLibraryError(''); delay = data.summary.running ? 1500 : 10000
        const planned = dayPlan.current?.tracks || latest.current.mix?.tracks || []
        if (!NATIVE) void mirrorLibrary(data.tracks, planned, () => !document.hidden && !['loading', 'buffering'].includes(player.current?.state.status || '')).catch(() => {})
      } catch { if (!disposed) setLibraryError(NATIVE ? 'Não foi possível abrir a biblioteca do Android. Tente reabrir o app.' : 'Servidor parado. As faixas copiadas para o navegador continuam disponíveis.') }
      if (!disposed) timer = setTimeout(poll, delay)
    }
    const visible = () => { clearTimeout(timer); if (!document.hidden) void poll() }
    void poll(); document.addEventListener('visibilitychange', visible)
    const offlineChanged = () => setOffRev(r => r + 1)
    addEventListener('stormusic-offline', offlineChanged)
    return () => { disposed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', visible); removeEventListener('stormusic-offline', offlineChanged) }
  }, [libraryRev])

  useEffect(() => {
    if (!NATIVE || !profile || !online || !library || library.summary.running) return
    if (totalDuration(eligibleTracks(downloadedList)) < OFFLINE_TARGET_SECONDS) void refreshMix()
  }, [doneTracksKey, library?.summary.running, online, profile, refreshMix, downloadedList])

  const term = q.trim()
  const activeSearches = useRef(new Set<Promise<void>>())
  const submitSearch = useRef<(() => void) | null>(null)
  useEffect(() => {
    setSearchErr('')
    if (tab !== 'explore' || !online || libraryError || term.length < 2) {
      setHits([]); setSearching(false); return
    }
    const tracks = (results: Awaited<ReturnType<typeof searchMusic>>) =>
      results.filter(h => !isUnwantedTrack(h.title, h.artist, '', h.album || '', h.id) && !isUnplayable(h.id) && !isDownloadRemoved(h.id)).map(hitToTrack)
    const cached = cachedSearch(term)
    if (cached) { setHits(tracks(cached)); setSearching(false); return }
    let active = true
    setHits([]); setSearching(true)
    const search = async () => {
      clearTimeout(timer)
      submitSearch.current = null
      while (activeSearches.current.size >= 2) {
        await Promise.race(activeSearches.current)
        if (!active) return
      }
      const request = searchMusic(term).then(results => {
        if (active) setHits(tracks(results))
      }).catch(error => {
        if (active) setSearchErr(error instanceof Error ? error.message : String(error))
      }).finally(() => { if (active) setSearching(false) })
      activeSearches.current.add(request)
      await request
      activeSearches.current.delete(request)
    }
    const timer = setTimeout(search, 150)
    submitSearch.current = search
    return () => { active = false; clearTimeout(timer); submitSearch.current = null }
  }, [term, tab, online, libraryError])

  useEffect(() => { localStorage.setItem('ytm.fb', JSON.stringify(fb)) }, [fb])
  useEffect(() => { if (profile) localStorage.setItem('ytm.profile', JSON.stringify(profile)) }, [profile])

  const preview = useMemo(() => {
    if (!profile) return []
    const base = eligibleTracks(mood === 'all' && mix?.tracks.length ? mix.tracks : buildBlock(profile, fb, mood, [], 12))
    if (online && !libraryError) return base
    if (NATIVE) return eligibleTracks(nativeDownloads.map(hitToTrack))
    const ids = new Set([...(offlineState()?.ids || []), ...(libraryError ? [] : library?.tracks.filter(t => t.status === 'done').map(t => t.id) || [])])
    const downloaded = offlineTracks()
    return eligibleTracks([...new Map([...downloaded, ...(mix?.tracks || [])].map(t => [t.ytId, t])).values()]).filter(t => ids.has(t.ytId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, mood, fb, mix, online, offRev, doneTracksKey, libraryError, tasteRev, repeatDays])
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(current => current === m ? '' : current), 2000) }

  const startMix = useCallback((list?: Track[], at = 0) => {
    const requested = list ?? preview
    const candidates = eligibleTracks(requested)
    const allowed = online && !libraryError ? candidates : candidates.filter(t => NATIVE
      ? nativeDownloadIds.has(t.ytId)
      : isOffline(t.ytId) || (!libraryError && library?.tracks.some(x => x.id === t.ytId && x.status === 'done')))
    const selected = requested[at]
    if (!allowed.length || (selected && !allowed.some(t => t.ytId === selected.ytId))) { flash('Faixa removida, tocada recentemente ou ainda não baixada.'); return false }
    radioSession.current = null
    radioReqId.current++
    radioLoadingRef.current = false
    allowSelectedRepeatRef.current = null
    setRadioUi(null)
    setQueue(allowed); setIdx(Math.max(0, allowed.findIndex(t => t.ytId === selected?.ytId))); player.current?.intent(true, player.current.state.trackId !== selected?.ytId)
    return true
  }, [preview, online, libraryError, library, nativeDownloadIds, tasteRev, repeatDays])

  const playPlaylistTracks = useCallback((list: Track[], at = 0, shuffle = false) => {
    const base = list.filter(t => !isUnplayable(t.ytId) && !isDownloadRemoved(t.ytId))
    const allowed = online && !libraryError ? base : base.filter(t => NATIVE
      ? nativeDownloadIds.has(t.ytId)
      : isOffline(t.ytId) || (!libraryError && library?.tracks.some(x => x.id === t.ytId && x.status === 'done')))
    if (!allowed.length) {
      flash(online && !libraryError ? 'Nenhuma faixa pronta nesta playlist ainda.' : 'Nenhuma faixa baixada disponível nesta playlist.')
      return false
    }
    let ordered = allowed
    let startIndex = Math.max(0, Math.min(at, allowed.length - 1))
    if (shuffle && allowed.length > 1) {
      ordered = [...allowed]
      for (let i = ordered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[ordered[i], ordered[j]] = [ordered[j], ordered[i]]
      }
      startIndex = 0
    } else if (list[at]) {
      const found = allowed.findIndex(t => t.ytId === list[at].ytId)
      if (found >= 0) startIndex = found
    }
    radioSession.current = null
    radioReqId.current++
    radioLoadingRef.current = false
    allowSelectedRepeatRef.current = ordered[startIndex]?.ytId ?? null
    setRadioUi(null)
    if (player.current instanceof NativePlayer) player.current.ignoreRepeatNext = true
    setQueue(ordered)
    setIdx(startIndex)
    player.current?.intent(true, player.current.state.trackId !== ordered[startIndex]?.ytId)
    return true
  }, [online, libraryError, library, nativeDownloadIds])

  const prepareResult = (track: Track) => {
    if (NATIVE && online && !nativeDownloadIds.has(track.ytId) && !isUnplayable(track.ytId)) {
      void localRequest(`/api/resolve/${track.ytId}`).catch(error => {
        const message = error instanceof Error ? error.message : ''
        if (isPermanentTrackFailure(message)) quarantineTracks([track.ytId])
      })
    }
  }
  const playRadio = (t: Track) => {
    if (!online || libraryError) { flash('Busca e rádio indisponíveis. Use as faixas baixadas.'); return }
    if (isUnplayable(t.ytId) || isDownloadRemoved(t.ytId)) { flash('Faixa indisponível.'); return }
    const reqId = ++radioReqId.current
    const session = createRadioSession(t)
    radioSession.current = session
    radioLoadingRef.current = true
    allowSelectedRepeatRef.current = t.ytId
    setRadioUi({ anchorTitle: t.title, anchorArtist: t.artist, loading: true })
    if (player.current instanceof NativePlayer) player.current.allowSelectedRepeatNext = true
    setQueue([t])
    setIdx(0)
    player.current?.intent(true, player.current.state.trackId !== t.ytId)
    flash('Rádio baseada em ' + t.title)
    void radioFrom(t, [], 25, session).then(result => {
      if (radioReqId.current !== reqId) return
      radioSession.current = result.session
      setRadioUi({
        anchorTitle: result.session.anchor.title,
        anchorArtist: result.session.anchor.artist,
        subgenre: result.session.subgenre,
        loading: false,
      })
      const radioTail = eligibleTracks(result.tracks, Date.now(), [t]).filter(x => x.ytId !== t.ytId)
      if (!radioTail.length) return
      setQueue(current => {
        if (radioReqId.current !== reqId || !current.length || current[0]?.ytId !== t.ytId) return current
        const seen = new Set([t.ytId])
        return [current[0], ...radioTail.filter(x => !seen.has(x.ytId) && seen.add(x.ytId))]
      })
    }).catch(() => {
      if (radioReqId.current !== reqId) return
      setRadioUi(current => current ? { ...current, loading: false } : null)
    }).finally(() => {
      if (radioReqId.current === reqId) radioLoadingRef.current = false
    })
  }

  const playGenre = useCallback(async (genreId: string, list?: Track[], at = 0) => {
    if (list?.length) {
      startMix(list, at)
      return
    }
    const genreLabel = GENRES.find(g => g.id === genreId)?.label || genreId
    if (!online || libraryError) {
      const localList = getGenrePlaylist(genreId, profile, fb)
      if (!startMix(localList, 0)) flash(`Sem faixas offline disponíveis para ${genreLabel}.`)
      return
    }
    setLoadingGenre(genreId)
    try {
      const tracks = await loadGenrePlaylist(genreId, profile, true)
      setGenreRev(r => r + 1)
      if (startMix(tracks, 0)) flash(`Playlist diária • ${genreLabel}`)
    } finally {
      setLoadingGenre(current => current === genreId ? null : current)
    }
  }, [online, libraryError, profile, fb, startMix])

  const changeMood = (m: Mood | 'all') => {
    setMood(m)
    radioSession.current = null
    radioReqId.current++
    radioLoadingRef.current = false
    setRadioUi(null)
    if (profile && queue.length && online && !libraryError) { const head = queue.slice(0, idx + 1); setQueue([...head, ...buildBlock(profile, fb, m, head.map((t) => t.id))]) }
    flash('Supermix recalculado: ' + MOODS.find((x) => x.id === m)!.label)
  }

  const react = (kind: 'like' | 'dislike') => {
    if (!cur || !profile) return
    if (player.current instanceof NativePlayer) {
      void player.current.command({ type: 'feedback', id: cur.ytId, kind })
      return
    }
    const wasCurLiked = isLiked(cur.ytId)
    const nf: Feedback = kind === 'like'
      ? { ...fb, liked: fb.liked.includes(cur.id) ? fb.liked.filter((x) => x !== cur.id) : [...fb.liked, cur.id], disliked: fb.disliked.filter((x) => x !== cur.id) }
      : { ...fb, disliked: [...new Set([...fb.disliked, cur.id])], liked: fb.liked.filter((x) => x !== cur.id) }
    setFb(nf)
    const undoSignal = record(cur, kind === 'like' && wasCurLiked ? 'unlike' : kind)
    setTasteRev((r) => r + 1)
    const activeSession = radioSession.current
    if (activeSession) {
      if (kind === 'like' && !wasCurLiked) {
        if (!activeSession.positiveSeeds.some(s => s.ytId === cur.ytId)) {
          activeSession.positiveSeeds = [...activeSession.positiveSeeds, cur]
        }
      } else if (kind === 'dislike') {
        const ak = artistCompactKey(cur.artist)
        if (ak && !activeSession.avoidArtists.includes(ak)) {
          activeSession.avoidArtists = [...activeSession.avoidArtists, ak]
        }
        if (!activeSession.skippedIds.includes(cur.ytId)) {
          activeSession.skippedIds = [...activeSession.skippedIds, cur.ytId]
        }
      }
    }
    const head = queue.slice(0, idx + 1)
    if (!activeSession && mood !== 'all') setQueue([...head, ...buildBlock(profile, nf, mood, head.map((t) => t.id))])
    else if (kind === 'dislike') setQueue([...head, ...queue.slice(idx + 1).filter((t) => t.artist !== cur.artist)])
    flash(kind === 'like'
      ? (activeSession ? 'Mais faixas parecidas nesta rádio' : 'Mais faixas como esta no Supermix')
      : 'Entendido • removendo faixas parecidas')
    if (kind === 'like') {
      const id = cur.id
      const wasLiked = fb.liked.includes(id), wasDisliked = fb.disliked.includes(id)
      offerUndo(wasLiked ? 'Curtida removida' : 'Curtida adicionada', () => {
        undoSignal()
        setFb(current => ({ ...current,
          liked: [...current.liked.filter(x => x !== id), ...(wasLiked ? [id] : [])],
          disliked: [...current.disliked.filter(x => x !== id), ...(wasDisliked ? [id] : [])],
        }))
        setTasteRev(r => r + 1)
      })
    }
    if (kind === 'dislike') { if (listen.current) listen.current.suppressed = true; setIdx((i) => i + 1) }
  }

  const next = useCallback(() => {
    if (!profile) return
    if (player.current instanceof NativePlayer) { void player.current.command({ type: 'next' }); return }
    const current = listen.current
    if (current && current.sec >= 1) markPlayed(current.t, current.lastHeardAt)
    const available = eligibleTracks(queue.slice(idx + 1))
    if (available.length) {
      setIdx(queue.findIndex((t, i) => i > idx && t.ytId === available[0].ytId))
      return
    }
    const activeSession = radioSession.current
    if (activeSession && online && !libraryError) {
      if (radioLoadingRef.current) {
        flash('Montando músicas parecidas…')
        return
      }
      const reqId = radioReqId.current
      const snapshot = queue
      radioLoadingRef.current = true
      void extendRadio(activeSession, snapshot, 15).then(result => {
        if (radioReqId.current !== reqId) return
        radioSession.current = result.session
        const tail = eligibleTracks(result.tracks, Date.now(), snapshot).filter(t => !snapshot.some(x => x.ytId === t.ytId))
        if (tail.length) {
          setQueue(current => current === snapshot ? [...current, ...tail] : current)
          setIdx(snapshot.length)
        } else {
          player.current?.intent(false)
          flash('Não há mais faixas parecidas disponíveis sem repetir.')
        }
      }).catch(() => {
        flash('Não foi possível buscar mais faixas parecidas.')
      }).finally(() => {
        if (radioReqId.current === reqId) radioLoadingRef.current = false
      })
      return
    }
    const extra = online && !libraryError ? buildBlock(profile, fb, mood, queue.map(t => t.id)) : []
    if (extra.length) { setQueue([...queue, ...extra]); setIdx(queue.length) }
    else { player.current?.intent(false); setIdx(queue.length); flash('Não há mais faixas disponíveis sem repetir. Busque músicas novas ou ajuste o intervalo na Biblioteca.') }
  }, [profile, fb, mood, queue, idx, online, libraryError])
  const prev = () => {
    if (player.current instanceof NativePlayer) { void player.current.command({ type: 'previous' }); return }
    if (audio.current && audio.current.currentTime > 3) audio.current.currentTime = 0; else { const before = eligibleTracks(queue.slice(0, idx)).at(-1); if (before) setIdx(queue.findIndex(t => t.ytId === before.ytId)); else flash('As faixas anteriores estão no intervalo sem repetição.') }
  }

  useEffect(() => {
    if (!profile || !queue.length || idx + 4 < queue.length) return
    if (!online || libraryError) {
      if (NATIVE) return
      const pool = eligibleTracks(preview, Date.now(), queue).filter(t => !queue.some(q => q.ytId === t.ytId))
      if (pool.length) setQueue(qq => [...qq, ...pool])
      return
    }
    if (playerState.status !== 'playing' || playerState.trackId !== cur?.ytId) return
    if (radioLoadingRef.current) return
    let active = true
    const snapshot = queue
    const session = radioSession.current
    const reqId = radioReqId.current
    if (session) {
      radioLoadingRef.current = true
      const fetchMore = snapshot.length === 1 && session.anchor.ytId === cur.ytId
        ? radioFrom(session.anchor, [], 25, session)
        : extendRadio(session, snapshot, 15)
      void fetchMore
        .then(result => {
          if (!active || radioReqId.current !== reqId) return
          radioSession.current = result.session
          setRadioUi({
            anchorTitle: result.session.anchor.title,
            anchorArtist: result.session.anchor.artist,
            subgenre: result.session.subgenre,
            loading: false,
          })
          const tail = eligibleTracks(result.tracks, Date.now(), snapshot).filter(t => !snapshot.some(x => x.ytId === t.ytId))
          if (tail.length) setQueue(current => current === snapshot ? [...current, ...tail] : current)
        })
        .catch(() => {})
        .finally(() => {
          if (radioReqId.current === reqId) radioLoadingRef.current = false
        })
      return () => { active = false }
    }
    const recommendations = mood === 'all' ? extend(snapshot, profile).then((r) => r.tracks) : Promise.reject()
    recommendations
      .catch(() => buildBlock(profile, fb, mood, snapshot.slice(-15).map((t) => t.id)))
      .then(add => {
        if (!active) return
        const tail = eligibleTracks(add, Date.now(), snapshot).filter(t => !snapshot.some(x => x.ytId === t.ytId))
        if (tail.length) setQueue(current => current === snapshot ? [...current, ...tail] : current)
      })
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, queue, online, libraryError, playerState.status, playerState.trackId])

  useEffect(() => {
    if (!cur || !online || libraryError) return
    if (cur.artist && cur.artist !== 'Desconhecido' && cur.artist !== 'Artista') return
    if (healedArtistIds.current.has(cur.ytId)) return
    healedArtistIds.current.add(cur.ytId)
    let alive = true
    void searchMusic(cur.title).then(results => {
      if (!alive || !results.length) return
      const exact = results.find(h => h.id === cur.ytId && h.artist && h.artist !== 'Desconhecido')
        || results.find(h => h.artist && h.artist !== 'Desconhecido' && sameSong(titleKey(h.title), titleKey(cur.title)))
      const resolvedArtist = exact?.artist?.trim()
      if (!resolvedArtist) return
      rememberTrackInfo(cur.ytId, { artist: resolvedArtist, duration: exact?.duration || undefined })
      setQueue(current => current.map(t => t.ytId === cur.ytId && (!t.artist || t.artist === 'Desconhecido' || t.artist === 'Artista') ? { ...t, artist: resolvedArtist } : t))
      setMix(current => {
        if (!current || !current.tracks.some(t => t.ytId === cur.ytId)) return current
        const updated = { ...current, tracks: current.tracks.map(t => t.ytId === cur.ytId ? { ...t, artist: resolvedArtist } : t) }
        try { localStorage.setItem('ytm.supermix', JSON.stringify(updated)) } catch { /* ignore */ }
        return updated
      })
      if (dayPlan.current?.tracks.some(t => t.ytId === cur.ytId)) {
        dayPlan.current = { ...dayPlan.current, tracks: dayPlan.current.tracks.map(t => t.ytId === cur.ytId ? { ...t, artist: resolvedArtist } : t) }
        try { localStorage.setItem('ytm.dailyPlan', JSON.stringify(dayPlan.current)) } catch { /* ignore */ }
      }
    }).catch(() => {})
    return () => { alive = false }
  }, [cur?.ytId, cur?.artist, cur?.title, online, libraryError])

  useEffect(() => {
    const savePlayback = () => { const l = listen.current; if (l && l.sec >= 1) markPlayed(l.t, l.lastHeardAt) }
    const changed = () => {
      reloadTaste()
      setRepeatEnabled(isRepeatLimitEnabled())
      setRepeatInterval(getRepeatIntervalDays())
      setTasteRev(r => r + 1)
    }
    addEventListener('pagehide', savePlayback); document.addEventListener('visibilitychange', savePlayback)
    addEventListener('storage', changed)
    return () => { savePlayback(); removeEventListener('pagehide', savePlayback); document.removeEventListener('visibilitychange', savePlayback); removeEventListener('storage', changed) }
  }, [])
  useEffect(() => {
    if (cur && isDownloadRemoved(cur.ytId)) { next(); return }
    setQueue(current => {
      const head = current.slice(0, idx + 1), tail = eligibleTracks(current.slice(idx + 1), Date.now(), head)
      return tail.length === current.length - head.length ? current : [...head, ...tail]
    })
  }, [tasteRev, repeatDays, offRev, doneTracksKey])
  const initialRepeatDays = useRef(repeatDays)
  useEffect(() => {
    if (initialRepeatDays.current === repeatDays) return
    const timer = setTimeout(() => { initialRepeatDays.current = repeatDays; void refreshMix(true) }, 500)
    return () => clearTimeout(timer)
  }, [repeatDays, refreshMix])

  const nativeHeard = useRef<Record<string, number>>({})
  const nativeConsumed = useStoredRef<Record<string, number>>('ytm.nativeConsumed', {})
  const nativeFeedbackConsumed = useStoredRef('ytm.nativeFeedbackConsumed', 0)
  const preparedUpcomingId = useRef('')
  const callbacks = useRef({ next, cur, profile, fb, mood, queue, idx, online, libraryError, quarantineTracks, live, library })
  callbacks.current = { next, cur, profile, fb, mood, queue, idx, online, libraryError, quarantineTracks, live, library }
  useEffect(() => {
    const hooks: PlayerHooks = {
      state: nextState => {
        if (nextState.status === 'playing') consecutiveWebFailures.current = 0
        setPlayerState(prev =>
          prev.status === nextState.status &&
          prev.wantPlay === nextState.wantPlay &&
          prev.trackId === nextState.trackId
            ? prev
            : nextState,
        )
      },
      time: (ct, duration) => {
        clock.set(ct, duration)
        if (NATIVE) return
        const l = listen.current
        if (l) {
          const delta = ct - l.last; if (delta > 0 && delta < 2 && player.current?.state.status === 'playing') { l.sec += delta; l.lastHeardAt = Date.now() }; l.last = ct
          if (l.sec >= 1 && !l.marked) { markPlayed(l.t, l.lastHeardAt); l.marked = true; setTasteRev(r => r + 1) }
          if (l.sec >= 30 && !l.recorded && !l.suppressed) { recordPlayback(l.t, l.sec, false, l.lastHeardAt); l.recorded = true; setTasteRev(r => r + 1) }
        }
        const ctx = callbacks.current
        const total = Number.isFinite(duration) && duration > 0 ? duration : clock.dur
        if (total > 0 && (ct / total >= 0.4 || total - ct <= 30) && ctx.queue.length > ctx.idx + 1) {
          const nextTrack = eligibleTracks(ctx.queue.slice(ctx.idx + 1))[0]
          if (nextTrack && preparedUpcomingId.current !== nextTrack.ytId) {
            preparedUpcomingId.current = nextTrack.ytId
            void player.current?.prepare(nextTrack.ytId, (forceRefresh = false) =>
              resolveAudio(nextTrack.ytId, TRACKS.indexOf(nextTrack), ctx.live, undefined, 'prefetch', forceRefresh))
          }
        }
      },
      ended: (crossfade) => {
        if (NATIVE) {
          const ctx = callbacks.current
          if (ctx.online && !ctx.libraryError && ctx.profile && ctx.queue.length > 0 && player.current instanceof NativePlayer) {
            const seed = ctx.queue
            const activeProfile = ctx.profile
            const session = radioSession.current
            const reqId = radioReqId.current
            const nextTracks = session
              ? extendRadio(session, seed, 18).then(r => {
                if (radioReqId.current === reqId) {
                  radioSession.current = r.session
                  setRadioUi({
                    anchorTitle: r.session.anchor.title,
                    anchorArtist: r.session.anchor.artist,
                    subgenre: r.session.subgenre,
                    loading: false,
                  })
                }
                return r.tracks
              }).catch(() => [])
              : ctx.mood === 'all'
                ? extend(seed, activeProfile).then(r => r.tracks).catch(() => buildBlock(activeProfile, ctx.fb, ctx.mood, seed.slice(-15).map(t => t.id)))
                : Promise.resolve(buildBlock(activeProfile, ctx.fb, ctx.mood, seed.slice(-15).map(t => t.id)))
            void nextTracks.then(added => {
              const tail = eligibleTracks(added, Date.now(), seed).filter(t => !seed.some(x => x.ytId === t.ytId))
              if (tail.length && player.current instanceof NativePlayer) {
                setQueue(tail); setIdx(0)
                void player.current.command({ type: 'queue', tracks: tail, selected: tail[0].ytId, play: true, repeatDays: getRepeatDays() })
              }
            })
          }
          return
        }
        const a = player.current?.audio
        if (listen.current && (crossfade || (a && Number.isFinite(a.duration) && a.duration - a.currentTime <= 0.3))) listen.current.ended = true
        callbacks.current.next()
      },
      warning: message => {
        const track = callbacks.current.cur
        if (navigator.onLine && track && isPermanentTrackFailure(message)) {
          callbacks.current.quarantineTracks([track.ytId])
          return
        }
        if (/toque em reproduzir/i.test(message)) flash(message)
      },
      trackFailed: (id, _message, permanent) => {
        if (NATIVE) return
        if (listen.current?.t.ytId === id) listen.current.suppressed = true
        if (permanent && navigator.onLine) callbacks.current.quarantineTracks([id])
        consecutiveWebFailures.current++
        const ctx = callbacks.current
        const remaining = ctx.queue.filter(t => t.ytId !== id)
        const nextEligible = eligibleTracks(remaining.slice(Math.min(ctx.idx, remaining.length)))
        if (consecutiveWebFailures.current < 6 && nextEligible.length) {
          const nextIdx = remaining.findIndex(t => t.ytId === nextEligible[0].ytId)
          loadedTrackId.current = null
          setQueue(remaining)
          setIdx(Math.max(0, nextIdx))
          return
        }
        if (consecutiveWebFailures.current < 6 && ctx.online && !ctx.libraryError && ctx.profile) {
          const extra = buildBlock(ctx.profile, ctx.fb, ctx.mood, [...remaining.map(t => t.id), 'yt:' + id])
          if (extra.length) {
            loadedTrackId.current = null
            setQueue([...remaining, ...extra])
            setIdx(remaining.length)
            return
          }
        }
        setQueue(remaining)
        player.current?.intent(false)
      },
      prepareFailed: (id) => {
        if (navigator.onLine) callbacks.current.quarantineTracks([id])
        setQueue(current => current.filter((t, i) => i <= callbacks.current.idx || t.ytId !== id))
      },
      source: value => {
        setSource(value.source); const track = callbacks.current.cur
        if (!NATIVE && track && value.duration) rememberDuration(track.ytId, value.duration, track)
        clock.setDuration(value.duration || (track ? knownDuration(track.ytId, track.dur) : 0))
        audio.current = engine.audio
      },
    }
    const onNativeSnapshot = (snapshot: NativeSnapshot) => {
      if (snapshot.playShortcutId && snapshot.playShortcutId !== lastPlayShortcut.current) {
        lastPlayShortcut.current = snapshot.playShortcutId
        setPlayShortcutPending(true)
      }
      if (snapshot.unplayableChanged !== false && snapshot.unplayableIds?.length) {
        callbacks.current.quarantineTracks(snapshot.unplayableIds)
      }
      let changed = false
      let tasteDirty = false
      if (snapshot.feedbackChanged !== false && snapshot.feedback?.votes) {
        const votes = Object.values(snapshot.feedback.votes).sort((a, b) => a.revision - b.revision)
        const currentVotes = explicitVotes()
        let feedbackUpdated = false
        for (const vote of votes) {
          if (vote.revision <= nativeFeedbackConsumed.current) continue
          if (currentVotes.get(vote.track.ytId) !== vote.kind) {
            record(vote.track, vote.kind, vote.at, true)
            currentVotes.set(vote.track.ytId, vote.kind)
            tasteDirty = true
          }
          const activeSession = radioSession.current
          if (activeSession) {
            if (vote.kind === 'like' && !activeSession.positiveSeeds.some(s => s.ytId === vote.track.ytId)) {
              activeSession.positiveSeeds = [...activeSession.positiveSeeds, vote.track]
            } else if (vote.kind === 'dislike') {
              const ak = artistCompactKey(vote.track.artist)
              if (ak && !activeSession.avoidArtists.includes(ak)) {
                activeSession.avoidArtists = [...activeSession.avoidArtists, ak]
              }
              if (!activeSession.skippedIds.includes(vote.track.ytId)) {
                activeSession.skippedIds = [...activeSession.skippedIds, vote.track.ytId]
              }
            }
          }
          setFb(current => ({ ...current,
            liked: [...current.liked.filter(id => id !== vote.track.id), ...(vote.kind === 'like' ? [vote.track.id] : [])],
            disliked: [...current.disliked.filter(id => id !== vote.track.id), ...(vote.kind === 'dislike' ? [vote.track.id] : [])],
          }))
          nativeFeedbackConsumed.current = vote.revision
          changed = true
          feedbackUpdated = true
        }
        if (feedbackUpdated) {
          try { localStorage.setItem('ytm.nativeFeedbackConsumed', JSON.stringify(nativeFeedbackConsumed.current)) } catch { /* service retains votes */ }
        }
      }
      if (snapshot.historyChanged !== false && snapshot.history) {
        let consumedDirty = false
        for (const [id, event] of Object.entries(snapshot.history)) {
          if (!event?.track) continue
          const isNewPlay = event.at > (nativeHeard.current[id] || 0)
          const needsListenRecord = event.seconds >= 30 && nativeConsumed.current[id] !== event.startedAt
          if (!isNewPlay && !needsListenRecord) continue
          if (isNewPlay) {
            nativeHeard.current[id] = event.at
            markPlayed(event.track, event.at, true)
            changed = true
            tasteDirty = true
          }
          if (needsListenRecord) {
            recordPlayback(event.track, event.seconds, false, event.at, true)
            nativeConsumed.current[id] = event.startedAt
            consumedDirty = true
            changed = true
            tasteDirty = true
          }
        }
        if (consumedDirty) {
          try { localStorage.setItem('ytm.nativeConsumed', JSON.stringify(nativeConsumed.current)) } catch { /* playback continues */ }
        }
      }
      if (tasteDirty) flushTaste()
      if (changed) setTasteRev(revision => revision + 1)
      if (snapshot.tracksChanged !== false) {
        setQueue(current => current.map(t => t.ytId).join(',') === snapshot.tracks.map(t => t.ytId).join(',') ? current : snapshot.tracks)
      }
      const nextIdx = snapshot.tracks.length ? snapshot.index : 0
      setIdx(prev => prev === nextIdx ? prev : nextIdx)
    }
    const engine: Player | NativePlayer = NATIVE ? new NativePlayer(hooks, onNativeSnapshot) : new Player(hooks)
    player.current = engine; audio.current = engine.audio
    return () => { engine.destroy(); player.current = null }
  }, [])
  useEffect(() => {
    if (!desktop || !(player.current instanceof Player)) return
    player.current.setVolume(volume / 100)
    try { localStorage.setItem(DESKTOP_VOLUME_KEY, String(volume)) } catch { /* Playback continues when storage is unavailable. */ }
  }, [desktop, volume])
  useEffect(() => {
    if (!(player.current instanceof NativePlayer) || !queue.length) return
    const votes = explicitVotes()
    const likedSet = new Set(fb.liked)
    const dislikedSet = new Set(fb.disliked)
    const syncList: { track: Track; kind: 'like' | 'dislike' | 'unlike' }[] = []
    for (const track of queue.slice(0, 200)) {
      const explicit = votes.get(track.ytId)
      if (explicit) {
        syncList.push({ track, kind: explicit })
      } else if (likedSet.has(track.id)) {
        syncList.push({ track, kind: 'like' })
      } else if (dislikedSet.has(track.id)) {
        syncList.push({ track, kind: 'dislike' })
      }
    }
    player.current.syncFeedback(syncList)
  }, [queue, tasteRev, fb])
  const updateAudioSettings = (change: Partial<AudioSettings>) => {
    const settings = { ...audioSettings, ...change }
    saveAudioSettings(settings); setAudioSettings(settings)
    player.current?.setAudioSettings(settings)
  }
  useEffect(() => {
    if (player.current instanceof NativePlayer) {
      player.current.syncPolicy(repeatDays, recentPlayedSummary(Date.now(), repeatDays))
    }
  }, [repeatDays, tasteRev])
  useEffect(() => {
    if (player.current instanceof NativePlayer) player.current.setQueue(queue, cur?.ytId)
  }, [queue, idx, repeatDays])
  useEffect(() => {
    if (!cur) {
      const l = listen.current
      if (l && l.sec >= 1) markPlayed(l.t, l.lastHeardAt)
      if (l && !l.recorded && !l.suppressed) { recordPlayback(l.t, l.sec, l.ended, l.lastHeardAt); if (l.sec >= 1 || l.ended) setTasteRev(r => r + 1) }
      listen.current = null
      loadedTrackId.current = null
      player.current?.intent(false)
      return
    }
    // Index shifts caused by pruning earlier broken tracks must never restart the active song.
    if (loadedTrackId.current === cur.ytId) return
    const l = listen.current
    if (l && l.sec >= 1) markPlayed(l.t, l.lastHeardAt)
    if (l && !l.recorded && !l.suppressed) {
      recordPlayback(l.t, l.sec, l.ended, l.lastHeardAt)
      if (l.sec >= 1 || l.ended) setTasteRev(r => r + 1)
      const activeSession = radioSession.current
      if (activeSession && l.t.ytId !== activeSession.anchor.ytId) {
        if (!l.ended && l.sec >= 1 && l.sec < 15 && !activeSession.skippedIds.includes(l.t.ytId)) {
          activeSession.skippedIds = [...activeSession.skippedIds, l.t.ytId]
        }
      }
    }
    listen.current = { t: cur, sec: 0, last: 0, ended: false }
    const allowSelected = allowSelectedRepeatRef.current === cur.ytId
    if (allowSelected) allowSelectedRepeatRef.current = null
    if (!allowSelected && !(NATIVE && player.current?.state.trackId === cur.ytId) && !eligibleTracks([cur]).length) {
      listen.current = null
      loadedTrackId.current = null
      callbacks.current.next()
      return
    }
    loadedTrackId.current = cur.ytId
    preparedUpcomingId.current = ''
    setSource('Preparando áudio…'); clock.resetTime()
    setFb(f => ({ ...f, played: [...f.played.slice(-40), cur.id] }))
    void player.current?.load(cur.ytId, (forceRefresh = false) => resolveAudio(cur.ytId, TRACKS.indexOf(cur), live, undefined, 'play', forceRefresh))
    if (!NATIVE && 'mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: cur.title, artist: cur.artist, album: cur.sub, artwork: [{ src: thumb(cur), sizes: '480x360', type: 'image/jpeg' }] })
  }, [cur?.ytId, idx])
  useEffect(() => {
    const engine = player.current
    if (!playShortcutPending || !(engine instanceof NativePlayer)) return
    if (engine.state.trackId && !engine.ended) {
      if (!engine.state.wantPlay) engine.intent(true)
    } else {
      const canStream = online && !libraryError
      if (!canStream && !library && !libraryError) return
      const candidates = canStream ? TRACKS : nativeDownloads.map(hitToTrack)
      const currentId = engine.state.trackId
      const suggested = preview.filter(track => track.ytId !== currentId)
      const tracks = suggested.length ? suggested : eligibleTracks(candidates).filter(track => track.ytId !== currentId).slice(0, 1)
      if (tracks.length) {
        void engine.command({ type: 'queue', tracks, selected: tracks[0].ytId, play: true, repeatDays })
      } else {
        flash('Nenhuma faixa disponível para tocar.')
      }
    }
    setPlayShortcutPending(false)
  }, [playShortcutPending, online, library, libraryError, nativeDownloads, preview, repeatDays])
  useEffect(() => {
    // Native PlaybackService already prefetches the next 3 tracks on every transition.
    if (NATIVE || !online || libraryError || playerState.status !== 'playing' || playerState.trackId !== cur?.ytId) return
    const nextTracks = eligibleTracks(queue.slice(idx + 1, idx + 4)).filter(t => !hasDownload(t.ytId))
    if (!nextTracks.length) return
    void prefetch(nextTracks.map(t => ({ ytId: t.ytId, idx: TRACKS.indexOf(t) })), live).then(broken => {
      if (broken.length) quarantineTracks(broken)
    })
  }, [queue, idx, online, libraryError, live, playerState.status, playerState.trackId, quarantineTracks])
  useEffect(() => {
    if (!online || libraryError || !preview.length) return
    const candidates = preview.slice(0, 6).filter(t => !warmedIds.current.has(t.ytId) && !hasDownload(t.ytId) && !isUnplayable(t.ytId)).slice(0, 4)
    if (!candidates.length) return
    for (const t of candidates) warmedIds.current.add(t.ytId)
    const timer = setTimeout(() => {
      void prefetch(candidates.map(t => ({ ytId: t.ytId, idx: TRACKS.indexOf(t) })), live).then(broken => {
        if (broken.length) quarantineTracks(broken)
      })
    }, 1200)
    return () => clearTimeout(timer)
  }, [preview, online, libraryError, live, quarantineTracks])
  const upcoming = !NATIVE && queue.length > idx + 1 ? eligibleTracks(queue.slice(idx + 1))[0] : undefined
  useEffect(() => {
    if (!upcoming) return
    const local = isOffline(upcoming.ytId) || library?.tracks.some(t => t.id === upcoming.ytId && t.status === 'done')
    if (local && preparedUpcomingId.current !== upcoming.ytId) {
      preparedUpcomingId.current = upcoming.ytId
      void player.current?.prepare(upcoming.ytId, (forceRefresh = false) => resolveAudio(upcoming.ytId, TRACKS.indexOf(upcoming), live, undefined, 'prefetch', forceRefresh))
    }
  }, [upcoming?.ytId, doneTracksKey])
  useEffect(() => {
    if (NATIVE || !('mediaSession' in navigator)) return
    navigator.mediaSession.setActionHandler('nexttrack', next)
    navigator.mediaSession.setActionHandler('previoustrack', prev)
    navigator.mediaSession.setActionHandler('play', () => setPlaying(true))
    navigator.mediaSession.setActionHandler('pause', () => setPlaying(false))
    navigator.mediaSession.setActionHandler('seekto', details => { if (audio.current && details.seekTime !== undefined) audio.current.currentTime = details.seekTime })
  })

  const filtered = useMemo(() => {
    if (tab !== 'explore' || !term) return []
    const available = NATIVE ? nativeDownloads.map(hitToTrack) : offlineTracks().filter(t => isOffline(t.ytId))
    const tracks = online && !libraryError ? [...TRACKS, ...available, ...(mix?.tracks || [])] : available
    const query = term.toLowerCase()
    return [...new Map(tracks.map(t => [t.ytId, t])).values()].filter(t =>
      !isUnplayable(t.ytId) && !isDownloadRemoved(t.ytId) &&
      !isUnwantedTrack(t.title, t.artist, t.genre, t.sub, t.ytId) &&
      (t.title + t.artist + t.genre).toLowerCase().includes(query))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, term, nativeDownloads, online, libraryError, mix, offRev, tasteRev])

  const catalogEnergy = useMemo(() => {
    if (tab !== 'explore' || term) return []
    return eligibleTracks(TRACKS.slice().sort((a, b) => b.energy - a.energy)).slice(0, 10)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, term, tasteRev, repeatDays, offRev])

  const userGenrePlaylists = useMemo(() => {
    if (!profile || tab !== 'home') return []
    return GENRES
      .filter((g) => profile.genres.includes(g.id))
      .map((g) => ({ genre: g, tracks: getGenrePlaylist(g.id, profile, fb) }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, tab, fb, tasteRev, repeatDays, genreRev, offRev])

  useEffect(() => {
    const onPlaylists = () => setPlaylistsRev(r => r + 1)
    addEventListener('stormusic-playlists', onPlaylists)
    return () => removeEventListener('stormusic-playlists', onPlaylists)
  }, [])

  // Unified resilient Spotify sync coordinator (playlists + uncapped likes, single serialized worker).
  useEffect(() => {
    const unsubStatus = subscribeSpotifySync(setSpotifySync)
    const unsubLikes = subscribeSpotifyLikesAdded(addedLikes => {
      setFb(current => ({
        ...current,
        liked: [...new Set([...current.liked, ...addedLikes.map(t => t.id)])],
      }))
      setTasteRev(r => r + 1)
    })
    return () => {
      unsubStatus()
      unsubLikes()
    }
  }, [])

  useEffect(() => {
    const ready = !!profile && online && !libraryError
    setSpotifySyncOnline(ready)
    if (ready) void kickSpotifySync()
  }, [profile, online, libraryError])

  const userPlaylists = useMemo(() => listPlaylists(), [playlistsRev])
  const userPlaylistCards = useMemo(
    () => userPlaylists.map(pl => ({ pl, st: playlistStats(pl), playable: resolvedPlaylistTracks(pl) })),
    [userPlaylists],
  )
  const activePlaylist = useMemo(
    () => (activePlaylistId ? userPlaylists.find(p => p.id === activePlaylistId) ?? null : null),
    [activePlaylistId, userPlaylists],
  )
  const spotifyTaste = useMemo(() => loadSpotifyTaste(), [tasteRev])
  const liked = useMemo(() => likedTracks(), [tasteRev])

  const handleSpotifyImported = useCallback((result: SpotifyImportResult) => {
    if (result.profile) {
      localStorage.setItem('ytm.profile', JSON.stringify(result.profile))
      setProfile(result.profile)
    }
    if (result.addedLikes.length) {
      setFb(current => ({
        ...current,
        liked: [...new Set([...current.liked, ...result.addedLikes.map(t => t.id)])],
      }))
    }
    reloadTaste()
    setPlaylistsRev(r => r + 1)
    setTasteRev(r => r + 1)
    if (result.refreshMix) {
      dayPlan.current = null
      planClock.current = 0
      localStorage.removeItem('ytm.dailyPlan')
      localStorage.removeItem('ytm.supermix')
      setMix(null)
      setTimeout(() => void refreshMix(true), 80)
    }
    if (result.importedPlaylistId && !result.refreshMix) {
      setTab('playlists')
      setActivePlaylistId(result.importedPlaylistId)
    }
    flash(result.message)
  }, [refreshMix])

  if (!profile) return (
    <div className="h-full max-w-[480px] mx-auto">
      <Onboarding
        online={online && !libraryError}
        onDone={(p) => {
          dayPlan.current = null
          planClock.current = 0
          forceNextMix.current = true
          try {
            localStorage.removeItem('ytm.dailyPlan')
            localStorage.removeItem('ytm.supermix')
            localStorage.setItem('ytm.profile', JSON.stringify(p))
          } catch { /* ignore */ }
          setMix(null)
          setProfile(p)
        }}
        onOpenSpotify={() => setSpotifyImportOpen(true)}
        onImported={() => {
          dayPlan.current = null; planClock.current = 0; setMix(null)
          setFb(load('ytm.fb', { liked: [], disliked: [], played: [] }))
          setProfile(load('ytm.profile', null)); setTasteRev(r => r + 1)
        }}
      />
      {spotifyImportOpen && (
        <SpotifyImportModal
          currentProfile={null}
          online={online && !libraryError}
          onboarding
          onClose={() => setSpotifyImportOpen(false)}
          onImported={handleSpotifyImported}
        />
      )}
    </div>
  )

  const changeDesktopMode = async (value: boolean) => {
    try {
      if (await desktop?.setCompact(value)) setCompact(value)
    } catch { flash('Não foi possível mudar o modo da janela.') }
  }

  if (compact) return (
    <DesktopPlayerWithClock
      clock={clock}
      track={cur} wantsPlay={playerState.wantPlay} message={toast}
      volume={volume} onVolumeChange={setVolume}
      onExpand={() => void changeDesktopMode(false)} onStart={() => startMix()}
      onPrevious={prev} onToggle={togglePlay} onNext={next}
      onSeek={position => { if (audio.current) audio.current.currentTime = position }}
    />
  )

  const curLiked = cur ? isLiked(cur.ytId) : false
  const ambient = trackAmbient(cur)
  const repeatSliderPct = `${((repeatInterval - 1) / 9) * 100}%`
  const primaryGenre = GENRES.find(g => profile.genres.includes(g.id))

  const handleToggleRepeat = () => {
    const nextEnabled = !repeatEnabled
    setRepeatLimitEnabled(nextEnabled)
    setRepeatEnabled(nextEnabled)
    setTasteRev(r => r + 1)
    flash(nextEnabled ? `Sem repetir por ${repeatInterval} ${repeatInterval === 1 ? 'dia' : 'dias'}` : 'Intervalo entre repetições desativado')
  }

  const handleChangeRepeatDays = (days: number) => {
    setRepeatDays(days)
    setRepeatInterval(days)
    if (!repeatEnabled) {
      setRepeatLimitEnabled(true)
      setRepeatEnabled(true)
    }
    setTasteRev(r => r + 1)
  }

  const closeFullPlayer = () => {
    dragYRef.current = 0
    dragStartY.current = null
    if (fullPlayerRef.current) {
      fullPlayerRef.current.style.transform = ''
      fullPlayerRef.current.style.transition = ''
    }
    setFull(false)
    setPanel(null)
  }

  const onPlayerTouchStart = (e: React.TouchEvent) => {
    if (panel) return
    dragStartY.current = e.touches[0].clientY
    dragYRef.current = 0
  }
  const onPlayerTouchMove = (e: React.TouchEvent) => {
    if (dragStartY.current === null || panel) return
    const delta = e.touches[0].clientY - dragStartY.current
    if (delta > 0) {
      dragYRef.current = delta
      if (fullPlayerRef.current) {
        fullPlayerRef.current.style.transition = 'none'
        fullPlayerRef.current.style.transform = `translateY(${delta}px)`
      }
    }
  }
  const onPlayerTouchEnd = () => {
    if (dragStartY.current === null) return
    const finalDelta = dragYRef.current
    dragStartY.current = null
    dragYRef.current = 0
    if (finalDelta > 110) closeFullPlayer()
    else if (fullPlayerRef.current) {
      fullPlayerRef.current.style.transition = 'transform 260ms cubic-bezier(0.16, 1, 0.3, 1)'
      fullPlayerRef.current.style.transform = ''
    }
  }

  return (
    <div className="app-shell h-full mx-auto relative overflow-hidden flex flex-col">
      <header className="pt-safe sticky top-0 z-20 bg-[#0a0a0c]/98 border-b border-white/[0.06]">
        <div className="h-14 px-4 flex items-center justify-between gap-2">
          <Logo />
          {desktop && (
            <button
              className="pressable ml-auto mr-1 h-8 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-3 text-[12px] font-medium text-white/85"
              onClick={() => void changeDesktopMode(true)}
            >
              Modo widget
            </button>
          )}
          <div className="flex items-center gap-2">
            <button
              aria-label="Pesquisar músicas"
              onClick={() => setTab('explore')}
              className="pressable grid h-9 w-9 place-items-center rounded-full text-white/80 hover:bg-white/[0.08] hover:text-white"
            >
              <ExploreIcon size={20} />
            </button>
            <button
              aria-label="Abrir perfil"
              onClick={() => setProfileOpen(true)}
              className="pressable grid h-9 w-9 place-items-center rounded-full bg-[#1d1d24] border border-white/[0.1] text-white/90 hover:bg-[#26262f]"
            >
              <UserIcon size={17} />
            </button>
          </div>
        </div>
        {desktop && !(full && cur) && (
          <div className="flex justify-end px-4 pb-2.5">
            <DesktopVolume value={volume} onChange={setVolume} />
          </div>
        )}
        {tab === 'home' && (
          <div className="flex gap-2 px-4 pb-3 overflow-x-auto no-scrollbar">
            {MOODS.map((m) => (
              <button
                key={m.id}
                onClick={() => changeMood(m.id)}
                className={`pressable shrink-0 h-8 px-3.5 rounded-full text-[13px] font-medium transition-colors ${
                  mood === m.id
                    ? 'bg-white text-[#0a0a0c]'
                    : 'bg-white/[0.08] text-white/80 hover:bg-white/[0.13]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
      </header>

      <main className="flex-1 overflow-y-auto px-4 pb-44">
        <div key={tab} className="tab-enter">
          {!(tab === 'playlists' && activePlaylistId) && (
            <div className="pt-5 pb-4 flex items-center justify-between gap-3">
              <h1 className="text-[26px] font-bold tracking-[-0.025em] leading-[1.15]">
                {({ home: 'Feito para você', playlists: 'Playlists', explore: 'Explorar', library: 'Biblioteca' })[tab]}
              </h1>
              {tab === 'playlists' && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setSpotifyImportOpen(true)}
                    className="pressable h-8 px-3 rounded-full bg-[#1ed760]/15 hover:bg-[#1ed760]/22 border border-[#1ed760]/25 text-[#1ed760] text-[12px] font-semibold inline-flex items-center gap-1.5"
                  >
                    <UploadIcon size={13} /> Spotify
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreatingPlaylist(v => !v)}
                    className="pressable h-8 px-3 rounded-full bg-white text-[#0a0a0c] hover:bg-white/90 text-[12px] font-semibold inline-flex items-center gap-1"
                  >
                    <PlusIcon size={14} /> Nova
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'home' && (
            <>
              {canAutoUpdate && appUpdate?.status === 'available' && appUpdate.remote && updateDismissedKey !== updateKey(appUpdate) && (
                <div className="mb-4 rounded-2xl bg-[#16161b] border border-white/[0.08] p-3.5 flex items-center gap-3">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#2a1417] text-[#ff4e6b]">
                    <DownloadIcon size={18} />
                  </div>
                  <button
                    type="button"
                    onClick={() => setUpdateSheetOpen(true)}
                    className="flex-1 min-w-0 text-left"
                  >
                    <div className="text-[14px] font-semibold leading-snug text-white line-clamp-1">
                      Atualização v{appUpdate.remote.version} ({channelLabel(appUpdate.remote.channel)})
                    </div>
                    <div className="text-[12px] text-white/60 truncate mt-0.5">
                      {appUpdate.remote.notes[0] || 'Toque para ver as novidades e atualizar'}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUpdateSheetOpen(true)}
                    className="pressable shrink-0 h-8 rounded-full bg-[#e50c16] hover:bg-[#f01923] px-3.5 text-[12px] font-semibold text-white"
                  >
                    Atualizar
                  </button>
                  <button
                    type="button"
                    aria-label="Dispensar aviso de atualização"
                    onClick={() => {
                      const key = updateKey(appUpdate)
                      dismissUpdateVersion(key)
                      setUpdateDismissedKey(key)
                    }}
                    className="pressable grid h-8 w-8 shrink-0 place-items-center rounded-full text-white/50 hover:bg-white/[0.08] hover:text-white"
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              )}

              {/* Spotify-style Quick Access 2-column compact shelf */}
              <div className="grid grid-cols-2 gap-2.5 mb-5">
                <button
                  type="button"
                  onClick={() => startMix()}
                  className="pressable flex items-center gap-2.5 h-14 rounded-xl bg-[#16161b] hover:bg-[#1e1e25] overflow-hidden pr-3 text-left"
                >
                  <div className="w-14 h-14 shrink-0 grid grid-cols-2 grid-rows-2 bg-[#24242c]">
                    {preview.slice(0, 4).map((t) => <img key={t.id} src={thumb(t, 'mq')} alt="" className="w-full h-full object-cover" />)}
                  </div>
                  <span className="text-[13px] font-semibold leading-tight line-clamp-2">Supermix</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setTab('playlists'); setActivePlaylistId('baixadas') }}
                  className="pressable flex items-center gap-2.5 h-14 rounded-xl bg-[#16161b] hover:bg-[#1e1e25] overflow-hidden pr-3 text-left"
                >
                  <div className="w-14 h-14 shrink-0 bg-[#1a241e] text-[#1ed760] grid place-items-center">
                    <DownloadIcon size={20} />
                  </div>
                  <span className="text-[12px] font-semibold leading-tight line-clamp-2 tabular-nums">
                    Baixadas · {library?.summary.done || 0} faixas · {Math.floor(library?.summary.minutes || 0)} min
                  </span>
                </button>
                {liked.length > 0 && (
                  <button
                    type="button"
                    onClick={() => startMix(liked)}
                    className="pressable flex items-center gap-2.5 h-14 rounded-xl bg-[#16161b] hover:bg-[#1e1e25] overflow-hidden pr-3 text-left"
                  >
                    <div className="w-14 h-14 shrink-0 bg-[#2d1318] text-[#ff4e6b] grid place-items-center">
                      <ThumbUpIcon size={20} filled />
                    </div>
                    <span className="text-[13px] font-semibold leading-tight line-clamp-2 tabular-nums">
                      Curtidas ({liked.length}{spotifySync.likes.pending > 0 ? `/${liked.length + spotifySync.likes.pending}` : ''})
                    </span>
                  </button>
                )}
                {primaryGenre && (
                  <button
                    type="button"
                    onClick={() => void playGenre(primaryGenre.id)}
                    className="pressable flex items-center gap-2.5 h-14 rounded-xl bg-[#16161b] hover:bg-[#1e1e25] overflow-hidden pr-3 text-left"
                  >
                    <div className="w-14 h-14 shrink-0 grid place-items-center text-white" style={{ background: primaryGenre.color }}>
                      <WaveIcon size={20} />
                    </div>
                    <span className="text-[13px] font-semibold leading-tight line-clamp-2">{primaryGenre.label}</span>
                  </button>
                )}
              </div>

              <MixHero preview={preview} mood={mood} mixBusy={mixBusy} onPlay={() => startMix()} onRefresh={() => void refreshMix(true)} />

              {/* Compact live status bar */}
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-white/50 tabular-nums">
                {mixBusy ? (
                  <span>Atualizando Supermix…</span>
                ) : mix ? (
                  <span>Atualizado {ago(mix.at)} • {mix.tracks.length} faixas</span>
                ) : (
                  <span>{mixErr ? `Supermix online indisponível: ${mixErr}` : 'Supermix local'}</span>
                )}
                {spotifyTaste && (
                  <span className="text-[#1ed760]">• Calibrado com Spotify</span>
                )}
                {dl ? (
                  <span className="text-white/75 font-medium">
                    Baixando {dl.done}/{dl.total} ({currentDownload?.percent || 0}%)
                  </span>
                ) : (NATIVE ? nativeDownloads.length > 0 : offlineState() && offlineState()!.at === mix?.at) ? (
                  <span className="inline-flex items-center gap-1 text-[#1ed760]">
                    <CheckCircleIcon size={12} /> {library?.summary.done} offline
                  </span>
                ) : null}
              </div>

              {dl && (
                <div className="mt-2.5 rounded-xl bg-[#121216] border border-white/[0.06] px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-2 text-[12px] text-white/65 mb-2">
                    <span className="truncate">{currentDownload?.title || 'Baixando faixas…'}</span>
                    <span className="shrink-0 tabular-nums text-white/55">{dl.done}/{dl.total}</span>
                  </div>
                  <WaveformProgress
                    label="Progresso dos downloads"
                    value={dl.done * 100 + (currentDownload?.percent || 0)}
                    max={Math.max(1, dl.total) * 100}
                    active
                    compact
                    seed={currentDownload?.id || 'home-dl'}
                  />
                </div>
              )}

              {libraryError && <p className="mt-3 rounded-xl bg-amber-500/10 px-3.5 py-2.5 text-[13px] text-amber-200">{libraryError}</p>}
              {mixErr && mix && <p className="mt-2 text-[12px] text-amber-300/85">Última atualização falhou: {mixErr}</p>}
              {!online && (
                <div className="mt-3 rounded-xl bg-[#16161b] border border-white/[0.07] px-3.5 py-2.5 flex items-center gap-2.5 text-[13px] text-white/80">
                  <OfflineIcon size={16} className="text-amber-300 shrink-0" />
                  <span>Sem conexão • {preview.length} faixas baixadas disponíveis</span>
                </div>
              )}

              <h2 className="text-[18px] font-semibold tracking-[-0.015em] mt-7 mb-2.5">Próximas no Supermix</h2>
              {!preview.length && (
                <p role="status" className="my-3 rounded-xl bg-amber-500/10 px-3.5 py-3 text-[13px] text-amber-200">
                  Nenhuma faixa disponível sem repetir. Busque músicas novas ou ajuste o intervalo na Biblioteca.
                </p>
              )}
              <div className="-mx-2.5 space-y-0.5">
                {preview.slice(0, 8).map((t, i) => (
                  <Row
                    key={t.id}
                    t={t}
                    active={cur?.ytId === t.ytId}
                    playing={playRequested}
                    onPlay={() => startMix(preview, i)}
                    onAddToPlaylist={() => setAddToPlaylistTrack(t)}
                    right={
                      hasDownload(t.ytId) ? (
                        <span className="shrink-0 text-[#1ed760]" aria-label="Baixada">
                          <CheckCircleIcon size={14} />
                        </span>
                      ) : undefined
                    }
                  />
                ))}
              </div>

              {userPlaylistCards.length > 0 && (
                <section className="mt-7">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Suas playlists</h2>
                    <button
                      type="button"
                      onClick={() => { setActivePlaylistId(null); setTab('playlists') }}
                      className="pressable text-[12px] font-medium text-white/60 hover:text-white px-2.5 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.11]"
                    >
                      Ver todas
                    </button>
                  </div>
                  <div className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1">
                    {userPlaylistCards.slice(0, 10).map(({ pl, st }) => (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => { setTab('playlists'); setActivePlaylistId(pl.id) }}
                          className="group pressable snap-start shrink-0 w-36 text-left"
                        >
                          <div className="relative w-36 h-36 rounded-xl overflow-hidden bg-[#18181f] border border-white/[0.06]">
                            {st.covers.length >= 4 ? (
                              <div className="w-full h-full grid grid-cols-2 grid-rows-2">
                                {st.covers.slice(0, 4).map(t => (
                                  <img key={t.ytId} src={thumb(t, 'mq')} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                                ))}
                              </div>
                            ) : st.covers[0] ? (
                              <img src={thumb(st.covers[0])} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
                            ) : (
                              <div className="w-full h-full grid place-items-center text-white/35">
                                <PlaylistIcon size={32} />
                              </div>
                            )}
                            {pl.source !== 'local' && (
                              <span className="absolute top-2 left-2 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium text-[#1ed760]">
                                Spotify
                              </span>
                            )}
                          </div>
                          <div className="text-[14px] font-medium leading-snug mt-2 line-clamp-2 text-white/95">{pl.name}</div>
                          <div className="text-[12px] text-white/50 truncate mt-0.5 tabular-nums">
                            {st.total} {st.total === 1 ? 'faixa' : 'faixas'}
                          </div>
                        </button>
                      ))}
                  </div>
                </section>
              )}

              {userGenrePlaylists.map(({ genre: g, tracks: genreTracks }) => (
                <section key={g.id} className="mt-7">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h2 className="text-[18px] font-semibold tracking-[-0.015em]">{g.label}</h2>
                    <button
                      type="button"
                      disabled={loadingGenre === g.id}
                      onClick={() => void playGenre(g.id, genreTracks.length >= 6 ? genreTracks : undefined)}
                      className="pressable text-[12px] font-medium text-white/60 hover:text-white px-2.5 py-1 rounded-full bg-white/[0.06] hover:bg-white/[0.11] disabled:opacity-40"
                    >
                      {loadingGenre === g.id ? 'Carregando…' : 'Tocar mix'}
                    </button>
                  </div>
                  <div className="flex gap-3 overflow-x-auto no-scrollbar snap-x snap-mandatory -mx-4 px-4 pb-1">
                    {genreTracks.slice(0, 12).map((t, i, arr) => (
                      <button
                        key={t.id}
                        onClick={() => void playGenre(g.id, arr, i)}
                        className="group pressable snap-start shrink-0 w-36 text-left"
                      >
                        <div className="relative w-36 h-36 rounded-xl overflow-hidden bg-white/[0.06]">
                          <img src={thumb(t)} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
                          <span className="absolute right-2 bottom-2 grid h-9 w-9 place-items-center rounded-full bg-white text-[#0a0a0c] shadow-lg opacity-0 translate-y-1 transition-all duration-200 group-hover:opacity-100 group-hover:translate-y-0">
                            <PlayIcon size={16} className="ml-0.5" />
                          </span>
                        </div>
                        <div className="text-[14px] font-medium leading-snug mt-2 line-clamp-2 text-white/95">{t.title}</div>
                        <div className="text-[12px] text-white/55 truncate mt-0.5">{t.artist}</div>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </>
          )}

          {tab === 'playlists' && activePlaylistId === 'baixadas' && (
            <div className="pt-4 tab-enter">
              <div className="flex items-center justify-between gap-2 mb-3">
                <button
                  type="button"
                  onClick={() => setActivePlaylistId(null)}
                  className="pressable inline-flex items-center gap-1.5 h-9 px-3 -ml-2 rounded-full text-[13px] font-medium text-white/80 hover:bg-white/[0.08] hover:text-white"
                >
                  <ArrowLeftIcon size={18} /> Playlists
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!downloadedList.length}
                    onClick={() => startMix(downloadedList, 0)}
                    className="pressable h-9 px-4 rounded-full bg-white text-[#0a0a0c] text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-35"
                  >
                    <PlayIcon size={14} /> Tocar
                  </button>
                  <button
                    type="button"
                    disabled={downloadedList.length < 2}
                    onClick={() => playPlaylistTracks(downloadedList, 0, true)}
                    className="pressable h-9 px-3.5 rounded-full bg-white/[0.1] hover:bg-white/[0.16] text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-35"
                  >
                    <ShuffleIcon size={14} /> Aleatório
                  </button>
                </div>
              </div>
              <Downloads native={NATIVE} data={library} error={libraryError} refresh={() => setLibraryRev(r => r + 1)} play={(_t, list, i) => startMix(list.map(hitToTrack), i)} />
            </div>
          )}

          {tab === 'playlists' && activePlaylistId === 'supermix' && (
            <div className="pt-4 tab-enter">
              <div className="flex items-center justify-between gap-2 mb-4">
                <button
                  type="button"
                  onClick={() => setActivePlaylistId(null)}
                  className="pressable inline-flex items-center gap-1.5 h-9 px-3 -ml-2 rounded-full text-[13px] font-medium text-white/80 hover:bg-white/[0.08] hover:text-white"
                >
                  <ArrowLeftIcon size={18} /> Playlists
                </button>
              </div>
              <MixHero preview={preview} mood={mood} mixBusy={mixBusy} onPlay={() => startMix()} onRefresh={() => void refreshMix(true)} />
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-white/50 tabular-nums">
                {mixBusy ? (
                  <span>Atualizando Supermix…</span>
                ) : mix ? (
                  <span>Atualizado {ago(mix.at)} • {preview.length} faixas</span>
                ) : (
                  <span>Supermix local • {preview.length} faixas</span>
                )}
                {spotifyTaste && <span className="text-[#1ed760]">• Calibrado com Spotify</span>}
              </div>
              <div className="mt-4 -mx-2.5 space-y-0.5">
                {preview.map((t, i) => (
                  <Row
                    key={t.id}
                    t={t}
                    active={cur?.ytId === t.ytId}
                    playing={playRequested}
                    onPlay={() => startMix(preview, i)}
                    onAddToPlaylist={() => setAddToPlaylistTrack(t)}
                    right={
                      hasDownload(t.ytId) ? (
                        <span className="shrink-0 text-[#1ed760]" aria-label="Baixada">
                          <CheckCircleIcon size={14} />
                        </span>
                      ) : undefined
                    }
                  />
                ))}
              </div>
            </div>
          )}

          {tab === 'playlists' && activePlaylistId === 'liked' && (
            <div className="pt-4 tab-enter">
              <div className="flex items-center justify-between gap-2 mb-4">
                <button
                  type="button"
                  onClick={() => setActivePlaylistId(null)}
                  className="pressable inline-flex items-center gap-1.5 h-9 px-3 -ml-2 rounded-full text-[13px] font-medium text-white/80 hover:bg-white/[0.08] hover:text-white"
                >
                  <ArrowLeftIcon size={18} /> Playlists
                </button>
              </div>
              <div className="rounded-2xl bg-[#121216] border border-white/[0.07] p-4 flex items-center gap-4">
                <div className="w-20 h-20 shrink-0 rounded-xl bg-[#2d1318] text-[#ff4e6b] grid place-items-center">
                  <ThumbUpIcon size={30} filled />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[20px] font-bold tracking-[-0.02em] text-white">Curtidas</h2>
                  <p className="text-[13px] text-white/55 tabular-nums mt-0.5">
                    {liked.length} {liked.length === 1 ? 'faixa' : 'faixas'}
                    {spotifySync.likes.pending > 0 && (
                      <span>
                        {' • '}
                        {spotifySync.likes.pending} do Spotify {spotifySync.paused ? '(pausado)' : 'na fila'}
                      </span>
                    )}
                    {spotifySync.likes.unmatched > 0 && (
                      <span> • {spotifySync.likes.unmatched} não encontradas</span>
                    )}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={!liked.length}
                      onClick={() => playPlaylistTracks(liked, 0, false)}
                      className="pressable h-9 px-4 rounded-full bg-white text-[#0a0a0c] text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-35"
                    >
                      <PlayIcon size={14} /> Tocar
                    </button>
                    <button
                      type="button"
                      disabled={liked.length < 2}
                      onClick={() => playPlaylistTracks(liked, 0, true)}
                      className="pressable h-9 px-3.5 rounded-full bg-white/[0.1] hover:bg-white/[0.16] text-white text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-35"
                    >
                      <ShuffleIcon size={14} /> Aleatório
                    </button>
                    {spotifySync.likes.pending > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (spotifySync.paused) { resumeSpotifySync(); flash('Sincronização do Spotify retomada') }
                          else { pauseSpotifySync(); flash('Sincronização do Spotify pausada') }
                        }}
                        className="pressable h-9 px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white/85 text-[12.5px] font-medium inline-flex items-center gap-1.5"
                      >
                        <RefreshIcon size={13} className={spotifySync.running && spotifySync.activeKind === 'likes' ? 'animate-spin' : ''} />
                        {spotifySync.paused ? 'Retomar' : 'Pausar fila'}
                      </button>
                    )}
                    {spotifySync.likes.pending === 0 && spotifySync.likes.unmatched > 0 && (
                      <button
                        type="button"
                        disabled={!online}
                        onClick={() => {
                          const n = retryUnmatchedSpotifyLikes()
                          if (n > 0) flash(`Tentando novamente ${n} curtidas do Spotify…`)
                        }}
                        className="pressable h-9 px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white/85 text-[12.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <RefreshIcon size={13} /> Tentar novamente ({spotifySync.likes.unmatched})
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <div className="mt-4 -mx-2.5 space-y-0.5">
                {!liked.length ? (
                  <p className="mx-2.5 rounded-2xl bg-[#121216] border border-white/[0.07] p-5 text-center text-[13px] text-white/55">
                    Nenhuma música curtida ainda. Curta faixas no player ou importe sua biblioteca do Spotify.
                  </p>
                ) : (
                  liked.map((t, i) => (
                    <Row
                      key={t.id}
                      t={t}
                      active={cur?.ytId === t.ytId}
                      playing={playRequested}
                      onPlay={() => playPlaylistTracks(liked, i, false)}
                      onAddToPlaylist={() => setAddToPlaylistTrack(t)}
                    />
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'playlists' && activePlaylist && (
            <div className="pt-4">
              <PlaylistView
                playlist={activePlaylist}
                currentTrackId={cur?.ytId}
                playing={playRequested}
                online={online && !libraryError}
                hasDownload={hasDownload}
                onBack={() => setActivePlaylistId(null)}
                onPlayTracks={playPlaylistTracks}
                onChanged={() => setPlaylistsRev(r => r + 1)}
                onDeleted={deleted => {
                  setActivePlaylistId(null)
                  setPlaylistsRev(r => r + 1)
                  offerUndo(`Playlist "${deleted.name}" excluída`, () => {
                    restorePlaylist(deleted)
                    setPlaylistsRev(r => r + 1)
                  })
                }}
                onToast={flash}
              />
            </div>
          )}

          {tab === 'playlists' && !activePlaylistId && (
            <div className="space-y-5">
              {creatingPlaylist && (
                <div className="flex gap-2 rounded-2xl bg-[#121216] border border-white/[0.08] p-3">
                  <input
                    value={newPlaylistName}
                    onChange={e => setNewPlaylistName(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && newPlaylistName.trim()) {
                        try {
                          const created = createPlaylist(newPlaylistName)
                          setNewPlaylistName('')
                          setCreatingPlaylist(false)
                          setPlaylistsRev(r => r + 1)
                          setActivePlaylistId(created.id)
                          flash(`Playlist "${created.name}" criada`)
                        } catch (err) {
                          flash(err instanceof Error ? err.message : 'Nome inválido.')
                        }
                      }
                    }}
                    maxLength={80}
                    placeholder="Nome da nova playlist…"
                    aria-label="Nome da nova playlist"
                    className="flex-1 h-10 rounded-xl bg-[#0a0a0c] border border-white/12 px-3 text-[14px] text-white placeholder:text-white/35 outline-none focus:border-white/30"
                  />
                  <button
                    type="button"
                    disabled={!newPlaylistName.trim()}
                    onClick={() => {
                      try {
                        const created = createPlaylist(newPlaylistName)
                        setNewPlaylistName('')
                        setCreatingPlaylist(false)
                        setPlaylistsRev(r => r + 1)
                        setActivePlaylistId(created.id)
                        flash(`Playlist "${created.name}" criada`)
                      } catch (err) {
                        flash(err instanceof Error ? err.message : 'Nome inválido.')
                      }
                    }}
                    className="pressable h-10 px-4 rounded-xl bg-white text-[#0a0a0c] text-[13px] font-semibold disabled:opacity-35"
                  >
                    Criar
                  </button>
                </div>
              )}

              {/* Built-in Playlists: Supermix, Baixadas, Curtidas */}
              <section className="space-y-2" aria-label="Playlists inteligentes">
                <div className="flex items-center gap-2 rounded-2xl bg-[#121216] border border-white/[0.07] hover:bg-[#17171d] p-2.5 transition-colors">
                  <button
                    type="button"
                    onClick={() => setActivePlaylistId('supermix')}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                  >
                    <div className="w-14 h-14 shrink-0 rounded-xl overflow-hidden grid grid-cols-2 grid-rows-2 bg-[#1f1f27]">
                      {preview.slice(0, 4).length > 0 ? (
                        preview.slice(0, 4).map(t => (
                          <img key={t.id} src={thumb(t, 'mq')} alt="" className="w-full h-full object-cover" />
                        ))
                      ) : (
                        <div className="col-span-2 row-span-2 grid place-items-center text-[#ff4e6b]">
                          <WaveIcon size={22} />
                        </div>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[15px] font-semibold truncate text-white">Supermix</div>
                      <div className="text-[12.5px] text-white/55 truncate mt-0.5 tabular-nums">
                        {preview.length} faixas{mix ? ` • ${ago(mix.at)}` : ''}{spotifyTaste ? ' • Spotify' : ''}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    aria-label="Tocar Supermix"
                    onClick={() => startMix()}
                    className="pressable grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-[#0a0a0c]"
                  >
                    <PlayIcon size={16} className="ml-0.5" />
                  </button>
                </div>

                <div className="flex items-center gap-2 rounded-2xl bg-[#121216] border border-white/[0.07] hover:bg-[#17171d] p-2.5 transition-colors">
                  <button
                    type="button"
                    onClick={() => setActivePlaylistId('baixadas')}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                  >
                    <div className="w-14 h-14 shrink-0 rounded-xl bg-[#1a241e] text-[#1ed760] grid place-items-center">
                      <DownloadIcon size={24} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[15px] font-semibold truncate text-white">Músicas baixadas</div>
                      <div className="text-[12.5px] text-white/55 truncate mt-0.5 tabular-nums">
                        {library?.summary.done || 0} faixas • {Math.floor(library?.summary.minutes || 0)} min
                        {dl ? ` • baixando ${dl.done}/${dl.total}` : ''}
                      </div>
                    </div>
                  </button>
                  {(library?.summary.done || 0) > 0 && (
                    <button
                      type="button"
                      aria-label="Tocar músicas baixadas"
                      onClick={() => startMix(downloadedList, 0)}
                      className="pressable grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-[#0a0a0c]"
                    >
                      <PlayIcon size={16} className="ml-0.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 rounded-2xl bg-[#121216] border border-white/[0.07] hover:bg-[#17171d] p-2.5 transition-colors">
                  <button
                    type="button"
                    onClick={() => setActivePlaylistId('liked')}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                  >
                    <div className="w-14 h-14 shrink-0 rounded-xl bg-[#2d1318] text-[#ff4e6b] grid place-items-center">
                      <ThumbUpIcon size={22} filled />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[15px] font-semibold truncate text-white">Curtidas</div>
                      <div className="text-[12.5px] text-white/55 truncate mt-0.5 tabular-nums">
                        {liked.length} {liked.length === 1 ? 'faixa' : 'faixas'}
                        {spotifySync.likes.pending > 0 && (
                          <span> • +{spotifySync.likes.pending} Spotify {spotifySync.paused ? '(pausado)' : 'sincronizando'}</span>
                        )}
                      </div>
                    </div>
                  </button>
                  {liked.length > 0 && (
                    <button
                      type="button"
                      aria-label="Tocar músicas curtidas"
                      onClick={() => playPlaylistTracks(liked, 0, false)}
                      className="pressable grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-[#0a0a0c]"
                    >
                      <PlayIcon size={16} className="ml-0.5" />
                    </button>
                  )}
                </div>
              </section>

              {(spotifySync.playlists.pending > 0 || spotifySync.likes.pending > 0 || spotifySync.backingOff) && (
                <div className="rounded-2xl bg-[#121216] border border-[#1ed760]/25 px-3.5 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[#1ed760] flex items-center gap-1.5">
                        <RefreshIcon size={13} className={spotifySync.running ? 'animate-spin shrink-0' : 'shrink-0'} />
                        <span className="truncate">
                          {spotifySync.paused
                            ? 'Sincronização do Spotify pausada'
                            : spotifySync.backingOff
                              ? 'Reconectando sincronização do Spotify…'
                              : spotifySync.activeKind === 'playlist' && spotifySync.activePlaylistName
                                ? `Sincronizando "${spotifySync.activePlaylistName}"…`
                                : spotifySync.activeKind === 'likes'
                                  ? 'Sincronizando curtidas do Spotify…'
                                  : 'Fila do Spotify aguardando conexão'}
                        </span>
                      </div>
                      <div className="text-[12px] text-white/60 tabular-nums mt-0.5">
                        {spotifySync.playlists.total > 0 && (
                          <span>Playlists: {spotifySync.playlists.resolved}/{spotifySync.playlists.total}</span>
                        )}
                        {spotifySync.playlists.total > 0 && spotifySync.likes.total > 0 && ' • '}
                        {spotifySync.likes.total > 0 && (
                          <span>Curtidas: {spotifySync.likes.resolved}/{spotifySync.likes.total}</span>
                        )}
                      </div>
                      {spotifySync.lastError && (
                        <div className="text-[11.5px] text-amber-300/85 mt-0.5">{spotifySync.lastError}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (spotifySync.paused) { resumeSpotifySync(); flash('Sincronização retomada') }
                        else { pauseSpotifySync(); flash('Sincronização pausada') }
                      }}
                      className="pressable shrink-0 h-8 px-3 rounded-full bg-white/[0.09] hover:bg-white/[0.15] text-[12px] font-medium text-white"
                    >
                      {spotifySync.paused ? 'Retomar' : 'Pausar'}
                    </button>
                  </div>
                </div>
              )}

              {/* User & Spotify Migrated Playlists */}
              <section>
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-white/90">Suas playlists</h2>
                  <span className="text-[12px] text-white/45 tabular-nums">{userPlaylists.length}</span>
                </div>

                {!userPlaylists.length ? (
                  <div className="rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-3">
                    <p className="text-[13px] text-white/60 leading-relaxed">
                      Crie playlists personalizadas ou traga suas playlists e histórico do Spotify para continuar ouvindo sem fricção.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setSpotifyImportOpen(true)}
                        className="pressable h-9 px-4 rounded-full bg-[#1ed760]/15 hover:bg-[#1ed760]/22 border border-[#1ed760]/25 text-[#1ed760] text-[13px] font-semibold inline-flex items-center gap-1.5"
                      >
                        <UploadIcon size={14} /> Importar do Spotify
                      </button>
                      <button
                        type="button"
                        onClick={() => setCreatingPlaylist(true)}
                        className="pressable h-9 px-4 rounded-full bg-white/[0.09] hover:bg-white/[0.15] text-white text-[13px] font-medium inline-flex items-center gap-1.5"
                      >
                        <PlusIcon size={14} /> Criar playlist
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {userPlaylistCards.map(({ pl, st, playable }) => (
                        <div key={pl.id} className="flex items-center gap-2 rounded-2xl bg-[#121216] border border-white/[0.07] hover:bg-[#17171d] p-2.5 transition-colors">
                          <button
                            type="button"
                            onClick={() => setActivePlaylistId(pl.id)}
                            className="flex-1 min-w-0 flex items-center gap-3.5 text-left"
                          >
                            <div className="w-14 h-14 shrink-0 rounded-xl overflow-hidden bg-[#1a1a20] grid place-items-center text-white/40">
                              {st.covers.length >= 4 ? (
                                <div className="w-full h-full grid grid-cols-2 grid-rows-2">
                                  {st.covers.slice(0, 4).map(t => (
                                    <img key={t.ytId} src={thumb(t, 'mq')} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                                  ))}
                                </div>
                              ) : st.covers[0] ? (
                                <img src={thumb(st.covers[0], 'mq')} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                              ) : (
                                <PlaylistIcon size={22} />
                              )}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="text-[15px] font-semibold line-clamp-1 text-white">{pl.name}</div>
                              <div className="text-[12.5px] text-white/55 truncate mt-0.5 tabular-nums">
                                {st.total} {st.total === 1 ? 'faixa' : 'faixas'}
                                {pl.source !== 'local' && ' • Spotify'}
                                {st.pending > 0 && ` • ${st.resolved}/${st.total} prontas`}
                              </div>
                            </div>
                          </button>
                          {playable.length > 0 && (
                            <button
                              type="button"
                              aria-label={`Tocar playlist ${pl.name}`}
                              onClick={() => playPlaylistTracks(playable, 0, false)}
                              className="pressable grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white text-[#0a0a0c]"
                            >
                              <PlayIcon size={16} className="ml-0.5" />
                            </button>
                          )}
                        </div>
                      ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === 'explore' && (
            <>
              <div className="flex items-center gap-2.5 h-12 px-4 rounded-full bg-[#18181f] border border-white/[0.08] focus-within:border-white/25 transition-colors">
                <ExploreIcon size={18} className="text-white/55 shrink-0" />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.currentTarget.blur()
                      submitSearch.current?.()
                    }
                  }}
                  enterKeyHint="search"
                  aria-label="Pesquisar músicas e artistas"
                  placeholder={online && !libraryError ? 'Pesquisar músicas ou artistas' : 'Pesquisar nas baixadas'}
                  className="bg-transparent outline-none flex-1 text-[15px] placeholder:text-white/40"
                />
                {q && (
                  <button
                    type="button"
                    aria-label="Limpar busca"
                    onClick={() => setQ('')}
                    className="pressable grid h-7 w-7 place-items-center rounded-full bg-white/10 text-white/75 hover:bg-white/20"
                  >
                    <CloseIcon size={14} />
                  </button>
                )}
              </div>

              {q ? (
                <div className="mt-4">
                  {filtered.length > 0 && (
                    <>
                      <h2 className="text-[15px] font-semibold text-white/75 mb-2">Na sua biblioteca</h2>
                      <div className="-mx-2.5 space-y-0.5">
                        {filtered.map((t, i) => (
                          <Row key={t.id} t={t} active={cur?.ytId === t.ytId} playing={playRequested} onPlay={() => (online && !libraryError ? playRadio(t) : startMix(filtered, i))} onAddToPlaylist={() => setAddToPlaylistTrack(t)} />
                        ))}
                      </div>
                    </>
                  )}
                  <h2 className="text-[15px] font-semibold text-white/75 mt-5 mb-2 flex items-center gap-2">
                    <span>YouTube Music</span>
                    {searching && <RefreshIcon size={14} className="animate-spin text-white/60" />}
                  </h2>
                  <div className="-mx-2.5 space-y-0.5">
                    {hits.map((t) => (
                      <Row
                        key={t.id}
                        t={t}
                        active={cur?.ytId === t.ytId}
                        playing={playRequested}
                        onPrepare={() => prepareResult(t)}
                        onPlay={() => playRadio(t)}
                        onAddToPlaylist={() => setAddToPlaylistTrack(t)}
                      />
                    ))}
                  </div>
                  {!searching && !hits.length && (
                    <div className="text-[14px] text-white/50 py-4">
                      {searchErr || ((!online || libraryError) ? 'Busca online indisponível' : q.trim().length < 2 ? 'Digite ao menos 2 letras' : 'Nenhuma música encontrada')}
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <h2 className="text-[18px] font-semibold tracking-[-0.015em] mt-6 mb-3">Gêneros</h2>
                  <div className="grid grid-cols-2 gap-2.5">
                    {GENRES.map((g) => (
                      <button
                        key={g.id}
                        disabled={loadingGenre === g.id}
                        onClick={() => void playGenre(g.id)}
                        className="pressable relative h-20 rounded-2xl p-3.5 text-left text-[15px] font-semibold overflow-hidden disabled:opacity-65"
                        style={{ background: `linear-gradient(135deg, ${g.color}dd 0%, #141418 100%)` }}
                      >
                        <span className="relative z-10 block">{g.label}</span>
                        {loadingGenre === g.id && (
                          <span className="relative z-10 mt-1 block text-[11px] font-normal text-white/75">Montando playlist…</span>
                        )}
                      </button>
                    ))}
                  </div>
                  <h2 className="text-[18px] font-semibold tracking-[-0.015em] mt-7 mb-2.5">Energia do catálogo</h2>
                  <div className="-mx-2.5 space-y-0.5">
                    {catalogEnergy.map((t, i, arr) => (
                      <Row
                        key={t.id}
                        t={t}
                        active={cur?.ytId === t.ytId}
                        playing={playRequested}
                        onPlay={() => startMix(arr, i)}
                        leading={<span className="w-5 text-center text-[13px] font-medium tabular-nums text-white/45 shrink-0">{i + 1}</span>}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'library' && (
            <>
              {/* Repeat Interval Card with Toggle Switch */}
              <section className="rounded-2xl bg-[#121216] border border-white/[0.07] p-4" aria-label="Intervalo entre repetições">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <label htmlFor="repeat-days" className="text-[16px] font-semibold tracking-[-0.01em] block">
                      Evitar repetições
                    </label>
                    <div className="mt-0.5 text-[13px] text-white/60 tabular-nums">
                      {repeatEnabled ? (
                        <>Não repetir músicas por <output htmlFor="repeat-days" className="text-white font-medium">{repeatInterval} {repeatInterval === 1 ? 'dia' : 'dias'}</output></>
                      ) : (
                        <span>Desativado • músicas podem repetir livremente</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={repeatEnabled}
                    aria-label="Ativar intervalo entre repetições"
                    onClick={handleToggleRepeat}
                    className="toggle-switch"
                  />
                </div>

                <div className={`transition-opacity duration-200 ${repeatEnabled ? 'opacity-100 mt-4' : 'opacity-40 mt-3'}`}>
                  <input
                    id="repeat-days"
                    type="range"
                    min={1}
                    max={10}
                    step={1}
                    disabled={!repeatEnabled}
                    value={repeatInterval}
                    aria-valuetext={`${repeatInterval} ${repeatInterval === 1 ? 'dia' : 'dias'}`}
                    style={{ ['--p' as string]: repeatSliderPct }}
                    className="brand-slider w-full disabled:cursor-default"
                    onChange={e => handleChangeRepeatDays(Number(e.target.value))}
                  />
                  <div className="mt-2 flex items-center justify-between text-[12px] tabular-nums text-white/45">
                    <span>1 dia</span>
                    <div className="flex gap-1.5">
                      {[1, 3, 7, 10].map(preset => (
                        <button
                          key={preset}
                          type="button"
                          disabled={!repeatEnabled}
                          onClick={() => handleChangeRepeatDays(preset)}
                          className={`pressable h-6 px-2.5 rounded-full text-[11px] font-medium transition-colors ${
                            repeatEnabled && repeatInterval === preset
                              ? 'bg-white text-[#0a0a0c]'
                              : 'bg-white/[0.08] text-white/70 hover:bg-white/[0.14]'
                          } disabled:opacity-40`}
                        >
                          {preset}d
                        </button>
                      ))}
                    </div>
                    <span>10 dias</span>
                  </div>
                </div>
              </section>

              <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Perfil musical</h2>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setSpotifyImportOpen(true)}
                      className="pressable h-8 px-3 rounded-full bg-[#1ed760]/15 hover:bg-[#1ed760]/22 border border-[#1ed760]/25 text-[#1ed760] text-[12px] font-semibold inline-flex items-center gap-1.5"
                    >
                      <UploadIcon size={13} /> Spotify
                    </button>
                    <button
                      onClick={() => setConfirmOnboardingReset(true)}
                      className="pressable h-8 px-3 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[12px] font-medium inline-flex items-center gap-1.5"
                    >
                      <RefreshIcon size={13} /> Refazer
                    </button>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5 text-[12px]">
                  {[...profile.genres.map((g) => GENRES.find((x) => x.id === g)!.label), ...profile.subs, ...profile.artists].map((x) => (
                    <span key={x} className="px-2.5 py-1 rounded-full bg-white/[0.07] text-white/80">{x}</span>
                  ))}
                </div>
                <div className="text-[12px] text-white/45 mt-3 tabular-nums">
                  {fb.liked.length} gostei • {fb.disliked.length} não gostei • {fb.played.length} reproduções
                </div>
              </section>

              {!NATIVE && (
                <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-2.5 text-[14px]">
                  <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Offline e app</h2>
                  <div className="flex justify-between text-[13px] text-white/70 tabular-nums">
                    <span>Espaço usado</span>
                    <span>{storage ? `${(storage.used / 1048576).toFixed(0)} MB${storage.quota ? ` de ${(storage.quota / 1073741824).toFixed(1)} GB` : ''}` : '-'}</span>
                  </div>
                  <div className="flex justify-between text-[13px] text-white/70 tabular-nums">
                    <span>Faixas offline</span>
                    <span>{offlineState()?.ids.length ?? 0}</span>
                  </div>
                  <div className="flex justify-between text-[13px] text-white/70">
                    <span>Armazenamento persistente</span>
                    <span>{storage?.persisted ? 'Sim' : 'Não'}</span>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button onClick={() => setProfileOpen(true)} className="pressable h-9 px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[13px] font-medium inline-flex items-center gap-1.5">
                      <TrashIcon size={14} /> Limpar cópia do navegador
                    </button>
                    {installEvt && (
                      <button
                        onClick={async () => { await installEvt.prompt(); setInstallEvt(null) }}
                        className="pressable h-9 px-4 rounded-full bg-white text-[#0a0a0c] text-[13px] font-semibold inline-flex items-center gap-1.5"
                      >
                        <PhoneIcon size={14} /> Instalar app
                      </button>
                    )}
                  </div>
                </section>
              )}

              {NATIVE ? (
                <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 text-[13px] space-y-2">
                  <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-white">Player Android</h2>
                  <p className="text-white/60 leading-relaxed">Reprodução contínua com tela bloqueada, controles na notificação e normalização de volume com proteção contra picos.</p>
                </section>
              ) : (
                <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-3.5 text-[14px]">
                  <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Áudio</h2>
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="text-[14px] text-white/85">Reduzir faixas muito altas</span>
                    <input
                      type="checkbox"
                      checked={audioSettings.normalize}
                      onChange={e => updateAudioSettings({ normalize: e.target.checked })}
                      className="h-4 w-4 accent-[#e50c16]"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3">
                    <span className="text-[14px] text-white/85">Equalização</span>
                    <select
                      className="rounded-lg bg-[#1a1a20] border border-white/10 px-3 py-1.5 text-[13px]"
                      value={audioSettings.eq}
                      onChange={e => updateAudioSettings({ eq: e.target.value as EqPreset })}
                    >
                      <option value="neutro">Neutra</option>
                      <option value="voz">Voz</option>
                      <option value="grave">Graves</option>
                      <option value="brilho">Brilho</option>
                    </select>
                  </label>
                  <div>
                    <div className="flex items-center justify-between text-[14px] text-white/85 mb-2">
                      <span>Transição entre músicas</span>
                      <span className="tabular-nums text-white/60">{audioSettings.crossfade} s</span>
                    </div>
                    <input
                      type="range"
                      className="brand-slider w-full"
                      min={0}
                      max={8}
                      step={1}
                      value={audioSettings.crossfade}
                      style={{ ['--p' as string]: `${(audioSettings.crossfade / 8) * 100}%` }}
                      aria-label="Duração da transição entre músicas"
                      onChange={e => updateAudioSettings({ crossfade: Number(e.target.value) })}
                    />
                  </div>
                </section>
              )}

              {NATIVE ? (
                <AndroidUpdates
                  updateCheck={appUpdate}
                  checking={updateChecking}
                  checkError={updateError}
                  installState={updateInstall}
                  onCheck={(ch) => void runAppUpdateCheck(ch)}
                  onInstall={() => void runAppInstall()}
                  onOpenProfile={() => setProfileOpen(true)}
                />
              ) : desktop ? (
                <DesktopUpdates
                  updateCheck={appUpdate}
                  checking={updateChecking}
                  checkError={updateError}
                  installState={updateInstall}
                  onCheck={hasAppUpdater() ? (ch) => void runAppUpdateCheck(ch) : undefined}
                  onInstall={hasAppUpdater() ? () => void runAppInstall() : undefined}
                />
              ) : <LocalEngine />}

              {!NATIVE && getMode() === 'audioflow' && (
                <details className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4">
                  <summary className="cursor-pointer text-[14px] font-medium text-white/75 select-none">Configuração AudioFlow (legado)</summary>
                  <h3 className="text-[15px] font-semibold mt-4 mb-1">Servidor de stream</h3>
                  <div className="flex gap-2 mt-2">
                    <input value={relay} onChange={(e) => setRelayInput(e.target.value)} placeholder="http://192.168.0.10:8787" className="flex-1 h-10 px-3 rounded-xl bg-[#0a0a0c] border border-white/10 outline-none text-[13px]" />
                    <button
                      onClick={async () => {
                        setRelay(relay); setRelayStatus('Testando…')
                        if (relay) {
                          const cand = { ...getAudioFlow(), url: afFromHost(relay) }
                          try { const v = await testAudioFlow(cand); setAudioFlow(cand); setAfCfg(cand); setRelayStatus(`OK • AudioFlow em ${cand.url} (${v})`); if (cur) invalidate(cur.ytId); return } catch (e) { setRelayStatus(`AudioFlow: ${e instanceof Error ? e.message : e} • testando relay…`) }
                        }
                        const r = await resolveAudio('fJ9rUzIMcZQ', 0, true); setRelayStatus(r.real ? `OK • ${r.source} (${fmt(r.duration ?? 0)})` : `Sem resposta • usando demo${lastAudioFlowError ? ` (${lastAudioFlowError})` : ''}`)
                      }}
                      className="pressable h-10 px-4 rounded-xl bg-white text-[#0a0a0c] text-[13px] font-semibold"
                    >
                      Salvar
                    </button>
                  </div>
                  {relayStatus && <div className="text-[12px] mt-2 text-emerald-300/85">{relayStatus}</div>}
                  <h3 className="text-[15px] font-semibold mt-5 mb-2">AudioFlow API</h3>
                  <div className="space-y-2">
                    <input value={afCfg.url} onChange={(e) => setAfCfg({ ...afCfg, url: e.target.value })} placeholder="http://192.168.0.10:8000" className="w-full h-10 px-3 rounded-xl bg-[#0a0a0c] border border-white/10 outline-none text-[13px]" />
                    <input value={afCfg.key} onChange={(e) => setAfCfg({ ...afCfg, key: e.target.value })} type="password" autoComplete="off" placeholder="API key (af_…)" className="w-full h-10 px-3 rounded-xl bg-[#0a0a0c] border border-white/10 outline-none text-[13px]" />
                    <div className="flex gap-1.5">
                      {(['original', 'm4a', 'mp3'] as const).map((f) => (
                        <button key={f} onClick={() => setAfCfg({ ...afCfg, format: f })} className={`pressable h-8 px-3 rounded-full text-[12px] font-medium ${afCfg.format === f ? 'bg-white text-[#0a0a0c]' : 'bg-white/10'}`}>
                          {f === 'original' ? 'Original' : f}
                        </button>
                      ))}
                    </div>
                    <label className="flex items-center gap-2 text-[12px] text-white/70"><input type="checkbox" checked={afCfg.sponsors} onChange={(e) => setAfCfg({ ...afCfg, sponsors: e.target.checked })} className="accent-[#e50c16]" /> Remover patrocínios (SponsorBlock)</label>
                    <label className="flex items-start gap-2 text-[12px] text-white/70"><input type="checkbox" checked={afCfg.terms} onChange={(e) => setAfCfg({ ...afCfg, terms: e.target.checked })} className="accent-[#e50c16] mt-0.5" /> Confirmo que tenho o direito de baixar e usar o conteúdo reproduzido.</label>
                    <button
                      onClick={async () => {
                        setAudioFlow(afCfg)
                        if (!afCfg.url) { setAfStatus('Desativada'); return }
                        if (!afCfg.terms) { setAfStatus('Aceite o termo para ativar'); return }
                        setAfStatus('Testando…')
                        try { setAfStatus(`Conectada • ${await testAudioFlow(getAudioFlow())}`); if (cur) invalidate(cur.ytId) } catch (e) { setAfStatus(`Sem conexão: ${e instanceof Error ? e.message : e}`) }
                      }}
                      className="pressable h-10 px-4 rounded-xl bg-white text-[#0a0a0c] text-[13px] font-semibold"
                    >
                      Salvar e testar
                    </button>
                  </div>
                  {afStatus && <div className={`text-[12px] mt-2 ${afStatus.startsWith('Conectada') ? 'text-emerald-300/85' : 'text-amber-300/85'}`}>{afStatus}</div>}
                </details>
              )}
            </>
          )}
        </div>
      </main>

      {toast && !undo && (
        <div className="pointer-events-none absolute inset-x-4 bottom-[calc(148px+env(safe-area-inset-bottom))] z-40 flex justify-center">
          <div
            role="status"
            className="toast-enter pointer-events-auto max-w-full rounded-2xl bg-white text-[#0a0a0c] text-[13px] font-medium leading-snug text-center whitespace-normal break-words px-4 py-2.5 shadow-2xl"
          >
            {toast}
          </div>
        </div>
      )}
      {undo && (
        <div role="status" className="absolute left-4 right-4 bottom-[calc(146px+env(safe-area-inset-bottom))] z-[60] flex items-center justify-between gap-3 rounded-2xl bg-white px-4 py-3 text-[14px] text-[#0a0a0c] shadow-2xl">
          <span className="font-medium">{undo.message}</span>
          <button
            className="pressable rounded-full bg-[#0a0a0c]/10 hover:bg-[#0a0a0c]/15 px-3.5 py-1.5 text-[13px] font-semibold"
            onClick={async () => {
              if (undoBusy.current || Date.now() >= undo.expires) return
              undoBusy.current = true
              try { await undo.action(); setUndo(current => current === undo ? null : current); flash('Ação desfeita') }
              catch (e) { flash(e instanceof Error ? e.message : 'Não foi possível desfazer.'); setUndo(current => current === undo ? null : current) }
              finally { undoBusy.current = false }
            }}
          >
            Desfazer
          </button>
        </div>
      )}

      {confirmOnboardingReset && (
        <Confirm
          title="Refazer onboarding"
          message="O perfil atual será salvo em backup por sete dias. O app abrirá as escolhas de perfil; curtidas, histórico e downloads serão mantidos."
          onCancel={() => setConfirmOnboardingReset(false)}
          onConfirm={async () => {
            backupTaste()
            setConfirmOnboardingReset(false)
            setProfile(null)
          }}
        />
      )}
      {updateSheetOpen && appUpdate?.remote && (
        <UpdateSheet
          update={appUpdate}
          installState={updateInstall}
          onInstall={() => void runAppInstall()}
          onClose={() => setUpdateSheetOpen(false)}
        />
      )}

      {profileOpen && (
        <ProfilePanel
          likes={new Set([...fb.liked, ...liked.map(t => t.id)]).size}
          offlineSummary={library ? { count: library.summary.done || 0, bytes: library.summary.bytes || 0 } : undefined}
          locked={!!dl || mixBusy}
          onClose={() => setProfileOpen(false)}
          onOpenSpotifyImport={() => setSpotifyImportOpen(true)}
          onUndo={offerUndo}
          onChanged={() => {
            if (!localStorage.getItem('ytm.dailyPlan')) { dayPlan.current = null; planClock.current = 0; setMix(null) }
            setFb(load('ytm.fb', { liked: [], disliked: [], played: [] }))
            const restored = load<Profile | null>('ytm.profile', null)
            if (JSON.stringify(restored) !== JSON.stringify(profile)) setProfile(restored)
            setTasteRev(r => r + 1); setOffRev(r => r + 1)
          }}
        />
      )}

      {spotifyImportOpen && (
        <SpotifyImportModal
          currentProfile={profile}
          online={online && !libraryError}
          onClose={() => setSpotifyImportOpen(false)}
          onImported={handleSpotifyImported}
        />
      )}

      {addToPlaylistTrack && (
        <AddToPlaylistModal
          track={addToPlaylistTrack}
          onClose={() => setAddToPlaylistTrack(null)}
          onChanged={() => setPlaylistsRev(r => r + 1)}
          onToast={flash}
        />
      )}

      {/* Floating Dock Mini-Player + Bottom Nav */}
      <div className="absolute bottom-0 inset-x-0 z-30 pointer-events-none">
        {cur && (
          <div
            onClick={() => setFull(true)}
            className="pointer-events-auto mx-2.5 mb-2 rounded-2xl border border-white/[0.1] overflow-hidden shadow-2xl transition-colors duration-500"
            style={{ background: `linear-gradient(135deg, ${ambient.top}f2 0%, ${ambient.mid}f5 100%)` }}
          >
            <div className="flex items-center gap-2 p-2">
              <img src={thumb(cur, 'mq')} alt="" className="w-11 h-11 rounded-lg object-cover shrink-0 shadow-md" />
              <button
                aria-label="Abrir player"
                onClick={(e) => { e.stopPropagation(); setFull(true) }}
                className="flex-1 min-w-0 text-left pr-1"
              >
                <div className="text-[13.5px] font-semibold leading-[1.2] line-clamp-2 text-white">{cur.title}</div>
                <div className="text-[12px] text-white/65 truncate mt-0.5">{cur.artist}</div>
              </button>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  aria-label="Não gostei"
                  onClick={(e) => { e.stopPropagation(); react('dislike') }}
                  className="pressable grid h-10 w-10 place-items-center rounded-full text-white/85 hover:bg-white/10 hover:text-white"
                >
                  <ThumbDownIcon size={22} />
                </button>
                <button
                  aria-label={curLiked ? 'Remover curtida' : 'Gostei'}
                  aria-pressed={curLiked}
                  onClick={(e) => { e.stopPropagation(); react('like') }}
                  className={`pressable grid h-10 w-10 place-items-center rounded-full hover:bg-white/10 ${curLiked ? 'text-[#ff4e6b]' : 'text-white/85 hover:text-white'}`}
                >
                  <ThumbUpIcon size={22} filled={curLiked} />
                </button>
                <button
                  aria-label={playRequested ? 'Pausar' : 'Reproduzir'}
                  onClick={(e) => { e.stopPropagation(); togglePlay() }}
                  className="pressable mx-0.5 grid h-10 w-10 place-items-center rounded-full bg-white text-[#0a0a0c]"
                >
                  {playRequested ? <PauseIcon size={19} /> : <PlayIcon size={19} className="ml-0.5" />}
                </button>
                <button
                  aria-label="Próxima faixa"
                  onClick={(e) => { e.stopPropagation(); next() }}
                  className="pressable grid h-9 w-9 place-items-center rounded-full text-white/85 hover:bg-white/10"
                >
                  <NextIcon size={19} />
                </button>
              </div>
            </div>
            <MiniProgressBar clock={clock} />
          </div>
        )}

        <nav className="pointer-events-auto bg-[#0c0c10]/98 border-t border-white/[0.07] pb-safe">
          <div className="h-15 grid grid-cols-4">
            {([
              ['home', 'Início', HomeIcon],
              ['playlists', 'Playlists', PlaylistIcon],
              ['explore', 'Explorar', ExploreIcon],
              ['library', 'Biblioteca', LibraryIcon],
            ] as const).map(([id, label, Icon]) => {
              const active = tab === id
              return (
                <button
                  key={id}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => { if (id === 'playlists') setActivePlaylistId(null); setTab(id) }}
                  className={`pressable flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                    active ? 'text-white' : 'text-white/50 hover:text-white/80'
                  }`}
                >
                  <Icon size={22} filled={active} />
                  <span>{label}</span>
                </button>
              )
            })}
          </div>
        </nav>
      </div>

      {/* Full-Screen Now Playing Sheet */}
      {full && cur && (
        <div
          ref={fullPlayerRef}
          role="dialog"
          aria-label="Player"
          onTouchStart={onPlayerTouchStart}
          onTouchMove={onPlayerTouchMove}
          onTouchEnd={onPlayerTouchEnd}
          className="full-player absolute inset-0 z-50 slide-up flex flex-col pt-safe pb-safe transition-[background] duration-500"
          style={{
            background: `linear-gradient(180deg, ${ambient.top} 0%, ${ambient.mid} 48%, #0a0a0c 100%)`,
          }}
        >
          <div className="h-14 px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0">
            <button
              aria-label="Fechar player"
              onClick={closeFullPlayer}
              className="pressable grid h-10 w-10 shrink-0 place-items-center rounded-full text-white/85 hover:bg-white/10"
            >
              <ChevronDownIcon size={24} />
            </button>
            <div className="flex items-center flex-nowrap rounded-full bg-black/35 border border-white/[0.08] p-1 text-[12px] font-medium">
              <button
                type="button"
                onClick={() => setPanel(null)}
                className={`whitespace-nowrap shrink-0 px-2.5 sm:px-3.5 py-1 rounded-full transition-colors ${!panel ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white'}`}
              >
                Música
              </button>
              <button
                type="button"
                onClick={() => setPanel(panel === 'queue' ? null : 'queue')}
                className={`whitespace-nowrap shrink-0 px-2.5 sm:px-3.5 py-1 rounded-full transition-colors inline-flex items-center gap-1 ${panel === 'queue' ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white'}`}
              >
                <QueueIcon size={13} className="shrink-0" /> A seguir
              </button>
              <button
                type="button"
                onClick={() => setPanel(panel === 'lyrics' ? null : 'lyrics')}
                className={`whitespace-nowrap shrink-0 px-2.5 sm:px-3.5 py-1 rounded-full transition-colors inline-flex items-center gap-1 ${panel === 'lyrics' ? 'bg-white/15 text-white' : 'text-white/60 hover:text-white'}`}
              >
                <LyricsIcon size={13} className="shrink-0" /> Letra
              </button>
            </div>
            <div className="hidden sm:block w-10 shrink-0" aria-hidden="true" />
          </div>

          {panel ? (
            <div key={panel} className="tab-enter flex-1 overflow-y-auto no-scrollbar px-5">
              {panel === 'lyrics' ? (
                <Lyrics key={cur.ytId} track={cur} />
              ) : (
                <div className="py-2 -mx-2.5 space-y-0.5">
                  {radioUi && (
                    <div className="mx-2.5 mb-2.5 rounded-xl bg-white/[0.06] border border-white/[0.08] px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-white/50">
                          Rádio dinâmica{radioUi.subgenre ? ` • ${radioUi.subgenre}` : ''}
                        </div>
                        <div className="text-[13px] text-white/90 truncate mt-0.5">
                          Baseada em <span className="font-semibold">{radioUi.anchorTitle}</span> — {radioUi.anchorArtist}
                        </div>
                      </div>
                      {radioUi.loading && <RefreshIcon size={14} className="animate-spin text-white/60 shrink-0" />}
                    </div>
                  )}
                  {queue.slice(idx).map((t, i) => (
                    <Row
                      key={t.id + i}
                      t={t}
                      active={i === 0}
                      playing={playRequested}
                      onPlay={() => setIdx(idx + i)}
                    />
                  ))}
                  {radioUi?.loading && queue.length <= idx + 1 && (
                    <div className="flex items-center justify-center gap-2 text-[13px] text-white/55 py-5">
                      <RefreshIcon size={14} className="animate-spin" />
                      <span>Buscando músicas parecidas…</span>
                    </div>
                  )}
                  <div className="text-center text-[12px] text-white/40 py-5">
                    {radioUi ? 'Rádio dinâmica • baseada na música escolhida' : 'Fila infinita'}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="player-art flex-1 min-h-0 flex items-center justify-center px-7 py-3">
              <img
                src={thumb(cur)}
                alt=""
                className="max-h-full max-w-full aspect-square object-cover rounded-2xl shadow-[0_24px_60px_rgba(0,0,0,0.65)] transition-transform duration-500"
                style={{
                  transform: playRequested ? 'scale(1)' : 'scale(0.92)',
                  transitionTimingFunction: 'cubic-bezier(0.16, 1, 0.3, 1)',
                }}
              />
            </div>
          )}

          <div className="px-6 pt-3 pb-5 shrink-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[21px] font-bold tracking-[-0.02em] leading-[1.2] line-clamp-2 text-white">{cur.title}</div>
                <div className="text-[15px] text-white/65 truncate mt-0.5">{cur.artist}</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setAddToPlaylistTrack(cur)}
                  aria-label="Salvar na playlist"
                  className="pressable grid h-11 w-11 place-items-center rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-white/85"
                >
                  <PlaylistAddIcon size={20} />
                </button>
                <button
                  onClick={() => react('dislike')}
                  aria-label="Não gostei"
                  className="pressable grid h-11 w-11 place-items-center rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-white/85"
                >
                  <ThumbDownIcon size={22} />
                </button>
                <button
                  onClick={() => react('like')}
                  aria-label={curLiked ? 'Remover curtida' : 'Gostei'}
                  aria-pressed={curLiked}
                  className={`pressable grid h-11 w-11 place-items-center rounded-full transition-colors ${
                    curLiked
                      ? 'bg-[#ff4e6b]/20 text-[#ff4e6b]'
                      : 'bg-white/[0.08] hover:bg-white/[0.15] text-white/85'
                  }`}
                >
                  <ThumbUpIcon size={22} filled={curLiked} />
                </button>
              </div>
            </div>

            <FullSeekBar
              clock={clock}
              fallbackDur={cur.dur}
              source={source}
              onSeek={(position) => { if (audio.current) audio.current.currentTime = position }}
            />

            <div className="flex items-center justify-center gap-8 mt-4">
              <button
                aria-label="Faixa anterior"
                onClick={prev}
                className="pressable grid h-12 w-12 place-items-center rounded-full text-white/90 hover:bg-white/10"
              >
                <PrevIcon size={28} />
              </button>
              <button
                aria-label={playRequested ? 'Pausar' : 'Reproduzir'}
                onClick={() => togglePlay()}
                className="pressable w-[68px] h-[68px] rounded-full bg-white text-[#0a0a0c] grid place-items-center shadow-xl hover:scale-[1.03]"
              >
                {playRequested ? <PauseIcon size={28} /> : <PlayIcon size={28} className="ml-1" />}
              </button>
              <button
                aria-label="Próxima faixa"
                onClick={next}
                className="pressable grid h-12 w-12 place-items-center rounded-full text-white/90 hover:bg-white/10"
              >
                <NextIcon size={28} />
              </button>
            </div>

            {desktop && (
              <div className="mt-4 flex justify-center">
                <DesktopVolume value={volume} onChange={setVolume} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

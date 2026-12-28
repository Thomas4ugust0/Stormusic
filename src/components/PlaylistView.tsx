import { useEffect, useMemo, useRef, useState } from 'react'
import { fmt, thumb, TRACKS, type Track } from '../lib/data'
import { isDownloadRemoved, isUnplayable } from '../lib/listeningPolicy'
import { isUnwantedTrack } from '../lib/musicFilter'
import {
  deletePlaylist,
  movePlaylistItem,
  playlistStats,
  removePlaylistItem,
  resolvedPlaylistTracks,
  resolvePlaylistItemNow,
  resolvePlaylistPending,
  toggleTrackInPlaylist,
  updatePlaylist,
  type PlaylistItem,
  type UserPlaylist,
} from '../lib/playlists'
import { cachedSearch, searchMusic } from '../lib/stream'
import { hitToTrack, knownDuration } from '../lib/taste'
import Confirm from './Confirm'
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckCircleIcon,
  CheckIcon,
  CloseIcon,
  EditIcon,
  ExploreIcon,
  PlayIcon,
  PlaylistIcon,
  PlusIcon,
  RefreshIcon,
  ShuffleIcon,
  TrashIcon,
} from './Icons'
import WaveformProgress from './WaveformProgress'

export default function PlaylistView({
  playlist,
  currentTrackId,
  playing,
  online,
  hasDownload,
  onBack,
  onPlayTracks,
  onChanged,
  onDeleted,
  onToast,
}: {
  playlist: UserPlaylist
  currentTrackId?: string
  playing: boolean
  online: boolean
  hasDownload: (ytId: string) => boolean
  onBack: () => void
  onPlayTracks: (tracks: Track[], startIndex: number, shuffle?: boolean) => void
  onChanged: () => void
  onDeleted: (deleted: UserPlaylist) => void
  onToast: (message: string) => void
}) {
  const [editingMeta, setEditingMeta] = useState(false)
  const [reorderMode, setReorderMode] = useState(false)
  const [nameInput, setNameInput] = useState(playlist.name)
  const [descInput, setDescInput] = useState(playlist.description || '')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number; resolved: number } | null>(null)
  const [resolvingItemId, setResolvingItemId] = useState<string | null>(null)
  const [addQuery, setAddQuery] = useState('')
  const [addHits, setAddHits] = useState<Track[]>([])
  const [searchingAdd, setSearchingAdd] = useState(false)
  const [searchAddErr, setSearchAddErr] = useState('')
  const submitAddSearch = useRef<(() => void) | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    setNameInput(playlist.name)
    setDescInput(playlist.description || '')
    setAddQuery('')
    setAddHits([])
    setSearchAddErr('')
  }, [playlist.id, playlist.name, playlist.description])

  useEffect(() => () => { abortRef.current?.abort() }, [])

  const trimmedAddQuery = addQuery.trim()
  const localCatalogHits = useMemo(() => {
    if (trimmedAddQuery.length < 2) return []
    const qLow = trimmedAddQuery.toLowerCase()
    return TRACKS.filter(t =>
      !isUnplayable(t.ytId) &&
      !isDownloadRemoved(t.ytId) &&
      !isUnwantedTrack(t.title, t.artist, t.genre, t.sub, t.ytId) &&
      (t.title + ' ' + t.artist).toLowerCase().includes(qLow),
    ).slice(0, 6)
  }, [trimmedAddQuery])

  useEffect(() => {
    setSearchAddErr('')
    if (trimmedAddQuery.length < 2) {
      setAddHits([])
      setSearchingAdd(false)
      return
    }
    if (!online) {
      setAddHits(localCatalogHits)
      setSearchingAdd(false)
      return
    }
    const mapHits = (results: Awaited<ReturnType<typeof searchMusic>>) =>
      results
        .filter(h => !isUnwantedTrack(h.title, h.artist, '', h.album || '', h.id) && !isUnplayable(h.id) && !isDownloadRemoved(h.id))
        .map(hitToTrack)

    const cached = cachedSearch(trimmedAddQuery)
    if (cached) {
      setAddHits(mapHits(cached))
      setSearchingAdd(false)
      return
    }

    let alive = true
    setSearchingAdd(true)
    const run = () => {
      clearTimeout(timer)
      submitAddSearch.current = null
      void searchMusic(trimmedAddQuery).then(results => {
        if (alive) setAddHits(mapHits(results))
      }).catch(err => {
        if (alive) {
          setAddHits(localCatalogHits)
          setSearchAddErr(err instanceof Error ? err.message : 'Não foi possível buscar músicas agora.')
        }
      }).finally(() => {
        if (alive) setSearchingAdd(false)
      })
    }
    const timer = setTimeout(run, 220)
    submitAddSearch.current = run
    return () => { alive = false; clearTimeout(timer); submitAddSearch.current = null }
  }, [trimmedAddQuery, online, localCatalogHits])

  const playlistTrackIds = useMemo(
    () => new Set(playlist.items.map(i => i.track?.ytId).filter((id): id is string => !!id)),
    [playlist.items],
  )

  const stats = playlistStats(playlist)
  const playable = resolvedPlaylistTracks(playlist)
  const totalMinutes = Math.max(0, Math.round(stats.durationSec / 60))

  const startSync = async (retryUnmatched = false) => {
    if (!online) {
      onToast('Conecte-se à internet para sincronizar as faixas do Spotify.')
      return
    }
    if (syncing) return
    const controller = new AbortController()
    abortRef.current = controller
    setSyncing(true)
    setSyncProgress({ done: 0, total: Math.max(1, stats.pending + (retryUnmatched ? stats.unmatched : 0)), resolved: 0 })
    try {
      const result = await resolvePlaylistPending(playlist.id, {
        retryUnmatched,
        concurrency: 2,
        signal: controller.signal,
        onProgress: progress => {
          setSyncProgress({ done: progress.done, total: progress.total, resolved: progress.resolved })
          onChanged()
        },
      })
      onChanged()
      if (!controller.signal.aborted) {
        onToast(`${result.resolved} de ${result.total} faixas sincronizadas`)
      }
    } catch {
      onToast('Não foi possível sincronizar todas as faixas agora.')
    } finally {
      setSyncing(false)
      setSyncProgress(null)
      abortRef.current = null
    }
  }

  const playFromItem = async (item: PlaylistItem) => {
    if (item.track) {
      const idx = playable.findIndex(t => t.ytId === item.track!.ytId)
      onPlayTracks(playable, Math.max(0, idx), false)
      return
    }
    if (!online) {
      onToast('Conecte-se à internet para resolver esta faixa.')
      return
    }
    setResolvingItemId(item.id)
    try {
      const resolved = await resolvePlaylistItemNow(playlist.id, item.id)
      onChanged()
      if (!resolved) {
        onToast('Faixa não encontrada no catálogo atual.')
        return
      }
      const nextList = playlist.items
        .map(it => (it.id === item.id ? resolved : it.track))
        .filter((t): t is Track => !!t)
      const idx = nextList.findIndex(t => t.ytId === resolved.ytId)
      onPlayTracks(nextList, Math.max(0, idx), false)
    } catch {
      onToast('Falha ao buscar esta faixa.')
    } finally {
      setResolvingItemId(current => (current === item.id ? null : current))
    }
  }

  const handleSaveMeta = () => {
    try {
      updatePlaylist(playlist.id, { name: nameInput, description: descInput })
      setEditingMeta(false)
      onChanged()
      onToast('Playlist atualizada')
    } catch (error) {
      onToast(error instanceof Error ? error.message : 'Nome inválido.')
    }
  }

  return (
    <div className="tab-enter">
      <div className="flex items-center justify-between gap-2 mb-4">
        <button
          type="button"
          onClick={() => { abortRef.current?.abort(); onBack() }}
          className="pressable inline-flex items-center gap-1.5 h-9 px-3 -ml-2 rounded-full text-[13px] font-medium text-white/80 hover:bg-white/[0.08] hover:text-white"
        >
          <ArrowLeftIcon size={18} /> Playlists
        </button>
        <div className="flex items-center gap-1.5">
          {playlist.items.length > 1 && (
            <button
              type="button"
              onClick={() => setReorderMode(v => !v)}
              className={`pressable h-8 px-3 rounded-full text-[12px] font-medium ${
                reorderMode ? 'bg-white text-[#0a0a0c]' : 'bg-white/[0.08] text-white/80 hover:bg-white/[0.14]'
              }`}
            >
              {reorderMode ? 'Concluir' : 'Organizar'}
            </button>
          )}
          <button
            type="button"
            aria-label="Editar playlist"
            onClick={() => setEditingMeta(v => !v)}
            className="pressable grid h-8 w-8 place-items-center rounded-full bg-white/[0.08] text-white/80 hover:bg-white/[0.14]"
          >
            <EditIcon size={15} />
          </button>
          <button
            type="button"
            aria-label="Excluir playlist"
            onClick={() => setConfirmDelete(true)}
            className="pressable grid h-8 w-8 place-items-center rounded-full bg-white/[0.08] text-white/75 hover:bg-[#e50c16]/25 hover:text-[#ff4e6b]"
          >
            <TrashIcon size={15} />
          </button>
        </div>
      </div>

      {/* Header card */}
      <div className="rounded-2xl bg-[#121216] border border-white/[0.07] p-4">
        <div className="flex items-start gap-4">
          <div className="w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-xl overflow-hidden bg-[#1a1a20] border border-white/[0.06]">
            {stats.covers.length >= 4 ? (
              <div className="w-full h-full grid grid-cols-2 grid-rows-2">
                {stats.covers.slice(0, 4).map(t => (
                  <img key={t.ytId} src={thumb(t, 'mq')} alt="" className="w-full h-full object-cover" />
                ))}
              </div>
            ) : stats.covers[0] ? (
              <img src={thumb(stats.covers[0])} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full grid place-items-center text-white/35">
                <PlaylistIcon size={34} />
              </div>
            )}
          </div>

          <div className="flex-1 min-w-0">
            {editingMeta ? (
              <div className="space-y-2">
                <input
                  value={nameInput}
                  onChange={e => setNameInput(e.target.value)}
                  maxLength={80}
                  aria-label="Nome da playlist"
                  className="w-full h-9 rounded-lg bg-[#0a0a0c] border border-white/15 px-3 text-[14px] text-white outline-none focus:border-white/35"
                />
                <input
                  value={descInput}
                  onChange={e => setDescInput(e.target.value)}
                  maxLength={240}
                  placeholder="Descrição opcional"
                  aria-label="Descrição da playlist"
                  className="w-full h-9 rounded-lg bg-[#0a0a0c] border border-white/15 px-3 text-[13px] text-white placeholder:text-white/35 outline-none focus:border-white/35"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleSaveMeta}
                    className="pressable h-8 px-3.5 rounded-full bg-white text-[#0a0a0c] text-[12px] font-semibold"
                  >
                    Salvar
                  </button>
                  <button
                    type="button"
                    onClick={() => { setEditingMeta(false); setNameInput(playlist.name); setDescInput(playlist.description || '') }}
                    className="pressable h-8 px-3 rounded-full bg-white/[0.08] text-[12px] font-medium text-white/80"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            ) : (
              <>
                <h2 className="text-[20px] font-bold tracking-[-0.02em] leading-snug line-clamp-2 text-white">
                  {playlist.name}
                </h2>
                {playlist.description && (
                  <p className="mt-1 text-[13px] text-white/60 line-clamp-2">{playlist.description}</p>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-white/55 tabular-nums">
                  <span>{stats.total} {stats.total === 1 ? 'faixa' : 'faixas'}</span>
                  {totalMinutes > 0 && <span>• {totalMinutes} min</span>}
                  {playlist.source !== 'local' && (
                    <span className="inline-flex items-center rounded-full bg-[#1ed760]/12 px-2 py-0.5 text-[11px] font-medium text-[#1ed760]">
                      Spotify
                    </span>
                  )}
                  {stats.pending > 0 && (
                    <span className="text-white/70">• {stats.resolved}/{stats.total} prontas</span>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!playable.length}
            onClick={() => onPlayTracks(playable, 0, false)}
            className="pressable h-10 px-5 rounded-full bg-white text-[#0a0a0c] hover:bg-white/90 text-[14px] font-semibold inline-flex items-center gap-2 disabled:opacity-35"
          >
            <PlayIcon size={16} /> Tocar
          </button>
          <button
            type="button"
            disabled={playable.length < 2}
            onClick={() => onPlayTracks(playable, 0, true)}
            className="pressable h-10 px-4 rounded-full bg-white/[0.1] hover:bg-white/[0.16] text-white text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-35"
          >
            <ShuffleIcon size={15} /> Aleatório
          </button>
          {(stats.pending > 0 || stats.unmatched > 0) && (
            <button
              type="button"
              disabled={!online}
              onClick={() => {
                if (syncing) abortRef.current?.abort()
                else void startSync(stats.pending === 0 && stats.unmatched > 0)
              }}
              className="pressable h-10 px-4 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white/90 text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
            >
              <RefreshIcon size={14} className={syncing ? 'animate-spin' : ''} />
              {syncing
                ? 'Parar'
                : stats.pending > 0
                  ? `Sincronizar (${stats.pending})`
                  : `Tentar pendentes (${stats.unmatched})`}
            </button>
          )}
        </div>

        {syncing && syncProgress && (
          <div className="mt-3.5 pt-3 border-t border-white/[0.07]">
            <div className="flex items-center justify-between text-[12px] text-white/65 tabular-nums mb-2">
              <span>Sincronizando faixas do Spotify…</span>
              <span>{syncProgress.done}/{syncProgress.total} ({syncProgress.resolved} prontas)</span>
            </div>
            <WaveformProgress
              label="Progresso da sincronização da playlist"
              value={syncProgress.done}
              max={Math.max(1, syncProgress.total)}
              active
              compact
              seed={playlist.id}
            />
          </div>
        )}
      </div>

      {/* Inline Search to Add Tracks Directly */}
      <div className="mt-4">
        <div className="flex items-center gap-2.5 h-11 px-3.5 rounded-full bg-[#18181f] border border-white/[0.08] focus-within:border-white/25 transition-colors">
          <ExploreIcon size={17} className="text-white/55 shrink-0" />
          <input
            value={addQuery}
            onChange={e => setAddQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                e.currentTarget.blur()
                submitAddSearch.current?.()
              }
            }}
            enterKeyHint="search"
            aria-label="Buscar músicas para adicionar à playlist"
            placeholder={online ? 'Buscar músicas para adicionar…' : 'Buscar no catálogo local…'}
            className="bg-transparent flex-1 text-[14px] text-white placeholder:text-white/40"
          />
          {searchingAdd && <RefreshIcon size={14} className="animate-spin text-white/60 shrink-0" />}
          {addQuery && (
            <button
              type="button"
              aria-label="Limpar busca na playlist"
              onClick={() => setAddQuery('')}
              className="pressable grid h-6 w-6 place-items-center rounded-full bg-white/10 text-white/75 hover:bg-white/20"
            >
              <CloseIcon size={12} />
            </button>
          )}
        </div>

        {trimmedAddQuery.length >= 2 && (
          <div className="mt-3 rounded-2xl bg-[#121216] border border-white/[0.07] p-2">
            <div className="px-2 py-1 flex items-center justify-between text-[12px] text-white/50">
              <span>Adicionar em {playlist.name}</span>
              <span className="tabular-nums">{addHits.length} resultados</span>
            </div>
            {addHits.length > 0 ? (
              <div className="space-y-0.5 max-h-80 overflow-y-auto">
                {addHits.slice(0, 15).map(t => {
                  const included = playlistTrackIds.has(t.ytId)
                  const duration = knownDuration(t.ytId, t.dur)
                  return (
                    <div key={t.ytId} className="track-row flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => onPlayTracks([t], 0, false)}
                        className="flex-1 min-w-0 flex items-center gap-3 text-left"
                      >
                        <img src={thumb(t, 'mq')} alt="" loading="lazy" decoding="async" className="w-11 h-11 rounded-lg object-cover bg-white/[0.06] shrink-0" />
                        <div className="flex-1 min-w-0">
                          <div className="line-clamp-2 text-[14px] font-medium leading-[1.3] text-white/95">{t.title}</div>
                          <div className="truncate text-[12.5px] text-white/55 mt-0.5">{t.artist}</div>
                        </div>
                        {duration > 0 && <span className="text-white/45 text-[12px] tabular-nums shrink-0">{fmt(duration)}</span>}
                      </button>
                      <button
                        type="button"
                        aria-label={included ? `Remover ${t.title} da playlist` : `Adicionar ${t.title} à playlist`}
                        onClick={() => {
                          try {
                            const added = toggleTrackInPlaylist(playlist.id, t)
                            onChanged()
                            onToast(added ? `Adicionada em "${playlist.name}"` : `Removida de "${playlist.name}"`)
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Não foi possível atualizar a playlist.')
                          }
                        }}
                        className={`pressable grid h-8 w-8 shrink-0 place-items-center rounded-full border transition-colors ${
                          included
                            ? 'bg-white border-white text-[#0a0a0c]'
                            : 'bg-white/[0.08] border-white/15 text-white hover:bg-white/[0.16]'
                        }`}
                      >
                        {included ? <CheckIcon size={14} /> : <PlusIcon size={15} />}
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : !searchingAdd ? (
              <p className="px-2 py-3 text-[13px] text-white/50">
                {searchAddErr || 'Nenhuma música encontrada.'}
              </p>
            ) : null}
          </div>
        )}
      </div>

      {/* Track list */}
      <div className="mt-4 -mx-2.5 space-y-0.5">
        {!playlist.items.length && trimmedAddQuery.length < 2 && (
          <div className="mx-2.5 rounded-2xl bg-[#121216] border border-white/[0.07] p-5 text-center text-[13px] text-white/55">
            Pesquise músicas acima para começar esta playlist.
          </div>
        )}

        {playlist.items.map((item, i) => {
          const track = item.track
          const active = !!track && currentTrackId === track.ytId
          const title = track?.title || item.spotify?.title || 'Faixa sem título'
          const artist = track?.artist || item.spotify?.artist || 'Artista'
          const duration = track ? knownDuration(track.ytId, track.dur) : (item.spotify?.durationSec || 0)
          const busy = resolvingItemId === item.id

          return (
            <div
              key={item.id}
              className={`track-row flex items-center gap-2.5 ${active ? 'bg-white/[0.07]' : ''}`}
            >
              <button
                type="button"
                disabled={busy}
                onClick={() => void playFromItem(item)}
                className="flex-1 min-w-0 flex items-center gap-3 text-left"
              >
                <div className="relative w-12 h-12 shrink-0 rounded-lg overflow-hidden bg-white/[0.06] grid place-items-center">
                  {track ? (
                    <img src={thumb(track, 'mq')} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" />
                  ) : (
                    <PlaylistIcon size={18} className="text-white/35" />
                  )}
                  {active && (
                    <span className="absolute inset-0 bg-black/50 grid place-items-center">
                      <span className="eq-bars" data-paused={!playing ? 'true' : 'false'} aria-hidden="true">
                        <span /><span /><span />
                      </span>
                    </span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`line-clamp-2 text-[15px] font-medium leading-[1.3] ${active ? 'text-[#ff4e6b]' : track ? 'text-white/95' : 'text-white/65'}`}>
                    {title}
                  </div>
                  <div className="truncate text-[13px] text-white/50 mt-0.5">
                    {artist}
                    {!track && (
                      <span>
                        {' • '}
                        {busy
                          ? 'Buscando…'
                          : item.status === 'unmatched'
                            ? 'Toque para tentar novamente'
                            : 'Toque para sincronizar'}
                      </span>
                    )}
                  </div>
                </div>
                {duration > 0 && (
                  <span className="text-white/45 text-[12px] tabular-nums shrink-0">{fmt(duration)}</span>
                )}
                {track && hasDownload(track.ytId) && (
                  <span className="shrink-0 text-[#1ed760]" aria-label="Baixada">
                    <CheckCircleIcon size={14} />
                  </span>
                )}
              </button>

              {reorderMode ? (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={i === 0}
                    aria-label="Mover para cima"
                    onClick={() => { movePlaylistItem(playlist.id, i, i - 1); onChanged() }}
                    className="pressable grid h-8 w-8 place-items-center rounded-full bg-white/[0.08] text-white/80 disabled:opacity-25"
                  >
                    <ArrowUpIcon size={15} />
                  </button>
                  <button
                    type="button"
                    disabled={i === playlist.items.length - 1}
                    aria-label="Mover para baixo"
                    onClick={() => { movePlaylistItem(playlist.id, i, i + 1); onChanged() }}
                    className="pressable grid h-8 w-8 place-items-center rounded-full bg-white/[0.08] text-white/80 disabled:opacity-25"
                  >
                    <ArrowDownIcon size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remover ${title}`}
                    onClick={() => { removePlaylistItem(playlist.id, item.id); onChanged() }}
                    className="pressable grid h-8 w-8 place-items-center rounded-full bg-white/[0.08] text-white/70 hover:text-[#ff4e6b]"
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  aria-label={`Remover ${title} da playlist`}
                  onClick={() => { removePlaylistItem(playlist.id, item.id); onChanged(); onToast('Faixa removida da playlist') }}
                  className="pressable grid h-8 w-8 shrink-0 place-items-center rounded-full text-white/35 hover:bg-white/[0.08] hover:text-white/85"
                >
                  <TrashIcon size={14} />
                </button>
              )}
            </div>
          )
        })}
      </div>

      {confirmDelete && (
        <Confirm
          title="Excluir playlist"
          message={`A playlist "${playlist.name}" (${stats.total} faixas) será removida da sua biblioteca.`}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async () => {
            abortRef.current?.abort()
            const removed = deletePlaylist(playlist.id)
            setConfirmDelete(false)
            if (removed) onDeleted(removed)
          }}
        />
      )}
    </div>
  )
}

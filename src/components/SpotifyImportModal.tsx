import { useEffect, useRef, useState } from 'react'
import { GENRES, type Track } from '../lib/data'
import { resolvePlaylistPending, upsertSpotifyPlaylist } from '../lib/playlists'
import {
  clearSpotifyTaste,
  loadSpotifyTaste,
  mergeSpotifyIntoProfile,
  parseSpotifyFiles,
  saveSpotifyTaste,
  type SpotifyParsedExport,
  type SpotifyTasteSnapshot,
  type SpotifyTrackRef,
} from '../lib/spotifyImport'
import { resolveSpotifyBatch } from '../lib/spotifyMatcher'
import { enqueueSpotifyLikes, kickSpotifySync, pauseSpotifySync, prioritizePlaylistSync } from '../lib/spotifySync'
import { fetchSpotifyPublicPlaylist, type SpotifyPublicPlaylistResponse } from '../lib/stream'
import type { Profile } from '../lib/supermix'
import { artistKey, seedSpotifyTasteTracks, titleKey } from '../lib/taste'
import { CheckIcon, LinkIcon, PlaylistIcon, RefreshIcon, UploadIcon } from './Icons'
import WaveformProgress from './WaveformProgress'

export type SpotifyImportResult = {
  profile?: Profile
  addedLikes: Track[]
  importedPlaylistId?: string
  importedPlaylistsCount: number
  refreshMix: boolean
  message: string
}

export default function SpotifyImportModal({
  currentProfile,
  online,
  onboarding = false,
  onClose,
  onImported,
}: {
  currentProfile: Profile | null
  online: boolean
  onboarding?: boolean
  onClose: () => void
  onImported: (result: SpotifyImportResult) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)

  const [mode, setMode] = useState<'package' | 'link'>('package')
  const [existingTaste, setExistingTaste] = useState<SpotifyTasteSnapshot | null>(() => loadSpotifyTaste())

  // Package mode state
  const [parsing, setParsing] = useState(false)
  const [parsed, setParsed] = useState<SpotifyParsedExport | null>(null)
  const [useTaste, setUseTaste] = useState(true)
  const [mergeLikes, setMergeLikes] = useState(true)
  const [selectedPlaylists, setSelectedPlaylists] = useState<Record<number, boolean>>({})

  // Link mode state
  const [linkUrl, setLinkUrl] = useState('')
  const [fetchingLink, setFetchingLink] = useState(false)
  const [publicPl, setPublicPl] = useState<SpotifyPublicPlaylistResponse | null>(null)
  const [boostFromLink, setBoostFromLink] = useState(false)

  // Shared import progress / error state
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null)

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    dialog.current?.showModal()
    return () => {
      abortRef.current?.abort()
      dialog.current?.close()
      queueMicrotask(() => { if (prev?.isConnected) prev.focus() })
    }
  }, [])

  const handleFilesSelected = async (list: FileList | null) => {
    if (!list?.length) return
    setError('')
    setParsing(true)
    setParsed(null)
    try {
      const result = await parseSpotifyFiles(Array.from(list))
      setParsed(result)
      setUseTaste(true)
      setMergeLikes(result.savedTracks.length > 0)
      const initialSelection: Record<number, boolean> = {}
      result.playlists.forEach((_, idx) => { initialSelection[idx] = true })
      setSelectedPlaylists(initialSelection)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível ler os arquivos do Spotify.')
    } finally {
      setParsing(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const handleFetchLink = async () => {
    setError('')
    setPublicPl(null)
    if (!online) {
      setError('Conecte-se à internet para buscar uma playlist pública do Spotify.')
      return
    }
    if (!linkUrl.trim()) {
      setError('Cole o link da playlist do Spotify.')
      return
    }
    setFetchingLink(true)
    try {
      const data = await fetchSpotifyPublicPlaylist(linkUrl)
      setPublicPl(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar esta playlist do Spotify.')
    } finally {
      setFetchingLink(false)
    }
  }

  const handleImportPackage = async () => {
    if (!parsed || importing) return
    setError('')
    setImporting(true)
    const controller = new AbortController()
    abortRef.current = controller

    try {
      // 1. Update profile genres/subs/artists when calibrating recommendations or during onboarding
      const nextProfile = useTaste || !currentProfile
        ? mergeSpotifyIntoProfile(currentProfile, parsed)
        : undefined

      // 2. Import ALL selected playlists immediately (with instant local/cache pre-resolution)
      const chosenPlaylists = parsed.playlists.filter((_, i) => selectedPlaylists[i])
      let firstPlaylistId: string | undefined
      let warmupPlaylistId: string | undefined
      let warmupMaxTracks = -1
      for (const draft of chosenPlaylists) {
        const { playlist } = upsertSpotifyPlaylist(draft)
        if (!firstPlaylistId) firstPlaylistId = playlist.id
        if (draft.tracks.length > warmupMaxTracks) {
          warmupMaxTracks = draft.tracks.length
          warmupPlaylistId = playlist.id
        }
      }

      // 3. Build priority seed + liked resolution batch
      const priorityQueue: (SpotifyTrackRef & { __liked: boolean; __score: number })[] = []
      const seenKey = new Set<string>()
      const pushCandidate = (ref: SpotifyTrackRef, liked: boolean, score: number) => {
        const key = ref.uri || `${artistKey(ref.artist)}::${titleKey(ref.title, ref.artist)}`
        if (!key || seenKey.has(key)) return
        seenKey.add(key)
        priorityQueue.push({ ...ref, __liked: liked, __score: score })
      }

      if (useTaste) {
        for (const t of parsed.topTracks.slice(0, 18)) {
          pushCandidate(t, mergeLikes && t.liked, t.score)
        }
      }
      if (mergeLikes) {
        for (const t of parsed.savedTracks.slice(0, 24)) {
          pushCandidate(t, true, 4)
        }
      }

      let addedLikes: Track[] = []
      let matchedSeeds = 0

      if (online && priorityQueue.length > 0) {
        const capped = priorityQueue.slice(0, 28)
        setProgress({
          label: 'Calibrando recomendações e curtidas…',
          done: 0,
          total: capped.length,
        })
        const resolvedBatch = await resolveSpotifyBatch(capped, {
          concurrency: 2,
          signal: controller.signal,
          onItem: (_item, _track, _idx, done, total) => {
            setProgress({
              label: 'Calibrando recomendações e curtidas…',
              done,
              total,
            })
          },
        })

        const seedsToApply = resolvedBatch
          .filter((r): r is { item: typeof capped[number]; track: Track } => !!r.track)
          .map(r => ({
            track: r.track,
            liked: mergeLikes && r.item.__liked,
            score: r.item.__score,
          }))

        if (seedsToApply.length) {
          const seeded = seedSpotifyTasteTracks(seedsToApply)
          addedLikes = seeded.addedLikes
          matchedSeeds = seeded.seededCount
        }
      }

      // Enqueue ALL remaining saved tracks (uncapped) into the unified persistent sync engine
      let totalLikesQueued = 0
      if (mergeLikes && parsed.savedTracks.length > 0) {
        const enq = enqueueSpotifyLikes(parsed.savedTracks, addedLikes)
        if (enq.instantLikes.length) {
          addedLikes = [...addedLikes, ...enq.instantLikes]
        }
        totalLikesQueued = enq.pendingCount
      }

      // 4. Persist Spotify taste snapshot
      if (useTaste) {
        const snapshot: SpotifyTasteSnapshot = {
          ...parsed.snapshot,
          stats: { ...parsed.snapshot.stats, matchedSeeds },
        }
        saveSpotifyTaste(snapshot)
        setExistingTaste(snapshot)
      }

      // 5. Warm first few tracks of a chosen playlist immediately, then hand off all remaining playlists + likes to unified background sync
      const targetWarmupId = warmupPlaylistId || firstPlaylistId
      if (online && targetWarmupId && !controller.signal.aborted) {
        setProgress({ label: 'Preparando faixas iniciais…', done: 0, total: 10 })
        await resolvePlaylistPending(targetWarmupId, {
          limit: 10,
          concurrency: 2,
          signal: controller.signal,
          onProgress: p => setProgress({ label: 'Preparando faixas iniciais…', done: p.done, total: p.total }),
        })
      }

      if (online) {
        if (firstPlaylistId) prioritizePlaylistSync(firstPlaylistId)
        else void kickSpotifySync()
      }

      const parts: string[] = []
      if (useTaste) parts.push('gosto calibrado')
      if (mergeLikes && parsed.savedTracks.length) {
        parts.push(
          totalLikesQueued > 0
            ? `${parsed.savedTracks.length} curtidas (${addedLikes.length} prontas, resto em fila)`
            : `${addedLikes.length} curtidas`,
        )
      }
      if (chosenPlaylists.length) {
        parts.push(`${chosenPlaylists.length} ${chosenPlaylists.length === 1 ? 'playlist' : 'playlists'}`)
      }

      onImported({
        profile: nextProfile,
        addedLikes,
        importedPlaylistId: firstPlaylistId,
        importedPlaylistsCount: chosenPlaylists.length,
        refreshMix: useTaste,
        message: parts.length ? `Spotify importado: ${parts.join(' • ')}` : 'Dados do Spotify importados',
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao concluir a importação do Spotify.')
    } finally {
      setImporting(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  const handleImportPublicLink = async () => {
    if (!publicPl || importing) return
    setError('')
    setImporting(true)
    const controller = new AbortController()
    abortRef.current = controller

    try {
      const { playlist } = upsertSpotifyPlaylist({
        name: publicPl.name,
        description: publicPl.description || (publicPl.owner ? `Importada do Spotify • ${publicPl.owner}` : 'Importada do Spotify'),
        spotifyId: publicPl.id,
        source: 'spotify-link',
        tracks: publicPl.tracks,
      })

      if (online) {
        const initialBatch = Math.min(12, publicPl.tracks.length)
        setProgress({ label: 'Sincronizando faixas iniciais…', done: 0, total: initialBatch })
        await resolvePlaylistPending(playlist.id, {
          limit: initialBatch,
          concurrency: 2,
          signal: controller.signal,
          onProgress: p => setProgress({ label: 'Sincronizando faixas iniciais…', done: p.done, total: p.total }),
        })
        if (publicPl.tracks.length > initialBatch) {
          prioritizePlaylistSync(playlist.id)
        }
      }

      let nextProfile: Profile | undefined
      if (boostFromLink) {
        const existing = loadSpotifyTaste()
        const artistWeights = { ...(existing?.artistWeights || {}) }
        const artistNames = new Set(existing?.topArtists || [])
        for (const t of publicPl.tracks) {
          const ak = artistKey(t.artist)
          if (ak) artistWeights[ak] = Math.min(5, (artistWeights[ak] ?? 0) + 0.9)
          if (t.artist) artistNames.add(t.artist)
        }
        const snap: SpotifyTasteSnapshot = {
          version: 1,
          importedAt: Date.now(),
          displayName: existing?.displayName,
          artistWeights,
          topArtists: [...artistNames].slice(0, 40),
          topTracks: existing?.topTracks || [],
          inferredGenres: existing?.inferredGenres || [],
          stats: {
            streams: existing?.stats.streams || 0,
            savedTracks: existing?.stats.savedTracks || 0,
            playlists: (existing?.stats.playlists || 0) + 1,
            followedArtists: existing?.stats.followedArtists || 0,
            matchedSeeds: existing?.stats.matchedSeeds || 0,
          },
        }
        saveSpotifyTaste(snap)
        setExistingTaste(snap)
        if (!currentProfile) {
          nextProfile = { genres: ['pop', 'rock'], subs: ['Pop Atual', 'Indie'], artists: [...artistNames].slice(0, 15) }
        }
      }

      onImported({
        profile: nextProfile,
        addedLikes: [],
        importedPlaylistId: playlist.id,
        importedPlaylistsCount: 1,
        refreshMix: boostFromLink,
        message: `Playlist "${playlist.name}" importada (${publicPl.tracks.length} faixas)`,
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao importar a playlist do Spotify.')
    } finally {
      setImporting(false)
      setProgress(null)
      abortRef.current = null
    }
  }

  const selectedCount = parsed
    ? parsed.playlists.filter((_, idx) => selectedPlaylists[idx]).length
    : 0

  return (
    <dialog
      ref={dialog}
      aria-labelledby="spotify-import-title"
      onCancel={e => {
        e.preventDefault()
        if (!importing) onClose()
      }}
      className="m-auto max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-lg overflow-y-auto rounded-2xl border border-white/10 bg-[#141418] p-5 text-[#f5f5f7] shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="spotify-import-title" className="text-[20px] font-bold tracking-[-0.02em]">
          Importar do Spotify
        </h2>
        <button
          type="button"
          disabled={importing}
          onClick={onClose}
          className="pressable h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium disabled:opacity-40"
        >
          Fechar
        </button>
      </div>

      {/* Mode Switcher */}
      <div className="mt-4 grid grid-cols-2 gap-1 rounded-full bg-[#0a0a0c] border border-white/[0.08] p-1">
        <button
          type="button"
          disabled={importing}
          onClick={() => { setMode('package'); setError('') }}
          className={`min-w-0 h-9 px-2.5 rounded-full text-[12.5px] font-medium transition-colors inline-flex items-center justify-center gap-1.5 ${
            mode === 'package' ? 'bg-white text-[#0a0a0c]' : 'text-white/65 hover:text-white'
          }`}
        >
          <UploadIcon size={14} className="shrink-0" />
          <span className="truncate">Pacote .zip</span>
        </button>
        <button
          type="button"
          disabled={importing}
          onClick={() => { setMode('link'); setError('') }}
          className={`min-w-0 h-9 px-2.5 rounded-full text-[12.5px] font-medium transition-colors inline-flex items-center justify-center gap-1.5 ${
            mode === 'link' ? 'bg-white text-[#0a0a0c]' : 'text-white/65 hover:text-white'
          }`}
        >
          <LinkIcon size={14} className="shrink-0" />
          <span className="truncate">Link público</span>
        </button>
      </div>

      {mode === 'package' && (
        <div className="mt-4 space-y-4">
          {existingTaste && !parsed && (
            <div className="rounded-xl bg-[#1ed760]/[0.08] border border-[#1ed760]/25 p-3.5 text-[13px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#1ed760]">
                  Perfil do Spotify ativo{existingTaste.displayName ? ` • ${existingTaste.displayName}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    pauseSpotifySync()
                    clearSpotifyTaste()
                    setExistingTaste(null)
                    onImported({
                      addedLikes: [],
                      importedPlaylistsCount: 0,
                      refreshMix: true,
                      message: 'Dados de gosto do Spotify removidos',
                    })
                  }}
                  className="text-[12px] text-white/65 hover:text-white underline underline-offset-2"
                >
                  Remover
                </button>
              </div>
              <div className="mt-1.5 text-white/70 tabular-nums">
                {existingTaste.topArtists.length} artistas no modelo • {existingTaste.stats.streams} reproduções analisadas
              </div>
            </div>
          )}

          {!parsed ? (
            <>
              <div className="rounded-xl bg-white/[0.04] border border-white/[0.07] p-3.5 text-[13px] text-white/70 space-y-2 leading-relaxed">
                <div className="font-medium text-white/90">Como obter seus dados oficiais</div>
                <ol className="list-decimal list-inside space-y-1 text-white/65">
                  <li>Abra <span className="text-white/90">spotify.com/account/privacy</span></li>
                  <li>Em <span className="text-white/90">Baixe seus dados</span>, marque <span className="text-white/90">Dados da conta</span> (ou <span className="text-white/90">Histórico ampliado</span>)</li>
                  <li>Envie aqui o arquivo <span className="text-white/90">.zip</span> recebido ou os arquivos <span className="text-white/90">.json</span> extraídos</li>
                </ol>
              </div>

              <input
                ref={fileInput}
                type="file"
                accept=".zip,.json,application/zip,application/json"
                multiple
                className="hidden"
                onChange={e => void handleFilesSelected(e.target.files)}
              />

              <button
                type="button"
                disabled={parsing}
                onClick={() => fileInput.current?.click()}
                className="pressable w-full h-12 rounded-xl bg-white text-[#0a0a0c] hover:bg-white/90 text-[14px] font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-45"
              >
                {parsing ? (
                  <><RefreshIcon size={16} className="animate-spin" /> Lendo pacote do Spotify…</>
                ) : (
                  <><UploadIcon size={17} /> Selecionar .zip ou .json do Spotify</>
                )}
              </button>
            </>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl bg-[#0e0e12] border border-white/[0.08] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[14px] font-semibold text-white">
                    {parsed.displayName ? `Conta: ${parsed.displayName}` : 'Pacote do Spotify pronto'}
                  </div>
                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => setParsed(null)}
                    className="text-[12px] text-white/55 hover:text-white"
                  >
                    Trocar arquivo
                  </button>
                </div>

                <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="rounded-lg bg-white/[0.05] px-2.5 py-2">
                    <div className="text-[16px] font-bold tabular-nums">{parsed.stats.streams}</div>
                    <div className="text-[11px] text-white/50">Streams</div>
                  </div>
                  <div className="rounded-lg bg-white/[0.05] px-2.5 py-2">
                    <div className="text-[16px] font-bold tabular-nums">{parsed.stats.savedTracks}</div>
                    <div className="text-[11px] text-white/50">Curtidas</div>
                  </div>
                  <div className="rounded-lg bg-white/[0.05] px-2.5 py-2">
                    <div className="text-[16px] font-bold tabular-nums">{parsed.stats.playlists}</div>
                    <div className="text-[11px] text-white/50">Playlists ({parsed.stats.playlistTracks})</div>
                  </div>
                  <div className="rounded-lg bg-white/[0.05] px-2.5 py-2">
                    <div className="text-[16px] font-bold tabular-nums">{parsed.topArtists.length}</div>
                    <div className="text-[11px] text-white/50">Artistas</div>
                  </div>
                </div>

                {parsed.warnings.length > 0 && (
                  <div className="mt-2.5 rounded-lg bg-amber-400/10 border border-amber-400/25 px-3 py-2 text-[11.5px] text-amber-200/90 space-y-0.5">
                    {parsed.warnings.slice(0, 3).map((w, i) => (
                      <div key={i}>• {w}</div>
                    ))}
                  </div>
                )}

                {parsed.topArtists.length > 0 && (
                  <div className="mt-3">
                    <div className="text-[12px] text-white/50 mb-1.5">Principais artistas detectados</div>
                    <div className="flex flex-wrap gap-1.5">
                      {parsed.topArtists.slice(0, 8).map(a => (
                        <span key={a.name} className="px-2.5 py-0.5 rounded-full bg-white/[0.08] text-[12px] text-white/85">
                          {a.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {parsed.inferredGenres.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {parsed.inferredGenres.map(gid => {
                      const g = GENRES.find(x => x.id === gid)
                      if (!g) return null
                      return (
                        <span key={gid} className="px-2.5 py-0.5 rounded-full bg-[#e50c16]/15 border border-[#e50c16]/30 text-[11px] text-[#ff8aa0]">
                          {g.label}
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Options */}
              <div className="space-y-2 text-[13px]">
                <label className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3.5 py-2.5 cursor-pointer">
                  <span className="text-white/90">Calibrar recomendações e Supermix com meu histórico</span>
                  <input
                    type="checkbox"
                    disabled={importing || onboarding}
                    checked={useTaste}
                    onChange={e => setUseTaste(e.target.checked)}
                    className="h-4 w-4 accent-[#e50c16]"
                  />
                </label>

                {parsed.savedTracks.length > 0 && (
                  <label className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3.5 py-2.5 cursor-pointer">
                    <span className="text-white/90">
                      Mesclar músicas salvas nas Curtidas ({parsed.savedTracks.length})
                    </span>
                    <input
                      type="checkbox"
                      disabled={importing}
                      checked={mergeLikes}
                      onChange={e => setMergeLikes(e.target.checked)}
                      className="h-4 w-4 accent-[#e50c16]"
                    />
                  </label>
                )}
              </div>

              {/* Selectable playlists */}
              {parsed.playlists.length > 0 && (
                <div>
                  <div className="flex items-center justify-between text-[13px] mb-2">
                    <span className="font-medium text-white/85 tabular-nums">
                      Playlists para migrar ({selectedCount}/{parsed.playlists.length})
                    </span>
                    <button
                      type="button"
                      disabled={importing}
                      onClick={() => {
                        const allOn = selectedCount === parsed.playlists.length
                        const next: Record<number, boolean> = {}
                        parsed.playlists.forEach((_, idx) => { next[idx] = !allOn })
                        setSelectedPlaylists(next)
                      }}
                      className="text-[12px] text-white/60 hover:text-white"
                    >
                      {selectedCount === parsed.playlists.length ? 'Desmarcar todas' : 'Selecionar todas'}
                    </button>
                  </div>
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-0.5">
                    {parsed.playlists.map((pl, idx) => {
                      const checked = !!selectedPlaylists[idx]
                      return (
                        <button
                          key={`${pl.name}-${idx}`}
                          type="button"
                          disabled={importing}
                          onClick={() => setSelectedPlaylists(prev => ({ ...prev, [idx]: !prev[idx] }))}
                          className={`w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-colors ${
                            checked ? 'bg-white/[0.09]' : 'bg-white/[0.03] hover:bg-white/[0.06]'
                          }`}
                        >
                          <PlaylistIcon size={16} className="text-white/50 shrink-0" />
                          <div className="flex-1 min-w-0">
                            <div className="text-[13px] font-medium truncate text-white">{pl.name}</div>
                            <div className="text-[11px] text-white/50 tabular-nums">{pl.tracks.length} faixas</div>
                          </div>
                          <span
                            className={`grid h-5 w-5 shrink-0 place-items-center rounded-full border ${
                              checked ? 'bg-white border-white text-[#0a0a0c]' : 'border-white/25 text-transparent'
                            }`}
                          >
                            <CheckIcon size={12} />
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}

              {importing && progress && (
                <div className="rounded-xl bg-[#0e0e12] border border-white/[0.08] p-3">
                  <div className="flex items-center justify-between text-[12px] text-white/70 tabular-nums mb-2">
                    <span>{progress.label}</span>
                    <span>{progress.done}/{progress.total}</span>
                  </div>
                  <WaveformProgress
                    label={progress.label}
                    value={progress.done}
                    max={Math.max(1, progress.total)}
                    active
                    compact
                    seed="spotify-import"
                  />
                </div>
              )}

              <div className="flex gap-2">
                {importing ? (
                  <button
                    type="button"
                    onClick={() => abortRef.current?.abort()}
                    className="pressable flex-1 h-11 rounded-full bg-white/[0.12] hover:bg-white/[0.18] text-[14px] font-medium text-white"
                  >
                    Concluir agora (sincronizar depois)
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!useTaste && !mergeLikes && selectedCount === 0}
                    onClick={() => void handleImportPackage()}
                    className="pressable flex-1 h-11 rounded-full bg-white text-[#0a0a0c] hover:bg-white/90 text-[14px] font-semibold disabled:opacity-35"
                  >
                    {onboarding ? 'Importar e gerar meu Supermix' : 'Importar para o Stormusic'}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {mode === 'link' && (
        <div className="mt-4 space-y-4">
          <div className="flex gap-2">
            <input
              value={linkUrl}
              onChange={e => { setLinkUrl(e.target.value); setError('') }}
              onKeyDown={e => { if (e.key === 'Enter' && linkUrl.trim() && !fetchingLink) void handleFetchLink() }}
              placeholder="https://open.spotify.com/playlist/..."
              aria-label="Link da playlist pública do Spotify"
              className="flex-1 h-11 rounded-xl bg-[#0a0a0c] border border-white/10 px-3.5 text-[14px] text-white placeholder:text-white/35 outline-none focus:border-white/30"
            />
            <button
              type="button"
              disabled={fetchingLink || importing || !linkUrl.trim()}
              onClick={() => void handleFetchLink()}
              className="pressable h-11 px-4 rounded-xl bg-white text-[#0a0a0c] text-[13px] font-semibold disabled:opacity-35"
            >
              {fetchingLink ? 'Buscando…' : 'Carregar'}
            </button>
          </div>

          {!publicPl && (
            <p className="text-[13px] text-white/55 leading-relaxed">
              Ideal para trazer uma playlist pública na hora, sem esperar o pacote de dados do Spotify.
            </p>
          )}

          {publicPl && (
            <div className="space-y-3">
              <div className="rounded-xl bg-[#0e0e12] border border-white/[0.08] p-3.5">
                <div className="text-[16px] font-semibold text-white line-clamp-2">{publicPl.name}</div>
                <div className="mt-1 text-[12px] text-white/55 tabular-nums">
                  {publicPl.tracks.length} faixas{publicPl.owner ? ` • ${publicPl.owner}` : ''}
                </div>
                {publicPl.truncated && (
                  <p className="mt-2 text-[12px] text-amber-300/85">
                    Links públicos trazem até 100 faixas. Para playlists maiores, use o pacote .zip na aba ao lado.
                  </p>
                )}
                <div className="mt-3 max-h-40 overflow-y-auto divide-y divide-white/[0.05]">
                  {publicPl.tracks.slice(0, 12).map((t, idx) => (
                    <div key={`${t.artist}-${t.title}-${idx}`} className="py-1.5 flex items-center justify-between gap-2 text-[13px]">
                      <span className="truncate text-white/90">{t.title}</span>
                      <span className="truncate text-white/50 text-[12px] max-w-[45%]">{t.artist}</span>
                    </div>
                  ))}
                  {publicPl.tracks.length > 12 && (
                    <div className="pt-2 text-[12px] text-white/45 tabular-nums">
                      + {publicPl.tracks.length - 12} faixas
                    </div>
                  )}
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3.5 py-2.5 text-[13px] cursor-pointer">
                <span className="text-white/85">Usar os artistas desta playlist nas recomendações</span>
                <input
                  type="checkbox"
                  disabled={importing}
                  checked={boostFromLink}
                  onChange={e => setBoostFromLink(e.target.checked)}
                  className="h-4 w-4 accent-[#e50c16]"
                />
              </label>

              {importing && progress && (
                <div className="rounded-xl bg-[#0e0e12] border border-white/[0.08] p-3">
                  <div className="flex items-center justify-between text-[12px] text-white/70 tabular-nums mb-2">
                    <span>{progress.label}</span>
                    <span>{progress.done}/{progress.total}</span>
                  </div>
                  <WaveformProgress
                    label={progress.label}
                    value={progress.done}
                    max={Math.max(1, progress.total)}
                    active
                    compact
                    seed={publicPl.id}
                  />
                </div>
              )}

              <button
                type="button"
                disabled={importing}
                onClick={() => void handleImportPublicLink()}
                className="pressable w-full h-11 rounded-full bg-white text-[#0a0a0c] hover:bg-white/90 text-[14px] font-semibold disabled:opacity-40"
              >
                {importing ? 'Importando…' : 'Importar playlist'}
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 rounded-xl bg-[#e50c16]/12 border border-[#e50c16]/30 px-3.5 py-2.5 text-[13px] text-[#ff8aa0]">
          {error}
        </p>
      )}
    </dialog>
  )
}

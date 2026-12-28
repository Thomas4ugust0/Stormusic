import { useEffect, useRef, useState } from 'react'
import { thumb, type Track } from '../lib/data'
import {
  addTrackToPlaylist,
  createPlaylist,
  listPlaylists,
  playlistStats,
  toggleTrackInPlaylist,
  type UserPlaylist,
} from '../lib/playlists'
import { CheckIcon, PlaylistIcon, PlusIcon } from './Icons'

export default function AddToPlaylistModal({
  track,
  onClose,
  onChanged,
  onToast,
}: {
  track: Track
  onClose: () => void
  onChanged: () => void
  onToast: (message: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [playlists, setPlaylists] = useState<UserPlaylist[]>(() => listPlaylists())
  const [newName, setNewName] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    dialog.current?.showModal()
    return () => {
      dialog.current?.close()
      queueMicrotask(() => { if (prev?.isConnected) prev.focus() })
    }
  }, [])

  const refresh = () => {
    setPlaylists(listPlaylists())
    onChanged()
  }

  const handleCreateAndAdd = () => {
    setError('')
    try {
      const created = createPlaylist(newName)
      addTrackToPlaylist(created.id, track)
      setNewName('')
      refresh()
      onToast(`Adicionada em "${created.name}"`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível criar a playlist.')
    }
  }

  const handleToggle = (pl: UserPlaylist) => {
    setError('')
    try {
      const added = toggleTrackInPlaylist(pl.id, track)
      refresh()
      onToast(added ? `Adicionada em "${pl.name}"` : `Removida de "${pl.name}"`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar a playlist.')
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="add-playlist-title"
      onCancel={e => { e.preventDefault(); onClose() }}
      className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#141418] p-5 text-[#f5f5f7] shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="add-playlist-title" className="text-[19px] font-bold tracking-[-0.02em]">Salvar na playlist</h2>
        <button
          type="button"
          onClick={onClose}
          className="pressable h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium"
        >
          Fechar
        </button>
      </div>

      <div className="mt-3.5 flex items-center gap-3 rounded-xl bg-white/[0.05] p-2.5">
        <img src={thumb(track, 'mq')} alt="" className="w-11 h-11 rounded-lg object-cover shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium leading-snug line-clamp-1 text-white">{track.title}</div>
          <div className="text-[12px] text-white/55 truncate mt-0.5">{track.artist}</div>
        </div>
      </div>

      <div className="mt-4 flex gap-2">
        <input
          value={newName}
          onChange={e => { setNewName(e.target.value); setError('') }}
          onKeyDown={e => { if (e.key === 'Enter' && newName.trim()) handleCreateAndAdd() }}
          maxLength={80}
          placeholder="Nova playlist…"
          aria-label="Nome da nova playlist"
          className="flex-1 h-10 rounded-xl bg-[#0a0a0c] border border-white/10 px-3 text-[14px] text-white placeholder:text-white/40 outline-none focus:border-white/30"
        />
        <button
          type="button"
          disabled={!newName.trim()}
          onClick={handleCreateAndAdd}
          className="pressable h-10 px-4 rounded-xl bg-white text-[#0a0a0c] text-[13px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-35"
        >
          <PlusIcon size={15} /> Criar
        </button>
      </div>

      {error && <p role="alert" className="mt-2.5 text-[13px] text-[#ff4e6b]">{error}</p>}

      <div className="mt-4 space-y-1.5">
        {!playlists.length && (
          <p className="py-4 text-center text-[13px] text-white/50">
            Crie sua primeira playlist acima para organizar suas músicas.
          </p>
        )}
        {playlists.map(pl => {
          const stats = playlistStats(pl)
          const included = pl.items.some(i => i.track?.ytId === track.ytId)
          return (
            <button
              key={pl.id}
              type="button"
              onClick={() => handleToggle(pl)}
              className={`pressable w-full flex items-center gap-3 rounded-xl p-2.5 text-left transition-colors ${
                included ? 'bg-white/[0.1]' : 'bg-white/[0.04] hover:bg-white/[0.08]'
              }`}
            >
              <div className="w-10 h-10 rounded-lg overflow-hidden bg-[#1a1a20] shrink-0 grid place-items-center text-white/40">
                {stats.covers[0] ? (
                  <img src={thumb(stats.covers[0], 'mq')} alt="" className="w-full h-full object-cover" />
                ) : (
                  <PlaylistIcon size={18} />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[14px] font-medium truncate text-white">{pl.name}</div>
                <div className="text-[12px] text-white/50 tabular-nums">{stats.total} {stats.total === 1 ? 'faixa' : 'faixas'}</div>
              </div>
              <span
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border ${
                  included
                    ? 'bg-white border-white text-[#0a0a0c]'
                    : 'border-white/25 text-transparent'
                }`}
              >
                <CheckIcon size={13} />
              </span>
            </button>
          )
        })}
      </div>
    </dialog>
  )
}

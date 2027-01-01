import { useEffect, useRef, useState } from 'react'
import Confirm from './Confirm'
import ProfileTransfer from './ProfileTransfer'
import { downloadSummary, hasBackup, restoreTaste, safeReset } from '../lib/safety'
import { loadSpotifyTaste } from '../lib/spotifyImport'
import { pauseSpotifySync } from '../lib/spotifySync'

export default function ProfilePanel({ likes, offlineSummary, locked, onClose, onChanged, onUndo, onOpenSpotifyImport }: {
  likes: number; offlineSummary?: { count: number; bytes: number }; locked: boolean; onClose: () => void; onChanged: () => void
  onUndo: (message: string, action: () => void | Promise<void>) => void
  onOpenSpotifyImport?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const [summary, setSummary] = useState<{ count: number; bytes: number } | null>(null)
  const [error, setError] = useState('')
  const [action, setAction] = useState<'taste' | 'downloads' | 'restoreTaste' | null>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.showModal(); close.current?.focus()
    return () => { dialog.current?.close(); queueMicrotask(() => { if (previous?.isConnected) previous.focus() }) }
  }, [])
  useEffect(() => {
    let alive = true
    setSummary(null)
    downloadSummary().then(value => { if (alive) setSummary(value) }).catch(() => { if (alive) setError('Não foi possível conferir os downloads. Feche e tente novamente.') })
    return () => { alive = false }
  }, [locked])
  const displayedOffline =
    offlineSummary && (offlineSummary.count > 0 || offlineSummary.bytes > 0)
      ? offlineSummary
      : summary
  const restore = async () => {
    restoreTaste()
    onChanged()
  }
  const descriptions = {
    taste: `Serão reiniciadas ${likes} curtidas e o histórico de gosto. Preferências do perfil e áudios permanecem. Backup válido por sete dias.`,
    downloads: `Serão removidas ${summary?.count ?? 0} faixas (${((summary?.bytes ?? 0) / 1048576).toFixed(1)} MB) do navegador. Os arquivos no Termux permanecem. O espaço será liberado sem criar backups de áudio. A cópia automática ficará pausada; você pode reativá-la na Biblioteca. Curtidas permanecem.`,
    restoreTaste: 'O gosto, as curtidas e as preferências atuais serão substituídos pelo backup dos últimos sete dias.',
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="profile-title"
      onCancel={e => { e.preventDefault(); if (!action) onClose() }}
      className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-white/10 bg-[#141418] p-5 text-[#f5f5f7] shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="profile-title" className="text-[20px] font-bold tracking-[-0.02em]">Perfil</h2>
        <button ref={close} onClick={onClose} className="pressable h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium">Fechar</button>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <div className="rounded-xl bg-white/[0.05] px-3.5 py-3">
          <div className="text-[12px] text-white/50">Curtidas</div>
          <div className="mt-0.5 text-[18px] font-semibold tabular-nums">{likes}</div>
        </div>
        <div className="rounded-xl bg-white/[0.05] px-3.5 py-3">
          <div className="text-[12px] text-white/50">Offline</div>
          <div className="mt-0.5 text-[15px] font-semibold tabular-nums">
            {displayedOffline ? `${displayedOffline.count} (${(displayedOffline.bytes / 1048576).toFixed(1)} MB)` : 'Conferindo…'}
          </div>
        </div>
      </div>
      {error && <p role="alert" className="mt-3 text-[13px] text-[#ff4e6b]">{error}</p>}
      {onOpenSpotifyImport && (
        <button
          type="button"
          disabled={locked}
          onClick={() => { onClose(); onOpenSpotifyImport() }}
          className="pressable mt-4 w-full rounded-xl bg-[#1ed760]/12 hover:bg-[#1ed760]/18 border border-[#1ed760]/25 px-4 py-3 text-left disabled:opacity-40"
        >
          <div className="text-[14px] font-semibold text-[#1ed760]">
            {loadSpotifyTaste() ? 'Atualizar dados do Spotify' : 'Migrar gosto e playlists do Spotify'}
          </div>
          <div className="mt-0.5 text-[12px] text-white/65">
            Importe o pacote .zip de "Baixe seus dados" ou links de playlists públicas.
          </div>
        </button>
      )}
      <ProfileTransfer locked={locked} onImported={onChanged} />
      {locked && <p className="mb-3 text-[13px] text-amber-300">Aguarde o download ou a geração do mix terminar para alterar os dados.</p>}
      <div className="flex flex-col gap-2.5">
        <button
          disabled={locked || !hasBackup()}
          onClick={e => { trigger.current = e.currentTarget; setAction('restoreTaste') }}
          className="pressable h-11 rounded-xl bg-white/[0.08] hover:bg-white/[0.12] px-4 text-[14px] font-medium disabled:opacity-35"
        >
          Restaurar backup de gosto e curtidas
        </button>
        <h3 className="mt-4 text-[14px] font-semibold text-[#ff4e6b]">Zona de risco</h3>
        <button
          disabled={locked}
          onClick={e => { trigger.current = e.currentTarget; setAction('taste') }}
          className="pressable h-11 rounded-xl border border-[#e50c16]/50 bg-[#e50c16]/10 hover:bg-[#e50c16]/20 px-4 text-[14px] font-medium text-white disabled:opacity-35"
        >
          Reiniciar gosto e curtidas
        </button>
        <button
          disabled={locked || !summary}
          onClick={e => { trigger.current = e.currentTarget; setAction('downloads') }}
          className="pressable h-11 rounded-xl border border-[#e50c16]/50 bg-[#e50c16]/10 hover:bg-[#e50c16]/20 px-4 text-[14px] font-medium text-white disabled:opacity-35"
        >
          Limpar cópia do navegador
        </button>
      </div>
      {action && (
        <Confirm
          returnFocus={trigger.current}
          title={action.startsWith('restore') ? 'Restaurar backup' : action === 'taste' ? 'Reiniciar gosto e curtidas' : 'Limpar cópia do navegador'}
          message={descriptions[action]}
          onCancel={() => setAction(null)}
          onConfirm={async () => {
            if (locked) throw new Error('Aguarde as operações em andamento terminarem.')
            if (action === 'restoreTaste') await restore()
            else {
              if (action === 'taste') pauseSpotifySync()
              await safeReset(action, true)
              onChanged()
              if (action === 'taste') onUndo('Gosto e curtidas reiniciados', restore)
            }
            setAction(null); onClose()
          }}
        />
      )}
    </dialog>
  )
}

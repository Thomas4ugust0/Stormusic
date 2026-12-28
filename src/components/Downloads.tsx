import { clearOffline } from '../lib/offline'
import { useState } from 'react'
import Confirm from './Confirm'
import WaveformProgress from './WaveformProgress'
import { CheckCircleIcon, DownloadIcon, TrashIcon } from './Icons'
import { libraryRequest, type Library, type LibraryTrack } from '../lib/libraryClient'
import { deleteDownload, pendingDownloadDeletes } from '../lib/downloadActions'
import { isDownloadRemoved, isUnplayable } from '../lib/listeningPolicy'

export default function Downloads({ data, error, refresh, play, native = false }: { data: Library | null; error: string; refresh: () => void; play: (track: LibraryTrack, list: LibraryTrack[], index: number) => void; native?: boolean }) {
  const [removing, setRemoving] = useState<LibraryTrack | null>(null)
  const [starting, setStarting] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [message, setMessage] = useState('')
  const [mirror, setMirror] = useState(() => localStorage.getItem('ytm.mirrorPaused') !== '1')
  const summary = data?.summary
  const tracks = data?.tracks.filter(t => !isDownloadRemoved(t.id) && !isUnplayable(t.id) && t.status !== 'failed') || []
  const done = tracks.filter(t => t.status === 'done')
  const pending = pendingDownloadDeletes().length
  const totalMinutes = Math.floor(done.reduce((n, t) => n + t.duration, 0) / 60)
  const totalMb = (done.reduce((n, t) => n + t.bytes, 0) / 1048576).toFixed(0)

  return (
    <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4" aria-label="Baixadas">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Baixadas</h2>
          <p className="mt-1 text-[13px] tabular-nums text-white/60">
            {done.length} faixas • {totalMinutes} min • {totalMb} MB
          </p>
        </div>
        {summary?.running && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.07] px-2.5 py-1 text-[12px] font-medium text-white/80">
            <DownloadIcon size={13} className="text-white/65" /> Baixando
          </span>
        )}
      </div>

      {!native && (
        <label className="mt-3.5 flex items-start gap-3 rounded-xl bg-white/[0.04] p-3 text-[13px] text-white/80 cursor-pointer">
          <input
            type="checkbox"
            checked={mirror}
            className="mt-0.5 h-4 w-4 accent-[#e50c16]"
            onChange={e => {
              setMirror(e.target.checked)
              localStorage.setItem('ytm.mirrorPaused', e.target.checked ? '0' : '1')
              if (!e.target.checked) void clearOffline().then(refresh).catch(() => setMessage('Não foi possível limpar a cópia do navegador.'))
              else refresh()
            }}
          />
          <span>Manter cópia no navegador para ouvir sem o motor</span>
        </label>
      )}

      <div className="mt-3 space-y-1 text-[12px] text-white/55">
        <p>{native ? 'Mantém até 120 min offline enquanto o app está conectado.' : 'Downloads automáticos (até 40 músicas) com renovação diária.'}</p>
        {summary && !native && (
          <p className="tabular-nums">
            Próxima atualização: {summary.nextRunAt ? new Date(summary.nextRunAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'ao preparar o plano'}
            {summary.lastRunStatus ? ` • ${summary.lastRunStatus}` : ''}
          </p>
        )}
        {native && summary?.lastRunStatus && <p>{summary.lastRunStatus}</p>}
        {(summary?.minutes || 0) < 120 && <p className="text-amber-300/90">Cobertura de 120 min ainda incompleta.</p>}
        {summary && summary.pauseUntil > Date.now() && (
          <p className="text-amber-300 tabular-nums">Fonte bloqueada. Nova tentativa às {new Date(summary.pauseUntil).toLocaleTimeString('pt-BR')}.</p>
        )}
        {pending > 0 && <p role="status" className="text-amber-300">{pending} exclusão(ões) pendente(s); retomada automática.</p>}
      </div>

      {(error || message) && <p role="status" className="mt-3 rounded-xl bg-amber-500/10 px-3 py-2 text-[13px] text-amber-200">{message || error}</p>}

      {tracks.length > 0 && (
        <div role="status" className="mt-4 rounded-xl bg-white/[0.04] px-3.5 py-3">
          <div className="flex items-center justify-between text-[12px] tabular-nums text-white/70 mb-2">
            <span>{done.length} de {tracks.length} músicas baixadas</span>
            {summary?.etaSec != null && <span>~{Math.ceil(summary.etaSec / 60)} min</span>}
          </div>
          <WaveformProgress
            label="Progresso da fila"
            value={tracks.reduce((n, t) => n + (t.status === 'done' ? 100 : t.status === 'downloading' ? t.percent : 0), 0)}
            max={tracks.length * 100}
            active={!!summary?.running}
            seed="stormusic-downloads-queue"
          />
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          disabled={starting || summary?.running || (!tracks.some(t => t.status !== 'done') && !(summary?.failed || 0))}
          onClick={async () => {
            setStarting(true); setMessage('')
            try { await libraryRequest('/run', 'POST'); setMessage('Fila iniciada. Acompanhe o progresso abaixo.'); refresh() }
            catch (err) { setMessage(err instanceof Error ? err.message : 'Não foi possível iniciar os downloads.') }
            finally { setStarting(false) }
          }}
          className="pressable h-10 rounded-full bg-[#e50c16] hover:bg-[#f01923] px-4 text-[13px] font-semibold text-white disabled:opacity-35"
        >
          {starting ? 'Iniciando…' : summary?.running ? 'Baixando…' : 'Baixar agora'}
        </button>
        <button
          disabled={!tracks.length}
          onClick={() => setCleaning(true)}
          className="pressable h-10 rounded-full bg-white/[0.08] hover:bg-white/[0.13] px-4 text-[13px] font-medium text-white/85 disabled:opacity-35"
        >
          Excluir todas as baixadas
        </button>
      </div>

      {tracks.length > 0 && (
        <div className="mt-4 max-h-96 overflow-y-auto divide-y divide-white/[0.06] -mx-1 px-1">
          {tracks.map(track => (
            <div key={track.id} className="py-2.5">
              <div className="flex items-center gap-3">
                <button
                  disabled={track.status !== 'done'}
                  onClick={() => play(track, done, Math.max(0, done.findIndex(t => t.id === track.id)))}
                  aria-label={'Tocar ' + track.title}
                  className="pressable shrink-0 disabled:opacity-55"
                >
                  <img src={`https://i.ytimg.com/vi/${track.id}/hqdefault.jpg`} alt="" loading="lazy" decoding="async" className="h-11 w-11 rounded-lg object-cover bg-white/[0.06]" />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-[14px] font-medium leading-snug text-white/95">{track.title}</p>
                  <p className="truncate text-[12px] text-white/55 mt-0.5">{track.artist}</p>
                  <p className="mt-0.5 flex items-center gap-1 text-[11px] tabular-nums text-white/60">
                    {track.status === 'done' ? (
                      <><CheckCircleIcon size={12} className="text-[#1ed760]" /> Baixada</>
                    ) : track.status === 'downloading' ? (
                      `${track.percent}% • ${(track.bytes / 1048576).toFixed(1)} MB`
                    ) : track.status === 'resolving' ? (
                      'Preparando áudio…'
                    ) : track.status === 'failed' ? (
                      <span className="text-amber-300">Falhou</span>
                    ) : (
                      'Na fila'
                    )}
                  </p>
                </div>
                <button
                  aria-label={'Excluir ' + track.title}
                  onClick={() => setRemoving(track)}
                  className="pressable grid h-9 w-9 place-items-center rounded-full text-white/50 hover:bg-white/[0.08] hover:text-white disabled:opacity-30"
                >
                  <TrashIcon size={16} />
                </button>
              </div>
              {track.status === 'downloading' && (
                <div className="mt-2.5 pl-14 pr-2">
                  <WaveformProgress
                    label={'Download de ' + track.title}
                    value={track.percent}
                    max={100}
                    active
                    compact
                    seed={track.id}
                  />
                </div>
              )}
              {track.status === 'failed' && track.error && (
                <div className="mt-1.5 text-[12px] text-amber-300/90">{track.error}</div>
              )}
            </div>
          ))}
        </div>
      )}

      {cleaning && (
        <Confirm
          requireAcknowledgement={false}
          title="Excluir todas as baixadas?"
          message="Os áudios serão apagados, liberando espaço. Essas faixas não serão baixadas novamente automaticamente."
          onCancel={() => setCleaning(false)}
          onConfirm={async () => {
            let failed = false
            for (const track of tracks) { try { await deleteDownload(track.id) } catch { failed = true } }
            refresh(); setCleaning(false)
            setMessage(failed ? 'Algumas exclusões estão pendentes e serão retomadas automaticamente.' : 'Downloads excluídos.')
          }}
        />
      )}
      {removing && (
        <Confirm
          requireAcknowledgement={false}
          title="Excluir do aparelho?"
          message={`A faixa “${removing.title}” e suas cópias serão apagadas, liberando espaço. Ela não voltará aos downloads nem às filas automáticas.`}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            try { await deleteDownload(removing.id); setRemoving(null); setMessage('Faixa excluída.') }
            finally { refresh() }
          }}
        />
      )}
    </section>
  )
}

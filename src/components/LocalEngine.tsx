import { useCallback, useEffect, useState } from 'react'
import { getMode, localRequest, resolveAudio, setMode } from '../lib/stream'
import {
  channelLabel,
  checkAndroidUpdate,
  formatMegabytes,
  getAndroidInstallStatus,
  getUpdateChannel,
  setUpdateChannel,
  startAndroidInstall,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateInstallStatus,
} from '../lib/updates'
import { CheckCircleIcon, CloseIcon, DownloadIcon, RefreshIcon } from './Icons'
import WaveformProgress from './WaveformProgress'

type Health = {
  status: string
  js_runtime: string
  ytdlp_version: string | null
  state: 'idle' | 'running' | 'ok' | 'failed'
  updated_at: number | null
  message: string
  app_version?: string
  app_version_code?: number
  app_channel?: UpdateChannel
}

export default function LocalEngine() {
  const [health, setHealth] = useState<Health | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [mode, updateMode] = useState(getMode)
  const [channel, setChannel] = useState<UpdateChannel>(getUpdateChannel)

  const check = async () => {
    try { const h = await (await localRequest('/health', {}, 15000)).json(); setHealth(h); setError(''); return h as Health }
    catch (e) { setError(String(e instanceof Error ? e.message : e)); return null }
  }
  useEffect(() => { void check() }, [])
  useEffect(() => {
    if (health?.state !== 'running' || busy) return
    const timer = setInterval(() => void check(), 2000)
    return () => clearInterval(timer)
  }, [health?.state, busy])

  const toggleChannel = () => {
    const next: UpdateChannel = channel === 'beta' ? 'stable' : 'beta'
    setUpdateChannel(next)
    setChannel(next)
  }

  const update = async (target: 'app' | 'ytdlp') => {
    const endpoint = target === 'app' && channel === 'beta' ? 'app-beta' : target
    if (target === 'app' && !confirm(`Atualizar o Stormusic (${channelLabel(channel)})? A reprodução será interrompida e o app será recarregado.`)) return
    setBusy(true); setError('')
    const old = health?.ytdlp_version
    try {
      await localRequest('/api/admin/update-' + endpoint, { method: 'POST', headers: { 'X-Stormusic': '1' } }, 15000)
      setMessage('Atualização em andamento…')
      const deadline = Date.now() + 660000
      let restartDeadline = 0
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000))
        const h = await check()
        if (!h) {
          if (target === 'app') { restartDeadline ||= Date.now() + 30000; if (Date.now() > restartDeadline) throw new Error('Servidor não voltou. Toque no atalho Stormusic e tente novamente.') }
          continue
        }
        if (h.state === 'failed') throw new Error(h.message)
        if (h.state === 'running') continue
        if (target === 'app') {
          await new Promise((r) => setTimeout(r, 2000))
          const ready = await check(); if (!ready) continue
          const registration = await navigator.serviceWorker?.getRegistration()
          await registration?.update()
          const worker = registration?.installing || registration?.waiting
          if (worker && worker.state !== 'activated') await new Promise<void>((resolve, reject) => {
            const finish = () => {
              if (worker.state === 'activated') { clearTimeout(timer); worker.removeEventListener('statechange', finish); resolve() }
              else if (worker.state === 'redundant') { clearTimeout(timer); worker.removeEventListener('statechange', finish); reject(new Error('Falha ao instalar a nova interface. Feche e abra o app.')) }
            }
            const timer = setTimeout(() => { worker.removeEventListener('statechange', finish); reject(new Error('A nova interface ainda está sendo instalada. Feche e abra o app.')) }, 15000)
            worker.addEventListener('statechange', finish); finish()
          })
          location.reload(); return
        }
        setMessage(`yt-dlp ${old || '-'} → ${h.ytdlp_version || '-'}. ${h.message}`); return
      }
      throw new Error('A atualização está demorando. Consulte o status novamente.')
    } catch (e) { setMessage(''); setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  const button = 'pressable h-9 px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[13px] font-medium disabled:opacity-35'
  return (
    <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-3 text-[14px]">
      <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Motor local</h2>
      <p className="text-[14px] text-white/85">
        {health ? `${health.status === 'ok' ? 'Disponível' : 'Precisa de instalação'} • yt-dlp ${health.ytdlp_version || 'ausente'}` : 'Verificando servidor…'}
      </p>
      {health && (
        <p className="text-[12px] text-white/55 tabular-nums">
          {health.js_runtime} • última atualização: {health.updated_at ? new Date(health.updated_at).toLocaleString('pt-BR') : 'ainda não registrada'}
        </p>
      )}
      {health?.updated_at && Date.now() - health.updated_at > 14 * 86400000 ? <p className="text-[13px] text-amber-300">yt-dlp sem atualização há mais de 14 dias.</p> : null}

      <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3.5 py-3">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-white/90">Atualizações Beta</div>
          <div className="text-[12px] text-white/55 mt-0.5">
            {channel === 'beta' ? 'Recebe novidades da branch beta' : 'Apenas versões consolidadas'}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={channel === 'beta'}
          aria-label="Receber atualizações Beta"
          onClick={toggleChannel}
          className="toggle-switch shrink-0"
        />
      </div>

      {(message || health?.message) && <p role="status" className="text-[13px] text-white/75">{message || health?.message}</p>}
      {error && <p role="alert" className="text-[13px] text-amber-300">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} onClick={() => void check()}>Tentar de novo</button>
        <button
          className={button}
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try { const r = await resolveAudio('9bZkp7q19f0', 0, true); setMessage(`Faixa resolvida • ${r.source} (${Math.round(r.duration || 0)} s)`); setError('') }
            catch (e) { setError(e instanceof Error ? e.message : String(e)) }
            finally { setBusy(false) }
          }}
        >
          Testar com uma faixa
        </button>
        <button className={button} disabled={busy || health?.state === 'running'} onClick={() => void update('ytdlp')}>Atualizar yt-dlp</button>
        <button className={button} disabled={busy || health?.state === 'running'} onClick={() => void update('app')}>Atualizar app</button>
      </div>
      <details className="pt-1">
        <summary className="cursor-pointer text-[13px] text-white/60 select-none">Avançado</summary>
        <label className="mt-3 flex items-center justify-between gap-2 text-[13px]">
          <span>Modo</span>
          <select
            className="rounded-lg bg-[#1a1a20] border border-white/10 px-2.5 py-1.5 text-[13px]"
            value={mode}
            onChange={(e) => { const v = e.target.value as 'local' | 'audioflow'; setMode(v); updateMode(v); location.reload() }}
          >
            <option value="local">Local (este celular)</option>
            <option value="audioflow">AudioFlow (legado)</option>
          </select>
        </label>
      </details>
    </section>
  )
}

function PatchNotesList({ notes }: { notes: string[] }) {
  if (!notes.length) return null
  return (
    <ul className="space-y-1.5 text-[13px] leading-relaxed text-white/80">
      {notes.map((line, index) => (
        <li key={index} className="flex items-start gap-2.5">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-white/45" aria-hidden="true" />
          <span className="min-w-0 break-words">{line}</span>
        </li>
      ))}
    </ul>
  )
}

export function UpdateSheet({
  update,
  installState,
  onInstall,
  onClose,
}: {
  update: UpdateCheckResult
  installState: UpdateInstallStatus | null
  onInstall: () => void
  onClose: () => void
}) {
  const remote = update.remote
  if (!remote) return null
  const active = installState?.state === 'downloading' || installState?.state === 'verifying'
  const switchingBack = update.installedChannel === 'beta' && update.channel === 'stable'
  const ctaLabel = active
    ? (installState.state === 'verifying' ? 'Verificando…' : 'Baixando…')
    : installState?.state === 'permission_required'
      ? 'Permitir e instalar'
      : installState?.state === 'ready'
        ? 'Abrir instalador'
        : switchingBack
          ? 'Voltar para Estável'
          : 'Atualizar agora'

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Atualização Stormusic ${remote.version}`}
      className="absolute inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-3"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] rounded-2xl bg-[#121216] border border-white/[0.09] p-4 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-white line-clamp-2">
              {remote.title || `Stormusic ${remote.version}`}
            </h2>
            <p className="mt-1 text-[12px] tabular-nums text-white/55">
              v{update.installedVersion} para v{remote.version} • {channelLabel(remote.channel)}
              {remote.apkSize ? ` • ${formatMegabytes(remote.apkSize)}` : ''}
            </p>
          </div>
          <button
            type="button"
            aria-label="Fechar novidades"
            onClick={onClose}
            className="pressable grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/[0.07] text-white/75 hover:bg-white/[0.14]"
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="max-h-60 overflow-y-auto rounded-xl bg-[#18181f] border border-white/[0.06] p-3.5 space-y-2">
          <div className="text-[12px] font-medium text-white/55">Novidades desta versão</div>
          {remote.notes.length ? (
            <PatchNotesList notes={remote.notes} />
          ) : (
            <p className="text-[13px] text-white/70">Melhorias de estabilidade e desempenho no player de áudio.</p>
          )}
        </div>

        {active && installState && (
          <div className="space-y-2 rounded-xl bg-white/[0.04] p-3">
            <div className="flex items-center justify-between text-[12px] tabular-nums text-white/75">
              <span>{installState.state === 'verifying' ? 'Verificando integridade…' : 'Baixando atualização…'}</span>
              <span>
                {installState.percent}%
                {installState.total > 0 ? ` • ${formatMegabytes(installState.bytes)} / ${formatMegabytes(installState.total)}` : ''}
              </span>
            </div>
            <WaveformProgress
              label="Progresso da atualização"
              value={installState.percent}
              max={100}
              active
              compact
              seed={`update-${remote.version}`}
            />
          </div>
        )}

        {installState?.message && !active && (
          <p role="status" className={`text-[13px] ${installState.state === 'error' ? 'text-amber-300' : 'text-white/75'}`}>
            {installState.message}
          </p>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="pressable h-10 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium text-white/85"
          >
            Depois
          </button>
          <button
            type="button"
            disabled={active}
            onClick={onInstall}
            className="pressable h-10 rounded-full bg-[#e50c16] hover:bg-[#f01923] px-5 text-[13px] font-semibold text-white inline-flex items-center gap-2 disabled:opacity-45"
          >
            <DownloadIcon size={15} /> {ctaLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function AndroidUpdates({
  updateCheck,
  checking,
  checkError,
  installState,
  onCheck,
  onInstall,
  onOpenProfile,
}: {
  updateCheck?: UpdateCheckResult | null
  checking?: boolean
  checkError?: string
  installState?: UpdateInstallStatus | null
  onCheck?: (channel?: UpdateChannel) => void
  onInstall?: () => void
  onOpenProfile?: () => void
}) {
  const [health, setHealth] = useState<Health | null>(null)
  const [channel, setChannel] = useState<UpdateChannel>(getUpdateChannel)
  const [localCheck, setLocalCheck] = useState<UpdateCheckResult | null>(null)
  const [localChecking, setLocalChecking] = useState(false)
  const [localError, setLocalError] = useState('')
  const [localInstall, setLocalInstall] = useState<UpdateInstallStatus | null>(null)

  const effectiveCheck = updateCheck !== undefined ? updateCheck : localCheck
  const isChecking = checking !== undefined ? checking : localChecking
  const errorText = checkError !== undefined ? checkError : localError
  const install = installState !== undefined ? installState : localInstall

  useEffect(() => {
    let active = true
    void localRequest('/health', {}, 15000).then(response => response.json()).then(value => {
      if (active) setHealth(value)
    }).catch(() => {})
    const onChannel = (event: Event) => {
      const next = (event as CustomEvent<UpdateChannel>).detail
      if (next === 'beta' || next === 'stable') setChannel(next)
    }
    window.addEventListener('stormusic-update-channel', onChannel)
    return () => { active = false; window.removeEventListener('stormusic-update-channel', onChannel) }
  }, [])

  const runCheck = useCallback(async (targetChannel = channel) => {
    if (onCheck) { onCheck(targetChannel); return }
    setLocalChecking(true); setLocalError('')
    try { setLocalCheck(await checkAndroidUpdate(targetChannel)) }
    catch (err) { setLocalError(err instanceof Error ? err.message : 'Não foi possível verificar atualizações.') }
    finally { setLocalChecking(false) }
  }, [channel, onCheck])

  const runInstall = useCallback(async () => {
    if (onInstall) { onInstall(); return }
    if (!effectiveCheck?.remote) return
    try {
      const started = await startAndroidInstall(effectiveCheck.remote)
      setLocalInstall(started)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Não foi possível iniciar a atualização.')
    }
  }, [effectiveCheck, onInstall])

  useEffect(() => {
    if (installState !== undefined) return
    if (localInstall?.state !== 'downloading' && localInstall?.state !== 'verifying') return
    const timer = setInterval(() => {
      void getAndroidInstallStatus().then(setLocalInstall).catch(() => {})
    }, 600)
    return () => clearInterval(timer)
  }, [installState, localInstall?.state])

  const toggleBeta = () => {
    const next: UpdateChannel = channel === 'beta' ? 'stable' : 'beta'
    setUpdateChannel(next)
    setChannel(next)
    if (navigator.onLine) void runCheck(next)
  }

  const installedChannel: UpdateChannel = health?.app_channel || effectiveCheck?.installedChannel || 'stable'
  const remote = effectiveCheck?.remote
  const activeDownload = install?.state === 'downloading' || install?.state === 'verifying'
  const switchingBack = installedChannel === 'beta' && channel === 'stable'

  return (
    <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-3.5 text-[14px]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Atualizações do Android</h2>
          {health?.app_version && (
            <p className="mt-1 text-[13px] tabular-nums text-white/65">
              Stormusic {health.app_version}
              {health.app_version_code ? ` (${health.app_version_code})` : ''} • {channelLabel(installedChannel)}
              {health.ytdlp_version ? ` • yt-dlp ${health.ytdlp_version}` : ''}
            </p>
          )}
        </div>
      </div>

      {/* Channel opt-in / opt-out switch */}
      <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3.5 py-3">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-white/95">Receber atualizações Beta</div>
          <div className="text-[12px] text-white/55 mt-0.5">
            {channel === 'beta'
              ? 'Testa recursos novos antes da versão estável'
              : 'Recebe apenas atualizações consolidadas'}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={channel === 'beta'}
          aria-label="Receber atualizações Beta"
          onClick={toggleBeta}
          className="toggle-switch shrink-0"
        />
      </div>

      {/* Available update + Patch Notes */}
      {effectiveCheck?.status === 'available' && remote && (
        <div className="rounded-xl bg-[#18181f] border border-white/[0.08] p-3.5 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-[15px] font-semibold text-white line-clamp-2">
              {remote.title || `Stormusic ${remote.version}`}
            </div>
            <span className="shrink-0 text-[12px] tabular-nums text-white/55">
              v{remote.version} • {channelLabel(remote.channel)}
            </span>
          </div>

          {remote.notes.length > 0 && <PatchNotesList notes={remote.notes} />}

          {activeDownload && install && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[12px] tabular-nums text-white/70">
                <span>{install.state === 'verifying' ? 'Verificando pacote…' : 'Baixando APK…'}</span>
                <span>
                  {install.percent}%
                  {install.total > 0 ? ` • ${formatMegabytes(install.bytes)} / ${formatMegabytes(install.total)}` : ''}
                </span>
              </div>
              <WaveformProgress
                label="Download da atualização"
                value={install.percent}
                max={100}
                active
                compact
                seed={`android-update-${remote.version}`}
              />
            </div>
          )}

          {install?.message && !activeDownload && (
            <p role="status" className={`text-[12px] ${install.state === 'error' ? 'text-amber-300' : 'text-white/70'}`}>
              {install.message}
            </p>
          )}

          <button
            type="button"
            disabled={activeDownload}
            onClick={() => void runInstall()}
            className="pressable h-10 w-full rounded-full bg-[#e50c16] hover:bg-[#f01923] px-4 text-[13px] font-semibold text-white inline-flex items-center justify-center gap-2 disabled:opacity-45"
          >
            <DownloadIcon size={15} />
            {activeDownload
              ? (install?.state === 'verifying' ? 'Verificando…' : 'Baixando…')
              : install?.state === 'permission_required'
                ? 'Permitir e instalar'
                : install?.state === 'ready'
                  ? 'Abrir instalador'
                  : switchingBack
                    ? `Voltar para Estável (v${remote.version})`
                    : `Atualizar para v${remote.version}`}
          </button>
        </div>
      )}

      {/* Opt-out from Beta when Android OS blocks lower versionCode downgrade */}
      {effectiveCheck?.status === 'downgrade_pending' && (
        <div className="rounded-xl bg-white/[0.04] border border-white/[0.06] p-3.5 space-y-2.5 text-[13px] text-white/75">
          <p className="leading-relaxed">
            Canal Estável ativo. Como o Android bloqueia instalar uma versão anterior por cima da atual, você sairá do Beta automaticamente na próxima versão estável.
          </p>
          <div className="flex flex-wrap gap-2">
            {onOpenProfile && (
              <button
                type="button"
                onClick={onOpenProfile}
                className="pressable h-8 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-3.5 text-[12px] font-medium text-white/90"
              >
                Exportar perfil
              </button>
            )}
            {remote?.apkUrl && (
              <a
                href={remote.apkUrl}
                className="pressable inline-flex h-8 items-center rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-3.5 text-[12px] font-medium text-white/90"
              >
                Baixar APK estável
              </a>
            )}
          </div>
        </div>
      )}

      {/* Up to date */}
      {effectiveCheck?.status === 'up_to_date' && (
        <div className="space-y-2">
          <p className="flex items-center gap-1.5 text-[13px] text-white/75">
            <CheckCircleIcon size={14} className="text-[#1ed760] shrink-0" />
            <span>Você está na versão mais recente ({channelLabel(channel)}).</span>
          </p>
          {remote && remote.notes.length > 0 && (
            <details className="rounded-xl bg-white/[0.03] px-3 py-2">
              <summary className="cursor-pointer text-[12px] font-medium text-white/60 select-none">
                Notas da versão {remote.version}
              </summary>
              <div className="mt-2">
                <PatchNotesList notes={remote.notes} />
              </div>
            </details>
          )}
        </div>
      )}

      {errorText && <p role="status" className="text-[12px] text-amber-300">{errorText}</p>}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <button
          type="button"
          disabled={isChecking || activeDownload || !navigator.onLine}
          onClick={() => void runCheck(channel)}
          className="pressable h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
        >
          <RefreshIcon size={14} className={isChecking ? 'animate-spin' : ''} />
          {isChecking ? 'Verificando…' : 'Verificar agora'}
        </button>
        <a
          className="pressable inline-flex h-9 items-center rounded-full bg-white/[0.06] hover:bg-white/[0.12] px-4 text-[13px] font-medium text-white/80"
          href="https://github.com/Thomas4ugust0/Stormusic/releases"
        >
          Ver versões no GitHub
        </a>
      </div>
    </section>
  )
}

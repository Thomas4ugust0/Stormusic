import { useEffect, useState } from 'react'
import { CheckCircleIcon, DownloadIcon, ExpandIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon, RefreshIcon, VolumeIcon, VolumeMuteIcon } from './Icons'
import WaveformProgress from './WaveformProgress'
import { trackAmbient } from '../lib/artworkColor'
import { fmt, thumb, type Track } from '../lib/data'
import {
  channelLabel,
  formatMegabytes,
  getUpdateChannel,
  setUpdateChannel,
  type RemoteRelease,
  type UpdateChannel,
  type UpdateCheckResult,
  type UpdateInstallStatus,
} from '../lib/updates'

export type DesktopAppInfo = { version: string; versionCode: number; channel: UpdateChannel }

declare global {
  interface Window {
    stormusicDesktop?: {
      setCompact: (compact: boolean) => Promise<boolean>
      getAppInfo?: () => Promise<DesktopAppInfo | null>
      checkUpdate?: (channel: UpdateChannel) => Promise<UpdateCheckResult>
      installUpdate?: (remote: RemoteRelease) => Promise<UpdateInstallStatus>
      getUpdateStatus?: () => Promise<UpdateInstallStatus | null>
    }
  }
}

type Props = {
  track?: Track
  time: number
  duration: number
  wantsPlay: boolean
  message: string
  volume: number
  onVolumeChange: (volume: number) => void
  onExpand: () => void
  onStart: () => void
  onPrevious: () => void
  onToggle: () => void
  onNext: () => void
  onSeek: (position: number) => void
}

export default function DesktopPlayer({ track, time, duration, wantsPlay, message, volume, onVolumeChange, onExpand, onStart, onPrevious, onToggle, onNext, onSeek }: Props) {
  const ambient = trackAmbient(track)
  const pct = duration ? Math.min(100, (time / duration) * 100) : 0
  const button = 'pressable grid size-9 shrink-0 place-items-center rounded-full text-white/85 hover:bg-white/12 hover:text-white'
  return (
    <main
      aria-label="Widget do Stormusic"
      className="flex h-full flex-col justify-center gap-2.5 overflow-auto px-4 py-2.5 text-[#f5f5f7]"
      style={{ background: `linear-gradient(155deg, ${ambient.top} 0%, ${ambient.mid} 55%, #0a0a0c 100%)` }}
    >
      <div className="flex items-center gap-3">
        <img src={track ? thumb(track, 'mq') : '/stormusic-icon-192.png'} className="size-12 shrink-0 rounded-lg object-cover shadow-md" alt="" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px] font-semibold" title={track?.title}>{track?.title || 'Stormusic'}</div>
          <div className="truncate text-[12px] text-white/65" title={track?.artist}>{track?.artist || 'Nenhuma faixa selecionada'}</div>
        </div>
        <button type="button" className={button} onClick={onExpand} aria-label="Voltar ao app" title="Voltar ao app" autoFocus>
          <ExpandIcon size={17} />
        </button>
      </div>
      {track ? (
        <div className="flex items-center gap-2">
          <button type="button" className={button} onClick={onPrevious} aria-label="Faixa anterior" title="Faixa anterior"><PrevIcon size={18} /></button>
          <button
            type="button"
            className="pressable grid size-10 shrink-0 place-items-center rounded-full bg-white text-[#0a0a0c] hover:scale-[1.03]"
            onClick={onToggle}
            aria-label={wantsPlay ? 'Pausar' : 'Reproduzir'}
            title={wantsPlay ? 'Pausar' : 'Reproduzir'}
          >
            {wantsPlay ? <PauseIcon size={19} /> : <PlayIcon size={19} className="ml-0.5" />}
          </button>
          <button type="button" className={button} onClick={onNext} aria-label="Próxima faixa" title="Próxima faixa"><NextIcon size={18} /></button>
          <span className="ml-1 text-[11px] tabular-nums text-white/65">{fmt(time)}</span>
          <input
            aria-label="Posição da faixa"
            aria-valuetext={fmt(time)}
            className="seek-slider min-w-12 flex-1 disabled:opacity-40"
            style={{ ['--p' as string]: pct + '%' }}
            type="range"
            min={0}
            max={duration || 1}
            step={0.5}
            value={Math.min(time, duration)}
            disabled={!duration}
            onChange={event => onSeek(Number(event.target.value))}
          />
          <span className="text-[11px] tabular-nums text-white/65">{fmt(duration)}</span>
        </div>
      ) : (
        <button type="button" onClick={onStart} className="pressable flex h-9 w-fit items-center gap-2 rounded-full bg-white px-4 text-[13px] font-semibold text-[#0a0a0c]">
          <PlayIcon size={15} /> Tocar Supermix
        </button>
      )}
      <div className="flex min-h-6 items-center gap-3">
        <DesktopVolume value={volume} onChange={onVolumeChange} />
        {message && <p role="status" className="min-w-0 truncate text-[12px] text-white/75" title={message}>{message}</p>}
      </div>
    </main>
  )
}

export function DesktopVolume({ value, onChange }: { value: number; onChange: (volume: number) => void }) {
  const Icon = value === 0 ? VolumeMuteIcon : VolumeIcon
  return (
    <label className="flex shrink-0 items-center gap-2 text-[12px] text-white/75">
      <Icon size={16} />
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        aria-label="Volume"
        aria-valuetext={`${value}%`}
        style={{ ['--p' as string]: value + '%' }}
        className="seek-slider h-5 w-24"
        onChange={event => onChange(event.currentTarget.valueAsNumber)}
      />
      <span aria-hidden="true" className="w-8 text-right tabular-nums">{value}%</span>
    </label>
  )
}

export function DesktopUpdates({
  updateCheck,
  checking,
  checkError,
  installState,
  onCheck,
  onInstall,
}: {
  updateCheck?: UpdateCheckResult | null
  checking?: boolean
  checkError?: string
  installState?: UpdateInstallStatus | null
  onCheck?: (channel?: UpdateChannel) => void
  onInstall?: () => void
}) {
  const [info, setInfo] = useState<DesktopAppInfo | null>(null)
  const [channel, setChannel] = useState<UpdateChannel>(getUpdateChannel)

  useEffect(() => {
    let active = true
    void window.stormusicDesktop?.getAppInfo?.().then(value => {
      if (active && value) setInfo(value)
    }).catch(() => {})
    const onChannel = (event: Event) => {
      const next = (event as CustomEvent<UpdateChannel>).detail
      if (next === 'beta' || next === 'stable') setChannel(next)
    }
    window.addEventListener('stormusic-update-channel', onChannel)
    return () => { active = false; window.removeEventListener('stormusic-update-channel', onChannel) }
  }, [])

  const toggleBeta = () => {
    const next: UpdateChannel = channel === 'beta' ? 'stable' : 'beta'
    setUpdateChannel(next)
    setChannel(next)
    if (navigator.onLine) onCheck?.(next)
  }

  const installedChannel: UpdateChannel = info?.channel || updateCheck?.installedChannel || 'stable'
  const installedVersion = info?.version || updateCheck?.installedVersion
  const remote = updateCheck?.remote
  const activeDownload = installState?.state === 'downloading' || installState?.state === 'verifying'
  const switchingBack = installedChannel === 'beta' && channel === 'stable'

  return (
    <section className="mt-4 space-y-3.5 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 text-[14px]">
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Atualizações do Windows</h2>
        {installedVersion && (
          <p className="mt-1 text-[13px] tabular-nums text-white/65">
            Stormusic {installedVersion} • {channelLabel(installedChannel)}
          </p>
        )}
      </div>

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

      {updateCheck?.status === 'available' && remote && (
        <div className="rounded-xl bg-[#18181f] border border-white/[0.08] p-3.5 space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <div className="text-[15px] font-semibold text-white line-clamp-2">
              {remote.title || `Stormusic ${remote.version}`}
            </div>
            <span className="shrink-0 text-[12px] tabular-nums text-white/55">
              v{remote.version} • {channelLabel(remote.channel)}
            </span>
          </div>

          {remote.notes.length > 0 && (
            <ul className="space-y-1.5 text-[13px] leading-relaxed text-white/80">
              {remote.notes.map((line, index) => (
                <li key={index} className="flex items-start gap-2.5">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-white/45" aria-hidden="true" />
                  <span className="min-w-0 break-words">{line}</span>
                </li>
              ))}
            </ul>
          )}

          {activeDownload && installState && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[12px] tabular-nums text-white/70">
                <span>{installState.state === 'verifying' ? 'Verificando pacote…' : 'Baixando atualização…'}</span>
                <span>
                  {installState.percent}%
                  {installState.total > 0 ? ` • ${formatMegabytes(installState.bytes)} / ${formatMegabytes(installState.total)}` : ''}
                </span>
              </div>
              <WaveformProgress
                label="Download da atualização"
                value={installState.percent}
                max={100}
                active
                compact
                seed={`desktop-update-${remote.version}`}
              />
            </div>
          )}

          {installState?.message && !activeDownload && (
            <p role="status" className={`text-[12px] ${installState.state === 'error' ? 'text-amber-300' : 'text-white/70'}`}>
              {installState.message}
            </p>
          )}

          <button
            type="button"
            disabled={activeDownload}
            onClick={() => onInstall?.()}
            className="pressable h-10 w-full rounded-full bg-[#e50c16] hover:bg-[#f01923] px-4 text-[13px] font-semibold text-white inline-flex items-center justify-center gap-2 disabled:opacity-45"
          >
            <DownloadIcon size={15} />
            {activeDownload
              ? (installState?.state === 'verifying' ? 'Verificando…' : 'Baixando…')
              : switchingBack
                ? `Voltar para Estável (v${remote.version})`
                : `Atualizar para v${remote.version}`}
          </button>
        </div>
      )}

      {updateCheck?.status === 'up_to_date' && (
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
              <ul className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-white/80">
                {remote.notes.map((line, index) => (
                  <li key={index} className="flex items-start gap-2.5">
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-white/45" aria-hidden="true" />
                    <span className="min-w-0 break-words">{line}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {checkError && <p role="status" className="text-[12px] text-amber-300">{checkError}</p>}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {onCheck && (
          <button
            type="button"
            disabled={checking || activeDownload || !navigator.onLine}
            onClick={() => onCheck(channel)}
            className="pressable h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
          >
            <RefreshIcon size={14} className={checking ? 'animate-spin' : ''} />
            {checking ? 'Verificando…' : 'Verificar agora'}
          </button>
        )}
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

import { ExpandIcon, NextIcon, PauseIcon, PlayIcon, PrevIcon, VolumeIcon, VolumeMuteIcon } from './Icons'
import { trackAmbient } from '../lib/artworkColor'
import { fmt, thumb, type Track } from '../lib/data'

declare global {
  interface Window {
    stormusicDesktop?: { setCompact: (compact: boolean) => Promise<boolean> }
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

export function DesktopUpdates() {
  return (
    <section className="mt-4 space-y-2.5 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 text-[14px]">
      <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Atualizações do Windows</h2>
      <p className="text-[13px] leading-relaxed text-white/60">Feche o Stormusic antes de abrir uma nova versão do executável. Seu perfil e sua biblioteca ficam no PC.</p>
      <a className="pressable inline-flex h-9 items-center rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium" href="https://github.com/Thomas4ugust0/Stormusic/releases">Ver versões no GitHub</a>
    </section>
  )
}

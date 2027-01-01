import { useEffect, useRef, useState } from 'react'
import {
  EQ_PRESETS,
  type AudioSettings,
  type CanonicalEqPreset,
  type LoudnessMode,
  type NormalizedAudioSettings,
} from '../lib/audioEffects'
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CloseIcon, InfoIcon } from './Icons'

const VOLUME_MODES: { id: LoudnessMode; label: string }[] = [
  { id: 'off', label: 'Original' },
  { id: 'quiet', label: 'Suave' },
  { id: 'normal', label: 'Normal' },
  { id: 'loud', label: 'Alto' },
]

const SOUND_STYLES: { id: CanonicalEqPreset; label: string }[] = [
  { id: 'puro', label: 'Natural' },
  { id: 'estudio', label: 'Estúdio' },
  { id: 'graves', label: 'Mais graves' },
  { id: 'voz', label: 'Mais voz' },
  { id: 'brilho', label: 'Mais brilho' },
  { id: 'acustico', label: 'Acústico' },
  { id: 'carro', label: 'Carro' },
  { id: 'personalizado', label: 'Personalizado' },
]

const INFO_SLIDES = [
  {
    id: 'volume',
    tab: 'Volume',
    title: 'Volume entre músicas',
    intro: 'Equilibra a diferença de volume entre faixas antigas e recentes sem distorcer o som.',
    items: [
      { name: 'Original', text: 'Toca cada música no volume exato em que foi gravada no estúdio, sem nivelar.' },
      { name: 'Suave', text: 'Volume mais baixo e relaxado, ótimo para ouvir à noite sem cansar.' },
      { name: 'Normal', text: 'Equilíbrio natural entre todas as músicas. Recomendado para o dia a dia.' },
      { name: 'Alto', text: 'Mais força e presença em ambientes barulhentos, mantendo o som limpo.' },
    ],
  },
  {
    id: 'style',
    tab: 'Estilo',
    title: 'Estilo de som',
    intro: 'Ajusta o equilíbrio entre graves, vozes e agudos com proteção automática contra distorção.',
    items: [
      { name: 'Natural', text: 'Som puro, sem nenhuma alteração.' },
      { name: 'Estúdio', text: 'Toque sutil de profundidade e nitidez nos detalhes.' },
      { name: 'Mais graves', text: 'Mais peso e batida mantendo a voz limpa.' },
      { name: 'Mais voz', text: 'Destaca o vocal e a melodia principal.' },
      { name: 'Mais brilho', text: 'Abre agudos e pratos; ideal para fones mais fechados.' },
      { name: 'Acústico', text: 'Realça violão, piano, cordas e calor da voz.' },
      { name: 'Carro', text: 'Compensa o ruído da estrada e a acústica da cabine.' },
      { name: 'Personalizado', text: 'Ajuste livre de Graves, Voz e Agudos ao seu gosto.' },
    ],
  },
  {
    id: 'headphones',
    tab: 'Fones',
    title: 'Som aberto nos fones',
    intro: 'Cria uma sensação mais natural e espaçosa quando você ouve música com fones de ouvido.',
    items: [
      {
        name: 'Como funciona',
        text: 'Em caixas de som, os dois ouvidos escutam um pouco de cada lado. No fone, o isolamento total pode dar sensação de som preso dentro da cabeça.',
      },
      {
        name: 'O que muda',
        text: 'Aplica uma mistura sutil nos graves mantendo os detalhes estéreo separados, reduzindo o cansaço em sessões longas.',
      },
      {
        name: 'Quando desligar',
        text: 'No alto-falante do celular ou no carro, o ideal é deixar esta opção desativada.',
      },
    ],
  },
] as const

// Maps three intuitive user sliders (Graves, Voz, Agudos) onto the 10-band studio EQ curve.
const clampTone = (value: number) => Math.round(Math.max(-6, Math.min(6, value)) * 2) / 2
const average = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length

function readToneControls(bands: readonly number[]) {
  return {
    bass: clampTone(average([bands[0] ?? 0, bands[1] ?? 0, bands[2] ?? 0])),
    mid: clampTone(average([bands[4] ?? 0, bands[5] ?? 0, bands[6] ?? 0])),
    treble: clampTone(average([bands[7] ?? 0, bands[8] ?? 0, bands[9] ?? 0])),
  }
}

function buildBandsFromTone(bass: number, mid: number, treble: number): number[] {
  const b = clampTone(bass)
  const m = clampTone(mid)
  const t = clampTone(treble)
  const step = (v: number) => Math.round(v * 2) / 2
  return [
    step(b * 1.1),
    step(b),
    step(b * 0.7),
    step(b * 0.25 + m * 0.35),
    step(m * 0.75),
    step(m),
    step(m * 0.85 + t * 0.2),
    step(t * 0.75),
    step(t),
    step(t * 0.9),
  ]
}

function AudioInfoModal({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [slide, setSlide] = useState(0)
  const [dragX, setDragX] = useState(0)
  const touchStart = useRef<{ x: number; y: number; locked: 'x' | 'y' | null } | null>(null)
  const total = INFO_SLIDES.length

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    dialog.current?.showModal()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') setSlide(s => Math.min(total - 1, s + 1))
      else if (event.key === 'ArrowLeft') setSlide(s => Math.max(0, s - 1))
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      dialog.current?.close()
      queueMicrotask(() => { if (prev?.isConnected) prev.focus() })
    }
  }, [total])

  const onTouchStart = (event: React.TouchEvent) => {
    const t = event.touches[0]
    if (!t) return
    touchStart.current = { x: t.clientX, y: t.clientY, locked: null }
    setDragX(0)
  }

  const onTouchMove = (event: React.TouchEvent) => {
    const start = touchStart.current
    const t = event.touches[0]
    if (!start || !t) return
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (!start.locked) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 10) return
      // Strongly favor native vertical scrolling unless the gesture is clearly horizontal.
      start.locked = Math.abs(dx) > Math.abs(dy) * 1.4 ? 'x' : 'y'
    }
    if (start.locked === 'x') {
      const resisted = (slide === 0 && dx > 0) || (slide === total - 1 && dx < 0) ? dx * 0.25 : dx
      setDragX(resisted)
    }
  }

  const onTouchEnd = () => {
    const start = touchStart.current
    touchStart.current = null
    if (start?.locked === 'x') {
      if (dragX <= -48 && slide < total - 1) setSlide(s => s + 1)
      else if (dragX >= 48 && slide > 0) setSlide(s => s - 1)
    }
    setDragX(0)
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="audio-info-title"
      onCancel={e => { e.preventDefault(); onClose() }}
      onClick={e => { if (e.target === dialog.current) onClose() }}
      className="modal-enter m-auto max-h-[86dvh] w-[calc(100%-2rem)] max-w-md overflow-hidden rounded-2xl border border-white/10 bg-[#141418] p-0 text-[#f5f5f7] shadow-2xl"
    >
      <div className="flex flex-col max-h-[86dvh]">
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3">
          <h2 id="audio-info-title" className="text-[18px] font-semibold tracking-[-0.015em] text-white">
            Ajustes de som
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="pressable grid size-8 place-items-center rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-white/80 hover:text-white"
          >
            <CloseIcon size={16} />
          </button>
        </div>

        {/* Sliding 3-section tab bar */}
        <div className="px-5 pb-3">
          <div className="relative grid grid-cols-3 rounded-xl bg-white/[0.05] p-1" role="tablist" aria-label="Seções de som">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/3)] rounded-lg bg-white transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
              style={{ transform: `translateX(${slide * 100}%)` }}
            />
            {INFO_SLIDES.map((item, idx) => {
              const active = slide === idx
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSlide(idx)}
                  className={`relative z-10 h-8 rounded-lg px-2 text-[12.5px] whitespace-nowrap transition-colors duration-200 ${
                    active ? 'text-[#0a0a0c] font-semibold' : 'text-white/70 hover:text-white'
                  }`}
                >
                  {item.tab}
                </button>
              )
            })}
          </div>
        </div>

        {/* Swipeable 3-slide track with explicit mobile-scrollable panel height */}
        <div
          className="overflow-x-hidden"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <div
            className="flex items-start"
            style={{
              transform: `translate3d(calc(-${slide * 100}% + ${dragX}px), 0, 0)`,
              transition: dragX === 0 ? 'transform 320ms cubic-bezier(0.16, 1, 0.3, 1)' : 'none',
            }}
          >
            {INFO_SLIDES.map(section => (
              <div
                key={section.id}
                role="tabpanel"
                aria-label={section.title}
                style={{ WebkitOverflowScrolling: 'touch', touchAction: 'pan-y' }}
                className="w-full shrink-0 max-h-[54dvh] overflow-y-auto overscroll-y-contain px-5 pb-4 space-y-3"
              >
                <div>
                  <h3 className="text-[15px] font-semibold text-white">{section.title}</h3>
                  <p className="mt-1 text-[13px] leading-relaxed text-white/60">{section.intro}</p>
                </div>
                <div className="space-y-1.5">
                  {section.items.map(entry => (
                    <div key={entry.name} className="rounded-xl bg-white/[0.04] border border-white/[0.05] px-3.5 py-2.5">
                      <div className="text-[13.5px] font-semibold text-white">{entry.name}</div>
                      <p className="mt-0.5 text-[12.5px] leading-relaxed text-white/65">{entry.text}</p>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Slide dots + navigation footer */}
        <div className="flex items-center justify-between gap-3 border-t border-white/[0.07] px-5 py-3.5">
          <button
            type="button"
            disabled={slide === 0}
            onClick={() => setSlide(s => Math.max(0, s - 1))}
            className="pressable inline-flex h-9 items-center gap-1 rounded-full bg-white/[0.07] hover:bg-white/[0.13] px-3 text-[13px] font-medium text-white/85 disabled:opacity-30"
          >
            <ChevronLeftIcon size={15} />
            Anterior
          </button>

          <div className="flex items-center gap-1.5" aria-hidden="true">
            {INFO_SLIDES.map((s, idx) => (
              <span
                key={s.id}
                className={`h-1.5 rounded-full transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                  slide === idx ? 'w-5 bg-white' : 'w-1.5 bg-white/25'
                }`}
              />
            ))}
          </div>

          {slide < total - 1 ? (
            <button
              type="button"
              onClick={() => setSlide(s => Math.min(total - 1, s + 1))}
              className="pressable inline-flex h-9 items-center gap-1 rounded-full bg-white text-[#0a0a0c] px-3.5 text-[13px] font-semibold"
            >
              Próximo
              <ChevronRightIcon size={15} />
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="pressable inline-flex h-9 items-center rounded-full bg-white text-[#0a0a0c] px-4 text-[13px] font-semibold"
            >
              Entendi
            </button>
          )}
        </div>
      </div>
    </dialog>
  )
}

type Props = {
  settings: NormalizedAudioSettings
  native: boolean
  onChange: (change: Partial<AudioSettings>) => void
}

export default function AudioSettingsPanel({ settings, native, onChange }: Props) {
  const [styleOpen, setStyleOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const tone = readToneControls(settings.eqBands)
  const isCustom = settings.eq === 'personalizado'
  const activeVolumeIndex = Math.max(0, VOLUME_MODES.findIndex(m => m.id === settings.loudnessMode))
  const activeStyle = SOUND_STYLES.find(s => s.id === settings.eq) ?? SOUND_STYLES[0]

  const selectStyle = (preset: CanonicalEqPreset) => {
    if (preset === 'personalizado') {
      onChange({ eq: 'personalizado', eqBands: [...settings.eqBands], truePeakLimiter: true })
    } else {
      onChange({ eq: preset, eqBands: [...EQ_PRESETS[preset]], truePeakLimiter: true })
    }
    setStyleOpen(false)
  }

  const updateTone = (next: Partial<{ bass: number; mid: number; treble: number }>) => {
    const bass = next.bass ?? tone.bass
    const mid = next.mid ?? tone.mid
    const treble = next.treble ?? tone.treble
    onChange({ eq: 'personalizado', eqBands: buildBandsFromTone(bass, mid, treble), truePeakLimiter: true })
  }

  const toneRows: { key: 'bass' | 'mid' | 'treble'; label: string; value: number }[] = [
    { key: 'bass', label: 'Graves', value: tone.bass },
    { key: 'mid', label: 'Voz', value: tone.mid },
    { key: 'treble', label: 'Agudos', value: tone.treble },
  ]

  return (
    <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-4 text-[14px]">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-white">Som</h2>
        <button
          type="button"
          onClick={() => setInfoOpen(true)}
          aria-label="Entender os ajustes de som"
          title="Entender os ajustes de som"
          className="pressable grid size-8 place-items-center rounded-full bg-white/[0.06] hover:bg-white/[0.13] text-white/70 hover:text-white"
        >
          <InfoIcon size={17} />
        </button>
      </div>

      {/* Volume segmented control: Original · Suave · Normal · Alto */}
      <div className="space-y-2">
        <span className="block text-[13px] text-white/70">Volume</span>
        <div
          className="relative grid grid-cols-4 rounded-xl bg-white/[0.05] p-1"
          role="radiogroup"
          aria-label="Volume"
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-8px)/4)] rounded-lg bg-white transition-transform duration-250 ease-[cubic-bezier(0.16,1,0.3,1)]"
            style={{ transform: `translateX(${activeVolumeIndex * 100}%)` }}
          />
          {VOLUME_MODES.map(mode => {
            const active = settings.loudnessMode === mode.id
            return (
              <button
                key={mode.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChange({ loudnessMode: mode.id, normalize: mode.id !== 'off', truePeakLimiter: true })}
                className={`relative z-10 h-8 rounded-lg px-2 text-[12.5px] whitespace-nowrap transition-colors duration-200 ${
                  active ? 'text-[#0a0a0c] font-semibold' : 'text-white/75 hover:text-white'
                }`}
              >
                {mode.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Styled Stormusic-native Sound Style selector */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[14px] text-white/85">Estilo de som</span>
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={styleOpen}
            aria-label={`Estilo de som: ${activeStyle.label}`}
            onClick={() => setStyleOpen(open => !open)}
            className={`pressable inline-flex h-9 items-center gap-2 rounded-xl border px-3.5 text-[13px] font-medium transition-colors ${
              styleOpen
                ? 'bg-white/[0.12] border-white/20 text-white'
                : 'bg-[#1a1a20] hover:bg-[#22222a] border-white/[0.09] text-white/95'
            }`}
          >
            <span>{activeStyle.label}</span>
            <ChevronDownIcon
              size={15}
              className={`text-white/60 transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                styleOpen ? 'rotate-180 text-white' : ''
              }`}
            />
          </button>
        </div>

        {styleOpen && (
          <div
            role="listbox"
            aria-label="Escolher estilo de som"
            className="panel-enter grid grid-cols-2 gap-1.5 rounded-xl bg-[#0c0c10] border border-white/[0.08] p-1.5"
          >
            {SOUND_STYLES.map(style => {
              const active = settings.eq === style.id
              return (
                <button
                  key={style.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => selectStyle(style.id)}
                  className={`pressable flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition-colors ${
                    active
                      ? 'bg-white text-[#0a0a0c] font-semibold'
                      : 'bg-white/[0.03] text-white/80 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  <span className="truncate">{style.label}</span>
                  {active && <CheckIcon size={14} className="shrink-0" />}
                </button>
              )
            })}
          </div>
        )}

        {isCustom && (
          <div className="panel-enter rounded-xl bg-[#0c0c10] border border-white/[0.07] p-3.5 space-y-3">
            {toneRows.map(row => {
              const pct = ((row.value + 6) / 12) * 100
              return (
                <label key={row.key} className="block space-y-1.5">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="text-white/85">{row.label}</span>
                    <span className="tabular-nums text-white/50">
                      {row.value > 0 ? `+${row.value}` : row.value}
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label={row.label}
                    min={-6}
                    max={6}
                    step={0.5}
                    value={row.value}
                    style={{ ['--p' as string]: `${pct}%` }}
                    className="brand-slider w-full"
                    onChange={e => updateTone({ [row.key]: Number(e.target.value) })}
                  />
                </label>
              )
            })}
            <div className="flex justify-end pt-0.5">
              <button
                type="button"
                onClick={() => selectStyle('puro')}
                className="text-[12px] text-white/55 hover:text-white transition-colors"
              >
                Restaurar natural
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 pt-0.5">
        <span className="text-[14px] text-white/85">Som aberto nos fones</span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.crossfeed}
          aria-label="Som aberto nos fones"
          onClick={() => onChange({ crossfeed: !settings.crossfeed, truePeakLimiter: true })}
          className="toggle-switch shrink-0"
        />
      </div>

      {!native && (
        <div>
          <div className="flex items-center justify-between text-[14px] text-white/85 mb-2">
            <span>Transição entre músicas</span>
            <span className="tabular-nums text-white/60">{settings.crossfade} s</span>
          </div>
          <input
            type="range"
            className="brand-slider w-full"
            min={0}
            max={8}
            step={1}
            value={settings.crossfade}
            style={{ ['--p' as string]: `${(settings.crossfade / 8) * 100}%` }}
            aria-label="Duração da transição entre músicas"
            onChange={e => onChange({ crossfade: Number(e.target.value) })}
          />
        </div>
      )}

      {infoOpen && <AudioInfoModal onClose={() => setInfoOpen(false)} />}
    </section>
  )
}

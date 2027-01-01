import { useState } from 'react'
import {
  EQ_BAND_LABELS,
  EQ_MAX_DB,
  EQ_MIN_DB,
  EQ_PRESETS,
  EQ_PRESET_LABELS,
  LOUDNESS_OPTIONS,
  eqAutoPreampDb,
  formatAudioQualityBadge,
  hasActiveEqBands,
  type AudioQualityInfo,
  type AudioSettings,
  type CanonicalEqPreset,
  type NormalizedAudioSettings,
} from '../lib/audioEffects'

const PRESET_ORDER: CanonicalEqPreset[] = [
  'puro',
  'estudio',
  'graves',
  'voz',
  'brilho',
  'acustico',
  'carro',
  'personalizado',
]

type Props = {
  settings: NormalizedAudioSettings
  native: boolean
  quality: AudioQualityInfo | null
  onChange: (change: Partial<AudioSettings>) => void
}

export default function AudioSettingsPanel({ settings, native, quality, onChange }: Props) {
  const [showBands, setShowBands] = useState(settings.eq === 'personalizado')
  const qualityText = formatAudioQualityBadge(quality, false)
  const selectedLoudness = LOUDNESS_OPTIONS.find(opt => opt.id === settings.loudnessMode) ?? LOUDNESS_OPTIONS[1]
  const preampDb = hasActiveEqBands(settings.eqBands) ? eqAutoPreampDb(settings.eqBands) : 0

  const selectPreset = (preset: CanonicalEqPreset) => {
    if (preset === 'personalizado') {
      setShowBands(true)
      onChange({ eq: 'personalizado', eqBands: [...settings.eqBands] })
      return
    }
    onChange({ eq: preset, eqBands: [...EQ_PRESETS[preset]] })
  }

  const updateBand = (index: number, value: number) => {
    const next = [...settings.eqBands]
    next[index] = value
    onChange({ eq: 'personalizado', eqBands: next })
  }

  const resetEq = () => {
    onChange({ eq: 'puro', eqBands: [...EQ_PRESETS.puro] })
  }

  return (
    <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-4 text-[14px]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-white">Qualidade de áudio</h2>
          <p className="mt-0.5 text-[12px] text-white/55">
            {native
              ? 'Motor nativo 64-bit / 32-bit Float • Opus 48 kHz prioritário'
              : 'Motor Web Audio 32-bit Float • Opus 48 kHz prioritário'}
          </p>
        </div>
        <span
          data-testid="audio-quality-badge"
          className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.07] border border-white/[0.08] px-2.5 py-1 text-[11px] font-medium tabular-nums text-white/85"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-[#1ed760]" aria-hidden="true" />
          {qualityText || 'Opus 48 kHz · 32-bit Float'}
        </span>
      </div>

      {/* Loudness Profile (Spotify-aligned LUFS modes) */}
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[13px] font-medium text-white/90">Nível de volume</span>
          <span className="text-[11.5px] tabular-nums text-white/55">{selectedLoudness.lufs}</span>
        </div>
        <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Nível de volume">
          {LOUDNESS_OPTIONS.map(opt => {
            const active = settings.loudnessMode === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChange({ loudnessMode: opt.id, normalize: opt.id !== 'off' })}
                className={`pressable rounded-xl px-2 py-2 text-center transition-colors border ${
                  active
                    ? 'bg-white text-[#0a0a0c] border-white font-semibold'
                    : 'bg-white/[0.04] text-white/80 border-white/[0.06] hover:bg-white/[0.08]'
                }`}
              >
                <div className="text-[12.5px] leading-tight">{opt.label}</div>
                <div className={`text-[10px] tabular-nums mt-0.5 ${active ? 'text-[#0a0a0c]/70' : 'text-white/45'}`}>
                  {opt.lufs}
                </div>
              </button>
            )
          })}
        </div>
        <p className="text-[12px] text-white/55 leading-relaxed">{selectedLoudness.detail}</p>
      </div>

      {/* 10-Band Studio Equalizer */}
      <div className="space-y-2.5 pt-1 border-t border-white/[0.06]">
        <div className="flex items-center justify-between gap-2">
          <div>
            <span className="text-[13px] font-medium text-white/90">Equalizador 10 bandas</span>
            {preampDb < -0.05 && (
              <span className="ml-2 text-[11px] tabular-nums text-white/45">
                Auto-preamp {preampDb.toFixed(1)} dB
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {hasActiveEqBands(settings.eqBands) && (
              <button
                type="button"
                onClick={resetEq}
                className="text-[11.5px] text-white/55 hover:text-white transition-colors"
              >
                Zerar
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowBands(v => !v)}
              className="rounded-lg bg-white/[0.06] hover:bg-white/[0.11] px-2.5 py-1 text-[11.5px] font-medium text-white/80"
            >
              {showBands ? 'Ocultar bandas' : 'Ajustar bandas'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Perfis de equalização">
          {PRESET_ORDER.map(preset => {
            const active = settings.eq === preset
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={active}
                onClick={() => selectPreset(preset)}
                className={`pressable rounded-full px-3 py-1.5 text-[12px] transition-colors border ${
                  active
                    ? 'bg-[#e50c16] border-[#e50c16] text-white font-semibold'
                    : 'bg-white/[0.04] border-white/[0.07] text-white/75 hover:bg-white/[0.09]'
                }`}
              >
                {EQ_PRESET_LABELS[preset]}
              </button>
            )
          })}
        </div>

        {showBands && (
          <div className="rounded-xl bg-[#0c0c10] border border-white/[0.06] p-3 space-y-2">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-x-3 gap-y-2.5">
              {EQ_BAND_LABELS.map((label, idx) => {
                const value = settings.eqBands[idx] ?? 0
                const pct = ((value - EQ_MIN_DB) / (EQ_MAX_DB - EQ_MIN_DB)) * 100
                return (
                  <label key={label} className="block space-y-1">
                    <div className="flex items-center justify-between text-[11px] tabular-nums">
                      <span className="font-medium text-white/75">{label} Hz</span>
                      <span className={value === 0 ? 'text-white/40' : value > 0 ? 'text-[#ff5d64]' : 'text-sky-300'}>
                        {value > 0 ? `+${value.toFixed(1)}` : value.toFixed(1)} dB
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label={`Banda ${label} Hz`}
                      min={EQ_MIN_DB}
                      max={EQ_MAX_DB}
                      step={0.5}
                      value={value}
                      style={{ ['--p' as string]: `${pct}%` }}
                      className="brand-slider w-full"
                      onChange={e => updateBand(idx, Number(e.target.value))}
                    />
                  </label>
                )
              })}
            </div>
          </div>
        )}
      </div>

      {/* Studio Precision Toggles */}
      <div className="space-y-2.5 pt-1 border-t border-white/[0.06]">
        <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-white/90">Palco natural para fones (Crossfeed)</div>
            <div className="text-[11.5px] text-white/50 mt-0.5">
              Mistura sutil abaixo de 700 Hz para um som mais aberto e menos cansativo em fones
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.crossfeed}
            aria-label="Palco natural para fones"
            onClick={() => onChange({ crossfeed: !settings.crossfeed })}
            className="toggle-switch shrink-0"
          />
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.03] px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-[13.5px] font-medium text-white/90">Proteção contra picos (True-Peak Limiter)</div>
            <div className="text-[11.5px] text-white/50 mt-0.5">
              Evita distorção digital em trechos fortes mesmo com EQ ou modo Alto
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.truePeakLimiter}
            aria-label="Proteção contra picos"
            onClick={() => onChange({ truePeakLimiter: !settings.truePeakLimiter })}
            className="toggle-switch shrink-0"
          />
        </div>
      </div>

      {/* Web/Desktop Crossfade */}
      {!native && (
        <div className="pt-1 border-t border-white/[0.06]">
          <div className="flex items-center justify-between text-[13.5px] text-white/85 mb-2">
            <span>Transição entre músicas (Crossfade)</span>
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
    </section>
  )
}

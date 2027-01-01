import {
  EQ_PRESETS,
  type AudioSettings,
  type CanonicalEqPreset,
  type LoudnessMode,
  type NormalizedAudioSettings,
} from '../lib/audioEffects'

const VOLUME_MODES: { id: LoudnessMode; label: string }[] = [
  { id: 'off', label: 'Original' },
  { id: 'normal', label: 'Normal' },
  { id: 'loud', label: 'Alto' },
  { id: 'quiet', label: 'Suave' },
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

type Props = {
  settings: NormalizedAudioSettings
  native: boolean
  onChange: (change: Partial<AudioSettings>) => void
}

export default function AudioSettingsPanel({ settings, native, onChange }: Props) {
  const tone = readToneControls(settings.eqBands)
  const isCustom = settings.eq === 'personalizado'

  const selectStyle = (preset: CanonicalEqPreset) => {
    if (preset === 'personalizado') {
      onChange({ eq: 'personalizado', eqBands: [...settings.eqBands], truePeakLimiter: true })
      return
    }
    onChange({ eq: preset, eqBands: [...EQ_PRESETS[preset]], truePeakLimiter: true })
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
      <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-white">Som</h2>

      <div className="space-y-2">
        <span className="block text-[13px] text-white/75">Volume</span>
        <div className="grid grid-cols-4 gap-1 rounded-xl bg-white/[0.04] p-1" role="radiogroup" aria-label="Volume">
          {VOLUME_MODES.map(mode => {
            const active = settings.loudnessMode === mode.id
            return (
              <button
                key={mode.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => onChange({ loudnessMode: mode.id, normalize: mode.id !== 'off', truePeakLimiter: true })}
                className={`pressable h-8 rounded-lg px-2 text-[12.5px] whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-white text-[#0a0a0c] font-semibold'
                    : 'text-white/75 hover:text-white'
                }`}
              >
                {mode.label}
              </button>
            )
          })}
        </div>
      </div>

      <label className="flex items-center justify-between gap-3">
        <span className="text-[14px] text-white/85">Estilo de som</span>
        <select
          aria-label="Estilo de som"
          className="rounded-lg bg-[#1a1a20] border border-white/10 px-3 py-1.5 text-[13px] text-white"
          value={settings.eq}
          onChange={e => selectStyle(e.target.value as CanonicalEqPreset)}
        >
          {SOUND_STYLES.map(style => (
            <option key={style.id} value={style.id}>{style.label}</option>
          ))}
        </select>
      </label>

      {isCustom && (
        <div className="rounded-xl bg-white/[0.03] p-3 space-y-3">
          {toneRows.map(row => {
            const pct = ((row.value + 6) / 12) * 100
            return (
              <label key={row.key} className="block space-y-1.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="text-white/80">{row.label}</span>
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
          <div className="flex justify-end">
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

      <div className="flex items-center justify-between gap-3">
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
    </section>
  )
}

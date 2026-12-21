import { useId, useMemo } from 'react'

type Props = {
  value: number
  max: number
  label: string
  active?: boolean
  compact?: boolean
  seed?: string
}

/**
 * Generates a calm, organic acoustic contour (smoothly correlated amplitudes
 * rather than jagged random noise) for a studio-grade hairline waveform.
 */
function buildContour(count: number, seed: string): number[] {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  const phaseA = (Math.abs(h) % 628) / 100
  h = Math.imul(h ^ 0x9e3779b9, 16777619)
  const phaseB = (Math.abs(h) % 628) / 100

  const raw: number[] = []
  for (let i = 0; i < count; i++) {
    h ^= i + 31
    h = Math.imul(h, 16777619)
    const jitter = ((Math.abs(h) % 1000) / 1000 - 0.5) * 0.26
    const t = i / Math.max(1, count - 1)
    const taper = 0.36 + 0.64 * Math.sin(t * Math.PI)
    const phrase =
      0.52 +
      0.24 * Math.sin(t * Math.PI * 3.2 + phaseA) +
      0.16 * Math.cos(t * Math.PI * 7.5 + phaseB)
    raw.push(Math.max(0.18, Math.min(0.95, (phrase + jitter) * taper)))
  }

  return raw.map((v, i) => {
    const prev = raw[i - 1] ?? v
    const next = raw[i + 1] ?? v
    return Number((prev * 0.2 + v * 0.6 + next * 0.2).toFixed(3))
  })
}

export default function WaveformProgress({
  value,
  max,
  label,
  active = false,
  compact = false,
  seed = 'stormusic-queue',
}: Props) {
  const clipId = useId()
  const count = compact ? 54 : 72
  const amplitudes = useMemo(() => buildContour(count, seed), [count, seed])
  const ratio = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0
  const pct = Number((ratio * 100).toFixed(2))
  const vbWidth = 200
  const vbHeight = 20
  const midY = vbHeight / 2
  const maxHalf = compact ? 7.4 : 8.4
  const step = vbWidth / count

  const renderLines = (stroke: string) =>
    amplitudes.map((amp, i) => {
      const x = Number(((i + 0.5) * step).toFixed(2))
      const half = Number(Math.max(1.5, amp * maxHalf).toFixed(2))
      return (
        <line
          key={i}
          x1={x}
          x2={x}
          y1={midY - half}
          y2={midY + half}
          stroke={stroke}
          strokeWidth={compact ? 1.4 : 1.65}
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )
    })

  return (
    <div className={`relative w-full flex items-center ${compact ? 'h-3' : 'h-4'}`}>
      <progress aria-label={label} value={value} max={max} className="sr-only" />
      <svg
        aria-hidden="true"
        viewBox={`0 0 ${vbWidth} ${vbHeight}`}
        preserveAspectRatio="none"
        className="w-full h-full block"
      >
        <defs>
          <clipPath id={clipId}>
            <rect
              x="0"
              y="0"
              width={vbWidth}
              height={vbHeight}
              style={{
                transformOrigin: '0 0',
                transform: `scaleX(${ratio})`,
                transition: 'transform 260ms cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            />
          </clipPath>
        </defs>

        {/* Quiet unfilled acoustic contour */}
        <g>{renderLines('rgba(255, 255, 255, 0.13)')}</g>

        {/* Calm silver-white completed contour */}
        <g clipPath={`url(#${clipId})`}>{renderLines('rgba(245, 245, 247, 0.72)')}</g>
      </svg>

      {/* Single razor-thin muted brand needle marking the live download frontier */}
      {active && ratio > 0 && ratio < 1 && (
        <span
          aria-hidden="true"
          className="waveform-head pointer-events-none absolute top-0 bottom-0 w-[1.5px] -ml-[0.75px] rounded-full bg-[#ff4e6b]/80"
          style={{
            left: `${pct}%`,
            transition: 'left 260ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        />
      )}
    </div>
  )
}

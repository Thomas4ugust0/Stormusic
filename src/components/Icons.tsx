import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement> & {
  size?: number
  filled?: boolean
}

const base = (size: number, props: SVGProps<SVGSVGElement>) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  'aria-hidden': true as const,
  ...props,
})

export function HomeIcon({ size = 22, filled, ...props }: IconProps) {
  return filled ? (
    <svg {...base(size, props)}>
      <path fill="currentColor" d="M12.71 2.29a1 1 0 0 0-1.42 0l-8 7.5A1 1 0 0 0 3 10.5V20a2 2 0 0 0 2 2h4.5a1 1 0 0 0 1-1v-5.5h3V21a1 1 0 0 0 1 1H19a2 2 0 0 0 2-2v-9.5a1 1 0 0 0-.29-.71l-8-7.5Z" />
    </svg>
  ) : (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M3.75 10.25 12 2.75l8.25 7.5V19.5a1.5 1.5 0 0 1-1.5 1.5H14.5v-5.75h-5V21H5.25a1.5 1.5 0 0 1-1.5-1.5v-9.25Z" />
    </svg>
  )
}

export function SamplesIcon({ size = 22, filled, ...props }: IconProps) {
  return filled ? (
    <svg {...base(size, props)}>
      <rect x="4" y="3" width="16" height="18" rx="3.5" fill="currentColor" />
      <path fill="#0a0a0c" d="M10.2 8.85a.75.75 0 0 1 1.13-.65l5.15 3.15a.75.75 0 0 1 0 1.3l-5.15 3.15a.75.75 0 0 1-1.13-.65V8.85Z" />
    </svg>
  ) : (
    <svg {...base(size, props)}>
      <rect x="4.25" y="3.25" width="15.5" height="17.5" rx="3.25" stroke="currentColor" strokeWidth="1.9" />
      <path fill="currentColor" d="M10.25 9.15a.65.65 0 0 1 .98-.56l4.65 2.85a.65.65 0 0 1 0 1.12l-4.65 2.85a.65.65 0 0 1-.98-.56V9.15Z" />
    </svg>
  )
}

export function ExploreIcon({ size = 22, filled, ...props }: IconProps) {
  return filled ? (
    <svg {...base(size, props)}>
      <circle cx="11" cy="11" r="7.5" stroke="currentColor" strokeWidth="2.5" />
      <path stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" d="m16.65 16.65 4.1 4.1" />
    </svg>
  ) : (
    <svg {...base(size, props)}>
      <circle cx="11" cy="11" r="7.25" stroke="currentColor" strokeWidth="1.9" />
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" d="m16.5 16.5 4.25 4.25" />
    </svg>
  )
}

export function LibraryIcon({ size = 22, filled, ...props }: IconProps) {
  return filled ? (
    <svg {...base(size, props)}>
      <rect x="3.5" y="4" width="3.2" height="16" rx="1.2" fill="currentColor" />
      <rect x="8.8" y="4" width="3.2" height="16" rx="1.2" fill="currentColor" />
      <path fill="currentColor" d="m14.1 5.05 2.9-.8a1.2 1.2 0 0 1 1.48.83l3.15 13.55a1.2 1.2 0 0 1-.84 1.45l-2.9.8a1.2 1.2 0 0 1-1.48-.83L13.26 6.5a1.2 1.2 0 0 1 .84-1.45Z" />
    </svg>
  ) : (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M4.5 4.5v15M9.5 4.5v15M14.5 5l5 14" />
    </svg>
  )
}

export function PlayIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path fill="currentColor" d="M6.5 4.65a1.15 1.15 0 0 1 1.74-.99l11.2 6.85a1.15 1.15 0 0 1 0 1.98l-11.2 6.85a1.15 1.15 0 0 1-1.74-.99V4.65Z" />
    </svg>
  )
}

export function PauseIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <rect x="6" y="4.5" width="4.25" height="15" rx="1.4" fill="currentColor" />
      <rect x="13.75" y="4.5" width="4.25" height="15" rx="1.4" fill="currentColor" />
    </svg>
  )
}

export function NextIcon({ size = 22, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path fill="currentColor" d="M4.75 5.45a1 1 0 0 1 1.53-.85l8.72 5.45V5.5a1 1 0 0 1 1-1h1.5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H16a1 1 0 0 1-1-1v-4.55L6.28 19.4a1 1 0 0 1-1.53-.85V5.45Z" />
    </svg>
  )
}

export function PrevIcon({ size = 22, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path fill="currentColor" d="M19.25 5.45a1 1 0 0 0-1.53-.85L9 10.05V5.5a1 1 0 0 0-1-1H6.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1H8a1 1 0 0 0 1-1v-4.55l8.72 5.45a1 1 0 0 0 1.53-.85V5.45Z" />
    </svg>
  )
}

export function ThumbUpIcon({ size = 20, filled, ...props }: IconProps) {
  return filled ? (
    <svg {...base(size, props)}>
      <path fill="currentColor" d="M2.5 11.5A1.5 1.5 0 0 1 4 10h2.5v10H4a1.5 1.5 0 0 1-1.5-1.5v-7ZM8.5 10l3.28-6.18A1.75 1.75 0 0 1 13.32 3c1.04 0 1.83.93 1.66 1.96L14.3 9h5.05a2 2 0 0 1 1.96 2.38l-1.22 6.25A2.5 2.5 0 0 1 17.64 20H8.5V10Z" />
    </svg>
  ) : (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" d="M7.5 10.5H4.25A1.25 1.25 0 0 0 3 11.75v6.5A1.25 1.25 0 0 0 4.25 19.5H7.5m0-9v9m0-9 3.4-6.35A1.5 1.5 0 0 1 12.22 3.4c.9 0 1.57.82 1.4 1.7L12.95 9.5h5.8a1.75 1.75 0 0 1 1.72 2.08l-1.15 6.02a2.25 2.25 0 0 1-2.21 1.9H7.5" />
    </svg>
  )
}

export function ThumbDownIcon({ size = 20, filled, ...props }: IconProps) {
  return filled ? (
    <svg {...base(size, props)}>
      <path fill="currentColor" d="M21.5 12.5A1.5 1.5 0 0 1 20 14h-2.5V4H20a1.5 1.5 0 0 1 1.5 1.5v7ZM15.5 14l-3.28 6.18a1.75 1.75 0 0 1-1.54.82c-1.04 0-1.83-.93-1.66-1.96L9.7 15H4.65a2 2 0 0 1-1.96-2.38l1.22-6.25A2.5 2.5 0 0 1 6.36 4h9.14v10Z" />
    </svg>
  ) : (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" d="M16.5 13.5h3.25A1.25 1.25 0 0 0 21 12.25v-6.5a1.25 1.25 0 0 0-1.25-1.25H16.5m0 9v-9m0 9-3.4 6.35a1.5 1.5 0 0 1-1.32.75c-.9 0-1.57-.82-1.4-1.7l.67-4.4H5.25a1.75 1.75 0 0 1-1.72-2.08l1.15-6.02a2.25 2.25 0 0 1 2.21-1.9h9.61" />
    </svg>
  )
}

export function ChevronDownIcon({ size = 24, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" d="m6 9.5 6 6 6-6" />
    </svg>
  )
}

export function CloseIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M6.5 6.5 17.5 17.5M17.5 6.5 6.5 17.5" />
    </svg>
  )
}

export function CheckIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" d="m5 12.5 4.5 4.5 9.5-10" />
    </svg>
  )
}

export function CheckCircleIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <circle cx="12" cy="12" r="9.5" fill="currentColor" />
      <path stroke="#0a0a0c" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" d="m8.2 12.2 2.5 2.5 5.2-5.4" />
    </svg>
  )
}

export function RefreshIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M20 12a8 8 0 1 1-2.34-5.66L20 8.5M20 4v4.5h-4.5" />
    </svg>
  )
}

export function QueueIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" d="M4 6.5h16M4 12h11M4 17.5h8" />
      <path fill="currentColor" d="M16.5 13.6a.6.6 0 0 1 .92-.51l3.3 2.05a.6.6 0 0 1 0 1.02l-3.3 2.05a.6.6 0 0 1-.92-.51v-4.1Z" />
    </svg>
  )
}

export function LyricsIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M4.5 6.5h15M4.5 12h10.5M4.5 17.5h7.5" />
      <circle cx="17.5" cy="16.5" r="2.25" stroke="currentColor" strokeWidth="1.8" />
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M19.75 16.5V10.5" />
    </svg>
  )
}

export function DownloadIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v10.25m0 0-4-4m4 4 4-4M4.75 19.25h14.5" />
    </svg>
  )
}

export function OfflineIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M3.5 3.5 20.5 20.5M8.5 18.25h9a3.25 3.25 0 0 0 .55-6.45M6.1 9.5A4.25 4.25 0 0 0 6.75 18.25h1.75M9.2 6.45A5.25 5.25 0 0 1 16.9 9.7" />
    </svg>
  )
}

export function TrashIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" d="M4.5 6.5h15M9.5 6.5V4.75a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V6.5m-8 0 .8 12.1a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12.1" />
    </svg>
  )
}

export function PhoneIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <rect x="6.5" y="3" width="11" height="18" rx="2.5" stroke="currentColor" strokeWidth="1.85" />
      <path stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" d="M10.5 17.5h3" />
    </svg>
  )
}

export function VolumeIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" d="M4.5 9.5h3.25L12 5.75v12.5L7.75 14.5H4.5a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1ZM15.5 9.25a4 4 0 0 1 0 5.5M18 6.75a7.5 7.5 0 0 1 0 10.5" />
    </svg>
  )
}

export function VolumeMuteIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" d="M4.5 9.5h3.25L12 5.75v12.5L7.75 14.5H4.5a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1ZM16 9.5l4.5 5M20.5 9.5l-4.5 5" />
    </svg>
  )
}

export function ExpandIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M14.5 4.5h5v5M9.5 19.5h-5v-5M19.5 4.5l-6 6M4.5 19.5l6-6" />
    </svg>
  )
}

export function UserIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <circle cx="12" cy="8.25" r="3.5" stroke="currentColor" strokeWidth="1.9" />
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" d="M5.5 19.5a6.5 6.5 0 0 1 13 0" />
    </svg>
  )
}

export function WaveIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" d="M4.5 10v4M8.25 6.5v11M12 4.5v15M15.75 7.5v9M19.5 10.5v3" />
    </svg>
  )
}

export function PlusIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M12 5v14M5 12h14" />
    </svg>
  )
}

export function PlaylistIcon({ size = 18, filled, ...props }: IconProps) {
  return filled ? (
    <svg {...base(size, props)}>
      <rect x="3.5" y="5" width="14.5" height="2.4" rx="1.2" fill="currentColor" />
      <rect x="3.5" y="10.2" width="10.5" height="2.4" rx="1.2" fill="currentColor" />
      <rect x="3.5" y="15.4" width="7.5" height="2.4" rx="1.2" fill="currentColor" />
      <circle cx="16.8" cy="16.5" r="3" fill="currentColor" />
      <path stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" d="M18.8 16.5V9.5l2.7-.75" />
    </svg>
  ) : (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" d="M4 6.5h14M4 11.5h10M4 16.5h7" />
      <circle cx="17" cy="16.5" r="2.25" stroke="currentColor" strokeWidth="1.8" />
      <path stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M19.25 16.5V10.5l2.25-.6" />
    </svg>
  )
}

export function PlaylistAddIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" d="M4 6.5h14M4 11.5h10M4 16.5h8" />
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M17.5 13v6M14.5 16h6" />
    </svg>
  )
}

export function ShuffleIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M4 7h3.2c1.5 0 2.5.8 3.6 2.5l2.4 4c1.1 1.7 2.1 2.5 3.6 2.5H20m0 0-2.5-2.5M20 16l-2.5 2.5M4 16h3.2c1.5 0 2.5-.8 3.6-2.5m2.4-4C14.3 7.8 15.3 7 16.8 7H20m0 0-2.5-2.5M20 7l-2.5 2.5" />
    </svg>
  )
}

export function EditIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" d="M4.5 19.5h3.8L18.7 9.1a1.5 1.5 0 0 0 0-2.1l-1.7-1.7a1.5 1.5 0 0 0-2.1 0L4.5 15.7v3.8Z" />
    </svg>
  )
}

export function ArrowLeftIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="M19 12H5m0 0 6-6m-6 6 6 6" />
    </svg>
  )
}

export function ArrowUpIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m6 14 6-6 6 6" />
    </svg>
  )
}

export function ArrowDownIcon({ size = 16, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m6 10 6 6 6-6" />
    </svg>
  )
}

export function UploadIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M12 15.5V5.25m0 0-4 4m4-4 4 4M4.75 19.25h14.5" />
    </svg>
  )
}

export function LinkIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" d="M10.5 13.5a3.5 3.5 0 0 0 5 0l2.75-2.75a3.54 3.54 0 0 0-5-5L11.75 7.25M13.5 10.5a3.5 3.5 0 0 0-5 0L5.75 13.25a3.54 3.54 0 0 0 5 5l1.5-1.5" />
    </svg>
  )
}

export function InfoIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.85" />
      <path stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" d="M12 11.25v5" />
      <circle cx="12" cy="8.1" r="1.05" fill="currentColor" />
    </svg>
  )
}

export function ChevronLeftIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m14.5 6.5-5.5 5.5 5.5 5.5" />
    </svg>
  )
}

export function ChevronRightIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg {...base(size, props)}>
      <path stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" d="m9.5 6.5 5.5 5.5-5.5 5.5" />
    </svg>
  )
}

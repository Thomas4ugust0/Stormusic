import type { Track } from './data'

/**
 * Curated dark-safe ambient tones derived from genre/track identity.
 * Avoids neon and generic purple; guarantees ≥ 4.5:1 foreground contrast on white text.
 */
const AMBIENT_PALETTE: readonly [string, string][] = [
  ['#3b1820', '#181014'], // deep crimson
  ['#2b1e16', '#14110f'], // warm espresso
  ['#162926', '#0e1615'], // deep pine
  ['#192434', '#0f131a'], // midnight slate
  ['#2f2218', '#16120f'], // roasted amber
  ['#2b1a1c', '#141011'], // oxblood
  ['#1b2820', '#101512'], // forest
  ['#232329', '#121216'], // carbon
]

const GENRE_TONE: Record<string, [string, string]> = {
  rock: ['#3a181e', '#171012'],
  pop: ['#381a24', '#161013'],
  hiphop: ['#2e2116', '#15120e'],
  electronic: ['#16282a', '#0e1516'],
  rnb: ['#311b1b', '#151010'],
  indie: ['#1a2923', '#0f1613'],
  metal: ['#2c1618', '#120e0f'],
  jazz: ['#2d2318', '#15120e'],
  classical: ['#1b2330', '#0f1319'],
  mpb: ['#1f2a1d', '#101510'],
  sertanejo: ['#322217', '#16120e'],
  funk: ['#371a1c', '#161011'],
}

function hashId(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

export function trackAmbient(track?: Track | null): { top: string; mid: string } {
  if (!track) return { top: '#241419', mid: '#111115' }
  const genreTone = track.genre ? GENRE_TONE[track.genre] : undefined
  const pair = genreTone ?? AMBIENT_PALETTE[hashId(track.ytId || track.title) % AMBIENT_PALETTE.length]
  return { top: pair[0], mid: pair[1] }
}

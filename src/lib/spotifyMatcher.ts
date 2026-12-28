import { TRACKS, type Track } from './data.ts'
import { isUnplayable } from './listeningPolicy.ts'
import { isUnwantedTrack } from './musicFilter.ts'
import type { SpotifyTrackRef } from './spotifyImport.ts'
import { searchMusic, type SearchHit } from './stream.ts'
import { artistKey, hitToTrack, sameSong, titleKey } from './taste.ts'

type CachedResolution = {
  ytId: string
  title: string
  artist: string
  album?: string
  dur: number
  at: number
}

const CACHE_KEY = 'ytm.spotifyResolveCache.v1'
const MAX_CACHE = 2500
const CACHE_TTL_MS = 90 * 86400_000

let cacheLoaded: Record<string, CachedResolution> | null = null

function loadCache(): Record<string, CachedResolution> {
  if (cacheLoaded) return cacheLoaded
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}')
    cacheLoaded = raw && typeof raw === 'object' ? raw : {}
  } catch {
    cacheLoaded = {}
  }
  return cacheLoaded!
}

function saveCache() {
  if (!cacheLoaded) return
  const entries = Object.entries(cacheLoaded)
  if (entries.length > MAX_CACHE) {
    entries.sort((a, b) => b[1].at - a[1].at)
    cacheLoaded = Object.fromEntries(entries.slice(0, MAX_CACHE))
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cacheLoaded))
  } catch {
    // Quota safe: resolution cache is purely an acceleration layer.
  }
}

export function resetSpotifyResolveCache() {
  cacheLoaded = {}
  try { localStorage.removeItem(CACHE_KEY) } catch { /* ignore */ }
}

export function spotifyLookupKey(ref: Pick<SpotifyTrackRef, 'title' | 'artist' | 'uri'>): string {
  if (ref.uri && ref.uri.startsWith('spotify:track:')) return ref.uri
  return `${artistKey(ref.artist)}::${titleKey(ref.title)}`
}

export function lookupLocalSpotifyMatch(ref: SpotifyTrackRef): Track | null {
  const tk = titleKey(ref.title)
  const ak = artistKey(ref.artist)
  if (!tk || !ak) return null

  // 1. Check built-in catalog first (instant, zero network)
  const catalogHit = TRACKS.find(t => artistKey(t.artist) === ak && sameSong(titleKey(t.title), tk))
  if (catalogHit && !isUnplayable(catalogHit.ytId)) return catalogHit

  // 2. Check persistent resolution cache
  const cache = loadCache()
  const key = spotifyLookupKey(ref)
  const fallbackKey = `${ak}::${tk}`
  const cached = cache[key] || cache[fallbackKey]
  if (cached && Date.now() - cached.at < CACHE_TTL_MS && !isUnplayable(cached.ytId)) {
    return hitToTrack({
      id: cached.ytId,
      title: cached.title,
      artist: cached.artist,
      album: cached.album || ref.album || 'Spotify',
      duration: cached.dur,
    })
  }
  return null
}

function tokenOverlap(a: string, b: string): number {
  const sa = new Set(a.split(' ').filter(w => w.length >= 2))
  const sb = new Set(b.split(' ').filter(w => w.length >= 2))
  if (!sa.size || !sb.size) return 0
  let common = 0
  for (const w of sa) if (sb.has(w)) common++
  return common / Math.max(sa.size, sb.size)
}

export function scoreSpotifyHit(ref: SpotifyTrackRef, hit: SearchHit): number {
  if (isUnplayable(hit.id)) return -Infinity
  if (isUnwantedTrack(hit.title, hit.artist, '', hit.album || '', hit.id)) return -Infinity

  const targetTitle = titleKey(ref.title)
  const targetArtist = artistKey(ref.artist)
  const hitTitle = titleKey(hit.title)
  const hitArtist = artistKey(hit.artist)

  if (!hitTitle) return -Infinity

  let score = 0
  // Title similarity
  if (hitTitle === targetTitle) score += 6
  else if (sameSong(hitTitle, targetTitle)) score += 4.2
  else {
    const overlap = tokenOverlap(targetTitle, hitTitle)
    if (overlap < 0.45) return -Infinity
    score += overlap * 3.5
  }

  // Artist similarity
  if (hitArtist === targetArtist) score += 5
  else if (hitArtist && targetArtist && (hitArtist.includes(targetArtist) || targetArtist.includes(hitArtist))) score += 3.5
  else {
    const artistOverlap = tokenOverlap(targetArtist, hitArtist)
    // Also check if the artist appears inside the hit title (common on YT uploads)
    const inTitle = targetArtist.length >= 3 && hit.title.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(targetArtist)
    if (artistOverlap >= 0.5) score += artistOverlap * 3
    else if (inTitle) score += 2
    else score -= 3
  }

  // Duration closeness when Spotify duration is known
  if (ref.durationSec && ref.durationSec > 30 && hit.duration && hit.duration > 30) {
    const diff = Math.abs(hit.duration - ref.durationSec)
    if (diff <= 5) score += 2
    else if (diff <= 15) score += 1
    else if (diff > 45) score -= 2.5
  }

  return score
}

export function pickBestSpotifyHit(ref: SpotifyTrackRef, hits: SearchHit[]): SearchHit | null {
  let best: SearchHit | null = null
  let bestScore = 3.5 // Minimum confidence bar so wrong songs are never blindly matched.
  for (const hit of hits) {
    const s = scoreSpotifyHit(ref, hit)
    if (s > bestScore) {
      bestScore = s
      best = hit
    }
  }
  return best
}

export async function resolveSpotifyTrack(
  ref: SpotifyTrackRef,
  searchFn: (query: string) => Promise<SearchHit[]> = searchMusic,
): Promise<Track | null> {
  const local = lookupLocalSpotifyMatch(ref)
  if (local) return local

  const cleanQuery = `${ref.artist} ${ref.title}`.replace(/\s+/g, ' ').trim().slice(0, 160)
  if (cleanQuery.length < 3) return null

  const hits = await searchFn(cleanQuery)
  const best = pickBestSpotifyHit(ref, hits)
  if (!best) return null

  const track = hitToTrack({
    id: best.id,
    title: best.title || ref.title,
    artist: best.artist || ref.artist,
    album: best.album || ref.album || 'Spotify',
    duration: best.duration || ref.durationSec || 0,
  })

  const cache = loadCache()
  const entry: CachedResolution = {
    ytId: track.ytId,
    title: track.title,
    artist: track.artist,
    album: track.sub,
    dur: track.dur,
    at: Date.now(),
  }
  cache[spotifyLookupKey(ref)] = entry
  const fallbackKey = `${artistKey(ref.artist)}::${titleKey(ref.title)}`
  if (fallbackKey !== '::') cache[fallbackKey] = entry
  saveCache()
  return track
}

export async function resolveSpotifyBatch<T extends SpotifyTrackRef>(
  items: T[],
  options: {
    concurrency?: number
    signal?: AbortSignal
    searchFn?: (query: string) => Promise<SearchHit[]>
    onItem?: (item: T, resolved: Track | null, index: number, done: number, total: number) => void
  } = {},
): Promise<{ item: T; track: Track | null }[]> {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 2, 3))
  const results: { item: T; track: Track | null }[] = new Array(items.length)
  let cursor = 0
  let done = 0

  const worker = async () => {
    while (cursor < items.length) {
      if (options.signal?.aborted) break
      const idx = cursor++
      const item = items[idx]
      let track: Track | null = null
      try {
        track = await resolveSpotifyTrack(item, options.searchFn)
      } catch {
        track = null
      }
      results[idx] = { item, track }
      done++
      options.onItem?.(item, track, idx, done, items.length)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results.filter(Boolean)
}

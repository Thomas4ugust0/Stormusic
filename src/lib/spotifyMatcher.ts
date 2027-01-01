import { TRACKS, type Track } from './data.ts'
import { isUnplayable } from './listeningPolicy.ts'
import { isLikelyDerivativeEdit, isLikelyInstrumental, isLikelyLiveOrAudience } from './musicFilter.ts'
import type { SpotifyTrackRef } from './spotifyImport.ts'
import { searchMusic, type SearchHit } from './stream.ts'
import { artistCompactKey, artistKey, hitToTrack, sameArtistKey, sameSong, titleKey } from './taste.ts'

type CachedResolution = {
  ytId: string
  title: string
  artist: string
  album?: string
  dur: number
  at: number
}

export type SpotifyResolveResult =
  | { status: 'resolved'; track: Track; fromCache: boolean }
  | { status: 'not_found' }
  | { status: 'transient_error'; error: string }

const CACHE_KEY = 'ytm.spotifyResolveCache.v1'
const MAX_CACHE = 4000
const CACHE_TTL_MS = 90 * 86400_000

const METADATA_EDITION_RE = /\s*(?:[-–—]\s*(?:(?:19|20)\d{2}\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d{2})?|\((?:(?:19|20)\d{2}\s+)?remaster(?:ed)?(?:\s+(?:19|20)\d{2})?\)|\[(?:(?:19|20)\d{2}\s+)?remaster(?:ed)?\]|\((?:deluxe|bonus track|explicit|clean|single version|album version|radio edit|mono|stereo)\)|[-–—]\s*(?:single version|album version|radio edit|mono|stereo|bonus track|from\s+["'“”]?.+))/gi
const FEAT_SUFFIX_RE = /\s*(?:\((?:feat\.?|ft\.?|featuring|with)\s+[^)]+\)|\[(?:feat\.?|ft\.?|featuring|with)\s+[^\]]+\]|(?:feat\.?|ft\.?|featuring)\s+.+)$/gi
const KARAOKE_RE = /\b(karaoke|backing track|playback|minus one|no vocals?|without vocals?|sem (?:voz|vocal)|beat only)\b/i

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
    // Quota safe: trim oldest half and retry once, otherwise keep in memory.
    try {
      const trimmed = Object.entries(cacheLoaded).sort((a, b) => b[1].at - a[1].at)
      cacheLoaded = Object.fromEntries(trimmed.slice(0, Math.floor(trimmed.length / 2)))
      localStorage.setItem(CACHE_KEY, JSON.stringify(cacheLoaded))
    } catch { /* ignore */ }
  }
}

export function resetSpotifyResolveCache() {
  cacheLoaded = {}
  try { localStorage.removeItem(CACHE_KEY) } catch { /* ignore */ }
}

function normFallback(value: string): string {
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

export function spotifyLookupKey(ref: Pick<SpotifyTrackRef, 'title' | 'artist' | 'uri'>): string {
  if (ref.uri && ref.uri.startsWith('spotify:track:')) return ref.uri
  const ak = artistKey(ref.artist) || normFallback(ref.artist)
  const tk = titleKey(ref.title, ref.artist) || normFallback(ref.title)
  return `${ak}::${tk}`
}

export function lookupLocalSpotifyMatch(ref: SpotifyTrackRef): Track | null {
  const tk = titleKey(ref.title, ref.artist) || normFallback(ref.title)
  const ak = artistKey(ref.artist) || normFallback(ref.artist)
  if (!tk || !ak) return null

  const refIsLive = isLikelyLiveOrAudience(ref.title, ref.artist, ref.album || '')
  const refIsRemix = /\b(remix|mix|edit|slowed|sped up|nightcore|acoustic|acustico|unplugged)\b/i.test(ref.title)

  // 1. Check built-in catalog first (instant, zero network) — skip catalog shortcut for explicit live/remix variants
  if (!refIsLive && !refIsRemix) {
    const refCompact = artistCompactKey(ref.artist)
    const catalogHit = TRACKS.find(t => {
      const sameArt = artistKey(t.artist) === ak || (refCompact && sameArtistKey(artistCompactKey(t.artist), refCompact))
      return sameArt && sameSong(titleKey(t.title, t.artist), tk)
    })
    if (catalogHit && !isUnplayable(catalogHit.ytId)) return catalogHit
  }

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
  if (sa.size && sb.size) {
    let common = 0
    for (const w of sa) if (sb.has(w)) common++
    const wordScore = common / Math.max(sa.size, sb.size)
    if (wordScore > 0) return wordScore
  }
  // Fallback for CJK / non-spaced scripts or very short single-word titles: character bigram overlap
  const ca = a.replace(/\s+/g, '')
  const cb = b.replace(/\s+/g, '')
  if (!ca || !cb) return 0
  if (ca === cb) return 1
  if (Math.min(ca.length, cb.length) >= 2 && (ca.includes(cb) || cb.includes(ca))) {
    return Math.min(ca.length, cb.length) / Math.max(ca.length, cb.length)
  }
  if (ca.length < 2 || cb.length < 2) return 0
  const ba = new Set<string>()
  for (let i = 0; i < ca.length - 1; i++) ba.add(ca.slice(i, i + 2))
  const bb = new Set<string>()
  for (let i = 0; i < cb.length - 1; i++) bb.add(cb.slice(i, i + 2))
  let shared = 0
  for (const g of ba) if (bb.has(g)) shared++
  return shared / Math.max(ba.size, bb.size)
}

function sameTextLoose(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a === b) return true
  if (sameSong(a, b)) return true
  const ca = a.replace(/\s+/g, '')
  const cb = b.replace(/\s+/g, '')
  return Math.min(ca.length, cb.length) >= 2 && (ca.includes(cb) || cb.includes(ca))
}

export function scoreSpotifyHit(ref: SpotifyTrackRef, hit: SearchHit): number {
  if (!hit?.id || isUnplayable(hit.id)) return -Infinity

  const refTitleNorm = normFallback(ref.title)
  const hitTitleNorm = normFallback(hit.title)

  // Always block karaoke/backing tracks unless the Spotify track itself explicitly asks for it.
  if (KARAOKE_RE.test(hitTitleNorm) && !KARAOKE_RE.test(refTitleNorm)) return -Infinity

  // Context-aware quality filter: only reject live/instrumental/derivative hits when the target Spotify track is NOT one.
  const refAllowsLive = isLikelyLiveOrAudience(ref.title, ref.artist, ref.album || '')
  if (!refAllowsLive && isLikelyLiveOrAudience(hit.title, hit.artist, hit.album || '')) return -Infinity

  const refAllowsInst = isLikelyInstrumental(ref.title, ref.artist)
  if (!refAllowsInst && isLikelyInstrumental(hit.title, hit.artist, '', hit.id)) return -Infinity

  const refAllowsDerivative = isLikelyDerivativeEdit(ref.title)
  if (!refAllowsDerivative && isLikelyDerivativeEdit(hit.title)) return -Infinity

  const targetTitle = titleKey(ref.title, ref.artist) || refTitleNorm
  const targetArtist = artistKey(ref.artist) || normFallback(ref.artist)
  const hitTitle = titleKey(hit.title, hit.artist) || hitTitleNorm
  const hitArtist = artistKey(hit.artist) || normFallback(hit.artist)

  if (!hitTitle || !targetTitle) return -Infinity

  let score = 0
  // Title similarity (supports Latin, Cyrillic, CJK, Korean, Arabic, symbols)
  if (hitTitle === targetTitle || hitTitleNorm === refTitleNorm) {
    score += 6
  } else if (sameTextLoose(hitTitle, targetTitle)) {
    score += 4.3
  } else {
    const overlap = Math.max(tokenOverlap(targetTitle, hitTitle), tokenOverlap(refTitleNorm, hitTitleNorm))
    if (overlap < 0.42) return -Infinity
    score += overlap * 3.8
  }

  // Artist similarity
  const targetCompact = artistCompactKey(ref.artist)
  const hitCompact = artistCompactKey(hit.artist)
  if (hitArtist === targetArtist || (targetCompact && hitCompact && sameArtistKey(hitCompact, targetCompact))) {
    score += 5
  } else if (hitArtist && targetArtist && (hitArtist.includes(targetArtist) || targetArtist.includes(hitArtist))) {
    score += 3.6
  } else {
    const artistOverlap = tokenOverlap(targetArtist, hitArtist)
    const inTitle = targetArtist.length >= 2 && hitTitleNorm.includes(targetArtist)
    if (artistOverlap >= 0.45) score += artistOverlap * 3.2
    else if (inTitle) score += 2.2
    else score -= 3
  }

  // Remix / version alignment bonus or mild penalty so remixes match remixes and originals match originals
  const refRemix = /\bremix\b/i.test(refTitleNorm)
  const hitRemix = /\bremix\b/i.test(hitTitleNorm)
  if (refRemix && hitRemix) score += 1.4
  else if (refRemix !== hitRemix) score -= 1.2

  // Album closeness bonus when both sides carry album metadata
  if (ref.album && hit.album) {
    const ra = normFallback(ref.album)
    const ha = normFallback(hit.album)
    if (ra && ha && (ra === ha || tokenOverlap(ra, ha) >= 0.6)) score += 1.1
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

export function buildSpotifySearchQueries(ref: SpotifyTrackRef): string[] {
  const artist = (ref.artist || '').replace(/\s+/g, ' ').trim()
  const title = (ref.title || '').replace(/\s+/g, ' ').trim()
  const primaryArtist = artist.split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim() || artist

  const cleanTitle = title
    .replace(METADATA_EDITION_RE, ' ')
    .replace(FEAT_SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const coreTitle = cleanTitle
    .replace(/\(.*?\)|\[.*?\]|\{.*?\}/g, ' ')
    .replace(/\s+[-–—|:]\s+.*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const candidates: string[] = []
  const push = (q: string) => {
    const clean = q.replace(/\s+/g, ' ').trim().slice(0, 160)
    if (clean.length < 2) return
    if (!candidates.some(c => c.toLowerCase() === clean.toLowerCase())) {
      candidates.push(clean)
    }
  }

  // 1. Primary clean query (removes remastered/deluxe noise while keeping remix/acoustic/live qualifiers)
  if (cleanTitle) push(`${primaryArtist} ${cleanTitle}`)
  // 2. Raw exact query (helpful when parentheticals or featured artists are key to the track)
  push(`${artist} ${title}`)
  // 3. Album-assisted query for very short titles (e.g. "18", "Яд", "Over") OR stripped core fallback
  if (title.length <= 4 && ref.album) {
    push(`${primaryArtist} ${title} ${ref.album}`)
  } else if (coreTitle && coreTitle.length >= 2 && coreTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
    push(`${primaryArtist} ${coreTitle}`)
  }

  return candidates.slice(0, 3)
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const RATE_LIMIT_RE = /403|429|limitou|bloqueou|recusou esta conex|troque.*rede|offline|sem conex/i

async function searchWithRetry(
  query: string,
  searchFn: (query: string) => Promise<SearchHit[]>,
  maxRetries: number,
  signal?: AbortSignal,
): Promise<{ ok: true; hits: SearchHit[] } | { ok: false; error: string; rateLimited?: boolean }> {
  let lastErr = 'Falha na busca'
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) return { ok: false, error: 'aborted' }
    try {
      const hits = await searchFn(query)
      return { ok: true, hits: Array.isArray(hits) ? hits : [] }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
      if (RATE_LIMIT_RE.test(lastErr)) {
        // Never retry aggressively when YouTube is rate-limiting or network is offline.
        return { ok: false, error: lastErr, rateLimited: true }
      }
      if (attempt < maxRetries && !signal?.aborted) {
        const backoff = 400 * Math.pow(3, attempt)
        await sleepAbortable(backoff, signal)
      }
    }
  }
  return { ok: false, error: lastErr }
}

export function rememberSpotifyMatch(
  ref: Pick<SpotifyTrackRef, 'title' | 'artist' | 'uri' | 'album'>,
  track: Track,
) {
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
  const ak = artistKey(ref.artist) || normFallback(ref.artist)
  const tk = titleKey(ref.title, ref.artist) || normFallback(ref.title)
  const fallbackKey = `${ak}::${tk}`
  if (fallbackKey !== '::') cache[fallbackKey] = entry
  saveCache()
}

export async function resolveSpotifyTrackDetailed(
  ref: SpotifyTrackRef,
  searchFn: (query: string) => Promise<SearchHit[]> = searchMusic,
  options: { maxRetries?: number; signal?: AbortSignal } = {},
): Promise<SpotifyResolveResult> {
  const local = lookupLocalSpotifyMatch(ref)
  if (local) return { status: 'resolved', track: local, fromCache: true }

  const queries = buildSpotifySearchQueries(ref)
  if (!queries.length) return { status: 'not_found' }

  const maxRetries = options.maxRetries ?? 2
  let sawTransientError = false
  let lastError = ''
  let sawSuccessfulSearch = false

  for (const query of queries) {
    if (options.signal?.aborted) return { status: 'transient_error', error: 'aborted' }
    const res = await searchWithRetry(query, searchFn, maxRetries, options.signal)
    if (!res.ok) {
      sawTransientError = true
      lastError = res.error
      // On network/engine failure, avoid hammering more fallback queries immediately.
      break
    }
    sawSuccessfulSearch = true
    const best = pickBestSpotifyHit(ref, res.hits)
    if (best) {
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
      const ak = artistKey(ref.artist) || normFallback(ref.artist)
      const tk = titleKey(ref.title, ref.artist) || normFallback(ref.title)
      const fallbackKey = `${ak}::${tk}`
      if (fallbackKey !== '::') cache[fallbackKey] = entry
      saveCache()
      return { status: 'resolved', track, fromCache: false }
    }
  }

  if (sawTransientError && !sawSuccessfulSearch) {
    return { status: 'transient_error', error: lastError || 'Falha temporária na busca' }
  }
  return { status: 'not_found' }
}

export async function resolveSpotifyTrack(
  ref: SpotifyTrackRef,
  searchFn: (query: string) => Promise<SearchHit[]> = searchMusic,
): Promise<Track | null> {
  const res = await resolveSpotifyTrackDetailed(ref, searchFn)
  return res.status === 'resolved' ? res.track : null
}

export type SpotifyBatchItemResult<T extends SpotifyTrackRef> = {
  item: T
  status: 'resolved' | 'not_found' | 'transient_error'
  track: Track | null
  error?: string
}

export async function resolveSpotifyBatchDetailed<T extends SpotifyTrackRef>(
  items: T[],
  options: {
    concurrency?: number
    maxRetries?: number
    maxConsecutiveErrors?: number
    delayMs?: number
    signal?: AbortSignal
    searchFn?: (query: string) => Promise<SearchHit[]>
    onItem?: (result: SpotifyBatchItemResult<T>, index: number, done: number, total: number) => void
  } = {},
): Promise<{ results: SpotifyBatchItemResult<T>[]; pausedByErrors: boolean }> {
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 2, 3))
  const maxConsecutiveErrors = options.maxConsecutiveErrors ?? 4
  const delayMs = options.delayMs ?? 0
  const results: SpotifyBatchItemResult<T>[] = new Array(items.length)
  let cursor = 0
  let done = 0
  let consecutiveErrors = 0
  let pausedByErrors = false

  const worker = async () => {
    while (cursor < items.length) {
      if (options.signal?.aborted || pausedByErrors) break
      const idx = cursor++
      const item = items[idx]
      const res = await resolveSpotifyTrackDetailed(item, options.searchFn, {
        maxRetries: options.maxRetries ?? 2,
        signal: options.signal,
      })

      if (options.signal?.aborted && res.status === 'transient_error' && res.error === 'aborted') {
        break
      }

      const itemResult: SpotifyBatchItemResult<T> =
        res.status === 'resolved'
          ? { item, status: 'resolved', track: res.track }
          : res.status === 'transient_error'
            ? { item, status: 'transient_error', track: null, error: res.error }
            : { item, status: 'not_found', track: null }

      if (res.status === 'transient_error') {
        consecutiveErrors += RATE_LIMIT_RE.test(res.error || '') ? 2 : 1
        if (consecutiveErrors >= maxConsecutiveErrors) {
          pausedByErrors = true
        }
      } else {
        consecutiveErrors = 0
      }

      results[idx] = itemResult
      done++
      options.onItem?.(itemResult, idx, done, items.length)

      if (delayMs > 0 && (res.status !== 'resolved' || !res.fromCache) && !options.signal?.aborted && !pausedByErrors) {
        await sleepAbortable(delayMs, options.signal)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return { results: results.filter(Boolean), pausedByErrors }
}

export async function resolveSpotifyBatch<T extends SpotifyTrackRef>(
  items: T[],
  options: {
    concurrency?: number
    maxRetries?: number
    signal?: AbortSignal
    searchFn?: (query: string) => Promise<SearchHit[]>
    onItem?: (item: T, resolved: Track | null, index: number, done: number, total: number) => void
  } = {},
): Promise<{ item: T; track: Track | null }[]> {
  const { results } = await resolveSpotifyBatchDetailed(items, {
    concurrency: options.concurrency,
    maxRetries: options.maxRetries,
    signal: options.signal,
    searchFn: options.searchFn,
    onItem: (res, idx, done, total) => {
      options.onItem?.(res.item, res.track, idx, done, total)
    },
  })
  return results.map(r => ({ item: r.item, track: r.track }))
}

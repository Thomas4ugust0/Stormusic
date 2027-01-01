import { getRepeatDays, DAY_MS, isDownloadRemoved, isUnplayable, removedDownloadSet, recentIds, dislikedIds, unplayableIds } from './listeningPolicy.ts'
// Personal taste model + online Supermix generator.
//
// Signals (per YouTube id, time-decayed with 21-day half-life):
//   like +4 • listened >= 30s +1 • skipped < 30s -1 • dislike -6
// Candidates come from bounded-concurrency YouTube Music "radio" calls over genre-balanced
// seed tracks. They are filtered (repeat interval, no variations of the same song, no disliked
// artists) and blended with an adaptive ~70% validated / ~30% exploratory ratio that smoothly
// expands discovery when strict repeat cooldowns narrow the validated pool.
import { GENRES, TRACKS, type Track } from './data.ts'
import { isLikelyDerivativeEdit, isUnwantedTrack } from './musicFilter.ts'
import { loadSpotifyTaste } from './spotifyImport.ts'
import { relatedMusic, relatedMusicRich, searchMusic, type RadioMetadata, type RichRelatedResponse, type SearchHit } from './stream.ts'
import type { Profile } from './supermix.ts'

export type Signal = 'listen' | 'skip' | 'like' | 'dislike' | 'unlike'
type Ev = { y: string; k: Signal; at: number }
type Meta = { title: string; artist: string; dur: number; sub: string; genre?: string }
type Store = { ev: Ev[]; meta: Record<string, Meta>; playedAt: Record<string, number> }
export type Kind = 'fav' | 'disc'
export type Mix = { at: number; tracks: Track[]; kinds: Record<string, Kind>; online: boolean; harvestedByGenre?: Record<string, Track[]> }

export const REFRESH_MS = 12 * 3600_000
const HALF_LIFE_MS = 21 * 24 * 3600_000
const W: Record<Signal, number> = { like: 4, listen: 1, skip: -1, dislike: -6, unlike: -4 }
const KEY = 'ytm.taste'
const MIX_KEY = 'ytm.supermix'
const ARTIST_SEEDS_KEY = 'ytm.artistSeeds.v1'
const ARTIST_CATALOG_KEY = 'ytm.artistCatalog.v1'

export function loadArtistSeeds(): Record<string, Track> {
  try {
    const parsed = JSON.parse(localStorage.getItem(ARTIST_SEEDS_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function loadArtistTracks(): Record<string, Track[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(ARTIST_CATALOG_KEY) || '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function rememberArtistTracks(artist: string, tracks: Track[]) {
  const ak = artistKey(artist)
  if (!ak || !tracks.length) return
  const catalog = loadArtistTracks()
  const dedup: Track[] = []
  const seen = new Set<string>()
  for (const t of tracks) {
    if (!t?.ytId || seen.has(t.ytId)) continue
    seen.add(t.ytId)
    dedup.push({ ...t })
    if (dedup.length >= 6) break
  }
  if (!dedup.length) return
  catalog[ak] = dedup
  const keys = Object.keys(catalog)
  if (keys.length > 120) {
    for (const oldKey of keys.slice(0, keys.length - 120)) delete catalog[oldKey]
  }
  try { localStorage.setItem(ARTIST_CATALOG_KEY, JSON.stringify(catalog)) } catch { /* quota safe */ }
}

export function rememberArtistSeed(artist: string, track: Track) {
  const ak = artistKey(artist)
  if (!ak || !track?.ytId) return
  const seeds = loadArtistSeeds()
  seeds[ak] = { ...track }
  const keys = Object.keys(seeds)
  if (keys.length > 120) {
    for (const oldKey of keys.slice(0, keys.length - 120)) delete seeds[oldKey]
  }
  try { localStorage.setItem(ARTIST_SEEDS_KEY, JSON.stringify(seeds)) } catch { /* quota safe */ }
  store.meta[track.ytId] = {
    title: track.title,
    artist: track.artist,
    dur: knownDuration(track.ytId, track.dur),
    sub: track.sub && track.sub !== 'Música' && track.sub !== 'Music' ? track.sub : '',
    genre: track.genre !== 'yt' ? track.genre : store.meta[track.ytId]?.genre,
  }
  save()
}

async function resolveMissingArtistSeeds(
  profile: Profile | null,
  maxLookups = 6,
  dayOffset = Math.floor(Date.now() / DAY_MS),
) {
  if (!profile?.artists?.length) return
  const existingSeeds = loadArtistSeeds()
  const existingCatalog = loadArtistTracks()
  const chosen = profile.artists
  const rotated = chosen.map((_, i) => chosen[(i + dayOffset) % chosen.length])
  const missing: string[] = []
  const seenAk = new Set<string>()
  for (const name of rotated) {
    const ak = artistKey(name)
    if (!ak || seenAk.has(ak)) continue
    seenAk.add(ak)
    const hasSeed = !!existingSeeds[ak] || TRACKS.some(t => sameArtistKey(artistCompactKey(t.artist), artistCompactKey(name)))
    const hasCatalog = (existingCatalog[ak]?.length ?? 0) >= 2 || TRACKS.filter(t => sameArtistKey(artistCompactKey(t.artist), artistCompactKey(name))).length >= 2
    if (hasSeed && hasCatalog) continue
    missing.push(name)
    if (missing.length >= maxLookups) break
  }
  if (!missing.length) return
  await mapBounded(missing, 2, async (name) => {
    const hits = await searchMusic(name)
    const targetCompact = artistCompactKey(name)
    const targetKey = artistKey(name)
    const cleanHits = hits.filter(h => !isUnwantedTrack(h.title, h.artist, '', h.album || '', h.id) && !isUnplayable(h.id))
    const exactMatches = cleanHits.filter(h => {
      const hCompact = artistCompactKey(h.artist)
      const hKey = artistKey(h.artist)
      return (targetCompact && hCompact && sameArtistKey(hCompact, targetCompact)) ||
        (hKey && targetKey && (hKey === targetKey || hKey.includes(targetKey) || targetKey.includes(hKey)))
    })
    const chosenTracks = (exactMatches.length ? exactMatches : cleanHits.slice(0, 2)).slice(0, 6).map(hitToTrack)
    if (chosenTracks.length) {
      rememberArtistSeed(name, chosenTracks[0])
      rememberArtistTracks(name, chosenTracks)
    }
  })
}

const TRACK_BY_YTID = new Map<string, Track>(TRACKS.map(t => [t.ytId, t]))

const load = (): Store => { try { const s = JSON.parse(localStorage.getItem(KEY) || ''); return { ev: s.ev ?? [], meta: s.meta ?? {}, playedAt: s.playedAt ?? {} } } catch { return { ev: [], meta: {}, playedAt: {} } } }
let store = load()
let latestVotesCache: Map<string, Signal> | null = null
const invalidateVotes = () => { latestVotesCache = null }
function getLatestVotes(): Map<string, Signal> {
  if (latestVotesCache) return latestVotesCache
  const votes = new Map<string, Signal>()
  for (let i = 0; i < store.ev.length; i++) {
    const e = store.ev[i]
    if (e.k === 'like' || e.k === 'dislike' || e.k === 'unlike') votes.set(e.y, e.k)
  }
  latestVotesCache = votes
  return votes
}
export const reloadTaste = () => { store = load(); invalidateVotes() }
const save = () => localStorage.setItem(KEY, JSON.stringify(store))
export const flushTaste = () => save()

/** Preserve resolved metadata without adding a taste signal. */
export function rememberDuration(id: string, duration: number, track?: Track) {
  if (!Number.isFinite(duration) || duration < 0) return
  const t = track || TRACK_BY_YTID.get(id)
  const previous = store.meta[id]
  if (previous || t) {
    store.meta[id] = {
      title: previous?.title || t?.title || '',
      artist: previous?.artist || t?.artist || '',
      sub: previous?.sub || t?.sub || '',
      genre: previous?.genre || (t && t.genre !== 'yt' ? t.genre : undefined),
      dur: duration || previous?.dur || 0,
    }
    save()
  }
  const mix = savedMix()
  if (mix?.tracks.some((t) => t.ytId === id)) {
    for (const t of mix.tracks) if (t.ytId === id) { t.dur = duration; store.meta[id] = { ...store.meta[id], title: t.title || '', artist: t.artist || '', sub: t.sub || '', dur: Number.isFinite(duration) && duration >= 0 ? duration : 0 } }
    localStorage.setItem(MIX_KEY, JSON.stringify(mix)); save()
  }
}
export const knownDuration = (id: string, fallback = 0) => store.meta[id]?.dur || fallback

/** Upgrade previously unknown artist/title metadata once resolved from the engine. */
export function rememberTrackInfo(id: string, info: { artist?: string; title?: string; duration?: number }) {
  const cleanArtist = (info.artist || '').trim()
  const cleanTitle = (info.title || '').trim()
  if (!cleanArtist && !cleanTitle) return
  const prev = store.meta[id]
  let changed = false
  if (prev) {
    const nextArtist = (!prev.artist || prev.artist === 'Desconhecido') && cleanArtist ? cleanArtist : prev.artist
    const nextTitle = !prev.title && cleanTitle ? cleanTitle : prev.title
    const nextDur = (info.duration && info.duration > 0) ? info.duration : prev.dur
    if (nextArtist !== prev.artist || nextTitle !== prev.title || nextDur !== prev.dur) {
      store.meta[id] = { ...prev, artist: nextArtist, title: nextTitle, dur: nextDur }
      changed = true
    }
  }
  const mix = savedMix()
  if (mix?.tracks.some(t => t.ytId === id)) {
    let mixDirty = false
    for (const t of mix.tracks) {
      if (t.ytId !== id) continue
      if ((!t.artist || t.artist === 'Desconhecido') && cleanArtist) { t.artist = cleanArtist; mixDirty = true }
      if (info.duration && info.duration > 0 && !t.dur) { t.dur = info.duration; mixDirty = true }
    }
    if (mixDirty) localStorage.setItem(MIX_KEY, JSON.stringify(mix))
  }
  if (changed) save()
}

// --- normalisation: detects "variations of the same song" ----------------------------------
const NOISE = /\b(feat|ft|featuring|with|remaster(ed)?|\d{4} remaster|live|ao vivo|acoustic|acustico|remix|mix|edit|radio edit|extended|version|versao|cover|karaoke|instrumental|lyrics?|letra|legendado|official|oficial|video|clipe|audio|visualizer|hd|4k|sped up|slowed|reverb|nightcore|8d|mono|stereo|demo|deluxe|bonus track|single|explicit|clean)\b/g
const TRAILING_NOISE = /\b(remaster(ed)?|(?:19|20)\d{2}|official|oficial|audio|video|clipe|visualizer|lyrics?|letra|legendado|edit|radio|extended|version|versao|remix|mix|acoustic|acustico|live|ao vivo|single|explicit|clean|deluxe|bonus|mono|stereo|demo|sped up|slowed|reverb|nightcore|8d|hd|4k|feat|ft|from|original|soundtrack|theme)\b/
const GENERIC_ARTISTS = new Set(['', 'desconhecido', 'unknown', 'artista', 'various artists', 'variousartists', 'topic', 'music'])
const CHANNEL_SUFFIX_CLEAN = /\s*(?:-?\s*topic|vevo|official(?:\s+channel)?|oficial)\s*$/i

const artistKeyCache = new Map<string, string>()
const artistCompactCache = new Map<string, string>()
const titleKeyCache = new Map<string, string>()

export const artistKey = (a: string) => {
  const cached = artistKeyCache.get(a)
  if (cached !== undefined) return cached
  const primary = (a || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/,|&| x | e | feat\.?| ft\.?/)[0]
  const unicodeClean = primary.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const result = unicodeClean || (a || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
  if (artistKeyCache.size > 2000) artistKeyCache.clear()
  artistKeyCache.set(a, result)
  return result
}

export function artistCompactKey(a: string): string {
  const key = a || ''
  const cached = artistCompactCache.get(key)
  if (cached !== undefined) return cached
  const cleaned = key.replace(CHANNEL_SUFFIX_CLEAN, '').replace(/^official\s+/i, '').trim()
  const primary = artistKey(cleaned)
  const compact = primary.replace(/\s+/g, '')
  const result = GENERIC_ARTISTS.has(primary) || GENERIC_ARTISTS.has(compact) ? '' : compact
  if (artistCompactCache.size > 2000) artistCompactCache.clear()
  artistCompactCache.set(key, result)
  return result
}

export function sameArtistKey(a: string, b: string): boolean {
  if (!a || !b) return true
  if (a === b) return true
  return Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))
}

export function titleKey(t: string, artist?: string): string {
  const cacheKey = `${artist || ''}\0${t || ''}`
  const cached = titleKeyCache.get(cacheKey)
  if (cached !== undefined) return cached
  let s = (t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\(.*?\)|\[.*?\]|\{.*?\}/g, ' ')
    .trim()
  const aCompact = artist ? artistCompactKey(artist) : ''
  const sep = /^(.{2,60}?)\s+[-–—|:]\s+(.{2,})$/.exec(s)
  if (sep) {
    const left = sep[1].trim()
    const right = sep[2].trim()
    const leftCompact = artistCompactKey(left)
    if (aCompact && leftCompact && sameArtistKey(leftCompact, aCompact)) {
      s = right
    } else if (TRAILING_NOISE.test(right)) {
      s = left
    }
  }
  const trailing = /\s[-–—|:]\s(.+)$/.exec(s)
  if (trailing && TRAILING_NOISE.test(trailing[1])) {
    s = s.slice(0, trailing.index).trim()
  }
  const cleaned = s
    .replace(/\b(feat|ft)\.?\s.*$/, ' ')
    .replace(NOISE, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const fallback = (t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const result = cleaned || fallback
  if (titleKeyCache.size > 2000) titleKeyCache.clear()
  titleKeyCache.set(cacheKey, result)
  return result
}

export const sameSong = (a: string, b: string) => !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 5 && (a.includes(b) || b.includes(a))))

export function isSameTrackSong(
  a: Pick<Track, 'ytId' | 'title' | 'artist'>,
  b: Pick<Track, 'ytId' | 'title' | 'artist'>,
): boolean {
  if (a.ytId && b.ytId && a.ytId === b.ytId) return true
  const ta = titleKey(a.title, a.artist)
  const tb = titleKey(b.title, b.artist)
  if (!sameSong(ta, tb)) return false
  return sameArtistKey(artistCompactKey(a.artist), artistCompactKey(b.artist))
}

const CATALOG_GENRE_BY_ARTIST = new Map<string, string>(
  TRACKS.map(t => [artistKey(t.artist), t.genre]),
)

export function inferGenre(track: Pick<Track, 'artist' | 'genre'>): string {
  if (track.genre && track.genre !== 'yt') return track.genre
  return CATALOG_GENRE_BY_ARTIST.get(artistKey(track.artist)) || 'yt'
}

// --- signals --------------------------------------------------------------------------------
export function record(t: Track, k: Signal, now = Date.now(), deferSave = false) {
  store.meta[t.ytId] = {
    title: t.title,
    artist: t.artist,
    dur: knownDuration(t.ytId, t.dur),
    sub: t.sub,
    genre: t.genre !== 'yt' ? t.genre : store.meta[t.ytId]?.genre,
  }
  if (k === 'listen' || k === 'skip') store.playedAt[t.ytId] = now
  const event: Ev = { y: t.ytId, k, at: now }
  store.ev.push(event)
  if (latestVotesCache && (k === 'like' || k === 'dislike' || k === 'unlike')) {
    latestVotesCache.set(t.ytId, k)
  }
  let dropped: Ev[] = []
  if (store.ev.length > 3000) {
    // Always preserve the latest explicit vote per track when trimming listening history.
    const latestVoteIndex = new Map<string, number>()
    for (let i = 0; i < store.ev.length; i++) {
      const ev = store.ev[i]
      if (ev.k === 'like' || ev.k === 'dislike' || ev.k === 'unlike') latestVoteIndex.set(ev.y, i)
    }
    const pinned = new Set(latestVoteIndex.values())
    const cutoff = store.ev.length - 3000
    const kept: Ev[] = []
    for (let i = 0; i < store.ev.length; i++) {
      if (i >= cutoff || pinned.has(i)) kept.push(store.ev[i])
      else dropped.push(store.ev[i])
    }
    store.ev = kept
  }
  if (!deferSave) save()
  return () => {
    if (!store.ev.includes(event)) return
    store.ev = [...dropped, ...store.ev.filter(e => e !== event)]
    invalidateVotes()
    save()
  }
}
/** Called when playback leaves a track. */
export const SKIP_MIN_SEC = 1
export function tasteEvents(): Ev[] {
  const latest = new Map<string, number>()
  const events = store.ev.map(event => {
    if (event.k === 'listen' || event.k === 'skip') latest.set(event.y, Math.max(latest.get(event.y) ?? -Infinity, event.at))
    return { ...event }
  })
  for (const [y, at] of Object.entries(store.playedAt)) {
    if ((latest.get(y) ?? -Infinity) < at) events.push({ y, at, k: 'listen' })
  }
  return events
}
/** Persist playback independently of capped taste events, including short sessions. */
export function markPlayed(t: Track, now = Date.now(), deferSave = false) {
  store.playedAt[t.ytId] = now
  store.meta[t.ytId] = {
    title: t.title,
    artist: t.artist,
    dur: knownDuration(t.ytId, t.dur),
    sub: t.sub,
    genre: t.genre !== 'yt' ? t.genre : store.meta[t.ytId]?.genre,
  }
  for (const [id, at] of Object.entries(store.playedAt)) if (now - at >= 10 * DAY_MS) delete store.playedAt[id]
  if (!deferSave) save()
}
export function recentPlayedSummary(now = Date.now(), days = getRepeatDays()): { id: string; at: number; title: string; artist: string }[] {
  const windowDays = Math.max(0, Math.min(10, Math.floor(days)))
  if (windowDays <= 0) return []
  const cutoff = now - windowDays * DAY_MS
  const latest = new Map<string, number>()
  for (let i = 0; i < store.ev.length; i++) {
    const e = store.ev[i]
    if ((e.k === 'listen' || e.k === 'skip') && e.at <= now && e.at > cutoff) {
      latest.set(e.y, Math.max(latest.get(e.y) ?? 0, e.at))
    }
  }
  for (const [y, at] of Object.entries(store.playedAt)) {
    if (at <= now && at > cutoff) latest.set(y, Math.max(latest.get(y) ?? 0, at))
  }
  return [...latest.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 200)
    .map(([id, at]) => {
      const m = store.meta[id]
      const cat = m ? null : TRACK_BY_YTID.get(id)
      return { id, at, title: m?.title || cat?.title || '', artist: m?.artist || cat?.artist || '' }
    })
}

export function eligibleTracks(
  tracks: Track[],
  now = Date.now(),
  excludeTracks?: Pick<Track, 'ytId' | 'title' | 'artist'>[],
): Track[] {
  if (!tracks.length) return []
  const windowDays = getRepeatDays()
  const cutoff = now - windowDays * DAY_MS
  const recent = new Set<string>()
  if (windowDays > 0) {
    for (let i = 0; i < store.ev.length; i++) {
      const e = store.ev[i]
      if (e.at <= now && e.at > cutoff && (e.k === 'listen' || e.k === 'skip')) recent.add(e.y)
    }
    for (const [y, at] of Object.entries(store.playedAt)) {
      if (at <= now && at > cutoff) recent.add(y)
    }
  }
  const votes = getLatestVotes()
  const removed = removedDownloadSet()
  const broken = unplayableIds(now)
  const heardExact = new Set<string>()
  const heardEntries: { artist: string; title: string }[] = []
  const excludedIds = new Set<string>()
  for (const id of recent) {
    const meta = store.meta[id] || TRACK_BY_YTID.get(id)
    if (!meta) continue
    const title = titleKey(meta.title, meta.artist)
    if (!title) continue
    const artist = artistCompactKey(meta.artist)
    const exact = `${artist}::${title}`
    if (!heardExact.has(exact)) {
      heardExact.add(exact)
      heardEntries.push({ artist, title })
    }
  }
  for (const ex of excludeTracks || []) {
    if (ex.ytId) excludedIds.add(ex.ytId)
    const title = titleKey(ex.title, ex.artist)
    if (title) {
      const artist = artistCompactKey(ex.artist)
      const exact = `${artist}::${title}`
      if (!heardExact.has(exact)) {
        heardExact.add(exact)
        heardEntries.push({ artist, title })
      }
    }
  }
  const seen = new Set<string>()
  const seenExact = new Set<string>()
  const seenEntries: { artist: string; title: string }[] = []
  return tracks.filter(t => {
    if (seen.has(t.ytId) || excludedIds.has(t.ytId) || recent.has(t.ytId) || votes.get(t.ytId) === 'dislike' || removed.has(t.ytId) || broken.has(t.ytId) || isUnwantedTrack(t.title, t.artist, t.genre, t.sub, t.ytId)) return false
    const ak = artistCompactKey(t.artist)
    const title = titleKey(t.title, t.artist)
    if (title) {
      const exact = `${ak}::${title}`
      if (heardExact.has(exact) || seenExact.has(exact)) return false
      if (heardEntries.some(prev => sameSong(prev.title, title) && sameArtistKey(prev.artist, ak))) return false
      if (seenEntries.some(prev => sameSong(prev.title, title) && sameArtistKey(prev.artist, ak))) return false
      seenExact.add(exact)
      seenEntries.push({ artist: ak, title })
    }
    seen.add(t.ytId); return true
  })
}
export function recordPlayback(t: Track, listenedSec: number, finished: boolean, now = Date.now(), deferSave = false) {
  if (finished || listenedSec >= 30) record(t, 'listen', now, deferSave)
  else if (listenedSec >= SKIP_MIN_SEC) record(t, 'skip', now, deferSave)
}

const decay = (at: number, now: number) => Math.pow(0.5, (now - at) / HALF_LIFE_MS)

export function scoreTaste(
  profile: Profile | null,
  events: Ev[],
  metadata: Record<string, Meta>,
  now: number,
  spotifyWeights?: Record<string, number> | null,
) {
  const track = new Map<string, number>()
  const artist = new Map<string, number>()
  const artistCompact = new Map<string, number>()
  const bumpArtistWeight = (rawName: string, delta: number) => {
    const cleaned = (rawName || '').replace(CHANNEL_SUFFIX_CLEAN, '').replace(/^official\s+/i, '').trim()
    const ak = artistKey(cleaned || rawName)
    if (ak) artist.set(ak, (artist.get(ak) ?? 0) + delta)
    const ck = artistCompactKey(rawName)
    if (ck) artistCompact.set(ck, (artistCompact.get(ck) ?? 0) + delta)
  }
  const recent = recentIds(events, now)
  const recentKeys: string[] = []
  const recentMs = getRepeatDays() * DAY_MS
  for (const e of events) {
    const m = metadata[e.y]; if (!m) continue
    const w = W[e.k] * decay(e.at, now)
    track.set(e.y, (track.get(e.y) ?? 0) + w)
    bumpArtistWeight(m.artist, w * (e.k === 'listen' || e.k === 'skip' ? 0.5 : 0.8))
    if (e.at <= now && now - e.at < recentMs && (e.k === 'listen' || e.k === 'skip')) { recent.add(e.y); recentKeys.push(titleKey(m.title, m.artist)) }
  }
  // explicit like/dislike state = last explicit vote
  const vote = new Map<string, Signal>()
  for (const e of events) if (e.k === 'like' || e.k === 'dislike') vote.set(e.y, e.k); else if (e.k === 'unlike') vote.delete(e.y)
  for (const a of profile?.artists ?? []) bumpArtistWeight(a, 3)
  const spWeights = spotifyWeights === undefined ? loadSpotifyTaste()?.artistWeights : spotifyWeights
  if (spWeights) {
    for (const [ak, weight] of Object.entries(spWeights)) {
      if (ak && Number.isFinite(weight) && weight > 0) {
        artist.set(ak, (artist.get(ak) ?? 0) + weight * 0.75)
        const ck = ak.replace(/\s+/g, '')
        if (ck) artistCompact.set(ck, (artistCompact.get(ck) ?? 0) + weight * 0.75)
      }
    }
  }
  return { track, artist, artistCompact, recent, recentKeys, vote }
}

function lookupArtistAffinity(m: ReturnType<typeof scoreTaste>, rawArtist: string): number {
  const cleaned = (rawArtist || '').replace(CHANNEL_SUFFIX_CLEAN, '').replace(/^official\s+/i, '').trim()
  const ak = artistKey(cleaned || rawArtist)
  const direct = ak ? m.artist.get(ak) : undefined
  if (direct !== undefined) return direct
  const ck = artistCompactKey(rawArtist)
  if (!ck) return 0
  const compactHit = m.artistCompact.get(ck)
  if (compactHit !== undefined) return compactHit
  for (const [key, val] of m.artistCompact) {
    if (key && sameArtistKey(key, ck)) return val
  }
  return 0
}

/**
 * Seeds resolved Spotify tracks into the taste model so recommendations adapt immediately.
 * Listen signals are timestamped just outside the max 10-day repeat window so imported
 * favorites act as active Supermix seeds without being blocked from immediate playback.
 */
export function seedSpotifyTasteTracks(
  entries: { track: Track; liked: boolean; score?: number }[],
  now = Date.now(),
): { addedLikes: Track[]; seededCount: number } {
  const addedLikes: Track[] = []
  let seededCount = 0
  const seedListenAt = Math.max(0, now - 11 * DAY_MS)
  const latestVote = new Map<string, Signal>()
  const existingListens = new Set<string>()
  for (const ev of store.ev) {
    if (ev.k === 'like' || ev.k === 'dislike' || ev.k === 'unlike') latestVote.set(ev.y, ev.k)
    if (ev.k === 'listen') existingListens.add(ev.y)
  }

  for (const entry of entries) {
    const t = entry.track
    if (!t?.ytId) continue
    store.meta[t.ytId] = {
      title: t.title,
      artist: t.artist,
      dur: knownDuration(t.ytId, t.dur),
      sub: t.sub || 'Spotify',
      genre: t.genre !== 'yt' ? t.genre : store.meta[t.ytId]?.genre,
    }
    const vote = latestVote.get(t.ytId)
    if (vote === 'dislike') continue

    if (entry.liked && vote !== 'like') {
      store.ev.push({ y: t.ytId, k: 'like', at: now })
      latestVote.set(t.ytId, 'like')
      addedLikes.push(t)
      seededCount++
    } else if (!existingListens.has(t.ytId)) {
      const repeats = (entry.score ?? 1) >= 6 ? 2 : 1
      for (let i = 0; i < repeats; i++) {
        store.ev.push({ y: t.ytId, k: 'listen', at: seedListenAt - i * 1000 })
      }
      existingListens.add(t.ytId)
      seededCount++
    }
  }

  if (store.ev.length > 3000) {
    const latestVoteIndex = new Map<string, number>()
    for (let i = 0; i < store.ev.length; i++) {
      const ev = store.ev[i]
      if (ev.k === 'like' || ev.k === 'dislike' || ev.k === 'unlike') latestVoteIndex.set(ev.y, i)
    }
    const pinned = new Set(latestVoteIndex.values())
    const cutoff = store.ev.length - 3000
    store.ev = store.ev.filter((_, i) => i >= cutoff || pinned.has(i))
  }
  if (seededCount > 0 || addedLikes.length > 0) { invalidateVotes(); save() }
  return { addedLikes, seededCount }
}
export const model = (profile: Profile | null, now = Date.now()) => {
  const result = scoreTaste(profile, store.ev, store.meta, now)
  for (const [id, at] of Object.entries(store.playedAt)) if (at <= now && now - at < getRepeatDays() * DAY_MS) {
    result.recent.add(id)
    if (store.meta[id]) result.recentKeys.push(titleKey(store.meta[id].title, store.meta[id].artist))
  }
  return result
}

export const isLiked = (ytId: string) => getLatestVotes().get(ytId) === 'like'
export function explicitVotes(): Map<string, 'like' | 'dislike' | 'unlike'> {
  return new Map(getLatestVotes() as Map<string, 'like' | 'dislike' | 'unlike'>)
}
export function likedTracks(): Track[] {
  const out: Track[] = []
  for (const [y, v] of getLatestVotes()) {
    if (v !== 'like') continue
    const t = toTrack(y)
    if (t) out.push(t)
  }
  return out.reverse()
}
export const stats = () => { const m = model(null); return { signals: store.ev.length, liked: [...m.vote.values()].filter((v) => v === 'like').length, artists: [...m.artist.values()].filter((v) => v > 0.5).length } }

function toTrack(y: string): Track | null {
  const local = TRACK_BY_YTID.get(y); if (local) return { ...local, dur: knownDuration(y, local.dur) }
  const m = store.meta[y]; if (!m) return null
  const cleanSub = m.sub && !/^(m[uú]sica|music|spotify)$/i.test(m.sub.trim()) ? m.sub : ''
  return { id: 'yt:' + y, ytId: y, title: m.title, artist: m.artist, genre: m.genre || inferGenre({ artist: m.artist, genre: 'yt' }), sub: cleanSub, moods: [], energy: 0.5, dur: m.dur }
}
const ARTIST_TITLE_SPLIT_RE = /^(.{2,60}?)\s+(?:-|–|—)\s+(.{2,})$/
const INVALID_ARTIST_RE = /^(?:desconhecido|unknown|various artists|topic|music)$/i

function resolveArtistAndTitleFromHit(h: SearchHit): { artist: string; title: string } {
  let title = (h.title || '').trim()
  let artist = (h.artist || '').trim()
  if (!artist || INVALID_ARTIST_RE.test(artist)) {
    const saved = store.meta[h.id]?.artist?.trim()
    if (saved && !INVALID_ARTIST_RE.test(saved)) artist = saved
  }
  const split = ARTIST_TITLE_SPLIT_RE.exec(title)
  if (!artist || INVALID_ARTIST_RE.test(artist)) {
    if (split && split[1].trim() && split[2].trim()) {
      artist = split[1].trim()
      title = split[2].trim()
    }
  } else if (split && split[1].trim() && split[2].trim()) {
    const leftCompact = artistCompactKey(split[1])
    const artistCompact = artistCompactKey(artist)
    if (leftCompact && artistCompact && sameArtistKey(leftCompact, artistCompact)) {
      title = split[2].trim()
    }
  }
  return { artist: artist || 'Artista', title: title || h.title }
}

export const hitToTrack = (h: SearchHit): Track => {
  const { artist, title } = resolveArtistAndTitleFromHit(h)
  const rawAlbum = (h.album || '').trim()
  const sub = rawAlbum && !/^(m[uú]sica|music|spotify)$/i.test(rawAlbum) ? rawAlbum : ''
  return { id: 'yt:' + h.id, ytId: h.id, title, artist, genre: inferGenre({ artist, genre: 'yt' }), sub, moods: [], energy: 0.5, dur: knownDuration(h.id, h.duration ?? 0) }
}
export const hitToGenreTrack = (h: SearchHit, genreHint: string): Track => {
  const track = hitToTrack(h)
  return genreHint && genreHint !== 'yt' ? { ...track, genre: genreHint } : track
}

// --- generator ------------------------------------------------------------------------------
export type Cand = { t: Track; rank: number; votes: number }

async function mapBounded<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++
      try { results[idx] = { status: 'fulfilled', value: await fn(items[idx]) } }
      catch (reason) { results[idx] = { status: 'rejected', reason } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
  return results
}

export function pickSeeds(
  profile: Profile | null,
  m: ReturnType<typeof scoreTaste>,
  n: number,
  dayOffset = Math.floor(Date.now() / DAY_MS),
): Track[] {
  const pos = [...m.track]
    .filter(([y, s]) => s > 0.3 && m.vote.get(y) !== 'dislike')
    .map(([y, s]) => ({ t: toTrack(y), s }))
    .filter((x): x is { t: Track; s: number } => !!x.t)

  const out: Track[] = []
  const per = new Map<string, number>()
  const addSeed = (t: Track) => {
    const ak = artistCompactKey(t.artist) || artistKey(t.artist)
    if (out.some(o => o.ytId === t.ytId) || (per.get(ak) ?? 0) >= 2) return false
    per.set(ak, (per.get(ak) ?? 0) + 1)
    out.push(t)
    return true
  }

  // 1. Prioritize the user's chosen onboarding artists (rotated daily across all chosen artists).
  // Fresh profiles anchor primarily on chosen artists; established profiles still reserve a majority of seeds for them.
  const customSeeds = loadArtistSeeds()
  const customCatalog = loadArtistTracks()
  const chosenArtists = profile?.artists?.length ? profile.artists : []
  if (chosenArtists.length) {
    const rotatedArtists = chosenArtists.map((_, i) => chosenArtists[(i + dayOffset) % chosenArtists.length])
    const maxArtistSeeds = pos.length < 4
      ? Math.min(chosenArtists.length, n)
      : Math.min(chosenArtists.length, Math.max(3, Math.ceil(n * 0.65)))
    let addedFromArtists = 0
    for (const artistName of rotatedArtists) {
      if (addedFromArtists >= maxArtistSeeds || out.length >= n) break
      const ak = artistKey(artistName)
      const ck = artistCompactKey(artistName)
      const dedupKey = ck || ak
      if (!dedupKey || per.has(dedupKey)) continue
      const positiveByArtist = pos
        .filter(x => (ck && sameArtistKey(artistCompactKey(x.t.artist), ck)) || artistKey(x.t.artist) === ak)
        .sort((a, b) => b.s - a.s)[0]?.t
      const cachedList = (customCatalog[ak] || []).filter(t => m.vote.get(t.ytId) !== 'dislike' && !isUnplayable(t.ytId))
      const catalogByArtist = TRACKS.filter(x =>
        ((ck && sameArtistKey(artistCompactKey(x.artist), ck)) || artistKey(x.artist) === ak) &&
        m.vote.get(x.ytId) !== 'dislike' && !isUnplayable(x.ytId),
      )
      const pick = positiveByArtist
        ?? (cachedList.length ? cachedList[dayOffset % cachedList.length] : undefined)
        ?? customSeeds[ak]
        ?? (catalogByArtist.length ? catalogByArtist[dayOffset % catalogByArtist.length] : undefined)
      if (pick && m.vote.get(pick.ytId) !== 'dislike' && !isUnplayable(pick.ytId)) {
        if (addSeed(pick)) addedFromArtists++
      }
    }
  }

  // 2. Ensure genre diversity across the user's chosen genres without crowding out explicitly chosen artists.
  const chosenGenres = profile?.genres?.length ? profile.genres : []
  const maxCatalogFallback = out.length >= Math.min(n, 3) ? 0 : (pos.length >= 4 ? 1 : Math.min(n - out.length, 4))
  let catalogFallbacksUsed = 0
  if (chosenGenres.length && out.length < n) {
    const rotated = chosenGenres.map((_, i) => chosenGenres[(i + dayOffset) % chosenGenres.length])
    for (const gid of rotated) {
      if (out.length >= n) break
      const positiveInGenre = pos.filter(x => x.t.genre === gid).sort((a, b) => b.s - a.s)
      if (positiveInGenre.length) {
        addSeed(positiveInGenre[0].t)
        continue
      }
      if (catalogFallbacksUsed < maxCatalogFallback) {
        const catalogInGenre = TRACKS.filter(t => t.genre === gid && m.vote.get(t.ytId) !== 'dislike')
        if (catalogInGenre.length) {
          const picked = catalogInGenre[(dayOffset + out.length) % catalogInGenre.length]
          if (addSeed(picked)) catalogFallbacksUsed++
        }
      }
    }
  }

  // 3. Weighted sampling over positive tracks (max 2 per artist) for validated taste depth.
  const remaining = pos.filter(x => !out.some(o => o.ytId === x.t.ytId))
  while (out.length < n && remaining.length) {
    const total = remaining.reduce((a, x) => a + x.s, 0)
    let r = Math.random() * total
    let i = 0
    for (; i < remaining.length - 1; i++) { r -= remaining[i].s; if (r <= 0) break }
    const [x] = remaining.splice(i, 1)
    addSeed(x.t)
  }

  // 4. Cold start fallback: remaining onboarding artists, then chosen genre catalog.
  if (out.length < Math.min(n, 4)) {
    for (const a of [...chosenArtists].sort(() => Math.random() - 0.5)) {
      const ak = artistKey(a)
      const ck = artistCompactKey(a)
      const cachedList = customCatalog[ak] || []
      const t = cachedList[0] || customSeeds[ak] || TRACKS.filter((x) =>
        (ck && sameArtistKey(artistCompactKey(x.artist), ck)) || artistKey(x.artist) === ak,
      ).sort(() => Math.random() - 0.5)[0]
      if (t) addSeed(t)
      if (out.length >= n) break
    }
  }
  if (out.length < Math.min(n, 3)) {
    const fallbackGenres = chosenGenres.length ? chosenGenres : GENRES.slice(0, 3).map(g => g.id)
    for (const gid of fallbackGenres) {
      const t = TRACKS.find(x => x.genre === gid)
      if (t) addSeed(t)
      if (out.length >= n) break
    }
  }
  return out
}

async function candidates(seeds: Track[]): Promise<{ pool: Map<string, Cand>; byGenre: Record<string, Track[]> }> {
  const uniqueSeeds = seeds.filter((s, i, arr) => arr.findIndex(x => x.ytId === s.ytId) === i)
  const pool = new Map<string, Cand>()
  const byGenre: Record<string, Track[]> = {}
  // Bounded concurrency (2) avoids mobile CPU/battery spikes and extractor contention.
  const res = await mapBounded(uniqueSeeds, 2, async (s) => ({ seed: s, hits: await relatedMusic(s.ytId, 40) }))
  res.forEach((r) => {
    if (r.status !== 'fulfilled') return
    const { seed, hits } = r.value
    const seedGenre = seed.genre !== 'yt' ? seed.genre : inferGenre(seed)
    hits.forEach((h, i) => {
      if (isLikelyDerivativeEdit(h.title)) return
      const track = hitToGenreTrack(h, seedGenre)
      const c = pool.get(h.id) ?? { t: track, rank: 0, votes: 0 }
      c.rank += 1 - i / Math.max(1, hits.length)
      c.votes += 1
      pool.set(h.id, c)
      if (seedGenre !== 'yt') {
        const list = byGenre[seedGenre] ?? (byGenre[seedGenre] = [])
        if (!list.some(x => x.ytId === track.ytId)) list.push(track)
      }
    })
  })
  if (!pool.size && res.some((r) => r.status === 'rejected')) throw (res.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason
  return { pool, byGenre }
}

/**
 * Adaptive Explore/Exploit blender:
 * - Targets ~70% validated taste (comfort) / ~30% fresh discovery (disc), spaced evenly.
 * - Respects repeat cooldowns, dislikes, removed downloads, and song variations.
 * - Under strict repeat restrictions, smoothly promotes high-consensus discovery tracks
 *   when validated tracks are temporarily on cooldown instead of starving the playlist.
 */
export function blendCandidates(
  pool: Map<string, Cand>,
  m: ReturnType<typeof scoreTaste>,
  size: number,
  avoid: { ids: Set<string>; keys: string[] },
  seedKeys: string[],
  anchor?: string,
  jitter = () => Math.random(),
) {
  const banned = [...avoid.keys, ...seedKeys, ...m.recentKeys]
  const comfort: { t: Track; s: number }[] = []
  const disc: { t: Track; s: number }[] = []

  for (const c of pool.values()) {
    const y = c.t.ytId
    const key = titleKey(c.t.title, c.t.artist)
    const aff = lookupArtistAffinity(m, c.t.artist)
    if (isUnwantedTrack(c.t.title, c.t.artist, c.t.genre, c.t.sub, y) || isLikelyDerivativeEdit(c.t.title) || isDownloadRemoved(y) || isUnplayable(y) || avoid.ids.has(y) || m.recent.has(y) || m.vote.get(y) === 'dislike' || aff < -1.5) continue
    if ((m.track.get(y) ?? 0) < -0.5) continue
    if (banned.some((b) => sameSong(b, key))) continue

    const known = aff > 0.5 || (m.track.get(y) ?? 0) > 0.5 || (!!anchor && (artistKey(c.t.artist) === anchor || c.rank >= 0.45))
    const s = c.rank + c.votes * 0.65 + jitter() * 0.45
    if (known) {
      comfort.push({ t: c.t, s: s + Math.min(aff, 6) * 0.5 + (m.vote.get(y) === 'like' ? 1.5 : 0) })
    } else if (c.votes >= 1) {
      // Multi-seed consensus = exploratory track strongly aligned with the user's taste graph.
      disc.push({ t: c.t, s: s + c.votes * 0.5 })
    }
  }

  // Re-surface validated favourites outside the repeat window as comfort anchors (Supermix only; never in anchored radio).
  if (!anchor) {
    for (const [y, sc] of m.track) {
      if (isDownloadRemoved(y) || isUnplayable(y) || sc < 1 || m.recent.has(y) || avoid.ids.has(y) || pool.has(y) || m.vote.get(y) === 'dislike') continue
      const t = toTrack(y)
      if (t && !isUnwantedTrack(t.title, t.artist, t.genre, t.sub, y) && !isLikelyDerivativeEdit(t.title) && !banned.some(b => sameSong(b, titleKey(t.title, t.artist)))) {
        comfort.push({ t, s: 0.4 + Math.min(sc, 6) * 0.25 + jitter() * 0.6 })
      }
    }
  }

  comfort.sort((a, b) => b.s - a.s)
  disc.sort((a, b) => b.s - a.s)

  const out: Track[] = []
  const kinds: Record<string, Kind> = {}
  const keys: string[] = []
  const per = new Map<string, number>()

  const take = (list: { t: Track; s: number }[], maxPerArtist: number) => {
    const prevA = out.length ? artistKey(out[out.length - 1].artist) : ''
    const i = list.findIndex(({ t }) => {
      const ak = artistKey(t.artist), k = titleKey(t.title, t.artist)
      return ak !== prevA && (per.get(ak) ?? 0) < maxPerArtist && !keys.some((x) => sameSong(x, k))
    })
    if (i < 0) return null
    const [{ t }] = list.splice(i, 1)
    const ak = artistKey(t.artist)
    per.set(ak, (per.get(ak) ?? 0) + 1)
    keys.push(titleKey(t.title, t.artist))
    return t
  }

  const maxC = Math.max(2, Math.min(3, Math.ceil(size / 14)))
  // Ideal ~70% validated / ~30% discovery cadence: discovery slots at positions 2, 5, 8 (mod 10).
  const isDiscoverySlot = (pos: number) => pos % 10 === 2 || pos % 10 === 5 || pos % 10 === 8

  while (out.length < size) {
    const wantDisc = isDiscoverySlot(out.length)
    // Anti-monopoly rule: cap any single favorite artist to maxC (2–3 songs) before expanding
    // into high-consensus adjacent artists (disc), so choosing one favorite artist steers musical
    // proximity without flooding the entire playlist.
    const favPrimary: [typeof disc, number, Kind][] = [[comfort, maxC, 'fav']]
    const favOverflow: [typeof disc, number, Kind][] = [
      [comfort, maxC + 2, 'fav'],
      [comfort, Infinity, 'fav'],
    ]
    const discOrder: [typeof disc, number, Kind][] = [
      [disc, 1, 'disc'],
      [disc, 2, 'disc'],
    ]
    const order: [typeof disc, number, Kind][] = wantDisc
      ? [...discOrder, ...favPrimary, ...favOverflow]
      : [...favPrimary, ...discOrder, ...favOverflow]

    let t: Track | null = null
    for (const [list, max, kind] of order) {
      t = take(list, max)
      if (t) { kinds[t.ytId] = kind; break }
    }
    if (!t) break
    out.push(t)
  }
  return { tracks: out, kinds }
}

// --- Seed-coherent dynamic search radio ------------------------------------------------------

export type RadioSession = {
  anchor: Track
  positiveSeeds: Track[]
  avoidArtists: string[]
  skippedIds: string[]
  subgenre?: string
  tags: string[]
  similarArtists: string[]
  seedYear: number | null
}

export function createRadioSession(anchor: Track): RadioSession {
  return {
    anchor,
    positiveSeeds: [anchor],
    avoidArtists: [],
    skippedIds: [],
    subgenre: undefined,
    tags: [],
    similarArtists: [],
    seedYear: null,
  }
}

const COMPATIBLE_GENRES: Record<string, Set<string>> = {
  rock: new Set(['rock', 'metal', 'punk', 'pop', 'country', 'eletronica']),
  metal: new Set(['metal', 'rock', 'punk']),
  punk: new Set(['punk', 'rock', 'metal']),
  pop: new Set(['pop', 'rnb', 'eletronica', 'rock', 'kpop', 'latino', 'funk']),
  hiphop: new Set(['hiphop', 'rnb', 'pop', 'funk', 'lofi']),
  rnb: new Set(['rnb', 'hiphop', 'pop', 'jazz', 'lofi', 'mpb']),
  eletronica: new Set(['eletronica', 'pop', 'lofi', 'rock']),
  lofi: new Set(['lofi', 'eletronica', 'jazz', 'hiphop', 'rnb', 'classica']),
  mpb: new Set(['mpb', 'pagode', 'reggae', 'jazz', 'forro']),
  sertanejo: new Set(['sertanejo', 'forro', 'country']),
  funk: new Set(['funk', 'hiphop', 'pop', 'latino']),
  pagode: new Set(['pagode', 'mpb', 'forro', 'reggae']),
  forro: new Set(['forro', 'sertanejo', 'pagode', 'mpb']),
  jazz: new Set(['jazz', 'rnb', 'mpb', 'lofi', 'classica']),
  reggae: new Set(['reggae', 'mpb', 'pagode', 'rock']),
  latino: new Set(['latino', 'pop', 'funk', 'hiphop']),
  kpop: new Set(['kpop', 'pop', 'rock', 'eletronica']),
  country: new Set(['country', 'rock', 'sertanejo']),
  gospel: new Set(['gospel', 'pop', 'mpb', 'country']),
  classica: new Set(['classica', 'jazz', 'lofi', 'eletronica']),
}

function splitArtistCompactKeys(rawArtist: string): string[] {
  if (!rawArtist) return []
  const parts = rawArtist.split(/,|&|\s+x\s+|\s+e\s+|\s+feat\.?\s*|\s+ft\.?\s*|\s+part\.?\s*/i)
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const ck = artistCompactKey(part)
    if (ck && !seen.has(ck)) {
      seen.add(ck)
      out.push(ck)
    }
  }
  return out
}

function matchesAnyArtistKey(candidateKeys: string[], targetKeys: string[]): boolean {
  if (!candidateKeys.length || !targetKeys.length) return false
  for (const ck of candidateKeys) {
    for (const tk of targetKeys) {
      if (sameArtistKey(ck, tk)) return true
    }
  }
  return false
}

export type RadioSourceBundle = {
  seed: Track
  response: RichRelatedResponse
  /** Weight multiplier (anchor seed = 1.0, secondary momentum seed = 0.85). */
  weight?: number
}

type RadioCandidateAcc = {
  track: Track
  year: number | null
  upNextScore: number
  subgenreScore: number
  relatedScore: number
  sameArtistBoost: number
  seedHits: Set<string>
  sourceCount: number
}

/**
 * Seed-coherent radio ranker & sequencer:
 * - Strictly anchored on the chosen seed(s) — NEVER injects unrelated personal history or Supermix favorites.
 * - Combines multi-signal consensus: RDAMVM Up Next rank + subgenre-locked RDAMVM chip + curated "You might also like"
 *   + "Similar Artists" scene match + era/year proximity + macro-genre anti-drift guard.
 * - Sequences ~80% peer/similar-artist tracks (max 2 per peer artist) and ~20% similar tracks by the same artist
 *   (spaced cleanly starting around queue position #4, never back-to-back).
 */
export function rankRadioCandidates(
  anchor: Track,
  bundles: RadioSourceBundle[],
  m: ReturnType<typeof scoreTaste>,
  options: {
    size?: number
    exclude?: Pick<Track, 'ytId' | 'title' | 'artist'>[]
    avoidArtists?: string[]
    skippedIds?: string[]
    similarArtists?: string[]
    seedYear?: number | null
    previousArtist?: string
    jitter?: () => number
  } = {},
): { tracks: Track[]; kinds: Record<string, Kind> } {
  const size = options.size ?? 25
  const jitter = options.jitter ?? (() => Math.random())
  const anchorTitleKey = titleKey(anchor.title, anchor.artist)
  const anchorGenre = anchor.genre !== 'yt' ? anchor.genre : inferGenre(anchor)

  const anchorArtistKeys = new Set<string>()
  for (const ck of splitArtistCompactKeys(anchor.artist)) anchorArtistKeys.add(ck)
  for (const b of bundles) {
    if (b.seed.ytId === anchor.ytId && b.response.radio?.seedArtist) {
      for (const ck of splitArtistCompactKeys(b.response.radio.seedArtist)) anchorArtistKeys.add(ck)
    }
  }
  const anchorArtistList = [...anchorArtistKeys]

  const similarArtistSet = new Set<string>()
  for (const a of options.similarArtists || []) {
    const ck = artistCompactKey(a)
    if (ck) similarArtistSet.add(ck)
  }
  for (const b of bundles) {
    for (const a of b.response.radio?.similarArtists || []) {
      const ck = artistCompactKey(a)
      if (ck) similarArtistSet.add(ck)
    }
  }
  const similarArtistList = [...similarArtistSet].filter(ck => !matchesAnyArtistKey([ck], anchorArtistList))

  let seedYear: number | null = options.seedYear ?? null
  if (seedYear === null) {
    for (const b of bundles) {
      if (typeof b.response.radio?.seedYear === 'number') {
        seedYear = b.response.radio.seedYear
        break
      }
    }
  }

  const avoidArtistList = (options.avoidArtists || []).map(a => artistCompactKey(a)).filter(Boolean)
  const excludedIds = new Set<string>([anchor.ytId, ...(options.skippedIds || [])])
  const excludedTracks: Pick<Track, 'ytId' | 'title' | 'artist'>[] = [anchor]
  for (const ex of options.exclude || []) {
    if (ex.ytId) excludedIds.add(ex.ytId)
    excludedTracks.push(ex)
  }

  // Gather candidates across all provided radio bundles.
  const accMap = new Map<string, RadioCandidateAcc>()
  const ensureAcc = (hit: SearchHit): RadioCandidateAcc => {
    const existing = accMap.get(hit.id)
    if (existing) {
      if (existing.year === null && typeof hit.year === 'number') existing.year = hit.year
      return existing
    }
    const track = hitToTrack(hit)
    const fresh: RadioCandidateAcc = {
      track,
      year: typeof hit.year === 'number' ? hit.year : null,
      upNextScore: 0,
      subgenreScore: 0,
      relatedScore: 0,
      sameArtistBoost: 0,
      seedHits: new Set<string>(),
      sourceCount: 0,
    }
    accMap.set(hit.id, fresh)
    return fresh
  }

  for (const bundle of bundles) {
    const w = bundle.weight ?? 1
    const radio: RadioMetadata | undefined = bundle.response.radio
    const upNext = radio?.upNext?.length ? radio.upNext : bundle.response.results
    const subgenreTracks = radio?.subgenreTracks || []
    const related = radio?.related || []
    const sameArtistTracks = radio?.sameArtistTracks || []

    const markSource = (acc: RadioCandidateAcc, field: 'upNextScore' | 'subgenreScore' | 'relatedScore' | 'sameArtistBoost', score: number) => {
      if (acc[field] === 0) acc.sourceCount++
      acc[field] = Math.max(acc[field], score)
      acc.seedHits.add(bundle.seed.ytId)
    }

    upNext.forEach((h, i) => {
      const acc = ensureAcc(h)
      markSource(acc, 'upNextScore', w * 2.6 * Math.exp(-i / 18))
    })
    subgenreTracks.forEach((h, i) => {
      const acc = ensureAcc(h)
      markSource(acc, 'subgenreScore', w * 2.2 * Math.exp(-i / 20))
    })
    related.forEach((h, i) => {
      const acc = ensureAcc(h)
      markSource(acc, 'relatedScore', w * 2.0 * Math.exp(-i / 14))
    })
    sameArtistTracks.forEach((h, i) => {
      const acc = ensureAcc(h)
      markSource(acc, 'sameArtistBoost', w * 1.45 * Math.exp(-i / 8))
    })
  }

  // Build recent song entries for cooldown matching (same artist + same song title).
  const recentSongs: Pick<Track, 'ytId' | 'title' | 'artist'>[] = []
  for (const id of m.recent) {
    const t = toTrack(id)
    if (t) recentSongs.push(t)
  }

  const sameArtistPool: { t: Track; s: number }[] = []
  const peerPool: { t: Track; s: number }[] = []

  for (const acc of accMap.values()) {
    const t = acc.track
    const y = t.ytId
    if (excludedIds.has(y) || m.recent.has(y) || m.vote.get(y) === 'dislike' || isDownloadRemoved(y) || isUnplayable(y)) continue
    if (isUnwantedTrack(t.title, t.artist, t.genre, t.sub, y) || isLikelyDerivativeEdit(t.title)) continue

    // Block covers/remixes/variants of the anchor track itself (even by another artist).
    const candTitleKey = titleKey(t.title, t.artist)
    if (anchorTitleKey && candTitleKey && sameSong(anchorTitleKey, candTitleKey)) continue
    if (excludedTracks.some(ex => isSameTrackSong(ex, t))) continue
    if (recentSongs.some(rec => isSameTrackSong(rec, t))) continue

    const candArtistKeys = splitArtistCompactKeys(t.artist)
    if (avoidArtistList.length && matchesAnyArtistKey(candArtistKeys, avoidArtistList)) continue
    // Respect strongly disliked artists globally (from explicit dislikes), without letting global likes hijack radio.
    if (lookupArtistAffinity(m, t.artist) < -2.0) continue

    const isSameArtist = matchesAnyArtistKey(candArtistKeys, anchorArtistList)
    const isSimilarArtist = !isSameArtist && matchesAnyArtistKey(candArtistKeys, similarArtistList)
    const hasSubgenreLock = acc.upNextScore > 0 && acc.subgenreScore > 0
    const hasRelatedConsensus = (acc.upNextScore > 0 || acc.subgenreScore > 0) && acc.relatedScore > 0
    const multiSeedConsensus = acc.seedHits.size > 1 ? (acc.seedHits.size - 1) * 1.35 : 0

    let score =
      acc.upNextScore +
      acc.subgenreScore +
      acc.relatedScore +
      acc.sameArtistBoost +
      (hasSubgenreLock ? 1.0 : 0) +
      (hasRelatedConsensus ? 1.2 : 0) +
      multiSeedConsensus

    if (isSimilarArtist) score += 1.65

    // Era / release-year proximity keeps the sonic texture cohesive.
    if (seedYear !== null && acc.year !== null) {
      const diff = Math.abs(acc.year - seedYear)
      if (diff <= 5) score += 0.45
      else if (diff <= 10) score += 0.2
      else if (diff >= 20) score -= 0.55
    }

    // Soft macro-genre drift guard when both seed and candidate have known catalog genres.
    const candGenre = t.genre !== 'yt' ? t.genre : inferGenre(t)
    if (anchorGenre !== 'yt' && candGenre !== 'yt' && anchorGenre !== candGenre) {
      const compatible = COMPATIBLE_GENRES[anchorGenre]
      if (!compatible || !compatible.has(candGenre)) score -= 2.2
    }

    // Subtle per-track tiebreaker ONLY for tracks already inside the seed's candidate graph.
    const trackTaste = m.track.get(y) ?? 0
    if (m.vote.get(y) === 'like') score += 0.35
    else if (trackTaste < -0.5) score -= 1.2

    score += jitter() * 0.25

    if (isSameArtist) sameArtistPool.push({ t, s: score })
    else peerPool.push({ t, s: score })
  }

  sameArtistPool.sort((a, b) => b.s - a.s)
  peerPool.sort((a, b) => b.s - a.s)

  const out: Track[] = []
  const kinds: Record<string, Kind> = {}
  const pickedTracks: Track[] = []
  const perArtist = new Map<string, number>()
  const initialPrevArtist = artistCompactKey(options.previousArtist ?? anchor.artist) || artistKey(options.previousArtist ?? anchor.artist)

  const primaryKey = (artist: string) => artistCompactKey(artist) || artistKey(artist)

  const takeFrom = (list: { t: Track; s: number }[], maxPerArtist: number, allowBackToBack = false): Track | null => {
    const prevA = out.length ? primaryKey(out[out.length - 1].artist) : initialPrevArtist
    const idx = list.findIndex(({ t }) => {
      const ak = primaryKey(t.artist)
      if (!allowBackToBack && ak && prevA && sameArtistKey(ak, prevA)) return false
      if (ak && (perArtist.get(ak) ?? 0) >= maxPerArtist) return false
      if (pickedTracks.some(existing => isSameTrackSong(existing, t))) return false
      return true
    })
    if (idx < 0) return null
    const [{ t }] = list.splice(idx, 1)
    const ak = primaryKey(t.artist)
    if (ak) perArtist.set(ak, (perArtist.get(ak) ?? 0) + 1)
    pickedTracks.push(t)
    return t
  }

  // Target ~20% similar tracks by the same artist, spaced cleanly at tail indices 2, 7, 12, 17, 22
  // (queue positions #4, #9, #14, #19, #24 when anchor is at #1), never back-to-back.
  const sameArtistQuota = Math.max(2, Math.min(5, Math.round(size * 0.2)))
  let sameArtistTaken = 0
  const isSameArtistSlot = (pos: number) => pos === 2 || (pos > 2 && (pos - 2) % 5 === 0)

  while (out.length < size && (peerPool.length || sameArtistPool.length)) {
    const wantSameArtist = isSameArtistSlot(out.length) && sameArtistTaken < sameArtistQuota && sameArtistPool.length > 0
    let picked: Track | null = null
    let pickedKind: Kind = 'disc'

    if (wantSameArtist) {
      picked = takeFrom(sameArtistPool, sameArtistQuota)
      if (picked) {
        sameArtistTaken++
        pickedKind = 'fav'
      }
    }
    if (!picked) {
      picked = takeFrom(peerPool, 1) ?? takeFrom(peerPool, 2)
      if (picked) pickedKind = 'disc'
    }
    if (!picked && sameArtistTaken < sameArtistQuota) {
      picked = takeFrom(sameArtistPool, sameArtistQuota)
      if (picked) {
        sameArtistTaken++
        pickedKind = 'fav'
      }
    }
    if (!picked) {
      picked = takeFrom(peerPool, 3) ?? takeFrom(sameArtistPool, sameArtistQuota + 2) ?? takeFrom(peerPool, Infinity, true) ?? takeFrom(sameArtistPool, Infinity, true)
      if (picked) pickedKind = matchesAnyArtistKey(splitArtistCompactKeys(picked.artist), anchorArtistList) ? 'fav' : 'disc'
    }
    if (!picked) break
    kinds[picked.ytId] = pickedKind
    out.push(picked)
  }

  return { tracks: out, kinds }
}

/** Full Supermix: anchored on chosen onboarding artists + validated taste + adjacent discovery. */
export async function generateSupermix(profile: Profile | null, size = 30): Promise<Mix> {
  const dayOffset = Math.floor(Date.now() / DAY_MS)
  await resolveMissingArtistSeeds(profile, 6, dayOffset)
  const m = model(profile)
  const seeds = pickSeeds(profile, m, 6, dayOffset)
  const { pool, byGenre } = await candidates(seeds)

  // Include direct studio tracks of chosen onboarding artists (and the seed tracks themselves,
  // which YouTube radio excludes) so chosen artists always anchor the mix without monopolizing it.
  if (profile?.artists?.length) {
    const customCatalog = loadArtistTracks()
    const customSeeds = loadArtistSeeds()
    const addDirect = (track: Track, rank = 0.88) => {
      if (!track?.ytId || isUnwantedTrack(track.title, track.artist, track.genre, track.sub, track.ytId) || isLikelyDerivativeEdit(track.title) || isUnplayable(track.ytId) || isDownloadRemoved(track.ytId)) return
      const existing = pool.get(track.ytId)
      if (!existing) pool.set(track.ytId, { t: track, rank, votes: 1 })
      else existing.rank = Math.max(existing.rank, rank)
    }
    for (const seed of seeds) addDirect(seed, 0.92)
    for (const artistName of profile.artists) {
      const ak = artistKey(artistName)
      const ck = artistCompactKey(artistName)
      const directList = [
        ...(customCatalog[ak] || []),
        ...(customSeeds[ak] ? [customSeeds[ak]] : []),
        ...TRACKS.filter(t => (ck && sameArtistKey(artistCompactKey(t.artist), ck)) || artistKey(t.artist) === ak),
      ]
      let added = 0
      for (const track of directList) {
        if (added >= 5) break
        addDirect(track, 0.9 - added * 0.03)
        added++
      }
    }
  }

  const { tracks, kinds } = blendCandidates(pool, m, size, { ids: new Set(), keys: [] }, [])
  const mix: Mix = { at: Date.now(), tracks: eligibleTracks(tracks), kinds, online: true, harvestedByGenre: byGenre }
  if (tracks.length >= 8) {
    const { harvestedByGenre: _drop, ...persisted } = mix
    localStorage.setItem(MIX_KEY, JSON.stringify(persisted))
  }
  return mix
}

/**
 * Dynamic seed radio from one chosen track (e.g. a search result):
 * stays strictly cohesive to that track's vibe, subgenre, era, and artist neighborhood
 * without leaking unrelated Supermix/profile history.
 */
export async function radioFrom(
  seed: Track,
  exclude: Track[],
  size = 25,
  existingSession?: RadioSession | null,
): Promise<{ tracks: Track[]; kinds: Record<string, Kind>; session: RadioSession }> {
  const m = model(null)
  const response = await relatedMusicRich(seed.ytId, 40)
  const baseSession = existingSession?.anchor.ytId === seed.ytId ? existingSession : createRadioSession(seed)
  const radioMeta = response.radio
  const session: RadioSession = {
    ...baseSession,
    subgenre: radioMeta?.subgenre || baseSession.subgenre,
    tags: radioMeta?.tags?.length ? radioMeta.tags : baseSession.tags,
    similarArtists: [...new Set([...(radioMeta?.similarArtists || []), ...baseSession.similarArtists])].slice(0, 18),
    seedYear: radioMeta?.seedYear ?? baseSession.seedYear,
  }
  const ranked = rankRadioCandidates(seed, [{ seed, response, weight: 1 }], m, {
    size,
    exclude,
    avoidArtists: session.avoidArtists,
    skippedIds: session.skippedIds,
    similarArtists: session.similarArtists,
    seedYear: session.seedYear,
    previousArtist: seed.artist,
  })
  return { ...ranked, session }
}

/**
 * Dynamic seed extension for an active search radio session:
 * evolves smoothly using the session anchor + most recent enjoyed/liked track inside the session,
 * preserving subgenre & vibe without reverting to global Supermix seeds.
 */
export async function extendRadio(
  session: RadioSession,
  queue: Track[],
  size = 15,
): Promise<{ tracks: Track[]; kinds: Record<string, Kind>; session: RadioSession }> {
  const m = model(null)
  const skipped = new Set(session.skippedIds)
  const avoided = new Set(session.avoidArtists.map(a => artistCompactKey(a)).filter(Boolean))

  // Primary seed: anchor keeps the original subgenre locked; if the user liked tracks in this session,
  // pair the latest session like with the anchor (or latest enjoyed track of a different artist).
  const sessionLikes = session.positiveSeeds.filter(t => t.ytId !== session.anchor.ytId && !skipped.has(t.ytId))
  const recentEnjoyed = [...queue.slice(-10)].reverse().filter(t =>
    t.ytId !== session.anchor.ytId
    && !skipped.has(t.ytId)
    && m.vote.get(t.ytId) !== 'dislike'
    && (m.track.get(t.ytId) ?? 0) >= 0
    && !avoided.has(artistCompactKey(t.artist)),
  )

  const primarySeed = session.anchor
  const primaryAk = artistCompactKey(primarySeed.artist)
  const isDifferentFromPrimary = (artist: string) => {
    const ak = artistCompactKey(artist)
    return !primaryAk || !ak || !sameArtistKey(ak, primaryAk)
  }
  const dynamicSeed =
    sessionLikes.find(t => isDifferentFromPrimary(t.artist))
    ?? sessionLikes[sessionLikes.length - 1]
    ?? recentEnjoyed.find(t => isDifferentFromPrimary(t.artist))
    ?? recentEnjoyed[0]

  const seedSpecs: { seed: Track; weight: number }[] = [{ seed: primarySeed, weight: 1.0 }]
  if (dynamicSeed && dynamicSeed.ytId !== primarySeed.ytId) {
    seedSpecs.push({ seed: dynamicSeed, weight: 0.9 })
  }

  const settled = await mapBounded(seedSpecs, 2, async spec => ({
    seed: spec.seed,
    weight: spec.weight,
    response: await relatedMusicRich(spec.seed.ytId, 40),
  }))

  const bundles: RadioSourceBundle[] = []
  const mergedSimilar = new Set<string>(session.similarArtists)
  let nextSubgenre = session.subgenre
  let nextSeedYear = session.seedYear
  for (const r of settled) {
    if (r.status !== 'fulfilled') continue
    bundles.push(r.value)
    const meta = r.value.response.radio
    if (meta?.similarArtists) {
      for (const a of meta.similarArtists) mergedSimilar.add(a)
    }
    if (!nextSubgenre && meta?.subgenre) nextSubgenre = meta.subgenre
    if (nextSeedYear === null && typeof meta?.seedYear === 'number') nextSeedYear = meta.seedYear
  }
  if (!bundles.length && settled.some(r => r.status === 'rejected')) {
    throw (settled.find(r => r.status === 'rejected') as PromiseRejectedResult).reason
  }

  const updatedSession: RadioSession = {
    ...session,
    subgenre: nextSubgenre,
    similarArtists: [...mergedSimilar].slice(0, 24),
    seedYear: nextSeedYear,
  }
  const ranked = rankRadioCandidates(session.anchor, bundles, m, {
    size,
    exclude: queue,
    avoidArtists: updatedSession.avoidArtists,
    skippedIds: updatedSession.skippedIds,
    similarArtists: updatedSession.similarArtists,
    seedYear: updatedSession.seedYear,
    previousArtist: queue[queue.length - 1]?.artist || session.anchor.artist,
  })
  return { ...ranked, session: updatedSession }
}

/** Infinite queue (Supermix): seeds = recently enjoyed tracks in the queue + global taste. */
export async function extend(queue: Track[], profile: Profile | null, size = 12) {
  const m = model(profile)
  const tail = queue.slice(-8).filter((t) => (m.track.get(t.ytId) ?? 0) >= 0).slice(-2)
  const seeds = [...tail, ...pickSeeds(profile, m, 2)].filter((t, i, a) => a.findIndex((x) => x.ytId === t.ytId) === i)
  const { pool } = await candidates(seeds)
  return blendCandidates(pool, m, size, { ids: new Set(queue.map((t) => t.ytId)), keys: queue.slice(-40).map((t) => titleKey(t.title, t.artist)) }, [])
}

export function savedMix(): Mix | null {
  try { const x: Mix = JSON.parse(localStorage.getItem(MIX_KEY) || ''); return x?.tracks?.length ? x : null } catch { return null }
}
export const isStale = (mix: Mix | null) => !mix || Date.now() - mix.at > REFRESH_MS

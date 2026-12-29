import { GENRES, TRACKS, type Track } from './data.ts'
import { isUnplayable } from './listeningPolicy.ts'
import { isLikelyDerivativeEdit, isUnwantedTrack } from './musicFilter.ts'
import { searchMusic } from './stream.ts'
import type { Feedback, Profile } from './supermix.ts'
import { artistKey, eligibleTracks, hitToGenreTrack, model, sameSong, titleKey } from './taste.ts'

export type GenrePlaylistEntry = {
  at: number
  source: 'seed' | 'harvest' | 'online'
  query?: string
  tracks: Track[]
}

type Store = {
  day: string
  byGenre: Record<string, GenrePlaylistEntry>
}

const STORAGE_KEY = 'ytm.genrePlaylists.v2'
const TARGET_SIZE = 18
const MIN_ONLINE_TRACKS = 10
const inflight = new Map<string, Promise<Track[]>>()

export function localDayKey(now = Date.now()): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** Deterministic daily Fisher-Yates shuffle keyed by (YYYY-MM-DD, genreId). */
export function dailyRotate<T>(items: T[], day: string, salt: string): T[] {
  const out = items.slice()
  let state = hashSeed(`${day}:${salt}`) || 1
  for (let i = out.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const j = state % (i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

function loadStore(day = localDayKey()): Store {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '') as Store
    if (parsed && parsed.day === day && parsed.byGenre && typeof parsed.byGenre === 'object') {
      return parsed
    }
  } catch { /* fresh daily bucket */ }
  return { day, byGenre: {} }
}

function saveStore(store: Store) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(store)) } catch { /* quota safe */ }
}

/** Pick today's rotating search query for a genre, preferring user's chosen subgenres when applicable. */
export function dailyGenreQuery(genreId: string, profile: Profile | null, day = localDayKey()): string {
  const def = GENRES.find(g => g.id === genreId)
  if (!def) return genreId
  const userSubs = (profile?.subs || []).filter(s => def.subs.includes(s))
  const pool = [...userSubs.map(s => `${def.label} ${s}`), ...def.queries]
  const index = hashSeed(`${day}:q:${genreId}`) % pool.length
  return pool[index]
}

function mergeAndRank(
  genreId: string,
  incoming: Track[],
  profile: Profile | null,
  day: string,
): Track[] {
  const m = model(profile)
  const seeds = TRACKS.filter(t => t.genre === genreId)
  const combined = [...incoming, ...dailyRotate(seeds, day, `${genreId}:seeds`)]
  const seenIds = new Set<string>()
  const seenTitles: string[] = []
  const validated: { t: Track; score: number }[] = []
  const fresh: { t: Track; score: number }[] = []

  for (const raw of combined) {
    const t: Track = raw.genre === genreId ? raw : { ...raw, genre: genreId }
    if (seenIds.has(t.ytId) || isUnplayable(t.ytId)) continue
    if (t.dur > 720) continue
    if (isUnwantedTrack(t.title, t.artist, genreId, t.sub, t.ytId) || isLikelyDerivativeEdit(t.title)) continue
    if (m.vote.get(t.ytId) === 'dislike') continue
    const tk = titleKey(t.title, t.artist)
    if (seenTitles.some(prev => sameSong(prev, tk))) continue

    seenIds.add(t.ytId)
    seenTitles.push(tk)

    const aff = m.artist.get(artistKey(t.artist)) ?? 0
    const trackScore = m.track.get(t.ytId) ?? 0
    if (aff < -1.5 || trackScore < -0.5) continue

    const subBoost = profile?.subs.includes(t.sub) ? 1.2 : 0
    const dayJitter = (hashSeed(`${day}:${t.ytId}`) % 1000) / 1000
    const score = aff * 0.55 + trackScore * 0.4 + subBoost + dayJitter * 0.9

    if (aff > 0.5 || trackScore > 0.4) validated.push({ t, score })
    else fresh.push({ t, score })
  }

  validated.sort((a, b) => b.score - a.score)
  fresh.sort((a, b) => b.score - a.score)

  // Blend ~65% validated genre affinity / ~35% daily discovery, never repeating the same artist back-to-back.
  const out: Track[] = []
  const perArtist = new Map<string, number>()
  const take = (list: { t: Track; score: number }[], maxPerArtist: number) => {
    const prev = out.length ? artistKey(out[out.length - 1].artist) : ''
    const idx = list.findIndex(({ t }) => {
      const ak = artistKey(t.artist)
      return ak !== prev && (perArtist.get(ak) ?? 0) < maxPerArtist
    })
    if (idx < 0) return null
    const [{ t }] = list.splice(idx, 1)
    const ak = artistKey(t.artist)
    perArtist.set(ak, (perArtist.get(ak) ?? 0) + 1)
    return t
  }

  while (out.length < TARGET_SIZE && (validated.length || fresh.length)) {
    const wantFresh = out.length % 3 === 2
    const order = wantFresh
      ? [() => take(fresh, 1), () => take(validated, 2), () => take(fresh, 2), () => take(validated, 4)]
      : [() => take(validated, 2), () => take(fresh, 1), () => take(validated, 4), () => take(fresh, 2)]
    let picked: Track | null = null
    for (const attempt of order) {
      picked = attempt()
      if (picked) break
    }
    if (!picked) break
    out.push(picked)
  }
  return out
}

/**
 * Tier 0 (Zero extra network cost): absorb tracks already discovered during Supermix
 * generation into today's rotating genre playlists.
 */
export function absorbSupermixHarvest(
  harvestedByGenre: Record<string, Track[]> | undefined,
  profile: Profile | null,
  now = Date.now(),
) {
  if (!harvestedByGenre) return
  const day = localDayKey(now)
  const store = loadStore(day)
  let dirty = false
  for (const [genreId, tracks] of Object.entries(harvestedByGenre)) {
    if (!tracks.length || !GENRES.some(g => g.id === genreId)) continue
    const existing = store.byGenre[genreId]
    const merged = mergeAndRank(genreId, [...(existing?.tracks || []), ...tracks], profile, day)
    store.byGenre[genreId] = {
      at: now,
      source: existing?.source === 'online' ? 'online' : 'harvest',
      query: existing?.query,
      tracks: merged,
    }
    dirty = true
  }
  if (dirty) saveStore(store)
}

/**
 * Tier 1 (Methodical daily sync piggybacked on Supermix):
 * Fetches at most 1 lightweight cached search per user genre per day (serialized, max 4 per run)
 * ONLY for genres that don't yet have enough fresh online tracks for today.
 */
export async function syncUserGenrePlaylists(
  profile: Profile | null,
  now = Date.now(),
  maxFetches = 4,
): Promise<boolean> {
  if (!profile?.genres.length || !navigator.onLine) return false
  const day = localDayKey(now)
  const store = loadStore(day)
  let updated = false
  let fetched = 0

  for (const genreId of profile.genres) {
    if (fetched >= maxFetches) break
    const existing = store.byGenre[genreId]
    if (existing?.source === 'online' && existing.tracks.length >= MIN_ONLINE_TRACKS) continue
    try {
      const query = dailyGenreQuery(genreId, profile, day)
      const hits = await searchMusic(query)
      fetched++
      const onlineTracks = hits
        .filter(h => !isUnwantedTrack(h.title, h.artist, genreId, h.album || '', h.id))
        .map(h => hitToGenreTrack(h, genreId))
      const merged = mergeAndRank(genreId, [...onlineTracks, ...(existing?.tracks || [])], profile, day)
      store.byGenre[genreId] = { at: Date.now(), source: 'online', query, tracks: merged }
      saveStore(store)
      updated = true
    } catch {
      // Keep existing seed/harvest playlist; never fail Supermix over a single genre lookup.
    }
  }
  return updated
}

/**
 * Tier 2 (Lazy on-demand for Explore genres):
 * Zero background calls — only fetches 1 daily-cached query when the user taps a genre.
 */
export async function loadGenrePlaylist(
  genreId: string,
  profile: Profile | null,
  online: boolean,
  now = Date.now(),
): Promise<Track[]> {
  const day = localDayKey(now)
  const store = loadStore(day)
  const existing = store.byGenre[genreId]
  if (!online || (existing?.source === 'online' && existing.tracks.length >= MIN_ONLINE_TRACKS)) {
    return getGenrePlaylist(genreId, profile, null, now)
  }
  const key = `${day}:${genreId}`
  if (inflight.has(key)) return inflight.get(key)!

  const work = (async () => {
    try {
      const query = dailyGenreQuery(genreId, profile, day)
      const hits = await searchMusic(query)
      const onlineTracks = hits
        .filter(h => !isUnwantedTrack(h.title, h.artist, genreId, h.album || '', h.id))
        .map(h => hitToGenreTrack(h, genreId))
      const freshStore = loadStore(day)
      const merged = mergeAndRank(genreId, [...onlineTracks, ...(freshStore.byGenre[genreId]?.tracks || [])], profile, day)
      freshStore.byGenre[genreId] = { at: Date.now(), source: 'online', query, tracks: merged }
      saveStore(freshStore)
      return eligibleTracks(merged, Date.now())
    } catch {
      return getGenrePlaylist(genreId, profile, null, now)
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, work)
  return work
}

export function purgeUnplayableFromGenrePlaylists(ids: string[], now = Date.now()) {
  if (!ids.length) return
  const bad = new Set(ids)
  const day = localDayKey(now)
  const store = loadStore(day)
  let dirty = false
  for (const entry of Object.values(store.byGenre)) {
    const filtered = entry.tracks.filter(t => !bad.has(t.ytId))
    if (filtered.length !== entry.tracks.length) {
      entry.tracks = filtered
      dirty = true
    }
  }
  if (dirty) saveStore(store)
}

/** Synchronous read of today's rotating playlist for any genre (respecting repeat policy & dislikes). */
export function getGenrePlaylist(
  genreId: string,
  profile: Profile | null,
  fb: Feedback | null,
  now = Date.now(),
): Track[] {
  const day = localDayKey(now)
  const store = loadStore(day)
  const cached = store.byGenre[genreId]?.tracks
  const base = cached?.length
    ? cached
    : dailyRotate(TRACKS.filter(t => t.genre === genreId), day, `${genreId}:seeds`)
  const filtered = fb
    ? base.filter(t => !fb.disliked.includes(t.id))
    : base
  const eligible = eligibleTracks(filtered, now)
  // If repeat cooldown filtered out cached tracks, fall back to eligible seeds for that genre.
  if (eligible.length) return eligible
  return eligibleTracks(dailyRotate(TRACKS.filter(t => t.genre === genreId), day, `${genreId}:fallback`), now)
}

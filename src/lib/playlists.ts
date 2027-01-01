import type { Track } from './data.ts'
import type { SpotifyPlaylistDraft, SpotifyTrackRef } from './spotifyImport.ts'
import {
  lookupLocalSpotifyMatch,
  resolveSpotifyBatchDetailed,
  resolveSpotifyTrackDetailed,
} from './spotifyMatcher.ts'
import type { SearchHit } from './stream.ts'
import { artistKey, titleKey } from './taste.ts'

export type PlaylistItem = {
  id: string
  addedAt: number
  track?: Track
  spotify?: SpotifyTrackRef
  status: 'resolved' | 'pending' | 'unmatched'
}

export type UserPlaylist = {
  id: string
  name: string
  description?: string
  createdAt: number
  updatedAt: number
  source: 'local' | 'spotify-export' | 'spotify-link'
  spotifyId?: string
  items: PlaylistItem[]
}

const STORAGE_KEY = 'ytm.playlists.v1'
const MAX_PLAYLISTS = 250
const MAX_ITEMS_PER_PLAYLIST = 2500

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function normName(value: string): string {
  return (value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()
}

function normFallback(value: string): string {
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function spotifyRefKey(ref: SpotifyTrackRef): string {
  if (ref.uri) return ref.uri
  const a = artistKey(ref.artist) || normFallback(ref.artist)
  const t = normFallback(ref.title) || titleKey(ref.title, ref.artist)
  return a && t ? `sp:${a}::${t}` : ''
}

function itemKey(item: Pick<PlaylistItem, 'track' | 'spotify'>): string {
  if (item.spotify) {
    const sk = spotifyRefKey(item.spotify)
    if (sk) return sk
  }
  if (item.track?.ytId) return 'yt:' + item.track.ytId
  return ''
}

function compactSpotifyRef(ref: SpotifyTrackRef): SpotifyTrackRef {
  const out: SpotifyTrackRef = { title: ref.title, artist: ref.artist }
  if (ref.album) out.album = ref.album
  if (ref.uri) out.uri = ref.uri
  if (ref.durationSec) out.durationSec = ref.durationSec
  if (ref.addedAt) out.addedAt = ref.addedAt
  return out
}

function loadRaw(storage: Storage = localStorage): UserPlaylist[] {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (p): p is UserPlaylist =>
        !!p &&
        typeof p.id === 'string' &&
        typeof p.name === 'string' &&
        Array.isArray(p.items),
    )
  } catch {
    return []
  }
}

function saveRaw(playlists: UserPlaylist[], storage: Storage = localStorage) {
  const payload = JSON.stringify(playlists.slice(0, MAX_PLAYLISTS))
  try {
    storage.setItem(STORAGE_KEY, payload)
  } catch {
    // Reclaim acceleration cache space first if WebView localStorage quota is tight.
    try {
      storage.removeItem('ytm.spotifyResolveCache.v1')
      storage.setItem(STORAGE_KEY, payload)
    } catch {
      throw new Error('Armazenamento local cheio. Remova algumas playlists antigas e tente novamente.')
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('stormusic-playlists'))
  }
}

export function listPlaylists(storage: Storage = localStorage): UserPlaylist[] {
  return loadRaw(storage).sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getPlaylist(id: string, storage: Storage = localStorage): UserPlaylist | null {
  return loadRaw(storage).find(p => p.id === id) ?? null
}

export function createPlaylist(
  name: string,
  description?: string,
  storage: Storage = localStorage,
): UserPlaylist {
  const cleanName = name.trim().slice(0, 80)
  if (!cleanName) throw new Error('Informe um nome para a playlist.')
  const now = Date.now()
  const playlist: UserPlaylist = {
    id: uid('pl'),
    name: cleanName,
    description: description?.trim().slice(0, 240) || undefined,
    createdAt: now,
    updatedAt: now,
    source: 'local',
    items: [],
  }
  const all = loadRaw(storage)
  all.unshift(playlist)
  saveRaw(all, storage)
  return playlist
}

export function updatePlaylist(
  id: string,
  patch: { name?: string; description?: string },
  storage: Storage = localStorage,
): UserPlaylist | null {
  const all = loadRaw(storage)
  const target = all.find(p => p.id === id)
  if (!target) return null
  if (patch.name !== undefined) {
    const clean = patch.name.trim().slice(0, 80)
    if (!clean) throw new Error('O nome da playlist não pode ficar vazio.')
    target.name = clean
  }
  if (patch.description !== undefined) {
    target.description = patch.description.trim().slice(0, 240) || undefined
  }
  target.updatedAt = Date.now()
  saveRaw(all, storage)
  return target
}

export function deletePlaylist(id: string, storage: Storage = localStorage): UserPlaylist | null {
  const all = loadRaw(storage)
  const idx = all.findIndex(p => p.id === id)
  if (idx < 0) return null
  const [removed] = all.splice(idx, 1)
  saveRaw(all, storage)
  return removed
}

export function restorePlaylist(playlist: UserPlaylist, storage: Storage = localStorage) {
  const all = loadRaw(storage).filter(p => p.id !== playlist.id)
  all.unshift({ ...playlist, updatedAt: Date.now() })
  saveRaw(all, storage)
}

export function addTrackToPlaylist(
  playlistId: string,
  track: Track,
  storage: Storage = localStorage,
): boolean {
  const all = loadRaw(storage)
  const target = all.find(p => p.id === playlistId)
  if (!target) return false
  if (target.items.some(i => i.track?.ytId === track.ytId)) return false
  if (target.items.length >= MAX_ITEMS_PER_PLAYLIST) {
    throw new Error(`Limite de ${MAX_ITEMS_PER_PLAYLIST} faixas por playlist atingido.`)
  }
  target.items.push({
    id: uid('it'),
    addedAt: Date.now(),
    track: { ...track },
    status: 'resolved',
  })
  target.updatedAt = Date.now()
  saveRaw(all, storage)
  return true
}

export function toggleTrackInPlaylist(
  playlistId: string,
  track: Track,
  storage: Storage = localStorage,
): boolean {
  const all = loadRaw(storage)
  const target = all.find(p => p.id === playlistId)
  if (!target) return false
  const idx = target.items.findIndex(i => i.track?.ytId === track.ytId)
  if (idx >= 0) {
    target.items.splice(idx, 1)
    target.updatedAt = Date.now()
    saveRaw(all, storage)
    return false
  }
  if (target.items.length >= MAX_ITEMS_PER_PLAYLIST) {
    throw new Error(`Limite de ${MAX_ITEMS_PER_PLAYLIST} faixas por playlist atingido.`)
  }
  target.items.push({
    id: uid('it'),
    addedAt: Date.now(),
    track: { ...track },
    status: 'resolved',
  })
  target.updatedAt = Date.now()
  saveRaw(all, storage)
  return true
}

export function removePlaylistItem(
  playlistId: string,
  itemId: string,
  storage: Storage = localStorage,
): boolean {
  const all = loadRaw(storage)
  const target = all.find(p => p.id === playlistId)
  if (!target) return false
  const before = target.items.length
  target.items = target.items.filter(i => i.id !== itemId)
  if (target.items.length === before) return false
  target.updatedAt = Date.now()
  saveRaw(all, storage)
  return true
}

export function movePlaylistItem(
  playlistId: string,
  fromIndex: number,
  toIndex: number,
  storage: Storage = localStorage,
): boolean {
  const all = loadRaw(storage)
  const target = all.find(p => p.id === playlistId)
  if (!target) return false
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= target.items.length || toIndex >= target.items.length || fromIndex === toIndex) {
    return false
  }
  const [moved] = target.items.splice(fromIndex, 1)
  target.items.splice(toIndex, 0, moved)
  target.updatedAt = Date.now()
  saveRaw(all, storage)
  return true
}

export function playlistsContainingTrack(ytId: string, storage: Storage = localStorage): string[] {
  if (!ytId) return []
  return loadRaw(storage)
    .filter(p => p.items.some(i => i.track?.ytId === ytId))
    .map(p => p.id)
}

export function upsertSpotifyPlaylist(
  draft: SpotifyPlaylistDraft,
  storage: Storage = localStorage,
): { playlist: UserPlaylist; added: number; preResolved: number } {
  const all = loadRaw(storage)
  const now = Date.now()
  const existing = all.find(p => {
    if (draft.spotifyId && p.spotifyId) return p.spotifyId === draft.spotifyId
    if (draft.spotifyId && !p.spotifyId) {
      // Upgrade legacy imported playlist without spotifyId only on first occurrence name match
      return p.source === draft.source && normName(p.name) === normName(draft.name)
    }
    return p.source !== 'local' && normName(p.name) === normName(draft.name)
  })

  const playlist: UserPlaylist = existing ?? {
    id: uid('pl'),
    name: draft.name.trim().slice(0, 80) || 'Playlist do Spotify',
    description: draft.description?.trim().slice(0, 240) || undefined,
    createdAt: now,
    updatedAt: now,
    source: draft.source,
    spotifyId: draft.spotifyId,
    items: [],
  }

  if (existing) {
    if (draft.spotifyId && !existing.spotifyId) existing.spotifyId = draft.spotifyId
    if (draft.description && !existing.description) {
      existing.description = draft.description.trim().slice(0, 240)
    }
  }

  const seenSp = new Set<string>()
  const seenYt = new Set<string>()
  for (const existingItem of playlist.items) {
    const k = itemKey(existingItem)
    if (k) seenSp.add(k)
    if (existingItem.track?.ytId) seenYt.add(existingItem.track.ytId)
  }

  let added = 0
  let preResolved = 0

  for (const rawRef of draft.tracks) {
    if (playlist.items.length >= MAX_ITEMS_PER_PLAYLIST) break
    const ref = compactSpotifyRef(rawRef)
    const spKey = spotifyRefKey(ref)
    if (spKey && seenSp.has(spKey)) continue

    const localMatch = lookupLocalSpotifyMatch(ref)
    if (localMatch && seenYt.has(localMatch.ytId)) continue

    const candidateItem: PlaylistItem = localMatch
      ? { id: uid('it'), addedAt: now, track: localMatch, spotify: ref, status: 'resolved' }
      : { id: uid('it'), addedAt: now, spotify: ref, status: 'pending' }

    if (spKey) seenSp.add(spKey)
    if (localMatch) seenYt.add(localMatch.ytId)
    playlist.items.push(candidateItem)
    added++
    if (localMatch) preResolved++
  }

  playlist.updatedAt = now
  if (!existing) all.unshift(playlist)
  saveRaw(all, storage)
  return { playlist, added, preResolved }
}

export function resetPlaylistUnmatchedToPending(
  playlistId: string,
  storage: Storage = localStorage,
): number {
  const all = loadRaw(storage)
  const target = all.find(p => p.id === playlistId)
  if (!target) return 0
  let count = 0
  for (const item of target.items) {
    if (!item.track && item.spotify && item.status === 'unmatched') {
      item.status = 'pending'
      count++
    }
  }
  if (count > 0) {
    target.updatedAt = Date.now()
    saveRaw(all, storage)
  }
  return count
}

export function applyResolvedPlaylistItems(
  updates: { playlistId: string; itemId: string; status: 'resolved' | 'unmatched'; track?: Track }[],
  storage: Storage = localStorage,
): number {
  if (!updates.length) return 0
  const all = loadRaw(storage)
  const byId = new Map<string, UserPlaylist>()
  for (const pl of all) byId.set(pl.id, pl)
  const now = Date.now()
  let changed = 0
  for (const upd of updates) {
    const pl = byId.get(upd.playlistId)
    if (!pl) continue
    const item = pl.items.find(x => x.id === upd.itemId)
    if (!item) continue
    if (upd.status === 'resolved' && upd.track) {
      if (item.track?.ytId === upd.track.ytId && item.status === 'resolved') continue
      item.track = upd.track
      item.status = 'resolved'
      pl.updatedAt = now
      changed++
    } else if (upd.status === 'unmatched' && !item.track && item.status !== 'unmatched') {
      item.status = 'unmatched'
      pl.updatedAt = now
      changed++
    }
  }
  if (changed > 0) saveRaw(all, storage)
  return changed
}

export async function resolvePlaylistItemNow(
  playlistId: string,
  itemId: string,
  searchFn?: (query: string) => Promise<SearchHit[]>,
  storage: Storage = localStorage,
): Promise<Track | null> {
  const playlist = getPlaylist(playlistId, storage)
  const item = playlist?.items.find(i => i.id === itemId)
  if (!item) return null
  if (item.track) return item.track
  if (!item.spotify) return null

  const res = await resolveSpotifyTrackDetailed(item.spotify, searchFn)
  const all = loadRaw(storage)
  const target = all.find(p => p.id === playlistId)
  const targetItem = target?.items.find(i => i.id === itemId)
  if (target && targetItem) {
    if (res.status === 'resolved') {
      targetItem.track = res.track
      targetItem.status = 'resolved'
      target.updatedAt = Date.now()
      saveRaw(all, storage)
    } else if (res.status === 'not_found') {
      targetItem.status = 'unmatched'
      target.updatedAt = Date.now()
      saveRaw(all, storage)
    }
    // On transient_error, keep status='pending' so the track is never falsely marked unmatched!
  }
  return res.status === 'resolved' ? res.track : null
}

export async function resolvePlaylistPending(
  playlistId: string,
  options: {
    limit?: number
    retryUnmatched?: boolean
    concurrency?: number
    delayMs?: number
    signal?: AbortSignal
    searchFn?: (query: string) => Promise<SearchHit[]>
    onProgress?: (progress: { resolved: number; unmatched: number; deferred: number; done: number; total: number }) => void
  } = {},
  storage: Storage = localStorage,
): Promise<{ resolved: number; unmatched: number; deferred: number; total: number; pausedByErrors: boolean }> {
  const initial = getPlaylist(playlistId, storage)
  if (!initial) return { resolved: 0, unmatched: 0, deferred: 0, total: 0, pausedByErrors: false }

  const targets = initial.items
    .filter(
      i =>
        !i.track &&
        !!i.spotify &&
        (i.status === 'pending' || (options.retryUnmatched && i.status === 'unmatched')),
    )
    .slice(0, options.limit ?? initial.items.length)

  if (!targets.length) return { resolved: 0, unmatched: 0, deferred: 0, total: 0, pausedByErrors: false }

  let resolvedCount = 0
  let unmatchedCount = 0
  let deferredCount = 0
  const updates = new Map<string, { status: 'resolved'; track: Track } | { status: 'unmatched' }>()

  const flush = () => {
    if (!updates.size) return
    const all = loadRaw(storage)
    const pl = all.find(p => p.id === playlistId)
    if (!pl) return
    for (const [itemId, update] of updates) {
      const it = pl.items.find(x => x.id === itemId)
      if (!it) continue
      if (update.status === 'resolved') {
        it.track = update.track
        it.status = 'resolved'
      } else {
        it.status = 'unmatched'
      }
    }
    pl.updatedAt = Date.now()
    saveRaw(all, storage)
    updates.clear()
  }

  const refs = targets.map(t => ({ ...t.spotify!, __itemId: t.id }))
  const { pausedByErrors } = await resolveSpotifyBatchDetailed(refs, {
    concurrency: options.concurrency ?? 2,
    delayMs: options.delayMs ?? 0,
    signal: options.signal,
    searchFn: options.searchFn,
    onItem: (res, _idx, done, total) => {
      if (res.status === 'resolved' && res.track) {
        resolvedCount++
        updates.set(res.item.__itemId, { status: 'resolved', track: res.track })
      } else if (res.status === 'not_found') {
        unmatchedCount++
        updates.set(res.item.__itemId, { status: 'unmatched' })
      } else {
        // Transient network/rate-limit failure: keep item pending so it retries cleanly later.
        deferredCount++
      }
      if (updates.size >= 4 || done === total) flush()
      options.onProgress?.({ resolved: resolvedCount, unmatched: unmatchedCount, deferred: deferredCount, done, total })
    },
  })
  flush()
  return { resolved: resolvedCount, unmatched: unmatchedCount, deferred: deferredCount, total: targets.length, pausedByErrors }
}

export function playlistStats(playlist: UserPlaylist) {
  let resolved = 0
  let pending = 0
  let unmatched = 0
  let durationSec = 0
  const covers: Track[] = []

  for (const item of playlist.items) {
    if (item.track) {
      resolved++
      durationSec += item.track.dur || item.spotify?.durationSec || 0
      if (covers.length < 4 && !covers.some(c => c.ytId === item.track!.ytId)) {
        covers.push(item.track)
      }
    } else if (item.status === 'unmatched') {
      unmatched++
      durationSec += item.spotify?.durationSec || 0
    } else {
      pending++
      durationSec += item.spotify?.durationSec || 0
    }
  }

  return {
    total: playlist.items.length,
    resolved,
    pending,
    unmatched,
    durationSec,
    covers,
  }
}

export function allPlaylistsSyncSummary(storage: Storage = localStorage) {
  const lists = loadRaw(storage).filter(p => p.source !== 'local')
  let total = 0
  let resolved = 0
  let pending = 0
  let unmatched = 0
  let incompletePlaylists = 0
  for (const pl of lists) {
    const st = playlistStats(pl)
    total += st.total
    resolved += st.resolved
    pending += st.pending
    unmatched += st.unmatched
    if (st.pending > 0) incompletePlaylists++
  }
  return { playlists: lists.length, incompletePlaylists, total, resolved, pending, unmatched }
}

export function resolvedPlaylistTracks(playlist: UserPlaylist): Track[] {
  return playlist.items.map(i => i.track).filter((t): t is Track => !!t)
}

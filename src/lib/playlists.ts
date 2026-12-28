import type { Track } from './data.ts'
import type { SpotifyPlaylistDraft, SpotifyTrackRef } from './spotifyImport.ts'
import { lookupLocalSpotifyMatch, resolveSpotifyBatch, resolveSpotifyTrack } from './spotifyMatcher.ts'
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
const MAX_PLAYLISTS = 100
const MAX_ITEMS_PER_PLAYLIST = 1000

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

function normName(value: string): string {
  return value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()
}

function itemKey(item: Pick<PlaylistItem, 'track' | 'spotify'>): string {
  if (item.track?.ytId) return 'yt:' + item.track.ytId
  if (item.spotify?.uri) return item.spotify.uri
  if (item.spotify) return `sp:${artistKey(item.spotify.artist)}::${titleKey(item.spotify.title)}`
  return ''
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
  storage.setItem(STORAGE_KEY, JSON.stringify(playlists.slice(0, MAX_PLAYLISTS)))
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
  const existing = all.find(
    p =>
      (draft.spotifyId && p.spotifyId === draft.spotifyId) ||
      (p.source !== 'local' && normName(p.name) === normName(draft.name)),
  )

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

  if (existing && draft.description && !existing.description) {
    existing.description = draft.description.trim().slice(0, 240)
  }

  const seen = new Set(playlist.items.map(itemKey).filter(Boolean))
  let added = 0
  let preResolved = 0

  for (const ref of draft.tracks) {
    if (playlist.items.length >= MAX_ITEMS_PER_PLAYLIST) break
    const localMatch = lookupLocalSpotifyMatch(ref)
    const candidateItem: PlaylistItem = localMatch
      ? { id: uid('it'), addedAt: now, track: localMatch, spotify: ref, status: 'resolved' }
      : { id: uid('it'), addedAt: now, spotify: ref, status: 'pending' }
    const k = itemKey(candidateItem)
    const spKey = ref.uri || `sp:${artistKey(ref.artist)}::${titleKey(ref.title)}`
    if ((k && seen.has(k)) || seen.has(spKey)) continue
    if (k) seen.add(k)
    seen.add(spKey)
    playlist.items.push(candidateItem)
    added++
    if (localMatch) preResolved++
  }

  playlist.updatedAt = now
  if (!existing) all.unshift(playlist)
  saveRaw(all, storage)
  return { playlist, added, preResolved }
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

  const resolved = await resolveSpotifyTrack(item.spotify, searchFn)
  const all = loadRaw(storage)
  const target = all.find(p => p.id === playlistId)
  const targetItem = target?.items.find(i => i.id === itemId)
  if (target && targetItem) {
    if (resolved) {
      targetItem.track = resolved
      targetItem.status = 'resolved'
    } else {
      targetItem.status = 'unmatched'
    }
    target.updatedAt = Date.now()
    saveRaw(all, storage)
  }
  return resolved
}

export async function resolvePlaylistPending(
  playlistId: string,
  options: {
    limit?: number
    retryUnmatched?: boolean
    concurrency?: number
    signal?: AbortSignal
    searchFn?: (query: string) => Promise<SearchHit[]>
    onProgress?: (progress: { resolved: number; unmatched: number; done: number; total: number }) => void
  } = {},
  storage: Storage = localStorage,
): Promise<{ resolved: number; unmatched: number; total: number }> {
  const initial = getPlaylist(playlistId, storage)
  if (!initial) return { resolved: 0, unmatched: 0, total: 0 }

  const targets = initial.items
    .filter(
      i =>
        !i.track &&
        !!i.spotify &&
        (i.status === 'pending' || (options.retryUnmatched && i.status === 'unmatched')),
    )
    .slice(0, options.limit ?? initial.items.length)

  if (!targets.length) return { resolved: 0, unmatched: 0, total: 0 }

  let resolvedCount = 0
  let unmatchedCount = 0
  const updates = new Map<string, Track | null>()

  const flush = () => {
    if (!updates.size) return
    const all = loadRaw(storage)
    const pl = all.find(p => p.id === playlistId)
    if (!pl) return
    for (const [itemId, track] of updates) {
      const it = pl.items.find(x => x.id === itemId)
      if (!it) continue
      if (track) {
        it.track = track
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
  await resolveSpotifyBatch(refs, {
    concurrency: options.concurrency ?? 2,
    signal: options.signal,
    searchFn: options.searchFn,
    onItem: (ref, track, _idx, done, total) => {
      if (track) resolvedCount++
      else unmatchedCount++
      updates.set(ref.__itemId, track)
      if (updates.size >= 4 || done === total) flush()
      options.onProgress?.({ resolved: resolvedCount, unmatched: unmatchedCount, done, total })
    },
  })
  flush()
  return { resolved: resolvedCount, unmatched: unmatchedCount, total: targets.length }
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

export function resolvedPlaylistTracks(playlist: UserPlaylist): Track[] {
  return playlist.items.map(i => i.track).filter((t): t is Track => !!t)
}

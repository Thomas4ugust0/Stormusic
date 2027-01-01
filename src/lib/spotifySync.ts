// Unified, resilient, persistent synchronization coordinator for Spotify playlists & likes.
// Guarantees:
// - Single serialized worker (eliminates duplicate loops & mysterious like count oscillation)
// - Uncapped likes queue with honest total/resolved/pending/unmatched progress
// - Full playlist hydration across ALL imported Spotify playlists (with active playlist priority)
// - Transient errors keep items pending with backoff instead of permanently marking them unmatched
// - Clean pause/resume/retry controls that persist across navigation and app restarts

import type { Track } from './data.ts'
import {
  allPlaylistsSyncSummary,
  getPlaylist,
  listPlaylists,
  playlistStats,
  resetPlaylistUnmatchedToPending,
  resolvePlaylistPending,
} from './playlists.ts'
import {
  loadSpotifyLikesSync,
  saveSpotifyLikesSync,
  type SpotifyLikesSyncState,
  type SpotifyTrackRef,
} from './spotifyImport.ts'
import {
  lookupLocalSpotifyMatch,
  resolveSpotifyBatchDetailed,
} from './spotifyMatcher.ts'
import type { SearchHit } from './stream.ts'
import { artistKey, likedTracks, seedSpotifyTasteTracks, titleKey } from './taste.ts'

export type SpotifySyncStatus = {
  running: boolean
  paused: boolean
  backingOff: boolean
  activeKind: 'playlist' | 'likes' | null
  activePlaylistId: string | null
  activePlaylistName: string | null
  likes: {
    total: number
    resolved: number
    pending: number
    unmatched: number
    paused: boolean
  }
  playlists: {
    count: number
    incompletePlaylists: number
    total: number
    resolved: number
    pending: number
    unmatched: number
  }
  lastError: string | null
}

type SyncListener = (status: SpotifySyncStatus) => void
type LikesAddedListener = (tracks: Track[]) => void

const PAUSE_KEY = 'ytm.spotifySyncPaused.v1'
const LIKES_BATCH_SIZE = 10
const PLAYLIST_CHUNK_SIZE = 16
const BACKOFF_MS = 25_000
const INTER_BATCH_MS = 700

let running = false
let backingOff = false
let activeKind: 'playlist' | 'likes' | null = null
let activePlaylistId: string | null = null
let activePlaylistName: string | null = null
let priorityPlaylistId: string | null = null
let lastError: string | null = null
let activeController: AbortController | null = null
let backoffTimer: ReturnType<typeof setTimeout> | null = null
let isOnline = true

const statusListeners = new Set<SyncListener>()
const likesAddedListeners = new Set<LikesAddedListener>()

function readPaused(storage: Storage = localStorage): boolean {
  try { return storage.getItem(PAUSE_KEY) === '1' } catch { return false }
}

function writePaused(paused: boolean, storage: Storage = localStorage) {
  try {
    if (paused) storage.setItem(PAUSE_KEY, '1')
    else storage.removeItem(PAUSE_KEY)
  } catch { /* ignore */ }
}

function normFallback(value: string): string {
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function trackRefIdentity(ref: SpotifyTrackRef): string {
  if (ref.uri) return ref.uri
  const a = artistKey(ref.artist) || normFallback(ref.artist)
  const t = titleKey(ref.title, ref.artist) || normFallback(ref.title)
  return `${a}::${t}`
}

function trackIdentity(track: Track): string {
  const a = artistKey(track.artist) || normFallback(track.artist)
  const t = titleKey(track.title, track.artist) || normFallback(track.title)
  return `${a}::${t}`
}

export function getSpotifySyncStatus(storage: Storage = localStorage): SpotifySyncStatus {
  const likesState = loadSpotifyLikesSync(storage)
  const plSummary = allPlaylistsSyncSummary(storage)
  const paused = readPaused(storage)
  return {
    running,
    paused,
    backingOff,
    activeKind,
    activePlaylistId,
    activePlaylistName,
    likes: {
      total: likesState?.total ?? 0,
      resolved: likesState?.resolvedCount ?? 0,
      pending: likesState?.pending.length ?? 0,
      unmatched: likesState?.unmatched.length ?? 0,
      paused: likesState?.paused ?? false,
    },
    playlists: {
      count: plSummary.playlists,
      incompletePlaylists: plSummary.incompletePlaylists,
      total: plSummary.total,
      resolved: plSummary.resolved,
      pending: plSummary.pending,
      unmatched: plSummary.unmatched,
    },
    lastError,
  }
}

function emitStatus(storage: Storage = localStorage) {
  const snap = getSpotifySyncStatus(storage)
  for (const fn of statusListeners) {
    try { fn(snap) } catch { /* ignore */ }
  }
}

function emitLikesAdded(tracks: Track[]) {
  if (!tracks.length) return
  for (const fn of likesAddedListeners) {
    try { fn(tracks) } catch { /* ignore */ }
  }
}

export function subscribeSpotifySync(listener: SyncListener): () => void {
  statusListeners.add(listener)
  listener(getSpotifySyncStatus())
  return () => { statusListeners.delete(listener) }
}

export function subscribeSpotifyLikesAdded(listener: LikesAddedListener): () => void {
  likesAddedListeners.add(listener)
  return () => { likesAddedListeners.delete(listener) }
}

/**
 * Registers all saved Spotify tracks into the persistent uncapped sync queue,
 * instantly resolving any built-in catalog or cached matches with zero network cost.
 */
export function enqueueSpotifyLikes(
  savedTracks: SpotifyTrackRef[],
  alreadySeeded: Track[] = [],
  storage: Storage = localStorage,
): { instantLikes: Track[]; total: number; pendingCount: number } {
  const existingLiked = likedTracks()
  const likedYtIds = new Set<string>([
    ...existingLiked.map(t => t.ytId),
    ...alreadySeeded.map(t => t.ytId),
  ])
  const likedNameKeys = new Set<string>([
    ...existingLiked.map(trackIdentity),
    ...alreadySeeded.map(trackIdentity),
  ])

  const seenRefs = new Set<string>()
  const instantTracks: Track[] = []
  const pending: SpotifyTrackRef[] = []
  let resolvedCount = 0

  for (const ref of savedTracks) {
    const idKey = trackRefIdentity(ref)
    if (!idKey || seenRefs.has(idKey)) continue
    seenRefs.add(idKey)

    const fallbackKey = `${artistKey(ref.artist) || normFallback(ref.artist)}::${titleKey(ref.title, ref.artist) || normFallback(ref.title)}`
    if (likedNameKeys.has(fallbackKey)) {
      resolvedCount++
      continue
    }

    const local = lookupLocalSpotifyMatch(ref)
    if (local) {
      resolvedCount++
      if (!likedYtIds.has(local.ytId)) {
        likedYtIds.add(local.ytId)
        likedNameKeys.add(trackIdentity(local))
        instantTracks.push(local)
      }
      continue
    }

    pending.push(ref)
  }

  let instantLikes: Track[] = []
  if (instantTracks.length) {
    const seeded = seedSpotifyTasteTracks(instantTracks.map(track => ({ track, liked: true, score: 4 })))
    instantLikes = seeded.addedLikes
  }

  const total = resolvedCount + pending.length
  if (pending.length) {
    const state: SpotifyLikesSyncState = {
      version: 2,
      total,
      resolvedCount,
      pending,
      unmatched: [],
      paused: false,
      updatedAt: Date.now(),
    }
    saveSpotifyLikesSync(state, storage)
  } else {
    saveSpotifyLikesSync(null, storage)
  }

  writePaused(false, storage)
  emitLikesAdded(instantLikes)
  emitStatus(storage)
  return { instantLikes, total, pendingCount: pending.length }
}

export function retryUnmatchedSpotifyLikes(storage: Storage = localStorage): number {
  const state = loadSpotifyLikesSync(storage)
  if (!state || !state.unmatched.length) return 0
  const count = state.unmatched.length
  saveSpotifyLikesSync({
    ...state,
    pending: [...state.unmatched, ...state.pending],
    unmatched: [],
    paused: false,
    updatedAt: Date.now(),
  }, storage)
  writePaused(false, storage)
  emitStatus(storage)
  if (isOnline) void kickSpotifySync(storage)
  return count
}

export function retryUnmatchedSpotifyPlaylist(playlistId: string, storage: Storage = localStorage): number {
  const count = resetPlaylistUnmatchedToPending(playlistId, storage)
  if (count > 0) {
    priorityPlaylistId = playlistId
    writePaused(false, storage)
    emitStatus(storage)
    if (isOnline) void kickSpotifySync(storage)
  }
  return count
}

export function prioritizePlaylistSync(playlistId: string, storage: Storage = localStorage) {
  priorityPlaylistId = playlistId
  writePaused(false, storage)
  lastError = null
  if (backoffTimer) {
    clearTimeout(backoffTimer)
    backoffTimer = null
    backingOff = false
  }
  // If currently syncing likes or a different playlist, abort current micro-step so the prioritized playlist starts immediately.
  if (running && (activeKind !== 'playlist' || activePlaylistId !== playlistId)) {
    activeController?.abort()
  }
  emitStatus(storage)
  if (isOnline) void kickSpotifySync(storage)
}

export function pauseSpotifySync(storage: Storage = localStorage) {
  writePaused(true, storage)
  priorityPlaylistId = null
  if (backoffTimer) {
    clearTimeout(backoffTimer)
    backoffTimer = null
    backingOff = false
  }
  activeController?.abort()
  emitStatus(storage)
}

export function resumeSpotifySync(storage: Storage = localStorage) {
  writePaused(false, storage)
  lastError = null
  if (backoffTimer) {
    clearTimeout(backoffTimer)
    backoffTimer = null
    backingOff = false
  }
  emitStatus(storage)
  if (isOnline) void kickSpotifySync(storage)
}

export function setSpotifySyncOnline(online: boolean, storage: Storage = localStorage) {
  isOnline = online
  if (!online) {
    if (backoffTimer) {
      clearTimeout(backoffTimer)
      backoffTimer = null
      backingOff = false
    }
    activeController?.abort()
    emitStatus(storage)
    return
  }
  if (!readPaused(storage)) {
    void kickSpotifySync(storage)
  }
}

function pickNextPendingPlaylist(storage: Storage) {
  if (priorityPlaylistId) {
    const prio = getPlaylist(priorityPlaylistId, storage)
    if (prio && playlistStats(prio).pending > 0) return prio
    priorityPlaylistId = null
  }
  const all = listPlaylists(storage).filter(p => p.source !== 'local')
  return all.find(p => playlistStats(p).pending > 0) ?? null
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function processLikesChunk(
  signal: AbortSignal,
  storage: Storage,
  searchFn?: (query: string) => Promise<SearchHit[]>,
): Promise<{ progressed: boolean; pausedByErrors: boolean }> {
  const state = loadSpotifyLikesSync(storage)
  if (!state || state.paused || !state.pending.length) {
    return { progressed: false, pausedByErrors: false }
  }

  const batch = state.pending.slice(0, LIKES_BATCH_SIZE)
  const remaining = state.pending.slice(LIKES_BATCH_SIZE)

  const { results, pausedByErrors } = await resolveSpotifyBatchDetailed(batch, {
    concurrency: 2,
    delayMs: 120,
    signal,
    searchFn,
  })

  if (signal.aborted && results.length === 0) {
    return { progressed: false, pausedByErrors: false }
  }

  const resolvedTracks: Track[] = []
  const newlyUnmatched: SpotifyTrackRef[] = []
  const deferred: SpotifyTrackRef[] = []
  const processedSet = new Set<SpotifyTrackRef>()

  for (const r of results) {
    processedSet.add(r.item)
    if (r.status === 'resolved' && r.track) {
      resolvedTracks.push(r.track)
    } else if (r.status === 'not_found') {
      newlyUnmatched.push(r.item)
    } else {
      deferred.push(r.item)
    }
  }
  // Any item in batch not reached due to abort or circuit breaker stays pending!
  for (const item of batch) {
    if (!processedSet.has(item)) deferred.push(item)
  }

  if (resolvedTracks.length) {
    const { addedLikes } = seedSpotifyTasteTracks(
      resolvedTracks.map(track => ({ track, liked: true, score: 4 })),
    )
    emitLikesAdded(addedLikes)
  }

  const fresh = loadSpotifyLikesSync(storage) ?? state
  const nextPending = [...deferred, ...remaining]
  const nextUnmatched = [...fresh.unmatched, ...newlyUnmatched]
  const nextResolved = fresh.resolvedCount + resolvedTracks.length
  const nextTotal = Math.max(fresh.total, nextResolved + nextPending.length + nextUnmatched.length)

  if (!nextPending.length && !nextUnmatched.length) {
    saveSpotifyLikesSync(null, storage)
  } else {
    saveSpotifyLikesSync({
      version: 2,
      total: nextTotal,
      resolvedCount: nextResolved,
      pending: nextPending,
      unmatched: nextUnmatched,
      paused: fresh.paused,
      updatedAt: Date.now(),
    }, storage)
  }

  return {
    progressed: resolvedTracks.length > 0 || newlyUnmatched.length > 0,
    pausedByErrors,
  }
}

export async function kickSpotifySync(
  storage: Storage = localStorage,
  options: { searchFn?: (query: string) => Promise<SearchHit[]> } = {},
): Promise<void> {
  if (running || !isOnline || readPaused(storage)) {
    emitStatus(storage)
    return
  }

  const hasPlaylistWork = !!pickNextPendingPlaylist(storage)
  const likesState = loadSpotifyLikesSync(storage)
  const hasLikesWork = !!(likesState && !likesState.paused && likesState.pending.length > 0)
  if (!hasPlaylistWork && !hasLikesWork) {
    emitStatus(storage)
    return
  }

  running = true
  backingOff = false
  lastError = null
  emitStatus(storage)

  try {
    while (isOnline && !readPaused(storage)) {
      const controller = new AbortController()
      activeController = controller

      // Priority 1: Active/selected playlist or any pending Spotify playlists (keeps playlists complete!)
      const nextPlaylist = pickNextPendingPlaylist(storage)
      if (nextPlaylist) {
        activeKind = 'playlist'
        activePlaylistId = nextPlaylist.id
        activePlaylistName = nextPlaylist.name
        emitStatus(storage)

        const chunkLimit = priorityPlaylistId === nextPlaylist.id ? 24 : PLAYLIST_CHUNK_SIZE
        const res = await resolvePlaylistPending(
          nextPlaylist.id,
          {
            limit: chunkLimit,
            concurrency: 2,
            delayMs: 120,
            signal: controller.signal,
            searchFn: options.searchFn,
            onProgress: () => emitStatus(storage),
          },
          storage,
        )

        emitStatus(storage)
        if (controller.signal.aborted) {
          // If aborted because a new playlist was prioritized, immediately loop to it.
          if (priorityPlaylistId && priorityPlaylistId !== nextPlaylist.id && isOnline && !readPaused(storage)) {
            continue
          }
          break
        }
        if (res.pausedByErrors) {
          lastError = 'Conexão instável — retomando sincronização em breve.'
          scheduleBackoff(storage, options)
          break
        }
        await sleepAbortable(INTER_BATCH_MS, controller.signal)
        continue
      }

      // Priority 2: Uncapped Spotify saved likes queue (flushed atomically in clean checkpoints)
      const currentLikes = loadSpotifyLikesSync(storage)
      if (currentLikes && !currentLikes.paused && currentLikes.pending.length > 0) {
        activeKind = 'likes'
        activePlaylistId = null
        activePlaylistName = null
        emitStatus(storage)

        const res = await processLikesChunk(controller.signal, storage, options.searchFn)
        emitStatus(storage)

        if (controller.signal.aborted) {
          if (priorityPlaylistId && isOnline && !readPaused(storage)) continue
          break
        }
        if (res.pausedByErrors) {
          lastError = 'Conexão instável — retomando curtidas do Spotify em breve.'
          scheduleBackoff(storage, options)
          break
        }
        await sleepAbortable(INTER_BATCH_MS, controller.signal)
        continue
      }

      // All playlists & likes synced!
      break
    }
  } finally {
    running = false
    activeKind = null
    activePlaylistId = null
    activePlaylistName = null
    activeController = null
    emitStatus(storage)
  }
}

function scheduleBackoff(
  storage: Storage,
  options: { searchFn?: (query: string) => Promise<SearchHit[]> },
) {
  if (backoffTimer || !isOnline || readPaused(storage)) return
  backingOff = true
  backoffTimer = setTimeout(() => {
    backoffTimer = null
    backingOff = false
    if (isOnline && !readPaused(storage)) {
      void kickSpotifySync(storage, options)
    } else {
      emitStatus(storage)
    }
  }, BACKOFF_MS)
}

/** Test helper to reset singleton module state cleanly between unit tests. */
export function __resetSpotifySyncForTests() {
  if (backoffTimer) clearTimeout(backoffTimer)
  backoffTimer = null
  activeController?.abort()
  activeController = null
  running = false
  backingOff = false
  activeKind = null
  activePlaylistId = null
  activePlaylistName = null
  priorityPlaylistId = null
  lastError = null
  isOnline = true
  statusListeners.clear()
  likesAddedListeners.clear()
}

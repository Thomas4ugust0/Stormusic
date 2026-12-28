import { recentIds, dislikedIds, removedDownloads, unplayableIds } from './listeningPolicy.ts'
import { isUnwantedTrack } from './musicFilter.ts'
import { artistCompactKey, isSameTrackSong } from './taste.ts'
import type { Track } from './data'
export type DailyPlan = { at: number; tracks: Track[] }
export type PlanEvent = { y: string; k: string; at: number }
export function buildPlan({ previous, events, candidates, now, size = 25, minMinutes = 120, maxTracks = 40, repeatDays, excludedIds = removedDownloads() }: {
  previous: DailyPlan | null; events: PlanEvent[]; candidates: Track[]; now: number; size?: number; minMinutes?: number; maxTracks?: number; repeatDays?: number; excludedIds?: string[]
}): DailyPlan {
  const consumed = new Set(events.filter(e => e.at >= (previous?.at || 0) && e.at <= now && ['listen', 'skip', 'dislike'].includes(e.k)).map(e => e.y))
  const recent = recentIds(events, now, repeatDays)
  const excluded = new Set([...excludedIds, ...dislikedIds(events), ...unplayableIds(now)])
  const tracks: Track[] = [], seen = new Set<string>(); let seconds = 0
  const add = (track: Track) => {
    if (excluded.has(track.ytId) || recent.has(track.ytId) || seen.has(track.ytId) || isUnwantedTrack(track.title, track.artist, track.genre, track.sub, track.ytId) || tracks.length >= maxTracks) return
    if (artistCompactKey(track.artist) && tracks.some(existing => artistCompactKey(existing.artist) && isSameTrackSong(existing, track))) return
    seen.add(track.ytId); tracks.push({ ...track }); seconds += Math.max(0, track.dur || 0)
  }
  for (const track of previous?.tracks || []) if (!consumed.has(track.ytId)) add(track)
  for (const track of candidates) { if (tracks.length >= size && seconds >= minMinutes * 60) break; if (!recent.has(track.ytId)) add(track) }
  return { at: now, tracks }
}

import { GENRES, TRACKS } from './data.ts'
import type { Profile } from './supermix.ts'
import { extractJsonFromZipWithReport, isZipBytes } from './zip.ts'

export type SpotifyTrackRef = {
  title: string
  artist: string
  album?: string
  uri?: string
  durationSec?: number
  addedAt?: string
}

export type SpotifyPlaylistDraft = {
  name: string
  description?: string
  lastModified?: string
  spotifyId?: string
  source: 'spotify-export' | 'spotify-link'
  tracks: SpotifyTrackRef[]
}

export type SpotifyTopTrack = SpotifyTrackRef & {
  score: number
  plays: number
  msPlayed: number
  liked: boolean
  skipped: number
}

export type SpotifyTasteSnapshot = {
  version: 1
  importedAt: number
  displayName?: string
  artistWeights: Record<string, number>
  topArtists: string[]
  topTracks: SpotifyTopTrack[]
  inferredGenres: string[]
  stats: {
    streams: number
    savedTracks: number
    playlists: number
    followedArtists: number
    matchedSeeds: number
  }
}

export type SpotifyLikesSyncState = {
  version: 2
  total: number
  resolvedCount: number
  pending: SpotifyTrackRef[]
  unmatched: SpotifyTrackRef[]
  paused: boolean
  updatedAt: number
}

export type SpotifyParsedExport = {
  displayName?: string
  filesFound: string[]
  warnings: string[]
  playlists: SpotifyPlaylistDraft[]
  savedTracks: SpotifyTrackRef[]
  followedArtists: string[]
  topArtists: { name: string; score: number; plays: number; msPlayed: number }[]
  topTracks: SpotifyTopTrack[]
  inferredGenres: string[]
  inferredSubs: string[]
  snapshot: SpotifyTasteSnapshot
  stats: {
    streams: number
    extendedStreams: number
    savedTracks: number
    rawSavedTracks: number
    savedAlbums: number
    savedArtists: number
    playlists: number
    emptyPlaylists: number
    playlistTracks: number
    followedArtists: number
    searches: number
    inferences: number
  }
}

const SPOTIFY_TASTE_KEY = 'ytm.spotifyTaste'
const SPOTIFY_PENDING_LIKES_KEY = 'ytm.spotifyPendingLikes'
const SPOTIFY_LIKES_SYNC_KEY = 'ytm.spotifyLikesSync.v2'
const DAY_MS = 86400_000

function normText(value: string): string {
  return (value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
}

function normUnicodeWords(value: string): string {
  const cleaned = normText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  if (cleaned) return cleaned
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function normArtist(value: string): string {
  const primary = normText(value).split(/,|&| x | e | feat\.?| ft\.?/)[0]
  const cleaned = primary.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  if (cleaned) return cleaned
  return (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

function normTrackKey(artist: string, title: string): string {
  const a = normArtist(artist)
  const stripped = normText(title)
    .replace(/\(.*?\)|\[.*?\]|\{.*?\}/g, ' ')
    .replace(/\s[-–—|:]\s.*$/, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  const t = stripped || normUnicodeWords(title)
  return a && t ? `${a}::${t}` : ''
}

function normExactTrackKey(artist: string, title: string): string {
  const a = normUnicodeWords(artist)
  const t = normUnicodeWords(title)
  return a && t ? `${a}::${t}` : ''
}

function playlistSlug(name: string): string {
  return normUnicodeWords(name).replace(/\s+/g, '-').slice(0, 48) || 'playlist'
}

const CATALOG_ARTIST_GENRE = new Map<string, { genre: string; sub: string; name: string }>()
for (const t of TRACKS) {
  const k = normArtist(t.artist)
  if (k && !CATALOG_ARTIST_GENRE.has(k)) {
    CATALOG_ARTIST_GENRE.set(k, { genre: t.genre, sub: t.sub, name: t.artist })
  }
}

// Lightweight multilingual keyword hints to infer Stormusic GENRES from Spotify inferences,
// playlist names, wrapped genres, sound capsule, and artist cues.
const GENRE_KEYWORDS: [string, RegExp][] = [
  ['rock', /\b(rock|indie|grunge|britpop|shoegaze|post[- ]?punk|alt[- ]?rock|classic rock|psychedelic|garage)\b/],
  ['pop', /\b(pop|synthpop|dance pop|electropop|dream pop|bedroom pop|hyperpop|top 40|mainstream)\b/],
  ['hiphop', /\b(hip[- ]?hop|rap|trap|boom bap|drill|grime|racionais|rap nacional|conscious hip)\b/],
  ['eletronica', /\b(edm|house|techno|trance|electronic|eletronica|synthwave|dubstep|drum\s*(&|and|n)\s*bass|dnb|electro|deep house|tech house|dance)\b/],
  ['mpb', /\b(mpb|bossa nova|tropicalia|nova mpb|musica popular brasileira|caetano|chico buarque|gilberto gil|djavan|elis regina|milton nascimento|tim maia|jorge ben)\b/],
  ['rnb', /\b(r&b|rnb|neo soul|soul|motown|funk soul|quiet storm|contemporary r&b)\b/],
  ['lofi', /\b(lo[- ]?fi|chillhop|chillout|ambient|study beats|sleep|downtempo|vaporwave)\b/],
  ['sertanejo', /\b(sertanejo|modao|feminejo|agronejo|universitario|marilia mendonca|henrique e juliano|jorge e mateus|gusttavo lima|ze neto|chitaozinho)\b/],
  ['funk', /\b(funk carioca|funk brasil|baile funk|funk paulista|funk melody|funk consciente|brega funk|funk ostentacao|anitta|ludmilla|mc\s+[a-z])\b/],
  ['pagode', /\b(pagode|samba|sambao|pagodinho|roda de samba|exaltasamba|raca negra|sorriso maroto|thiaguinho|pericles|ferrugem|turma do pagode|zeca pagodinho)\b/],
  ['forro', /\b(forro|piseiro|pisadinha|xote|baiao|vaquejada|wesley safadao|joao gomes|baroes da pisadinha|luiz gonzaga|falamansa|calcinha preta)\b/],
  ['metal', /\b(metal|metalcore|deathcore|thrash|nu metal|heavy metal|doom|djent|black metal|power metal|metallica|slipknot|iron maiden|system of a down|linkin park)\b/],
  ['punk', /\b(punk|emo|pop punk|hardcore|post[- ]?hardcore|skate punk|blink[- ]?182|green day|my chemical romance|paramore|charlie brown jr)\b/],
  ['jazz', /\b(jazz|blues|bebop|swing|bossa jazz|saxophone|smooth jazz|fusion)\b/],
  ['reggae', /\b(reggae|ska|dub|dancehall|roots reggae|bob marley|natiruts|armandinho|maneva|o rappa)\b/],
  ['latino', /\b(reggaeton|latin|latino|bachata|salsa|cumbia|urbano latino|bad bunny|karol g|feid|peso pluma|shakira)\b/],
  ['kpop', /\b(k[- ]?pop|j[- ]?pop|j[- ]?rock|city pop|anime|bts|blackpink|twice|stray kids|newjeans|yoasobi)\b/],
  ['country', /\b(country|folk|americana|bluegrass|singer[- ]?songwriter|indie folk)\b/],
  ['gospel', /\b(gospel|louvor|adoracao|worship|christian|crista|hillsong|fernandinho|aline barros|gabriela rocha|morada)\b/],
  ['classica', /\b(classical|classica|orchestra|symphony|soundtrack|trilha|score|piano|baroque|hans zimmer|mozart|beethoven|chopin)\b/],
]

function detectGenresFromText(text: string, weight: number, scores: Map<string, number>) {
  const norm = normText(text)
  if (!norm) return
  for (const [genreId, regex] of GENRE_KEYWORDS) {
    if (regex.test(norm)) {
      scores.set(genreId, (scores.get(genreId) ?? 0) + weight)
    }
  }
}

export function isRelevantSpotifyJson(baseName: string): boolean {
  const low = baseName.toLowerCase()
  if (!low.endsWith('.json')) return false
  return (
    /^playlist\d*\.json$/.test(low) ||
    low === 'yourlibrary.json' ||
    /^streaminghistory(_music)?(_\d+)?\.json$/.test(low) ||
    /^streaming_history_audio_.*\.json$/.test(low) ||
    low === 'follow.json' ||
    low === 'searchqueries.json' ||
    low === 'inferences.json' ||
    low === 'userdata.json' ||
    low === 'userattributes.json' ||
    low === 'identity.json' ||
    low === 'marquee.json' ||
    low === 'yoursoundcapsule.json' ||
    /^wrapped\d*\.json$/.test(low)
  )
}

function parseTimestamp(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) return 0
  // Account Data uses "YYYY-MM-DD HH:MM"; Extended History uses ISO-8601 "YYYY-MM-DDTHH:MM:SSZ"
  const clean = raw.replace(/\[UTC\]$/i, '').trim()
  const normalized = clean.includes('T') ? clean : clean.replace(' ', 'T') + (clean.endsWith('Z') ? '' : 'Z')
  const parsed = Date.parse(normalized)
  return Number.isFinite(parsed) ? parsed : 0
}

function recencyFactor(ts: number, now: number): number {
  if (!ts || ts > now) return 0.75
  const ageDays = Math.max(0, (now - ts) / DAY_MS)
  // Smooth decay: recent 90 days get full weight, 1 year ~0.55, older extended history floors at 0.28.
  return Math.max(0.28, Math.pow(0.5, ageDays / 420))
}

function extractPlaylistItemTrack(item: any): SpotifyTrackRef | null {
  const tr = item?.track
  if (tr && typeof tr.trackName === 'string' && typeof tr.artistName === 'string') {
    const title = tr.trackName.trim()
    const artist = tr.artistName.trim()
    if (title && artist) {
      return {
        title,
        artist,
        album: typeof tr.albumName === 'string' && tr.albumName.trim() ? tr.albumName.trim() : undefined,
        uri: typeof tr.trackUri === 'string' && tr.trackUri.startsWith('spotify:track:') ? tr.trackUri : undefined,
        addedAt: typeof item.addedDate === 'string' ? item.addedDate : undefined,
      }
    }
  }

  // Local files imported into a Spotify playlist
  const local = item?.localTrack
  if (local && typeof local.trackName === 'string') {
    const title = local.trackName.trim()
    const artist = typeof local.artistName === 'string' ? local.artistName.trim() : ''
    if (title && artist) {
      return {
        title,
        artist,
        album: typeof local.albumName === 'string' && local.albumName.trim() ? local.albumName.trim() : undefined,
        addedAt: typeof item.addedDate === 'string' ? item.addedDate : undefined,
      }
    }
  }

  // Unofficial songs uploaded as Spotify podcast episodes inside music playlists (e.g., "Treehouse - Alex G ft. Emily Yacina")
  const ep = item?.episode
  if (ep && typeof ep.episodeName === 'string') {
    const rawName = ep.episodeName.trim()
    const split = /^(.{2,80}?)\s+[-–—]\s+(.{2,80}?)(?:\s+[-–—]\s+.*)?$/.exec(rawName)
    if (split) {
      const partA = split[1].trim()
      const partB = split[2].trim()
      if (partA && partB) {
        return {
          title: partA,
          artist: partB,
          album: typeof ep.showName === 'string' && ep.showName.trim() ? ep.showName.trim() : undefined,
          addedAt: typeof item.addedDate === 'string' ? item.addedDate : undefined,
        }
      }
    }
  }

  return null
}

function stripJsonBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

export function parseSpotifyJsonFiles(
  entries: { name: string; baseName?: string; text: string }[],
  now = Date.now(),
  extraWarnings: string[] = [],
): SpotifyParsedExport {
  const filesFound: string[] = []
  const warnings: string[] = [...extraWarnings]
  let displayName: string | undefined
  let fallbackUsername: string | undefined
  const playlists: SpotifyPlaylistDraft[] = []
  const playlistNameCounts = new Map<string, number>()
  const savedTracks: SpotifyTrackRef[] = []
  const savedTrackUris = new Set<string>()
  const savedTrackExactKeys = new Set<string>()
  const followedArtists: string[] = []
  const followedSet = new Set<string>()
  const genreScores = new Map<string, number>()
  const subScores = new Map<string, number>()

  type ArtistAcc = { name: string; score: number; plays: number; msPlayed: number }
  const artists = new Map<string, ArtistAcc>()
  type TrackAcc = {
    title: string
    artist: string
    album?: string
    uri?: string
    score: number
    plays: number
    msPlayed: number
    liked: boolean
    skipped: number
  }
  const tracks = new Map<string, TrackAcc>()

  const bumpArtist = (rawName: string, delta: number, plays = 0, ms = 0) => {
    const clean = (rawName || '').trim()
    if (!clean || clean === 'Unknown Artist') return
    const key = normArtist(clean)
    if (!key) return
    const acc = artists.get(key) ?? { name: clean, score: 0, plays: 0, msPlayed: 0 }
    acc.score += delta
    acc.plays += plays
    acc.msPlayed += ms
    if (clean.length > acc.name.length && acc.plays <= 1) acc.name = clean
    artists.set(key, acc)

    const cat = CATALOG_ARTIST_GENRE.get(key)
    if (cat && delta > 0) {
      genreScores.set(cat.genre, (genreScores.get(cat.genre) ?? 0) + Math.min(delta, 8) * 1.4)
      subScores.set(cat.sub, (subScores.get(cat.sub) ?? 0) + Math.min(delta, 8))
    }
    if (delta > 0) detectGenresFromText(clean, Math.min(delta, 4) * 0.4, genreScores)
  }

  const bumpTrack = (
    ref: SpotifyTrackRef,
    delta: number,
    opts: { plays?: number; ms?: number; liked?: boolean; skipped?: number } = {},
  ) => {
    const title = (ref.title || '').trim()
    const artist = (ref.artist || '').trim()
    if (!title || !artist || title === 'Unknown Track' || artist === 'Unknown Artist') return
    const key = normTrackKey(artist, title) || ref.uri || normExactTrackKey(artist, title)
    if (!key) return
    const acc = tracks.get(key) ?? {
      title,
      artist,
      album: ref.album,
      uri: ref.uri,
      score: 0,
      plays: 0,
      msPlayed: 0,
      liked: false,
      skipped: 0,
    }
    acc.score += delta
    acc.plays += opts.plays ?? 0
    acc.msPlayed += opts.ms ?? 0
    acc.skipped += opts.skipped ?? 0
    if (opts.liked) acc.liked = true
    if (!acc.uri && ref.uri) acc.uri = ref.uri
    if (!acc.album && ref.album) acc.album = ref.album
    tracks.set(key, acc)
  }

  let streams = 0
  let extendedStreams = 0
  let rawSavedTracks = 0
  let savedAlbums = 0
  let savedArtists = 0
  let emptyPlaylists = 0
  let playlistTracks = 0
  let searches = 0
  let inferences = 0

  for (const entry of entries) {
    const baseName = (entry.baseName || entry.name.split('/').pop() || entry.name).trim()
    const low = baseName.toLowerCase()
    let data: any
    try {
      data = JSON.parse(stripJsonBom(entry.text))
    } catch {
      warnings.push(`Arquivo JSON malformado ignorado: ${baseName}`)
      continue
    }

    // 1. Userdata / Identity / UserAttributes
    if (low === 'userdata.json' || low === 'identity.json' || low === 'userattributes.json') {
      filesFound.push(baseName)
      const dn = typeof data?.displayName === 'string' ? data.displayName.trim() : ''
      const un = typeof data?.username === 'string' ? data.username.trim() : ''
      if (dn && !displayName) displayName = dn
      if (un && !fallbackUsername) fallbackUsername = un
      continue
    }

    // 2. Playlists (Playlist1.json, Playlist2.json, ...)
    if (/^playlist\d*\.json$/.test(low) && Array.isArray(data?.playlists)) {
      filesFound.push(baseName)
      for (const pl of data.playlists) {
        if (!pl || typeof pl.name !== 'string') continue
        const rawName = pl.name.trim()
        if (!rawName) continue
        detectGenresFromText(`${rawName} ${pl.description || ''}`, 1.2, genreScores)
        const items: SpotifyTrackRef[] = []
        const seenUris = new Set<string>()
        const seenExact = new Set<string>()
        for (const item of Array.isArray(pl.items) ? pl.items : []) {
          const ref = extractPlaylistItemTrack(item)
          if (!ref) continue
          const exactKey = normExactTrackKey(ref.artist, ref.title)
          if (ref.uri && seenUris.has(ref.uri)) continue
          if (exactKey && seenExact.has(exactKey)) continue
          if (ref.uri) seenUris.add(ref.uri)
          if (exactKey) seenExact.add(exactKey)
          items.push(ref)
          playlistTracks++
          bumpTrack(ref, 1.8)
          bumpArtist(ref.artist, 0.9)
        }
        if (!items.length) {
          emptyPlaylists++
          continue
        }
        const nameKey = normUnicodeWords(rawName)
        const occ = (playlistNameCounts.get(nameKey) ?? 0) + 1
        playlistNameCounts.set(nameKey, occ)
        const finalName = occ === 1 ? rawName : `${rawName} (${occ})`
        const spotifyId = `export:${playlistSlug(rawName)}:${occ}`
        playlists.push({
          name: finalName,
          description: typeof pl.description === 'string' && pl.description.trim() ? pl.description.trim() : undefined,
          lastModified: typeof pl.lastModifiedDate === 'string' ? pl.lastModifiedDate : undefined,
          spotifyId,
          source: 'spotify-export',
          tracks: items,
        })
      }
      continue
    }

    // 3. YourLibrary.json (saved tracks, albums, artists)
    if (low === 'yourlibrary.json' && data && typeof data === 'object') {
      filesFound.push(baseName)
      if (Array.isArray(data.tracks)) {
        for (const t of data.tracks) {
          const title = typeof t?.track === 'string' ? t.track.trim() : ''
          const artist = typeof t?.artist === 'string' ? t.artist.trim() : ''
          if (!title || !artist) continue
          rawSavedTracks++
          const uri = typeof t.uri === 'string' && t.uri.startsWith('spotify:track:') ? t.uri : undefined
          const ref: SpotifyTrackRef = {
            title,
            artist,
            album: typeof t.album === 'string' && t.album.trim() ? t.album.trim() : undefined,
            uri,
          }
          const exactKey = normExactTrackKey(artist, title)
          const isDup = (uri && savedTrackUris.has(uri)) || (exactKey && savedTrackExactKeys.has(exactKey))
          if (!isDup) {
            if (uri) savedTrackUris.add(uri)
            if (exactKey) savedTrackExactKeys.add(exactKey)
            savedTracks.push(ref)
          }
          bumpTrack(ref, 4.0, { liked: true })
          bumpArtist(artist, 2.2)
        }
      }
      if (Array.isArray(data.albums)) {
        for (const a of data.albums) {
          const artist = typeof a?.artist === 'string' ? a.artist.trim() : ''
          if (artist) {
            savedAlbums++
            bumpArtist(artist, 1.8)
          }
        }
      }
      if (Array.isArray(data.artists)) {
        for (const a of data.artists) {
          const name = typeof a?.name === 'string' ? a.name.trim() : ''
          if (!name) continue
          savedArtists++
          bumpArtist(name, 2.5)
          const k = normArtist(name)
          if (k && !followedSet.has(k)) {
            followedSet.add(k)
            followedArtists.push(name)
          }
        }
      }
      continue
    }

    // 4. Account Data Streaming History (StreamingHistory_music_0.json / StreamingHistory0.json)
    if (/^streaminghistory(_music)?(_\d+)?\.json$/.test(low) && Array.isArray(data)) {
      filesFound.push(baseName)
      for (const row of data) {
        const artist = typeof row?.artistName === 'string' ? row.artistName.trim() : ''
        const title = typeof row?.trackName === 'string' ? row.trackName.trim() : ''
        const ms = typeof row?.msPlayed === 'number' && Number.isFinite(row.msPlayed) ? row.msPlayed : 0
        if (!artist || !title) continue
        streams++
        const rec = recencyFactor(parseTimestamp(row.endTime), now)
        if (ms >= 30_000) {
          const durWeight = 0.8 + Math.min(ms / 180_000, 1.4) * 0.7
          bumpTrack({ title, artist }, durWeight * rec, { plays: 1, ms })
          bumpArtist(artist, durWeight * 0.75 * rec, 1, ms)
        } else if (ms >= 2_000 && ms < 20_000) {
          bumpTrack({ title, artist }, -0.45 * rec, { ms, skipped: 1 })
          bumpArtist(artist, -0.1 * rec, 0, ms)
        }
      }
      continue
    }

    // 5. Extended Streaming History (Streaming_History_Audio_*.json)
    if (/^streaming_history_audio_.*\.json$/.test(low) && Array.isArray(data)) {
      filesFound.push(baseName)
      for (const row of data) {
        const title = typeof row?.master_metadata_track_name === 'string' ? row.master_metadata_track_name.trim() : ''
        const artist = typeof row?.master_metadata_album_artist_name === 'string' ? row.master_metadata_album_artist_name.trim() : ''
        if (!title || !artist) continue
        const album = typeof row?.master_metadata_album_album_name === 'string' ? row.master_metadata_album_album_name.trim() : undefined
        const uri = typeof row?.spotify_track_uri === 'string' && row.spotify_track_uri.startsWith('spotify:track:') ? row.spotify_track_uri : undefined
        const ms = typeof row?.ms_played === 'number' && Number.isFinite(row.ms_played) ? row.ms_played : 0
        const skipped = row?.skipped === true || row?.reason_end === 'fwdbtn'
        streams++
        extendedStreams++
        const rec = recencyFactor(parseTimestamp(row.ts), now)
        if (ms >= 30_000 && !(skipped && ms < 45_000)) {
          const completionBoost = row?.reason_end === 'trackdone' ? 1.2 : 1.0
          const durWeight = (0.8 + Math.min(ms / 180_000, 1.4) * 0.7) * completionBoost
          bumpTrack({ title, artist, album, uri }, durWeight * rec, { plays: 1, ms })
          bumpArtist(artist, durWeight * 0.75 * rec, 1, ms)
        } else if (skipped || (ms >= 2_000 && ms < 20_000)) {
          bumpTrack({ title, artist, album, uri }, -0.5 * rec, { ms, skipped: 1 })
          bumpArtist(artist, -0.1 * rec, 0, ms)
        }
      }
      continue
    }

    // 6. Follow.json (supports both modern userIsFollowing and legacy following)
    if (low === 'follow.json' && data && typeof data === 'object') {
      filesFound.push(baseName)
      const list = [
        ...(Array.isArray(data.following) ? data.following : []),
        ...(Array.isArray(data.userIsFollowing) ? data.userIsFollowing : []),
      ]
      for (const name of list) {
        if (typeof name !== 'string' || !name.trim()) continue
        const clean = name.trim()
        const k = normArtist(clean)
        if (k && !followedSet.has(k)) {
          followedSet.add(k)
          followedArtists.push(clean)
          bumpArtist(clean, 3.0)
        }
      }
      continue
    }

    // 7. SearchQueries.json
    if (low === 'searchqueries.json' && Array.isArray(data)) {
      filesFound.push(baseName)
      for (const row of data.slice(-300)) {
        const query = typeof row?.searchQuery === 'string' ? row.searchQuery.trim() : ''
        if (!query || query.length < 3) continue
        searches++
        detectGenresFromText(query, 0.35, genreScores)
        const matched = CATALOG_ARTIST_GENRE.get(normArtist(query))
        if (matched) bumpArtist(matched.name, 0.8)
      }
      continue
    }

    // 8. Inferences.json
    if (low === 'inferences.json' && Array.isArray(data?.inferences)) {
      filesFound.push(baseName)
      for (const tag of data.inferences) {
        if (typeof tag !== 'string') continue
        inferences++
        detectGenresFromText(tag.replace(/[_-]+/g, ' '), 1.4, genreScores)
      }
      continue
    }

    // 9. Marquee.json (Spotify artist listener affinity segments)
    if (low === 'marquee.json' && Array.isArray(data)) {
      filesFound.push(baseName)
      for (const row of data) {
        const artistName = typeof row?.artistName === 'string' ? row.artistName.trim() : ''
        if (!artistName) continue
        const seg = typeof row?.segment === 'string' ? row.segment.toLowerCase() : ''
        const weight = seg.includes('super') ? 4.0
          : seg.includes('moderate') ? 2.4
            : seg.includes('light') ? 1.2
              : 0.7
        bumpArtist(artistName, weight)
      }
      continue
    }

    // 10. YourSoundCapsule.json (recent Spotify listening snapshots)
    if (low === 'yoursoundcapsule.json' && data && typeof data === 'object') {
      filesFound.push(baseName)
      const statRows = Array.isArray(data.stats) ? data.stats : []
      for (const period of statRows) {
        const rec = recencyFactor(parseTimestamp(period?.date), now)
        if (Array.isArray(period?.topArtists)) {
          for (const a of period.topArtists) {
            const name = typeof a?.name === 'string' ? a.name.trim() : ''
            if (!name) continue
            const cnt = typeof a?.streamCount === 'number' && Number.isFinite(a.streamCount) ? a.streamCount : 1
            bumpArtist(name, Math.min(8, 1.5 + Math.log1p(cnt) * 1.4) * rec)
          }
        }
        if (Array.isArray(period?.topGenres)) {
          for (const g of period.topGenres) {
            const name = typeof g?.name === 'string' ? g.name : typeof g === 'string' ? g : ''
            if (name) detectGenresFromText(name, 2.2 * rec, genreScores)
          }
        }
      }
      continue
    }

    // 11. Wrapped*.json
    if (/^wrapped\d*\.json$/.test(low) && data && typeof data === 'object') {
      filesFound.push(baseName)
      const walk = (node: any, depth = 0) => {
        if (!node || depth > 5) return
        if (Array.isArray(node)) {
          for (const item of node) walk(item, depth + 1)
          return
        }
        if (typeof node === 'object') {
          if (typeof node.genre === 'string') detectGenresFromText(node.genre, 3.0, genreScores)
          if (typeof node.artistName === 'string') bumpArtist(node.artistName, 4.0)
          if (typeof node.trackName === 'string' && typeof node.artistName === 'string') {
            bumpTrack({ title: node.trackName, artist: node.artistName }, 4.5)
          }
          for (const v of Object.values(node)) walk(v, depth + 1)
        }
      }
      walk(data)
    }
  }

  if (!displayName && fallbackUsername) displayName = fallbackUsername

  if (!filesFound.length) {
    throw new Error('Nenhum arquivo JSON do Spotify reconhecido foi encontrado. Envie o .zip de "Baixe seus dados" ou os arquivos .json extraídos.')
  }

  const rankedArtists = [...artists.values()]
    .filter(a => a.score > 0.3)
    .sort((a, b) => b.score - a.score)

  const maxArtistScore = rankedArtists[0]?.score || 1
  const artistWeights: Record<string, number> = {}
  for (const a of rankedArtists.slice(0, 150)) {
    const key = normArtist(a.name)
    if (!key) continue
    // Normalize onto [0.4, 5.0] using log compression so a single obsessed artist doesn't drown everyone else.
    const scaled = 0.4 + 4.6 * (Math.log1p(a.score) / Math.log1p(maxArtistScore))
    artistWeights[key] = Math.round(scaled * 100) / 100
  }

  const rankedTracks = [...tracks.values()]
    .filter(t => t.score > 0.5)
    .sort((a, b) => b.score - a.score)

  // Pick diverse top tracks (max 3 per artist in the top seed candidates)
  const topTracks: SpotifyTopTrack[] = []
  const perArtistCount = new Map<string, number>()
  for (const t of rankedTracks) {
    const ak = normArtist(t.artist)
    if ((perArtistCount.get(ak) ?? 0) >= 3) continue
    perArtistCount.set(ak, (perArtistCount.get(ak) ?? 0) + 1)
    topTracks.push(t)
    if (topTracks.length >= 60) break
  }

  const inferredGenres = [...genreScores.entries()]
    .filter(([id, s]) => s > 0 && GENRES.some(g => g.id === id))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([id]) => id)

  const inferredSubs = [...subScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([sub]) => sub)

  const topArtistNames = rankedArtists.slice(0, 40).map(a => a.name)

  const snapshot: SpotifyTasteSnapshot = {
    version: 1,
    importedAt: now,
    displayName,
    artistWeights,
    topArtists: topArtistNames,
    topTracks: topTracks.slice(0, 40),
    inferredGenres,
    stats: {
      streams,
      savedTracks: savedTracks.length,
      playlists: playlists.length,
      followedArtists: followedArtists.length,
      matchedSeeds: 0,
    },
  }

  return {
    displayName,
    filesFound: [...new Set(filesFound)],
    warnings: [...new Set(warnings)],
    playlists,
    savedTracks,
    followedArtists,
    topArtists: rankedArtists.slice(0, 40),
    topTracks,
    inferredGenres,
    inferredSubs,
    snapshot,
    stats: {
      streams,
      extendedStreams,
      savedTracks: savedTracks.length,
      rawSavedTracks,
      savedAlbums,
      savedArtists,
      playlists: playlists.length,
      emptyPlaylists,
      playlistTracks,
      followedArtists: followedArtists.length,
      searches,
      inferences,
    },
  }
}

export async function parseSpotifyFiles(files: File[], now = Date.now()): Promise<SpotifyParsedExport> {
  if (!files.length) throw new Error('Selecione o arquivo .zip do Spotify ou os arquivos .json.')
  const jsonEntries: { name: string; baseName: string; text: string }[] = []
  const warnings: string[] = []

  for (const file of files) {
    const low = file.name.toLowerCase()
    const looksZip = low.endsWith('.zip') || file.type === 'application/zip' || file.type === 'application/x-zip-compressed'
    const looksJson = low.endsWith('.json') || file.type === 'application/json'

    if (looksZip || !looksJson) {
      const buffer = await file.arrayBuffer()
      const bytes = new Uint8Array(buffer)
      if (isZipBytes(bytes)) {
        const report = await extractJsonFromZipWithReport(buffer, (base) => isRelevantSpotifyJson(base))
        jsonEntries.push(...report.entries)
        warnings.push(...report.warnings)
        continue
      }
      if (looksZip) {
        throw new Error(`O arquivo "${file.name}" não parece ser um ZIP válido.`)
      }
      // Fall through to try parsing as JSON if MIME/extension was generic (e.g. Android content URI)
      const text = stripJsonBom(new TextDecoder('utf-8').decode(bytes))
      if (text.trim().startsWith('{') || text.trim().startsWith('[')) {
        jsonEntries.push({ name: file.name, baseName: file.name.split('/').pop() || file.name, text })
      }
    } else {
      const text = stripJsonBom(await file.text())
      jsonEntries.push({ name: file.name, baseName: file.name.split('/').pop() || file.name, text })
    }
  }

  if (!jsonEntries.length) {
    throw new Error('Nenhum arquivo JSON compatível encontrado. Envie o .zip de "Baixe seus dados" do Spotify ou arquivos .json como Playlist1.json, YourLibrary.json e StreamingHistory_music_0.json.')
  }

  return parseSpotifyJsonFiles(jsonEntries, now, warnings)
}

export function mergeSpotifyIntoProfile(existing: Profile | null, parsed: SpotifyParsedExport): Profile {
  const genres = new Set<string>(existing?.genres || [])
  for (const g of parsed.inferredGenres) {
    if (GENRES.some(known => known.id === g)) genres.add(g)
  }
  if (!genres.size) {
    genres.add('pop')
    genres.add('rock')
  }

  const validGenreDefs = GENRES.filter(g => genres.has(g.id))
  const validSubs = new Set(validGenreDefs.flatMap(g => g.subs))
  const subs = new Set<string>((existing?.subs || []).filter(s => validSubs.has(s)))
  for (const s of parsed.inferredSubs) {
    if (validSubs.has(s)) subs.add(s)
  }
  if (!subs.size) {
    for (const g of validGenreDefs.slice(0, 3)) {
      if (g.subs[0]) subs.add(g.subs[0])
    }
  }

  const artists = new Set<string>(existing?.artists || [])
  for (const a of parsed.topArtists.slice(0, 20)) {
    artists.add(a.name)
  }

  return {
    genres: [...genres].slice(0, 8),
    subs: [...subs].slice(0, 12),
    artists: [...artists].slice(0, 30),
  }
}

function compactRef(ref: SpotifyTrackRef): SpotifyTrackRef {
  const out: SpotifyTrackRef = { title: ref.title, artist: ref.artist }
  if (ref.album) out.album = ref.album
  if (ref.uri) out.uri = ref.uri
  if (ref.durationSec) out.durationSec = ref.durationSec
  return out
}

function safeSetItem(storage: Storage, key: string, value: string): boolean {
  try {
    storage.setItem(key, value)
    return true
  } catch {
    // Reclaim acceleration cache space first if WebView localStorage quota is tight.
    try {
      storage.removeItem('ytm.spotifyResolveCache.v1')
      storage.setItem(key, value)
      return true
    } catch {
      return false
    }
  }
}

let cachedSpotifyStorage: Storage | null = null
let cachedSpotifyRaw: string | null | undefined = undefined
let cachedSpotifyValue: SpotifyTasteSnapshot | null = null

export function loadSpotifyTaste(storage: Storage = localStorage): SpotifyTasteSnapshot | null {
  try {
    const raw = storage.getItem(SPOTIFY_TASTE_KEY)
    if (storage === cachedSpotifyStorage && raw === cachedSpotifyRaw) return cachedSpotifyValue
    if (!raw) {
      cachedSpotifyStorage = storage; cachedSpotifyRaw = raw; cachedSpotifyValue = null
      return null
    }
    const parsed = JSON.parse(raw) as SpotifyTasteSnapshot
    const valid = parsed?.version === 1 && parsed.artistWeights && typeof parsed.artistWeights === 'object' ? parsed : null
    cachedSpotifyStorage = storage; cachedSpotifyRaw = raw; cachedSpotifyValue = valid
    return valid
  } catch {
    return null
  }
}

export function saveSpotifyTaste(snapshot: SpotifyTasteSnapshot, storage: Storage = localStorage) {
  const serialized = JSON.stringify(snapshot)
  safeSetItem(storage, SPOTIFY_TASTE_KEY, serialized)
  cachedSpotifyStorage = storage; cachedSpotifyRaw = serialized; cachedSpotifyValue = snapshot
}

export function clearSpotifyTaste(storage: Storage = localStorage) {
  storage.removeItem(SPOTIFY_TASTE_KEY)
  storage.removeItem(SPOTIFY_PENDING_LIKES_KEY)
  storage.removeItem(SPOTIFY_LIKES_SYNC_KEY)
  if (storage === cachedSpotifyStorage) { cachedSpotifyRaw = null; cachedSpotifyValue = null }
}

export function loadSpotifyLikesSync(storage: Storage = localStorage): SpotifyLikesSyncState | null {
  try {
    const raw = storage.getItem(SPOTIFY_LIKES_SYNC_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SpotifyLikesSyncState>
      if (parsed && parsed.version === 2 && Array.isArray(parsed.pending)) {
        const pending = parsed.pending.filter((t): t is SpotifyTrackRef => !!t && typeof t.title === 'string' && typeof t.artist === 'string')
        const unmatched = Array.isArray(parsed.unmatched)
          ? parsed.unmatched.filter((t): t is SpotifyTrackRef => !!t && typeof t.title === 'string' && typeof t.artist === 'string')
          : []
        const resolvedCount = typeof parsed.resolvedCount === 'number' && Number.isFinite(parsed.resolvedCount) ? parsed.resolvedCount : 0
        const total = Math.max(
          typeof parsed.total === 'number' && Number.isFinite(parsed.total) ? parsed.total : 0,
          resolvedCount + pending.length + unmatched.length,
        )
        return {
          version: 2,
          total,
          resolvedCount,
          pending,
          unmatched,
          paused: !!parsed.paused,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        }
      }
    }
    // Migrate legacy pending likes queue cleanly
    const legacyRaw = storage.getItem(SPOTIFY_PENDING_LIKES_KEY)
    if (legacyRaw) {
      const list = JSON.parse(legacyRaw)
      if (Array.isArray(list) && list.length) {
        const pending = list.filter((t): t is SpotifyTrackRef => !!t && typeof t.title === 'string' && typeof t.artist === 'string').map(compactRef)
        const migrated: SpotifyLikesSyncState = {
          version: 2,
          total: pending.length,
          resolvedCount: 0,
          pending,
          unmatched: [],
          paused: false,
          updatedAt: Date.now(),
        }
        saveSpotifyLikesSync(migrated, storage)
        storage.removeItem(SPOTIFY_PENDING_LIKES_KEY)
        return migrated
      }
    }
    return null
  } catch {
    return null
  }
}

export function saveSpotifyLikesSync(state: SpotifyLikesSyncState | null, storage: Storage = localStorage) {
  if (!state || (!state.pending.length && !state.unmatched.length)) {
    storage.removeItem(SPOTIFY_LIKES_SYNC_KEY)
    storage.removeItem(SPOTIFY_PENDING_LIKES_KEY)
    return
  }
  const normalized: SpotifyLikesSyncState = {
    version: 2,
    total: Math.max(state.total, state.resolvedCount + state.pending.length + state.unmatched.length),
    resolvedCount: state.resolvedCount,
    pending: state.pending.map(compactRef),
    unmatched: state.unmatched.map(compactRef),
    paused: !!state.paused,
    updatedAt: Date.now(),
  }
  safeSetItem(storage, SPOTIFY_LIKES_SYNC_KEY, JSON.stringify(normalized))
  storage.removeItem(SPOTIFY_PENDING_LIKES_KEY)
}

export function loadPendingSpotifyLikes(storage: Storage = localStorage): SpotifyTrackRef[] {
  return loadSpotifyLikesSync(storage)?.pending ?? []
}

export function savePendingSpotifyLikes(
  tracks: SpotifyTrackRef[],
  storage: Storage = localStorage,
  opts?: { total?: number; resolvedCount?: number; unmatched?: SpotifyTrackRef[]; paused?: boolean },
) {
  if (!tracks.length && !(opts?.unmatched?.length)) {
    saveSpotifyLikesSync(null, storage)
    return
  }
  const prev = loadSpotifyLikesSync(storage)
  const pending = tracks.map(compactRef)
  const unmatched = (opts?.unmatched ?? prev?.unmatched ?? []).map(compactRef)
  const resolvedCount = opts?.resolvedCount ?? prev?.resolvedCount ?? 0
  const total = Math.max(opts?.total ?? prev?.total ?? 0, resolvedCount + pending.length + unmatched.length)
  saveSpotifyLikesSync({
    version: 2,
    total,
    resolvedCount,
    pending,
    unmatched,
    paused: opts?.paused ?? prev?.paused ?? false,
    updatedAt: Date.now(),
  }, storage)
}

export function extractSpotifyPlaylistId(input: string): string | null {
  const trimmed = (input || '').trim()
  if (!trimmed) return null
  const uriMatch = /^spotify:playlist:([A-Za-z0-9]{16,32})$/i.exec(trimmed)
  if (uriMatch) return uriMatch[1]
  try {
    const url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`)
    if (!/(^|\.)spotify\.com$/i.test(url.hostname)) return null
    const match = /\/(?:intl-[a-z-]+\/)?(?:embed\/)?playlist\/([A-Za-z0-9]{16,32})/i.exec(url.pathname)
    return match ? match[1] : null
  } catch {
    return null
  }
}

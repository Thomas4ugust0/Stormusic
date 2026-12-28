import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractJsonFromZip } from './zip.ts'
import {
  extractSpotifyPlaylistId,
  mergeSpotifyIntoProfile,
  parseSpotifyJsonFiles,
  saveSpotifyTaste,
  clearSpotifyTaste,
} from './spotifyImport.ts'
import { pickBestSpotifyHit, resetSpotifyResolveCache } from './spotifyMatcher.ts'
import {
  addTrackToPlaylist,
  createPlaylist,
  deletePlaylist,
  listPlaylists,
  movePlaylistItem,
  playlistStats,
  resolvePlaylistItemNow,
  resolvePlaylistPending,
  restorePlaylist,
  toggleTrackInPlaylist,
  updatePlaylist,
  upsertSpotifyPlaylist,
} from './playlists.ts'
import { eligibleTracks, isLiked, reloadTaste, scoreTaste, seedSpotifyTasteTracks } from './taste.ts'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(k: string) { return map.get(k) ?? null },
    key(i: number) { return [...map.keys()][i] ?? null },
    removeItem(k: string) { map.delete(k) },
    setItem(k: string, v: string) { map.set(k, String(v)) },
  }
}

async function buildTestZip(files: { name: string; content: string; deflate?: boolean }[]): Promise<ArrayBuffer> {
  const enc = new TextEncoder()
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const f of files) {
    const nameBytes = enc.encode(f.name)
    const raw = enc.encode(f.content)
    let data = raw
    let method = 0
    if (f.deflate) {
      method = 8
      const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))
      const chunks: Uint8Array[] = []
      const reader = stream.getReader()
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        chunks.push(value)
      }
      const total = chunks.reduce((n, c) => n + c.byteLength, 0)
      data = new Uint8Array(total)
      let pos = 0
      for (const c of chunks) { data.set(c, pos); pos += c.byteLength }
    }

    const local = new Uint8Array(30 + nameBytes.byteLength + data.byteLength)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, method, true)
    lv.setUint32(18, data.byteLength, true)
    lv.setUint32(22, raw.byteLength, true)
    lv.setUint16(26, nameBytes.byteLength, true)
    local.set(nameBytes, 30)
    local.set(data, 30 + nameBytes.byteLength)
    localParts.push(local)

    const central = new Uint8Array(46 + nameBytes.byteLength)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, method, true)
    cv.setUint32(20, data.byteLength, true)
    cv.setUint32(24, raw.byteLength, true)
    cv.setUint16(28, nameBytes.byteLength, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centralParts.push(central)

    offset += local.byteLength
  }

  const cdSize = centralParts.reduce((n, c) => n + c.byteLength, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)

  const totalSize = offset + cdSize + 22
  const out = new Uint8Array(totalSize)
  let pos = 0
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos)
    pos += part.byteLength
  }
  return out.buffer
}

test('extractJsonFromZip reads both stored and deflated Spotify JSON files', async () => {
  const zip = await buildTestZip([
    { name: 'Spotify Account Data/Playlist1.json', content: JSON.stringify({ playlists: [] }), deflate: true },
    { name: 'Spotify Account Data/YourLibrary.json', content: JSON.stringify({ tracks: [] }), deflate: false },
    { name: '__MACOSX/._Playlist1.json', content: 'ignored', deflate: false },
  ])
  const entries = await extractJsonFromZip(zip)
  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map(e => e.baseName), ['Playlist1.json', 'YourLibrary.json'])
})

test('parseSpotifyJsonFiles parses Account Data + Extended History and synthesizes taste profile', () => {
  const now = Date.parse('2026-12-28T00:00:00Z')
  const parsed = parseSpotifyJsonFiles([
    {
      name: 'Spotify Account Data/Userdata.json',
      text: JSON.stringify({ username: 'thomas', displayName: 'Thomas' }),
    },
    {
      name: 'Spotify Account Data/YourLibrary.json',
      text: JSON.stringify({
        tracks: [
          { artist: 'Arctic Monkeys', album: 'AM', track: 'Do I Wanna Know?', uri: 'spotify:track:5FVd6KXrgO9B3JPmC8OPst' },
          { artist: 'Daft Punk', album: 'Discovery', track: 'One More Time', uri: 'spotify:track:0DiWol3AO6WpXZgp0goxAV' },
        ],
        albums: [{ artist: 'Tame Impala', album: 'Currents', uri: 'spotify:album:1' }],
      }),
    },
    {
      name: 'Spotify Account Data/Playlist1.json',
      text: JSON.stringify({
        playlists: [
          {
            name: 'Indie & Synth',
            description: 'Para programar',
            items: [
              { track: { trackName: 'Do I Wanna Know?', artistName: 'Arctic Monkeys', albumName: 'AM', trackUri: 'spotify:track:5FVd6KXrgO9B3JPmC8OPst' } },
              { track: { trackName: 'Midnight City', artistName: 'M83', albumName: 'Hurry Up', trackUri: 'spotify:track:1eyzqe2QqGZUmfcPZtrIyt' } },
            ],
          },
        ],
      }),
    },
    {
      name: 'Spotify Account Data/StreamingHistory_music_0.json',
      text: JSON.stringify([
        { endTime: '2026-12-20 18:00', artistName: 'Arctic Monkeys', trackName: '505', msPlayed: 245000 },
        { endTime: '2026-12-21 19:00', artistName: 'Arctic Monkeys', trackName: '505', msPlayed: 240000 },
        { endTime: '2026-12-22 10:00', artistName: 'Skipped Artist', trackName: 'Skipped Song', msPlayed: 4000 },
      ]),
    },
    {
      name: 'Spotify Extended Streaming History/Streaming_History_Audio_2026.json',
      text: JSON.stringify([
        {
          ts: '2026-12-25T14:00:00Z',
          ms_played: 260000,
          master_metadata_track_name: 'Nightcall',
          master_metadata_album_artist_name: 'Kavinsky',
          master_metadata_album_album_name: 'OutRun',
          spotify_track_uri: 'spotify:track:0U0ldCRmgCqhVvD6ksG63j',
          skipped: false,
          reason_end: 'trackdone',
        },
        {
          ts: '2026-12-25T14:05:00Z',
          ms_played: 8000,
          master_metadata_track_name: 'Skipped Song',
          master_metadata_album_artist_name: 'Skipped Artist',
          skipped: true,
          reason_end: 'fwdbtn',
        },
      ]),
    },
    {
      name: 'Spotify Account Data/Follow.json',
      text: JSON.stringify({ following: ['Tame Impala', 'Arctic Monkeys'] }),
    },
    {
      name: 'Spotify Account Data/Inferences.json',
      text: JSON.stringify({ inferences: ['music_indie_rock', 'music_synthwave_electronic'] }),
    },
  ], now)

  assert.equal(parsed.displayName, 'Thomas')
  assert.equal(parsed.playlists.length, 1)
  assert.equal(parsed.playlists[0].tracks.length, 2)
  assert.equal(parsed.savedTracks.length, 2)
  assert.equal(parsed.stats.streams, 5)
  assert.equal(parsed.stats.extendedStreams, 2)
  assert.equal(parsed.topArtists[0].name, 'Arctic Monkeys')
  assert.ok(parsed.inferredGenres.includes('rock'))
  assert.ok(parsed.inferredGenres.includes('eletronica'))
  assert.ok(!parsed.topTracks.some(t => t.artist === 'Skipped Artist'))

  const profile = mergeSpotifyIntoProfile(null, parsed)
  assert.ok(profile.genres.includes('rock'))
  assert.ok(profile.artists.includes('Arctic Monkeys'))
})

test('Spotify taste seeds boost scoreTaste, merge likes, and remain playable immediately', () => {
  const storage = createMemoryStorage()
  Object.assign(globalThis, { localStorage: storage })
  reloadTaste()
  clearSpotifyTaste(storage)

  const now = 2_000_000_000_000
  saveSpotifyTaste({
    version: 1,
    importedAt: now,
    artistWeights: { 'arctic monkeys': 4.8 },
    topArtists: ['Arctic Monkeys'],
    topTracks: [],
    inferredGenres: ['rock'],
    stats: { streams: 50, savedTracks: 1, playlists: 1, followedArtists: 1, matchedSeeds: 1 },
  }, storage)

  const seededTrack = {
    id: 'yt:bpOSxM0rNPM',
    ytId: 'bpOSxM0rNPM',
    title: 'Do I Wanna Know?',
    artist: 'Arctic Monkeys',
    genre: 'rock',
    sub: 'AM',
    moods: [],
    energy: 0.6,
    dur: 272,
  }
  const listenedTrack = {
    id: 'yt:MV_3Dpw-BRY',
    ytId: 'MV_3Dpw-BRY',
    title: 'Nightcall',
    artist: 'Kavinsky',
    genre: 'eletronica',
    sub: 'OutRun',
    moods: [],
    energy: 0.55,
    dur: 258,
  }

  const res = seedSpotifyTasteTracks([
    { track: seededTrack, liked: true, score: 8 },
    { track: listenedTrack, liked: false, score: 7 },
  ], now)

  assert.equal(res.addedLikes.length, 1)
  assert.equal(isLiked('bpOSxM0rNPM'), true)
  // Seeded tracks must NOT be blocked by the repeat cooldown immediately after import.
  assert.equal(eligibleTracks([seededTrack, listenedTrack], now).length, 2)

  const scored = scoreTaste(null, [], {}, now)
  assert.ok((scored.artist.get('arctic monkeys') ?? 0) >= 3)
  clearSpotifyTaste(storage)
})

test('pickBestSpotifyHit rejects live/karaoke tracks and picks matching studio track', () => {
  const best = pickBestSpotifyHit(
    { title: 'Do I Wanna Know?', artist: 'Arctic Monkeys', durationSec: 272 },
    [
      { id: 'live0000001', title: 'Do I Wanna Know? (Live at Reading)', artist: 'Arctic Monkeys', duration: 280 },
      { id: 'karaoke0001', title: 'Do I Wanna Know? Karaoke Version', artist: 'Sing King', duration: 270 },
      { id: 'bpOSxM0rNPM', title: 'Do I Wanna Know?', artist: 'Arctic Monkeys', duration: 272 },
    ],
  )
  assert.equal(best?.id, 'bpOSxM0rNPM')
})

test('playlists CRUD, Spotify migration, and on-demand + batch resolution work cleanly', async () => {
  const storage = createMemoryStorage()
  Object.assign(globalThis, { localStorage: storage })
  resetSpotifyResolveCache()

  const pl = createPlaylist('Viagem', 'Estrada', storage)
  assert.equal(listPlaylists(storage).length, 1)

  const t1 = { id: 'yt:11111111111', ytId: '11111111111', title: 'Song One', artist: 'Band A', genre: 'rock', sub: 'Indie', moods: [], energy: 0.5, dur: 200 }
  const t2 = { id: 'yt:22222222222', ytId: '22222222222', title: 'Song Two', artist: 'Band B', genre: 'pop', sub: 'Pop', moods: [], energy: 0.7, dur: 180 }
  assert.equal(addTrackToPlaylist(pl.id, t1, storage), true)
  assert.equal(addTrackToPlaylist(pl.id, t1, storage), false) // dedup
  assert.equal(toggleTrackInPlaylist(pl.id, t2, storage), true)
  assert.equal(movePlaylistItem(pl.id, 1, 0, storage), true)
  assert.equal(listPlaylists(storage)[0].items[0].track?.ytId, '22222222222')

  updatePlaylist(pl.id, { name: 'Estrada 2026' }, storage)
  assert.equal(listPlaylists(storage)[0].name, 'Estrada 2026')

  const deleted = deletePlaylist(pl.id, storage)
  assert.equal(listPlaylists(storage).length, 0)
  restorePlaylist(deleted!, storage)
  assert.equal(listPlaylists(storage).length, 1)

  // Spotify migration: 1 track matches built-in catalog immediately, 1 resolves via mocked search
  const { playlist: spPl, preResolved } = upsertSpotifyPlaylist({
    name: 'Minha Spotify',
    source: 'spotify-export',
    tracks: [
      { title: 'Do I Wanna Know?', artist: 'Arctic Monkeys' },
      { title: 'Custom Track', artist: 'Indie Artist', durationSec: 210 },
    ],
  }, storage)

  assert.equal(preResolved, 1)
  assert.equal(playlistStats(spPl).resolved, 1)
  assert.equal(playlistStats(spPl).pending, 1)

  const mockSearch = async () => [{ id: 'custom00001', title: 'Custom Track', artist: 'Indie Artist', duration: 211 }]
  const pendingItem = spPl.items.find(i => i.status === 'pending')!
  const resolved = await resolvePlaylistItemNow(spPl.id, pendingItem.id, mockSearch, storage)
  assert.equal(resolved?.ytId, 'custom00001')

  // Batch resolution test with another playlist
  const { playlist: spPl2 } = upsertSpotifyPlaylist({
    name: 'Link Spotify',
    spotifyId: '37i9dQZF1DXcBWIGoYBM5M',
    source: 'spotify-link',
    tracks: [
      { title: 'Alpha Song', artist: 'Artist X' },
      { title: 'Missing Song', artist: 'Nobody' },
    ],
  }, storage)
  const batch = await resolvePlaylistPending(spPl2.id, {
    searchFn: async q => q.includes('Alpha') ? [{ id: 'alpha000001', title: 'Alpha Song', artist: 'Artist X', duration: 190 }] : [],
  }, storage)
  assert.equal(batch.resolved, 1)
  assert.equal(batch.unmatched, 1)
})

test('extractSpotifyPlaylistId handles URLs, intl paths, URIs and rejects invalid hosts', () => {
  assert.equal(extractSpotifyPlaylistId('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc'), '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(extractSpotifyPlaylistId('https://open.spotify.com/intl-pt/playlist/37i9dQZF1DXcBWIGoYBM5M'), '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(extractSpotifyPlaylistId('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M'), '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(extractSpotifyPlaylistId('https://evil.example.com/playlist/37i9dQZF1DXcBWIGoYBM5M'), null)
})

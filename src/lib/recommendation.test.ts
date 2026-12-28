import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GENRES, TRACKS, type Track } from './data.ts'
import { isLikelyInstrumental, isLikelyLiveOrAudience, isUnwantedTrack } from './musicFilter.ts'
import { blendCandidates, scoreTaste, type Cand } from './taste.ts'
import { dailyGenreQuery, dailyRotate, localDayKey } from './genrePlaylists.ts'

const makeTrack = (id: string, title: string, artist: string, genre = 'rock'): Track => ({
  id: 'yt:' + id,
  ytId: id,
  title,
  artist,
  genre,
  sub: 'Indie',
  moods: ['energia'],
  energy: 0.7,
  dur: 210,
})

test('all 20 genres have subgenres, rotating queries, and playable seed tracks', () => {
  assert.ok(GENRES.length >= 20, `expected >= 20 genres, got ${GENRES.length}`)
  for (const genre of GENRES) {
    assert.ok(genre.subs.length >= 3, `${genre.id} should have >= 3 subgenres`)
    assert.ok(genre.queries.length >= 3, `${genre.id} should have >= 3 rotating queries`)
    const seeds = TRACKS.filter(t => t.genre === genre.id)
    assert.ok(seeds.length >= 3, `${genre.id} should have >= 3 seed tracks`)
    for (const seed of seeds) {
      assert.equal(isUnwantedTrack(seed.title, seed.artist, seed.genre, seed.sub, seed.ytId), false, `${seed.title} in ${genre.id} must not be blocked`)
    }
  }
  assert.equal(isLikelyInstrumental('Bohemian Rhapsody (Karaoke Version)', 'Karaoke King', 'rock'), true)
  assert.equal(isLikelyInstrumental('Song Name (Backing Track)', 'Band', 'pop'), true)
})

test('audience and live detector blocks crowd/DVD/live/talking tracks without false positives on studio songs', () => {
  const blocked: [string, string, string][] = [
    ['Evidências (Ao Vivo)', 'Chitãozinho & Xororó', ''],
    ['Atrasadinha - Ao Vivo em São Paulo', 'Felipe Araújo', ''],
    ['Bohemian Rhapsody (Live Aid 1985)', 'Queen', ''],
    ['Bohemian Rhapsody', 'Queen', "Live at Wembley '86"],
    ['Cheia de Manias', 'Raça Negra', 'DVD Ao Vivo'],
    ['Infiel - Vídeo Oficial do DVD', 'Marília Mendonça', ''],
    ['Come As You Are (MTV Unplugged)', 'Nirvana', ''],
    ['Ainda Gosto Dela', 'Skank', 'Acústico MTV'],
    ['Fix You (Live in Buenos Aires)', 'Coldplay', ''],
    ['Wonderwall - Live', 'Oasis', ''],
    ['Despacito (En Vivo)', 'Luis Fonsi', ''],
    ['Song Name | NPR Music Tiny Desk Concert', 'Artist', ''],
    ['Song Name', 'KEXP', ''],
    ['Song Name (Plateia Cantando)', 'Artist', ''],
    ['Song Name (Crowd Singing)', 'Artist', ''],
    ['Song Name (Fancam)', 'Artist', ''],
    ['Lugar Secreto (Ministração)', 'Gabriela Rocha', ''],
    ['Reagindo a Evidências', 'Canal React', ''],
    ['Podcast com Artista', 'Podpah', ''],
    ['Piseiro', 'Grupo', 'Churrasquinho do Menos É Mais'],
    ['Música Sertaneja', 'Gusttavo Lima', 'Buteco em Goiânia'],
    ['Pagode', 'Thiaguinho', 'Tardezinha 2'],
    ['Song (Rock in Rio 2024)', 'Artist', ''],
  ]
  for (const [title, artist, album] of blocked) {
    assert.equal(isLikelyLiveOrAudience(title, artist, album), true, `expected audience/live rejection for: ${title} / ${artist} / ${album}`)
  }

  const allowed: [string, string, string][] = [
    ['O Show Tem Que Continuar', 'Fundo de Quintal', 'Samba de Raiz'],
    ['The Show Must Go On', 'Queen', 'Innuendo'],
    ['Live Forever', 'Oasis', 'Definitely Maybe'],
    ['Live Your Life', 'T.I.', 'Paper Trail'],
    ['Applause', 'Lady Gaga', 'ARTPOP'],
    ['Festival', 'Sigur Rós', 'Með suð í eyrum'],
    ['Creep (Acoustic)', 'Radiohead', 'Pablo Honey'],
    ['Ainda Gosto Dela', 'Skank', 'Acústico'],
    ['Alive', 'Pearl Jam', 'Ten'],
    ['Evidências', 'Chitãozinho & Xororó', 'Cowboy do Asfalto'],
    ['Live Through This', 'Hole', 'Live Through This'],
  ]
  for (const [title, artist, album] of allowed) {
    assert.equal(isLikelyLiveOrAudience(title, artist, album), false, `must not falsely reject studio track: ${title} / ${artist} / ${album}`)
  }
})

test('blendCandidates maintains ~70/30 validated vs exploratory ratio without back-to-back artists', () => {
  const now = 10_000_000_000
  const pool = new Map<string, Cand>()
  const meta: Record<string, { title: string; artist: string; dur: number; sub: string }> = {}
  const events: { y: string; k: 'like' | 'listen'; at: number }[] = []

  const names = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India', 'Juliet', 'Kilo', 'Lima', 'Mike', 'November']
  // 14 validated candidates across 7 known artists
  for (let i = 0; i < 14; i++) {
    const id = `favtrack${String(i).padStart(3, '0')}`
    const artist = `Known Artist ${names[i % 7]}`
    const t = makeTrack(id, `Track ${names[i]}`, artist)
    pool.set(id, { t, rank: 0.9 - i * 0.02, votes: 2 })
    meta[id] = { title: t.title, artist: t.artist, dur: t.dur, sub: t.sub }
    events.push({ y: id, k: 'like', at: now - 5 * 86400000 })
  }
  const discNames = ['Oscar', 'Papa', 'Quebec', 'Romeo', 'Sierra', 'Tango', 'Uniform', 'Victor', 'Whiskey', 'Yankee']
  // 10 exploratory candidates from new artists
  for (let i = 0; i < 10; i++) {
    const id = `disctrk${String(i).padStart(4, '0')}`
    const artist = `Fresh Artist ${discNames[i]}`
    const t = makeTrack(id, `Discovery ${discNames[i]}`, artist)
    pool.set(id, { t, rank: 0.85 - i * 0.03, votes: 2 })
  }

  const m = scoreTaste(null, events, meta, now)
  const { tracks, kinds } = blendCandidates(pool, m, 20, { ids: new Set(), keys: [] }, [], undefined, () => 0.25)
  assert.equal(tracks.length, 20)
  const favCount = tracks.filter(t => kinds[t.ytId] === 'fav').length
  const discCount = tracks.filter(t => kinds[t.ytId] === 'disc').length
  assert.equal(favCount, 14)
  assert.equal(discCount, 6)
  for (let i = 1; i < tracks.length; i++) {
    assert.notEqual(tracks[i].artist, tracks[i - 1].artist, 'adjacent tracks must not share an artist')
  }
})

test('blendCandidates gracefully expands high-consensus discovery when repeat restrictions block validated tracks', () => {
  const now = 10_000_000_000
  const pool = new Map<string, Cand>()
  const meta: Record<string, { title: string; artist: string; dur: number; sub: string }> = {}
  const events: { y: string; k: 'listen' | 'like'; at: number }[] = []

  // All validated tracks were just played (blocked by repeat window)
  for (let i = 0; i < 6; i++) {
    const id = `recentfav0${i}`.slice(0, 11)
    const t = makeTrack(id, `Recent Fav ${i}`, `Fav Artist ${i}`)
    pool.set(id, { t, rank: 0.95, votes: 3 })
    meta[id] = { title: t.title, artist: t.artist, dur: t.dur, sub: t.sub }
    events.push({ y: id, k: 'like', at: now - 10_000 })
    events.push({ y: id, k: 'listen', at: now - 5_000 })
  }
  // 12 fresh exploratory tracks available
  for (let i = 0; i < 12; i++) {
    const id = `freshdisc0${i}`.slice(0, 11)
    const t = makeTrack(id, `Fresh Track ${i}`, `New Artist ${i}`)
    pool.set(id, { t, rank: 0.8 - i * 0.02, votes: 2 })
  }

  const m = scoreTaste(null, events, meta, now)
  const { tracks, kinds } = blendCandidates(pool, m, 10, { ids: new Set(), keys: [] }, [], undefined, () => 0.2)
  assert.equal(tracks.length, 10, 'mix must not starve when validated tracks are on repeat cooldown')
  assert.ok(tracks.every(t => kinds[t.ytId] === 'disc'))
})

test('daily genre rotation is deterministic within a day and rotates across calendar days', () => {
  const items = Array.from({ length: 12 }, (_, i) => `t${i}`)
  const day1 = localDayKey(new Date(2026, 11, 21, 10, 0).getTime())
  const day2 = localDayKey(new Date(2026, 11, 22, 10, 0).getTime())
  assert.deepEqual(dailyRotate(items, day1, 'rock'), dailyRotate(items, day1, 'rock'))
  assert.notDeepEqual(dailyRotate(items, day1, 'rock'), dailyRotate(items, day2, 'rock'))
  const queriesAcrossWeek = new Set(
    Array.from({ length: 14 }, (_, d) => dailyGenreQuery('rock', null, `2026-12-${String(d + 1).padStart(2, '0')}`)),
  )
  assert.ok(queriesAcrossWeek.size >= 3, 'genre search queries should rotate across days')
})

test('likedTracks preserves all liked songs regardless of removed downloads or quarantine', async t => {
  const map = new Map<string, string>()
  const prevStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
      removeItem: (k: string) => { map.delete(k) },
    },
  })
  t.after(() => { Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage }) })

  const { likedTracks, record, reloadTaste } = await import('./taste.ts')
  const { markUnplayable, rememberRemovedDownloads } = await import('./listeningPolicy.ts')
  reloadTaste()
  const likedA = makeTrack('likedtrack1', 'Minha Curtida 1', 'Artista A')
  const likedB = makeTrack('likedtrack2', 'Minha Curtida 2', 'Artista B')
  record(likedA, 'like', 1000)
  record(likedB, 'like', 2000)
  rememberRemovedDownloads([likedA.ytId])
  markUnplayable(likedB.ytId)

  const ids = likedTracks().map(track => track.ytId)
  assert.deepEqual(ids, [likedB.ytId, likedA.ytId])
})

test('custom onboarding artist steers taste proximity without monopolizing the mix', () => {
  const now = 10_000_000_000
  const pool = new Map<string, Cand>()
  const bonJoviSongs = [
    'Livin On A Prayer', 'Its My Life', 'You Give Love A Bad Name', 'Always',
    'Wanted Dead Or Alive', 'Bed Of Roses', 'Runaway', 'Bad Medicine',
  ]
  bonJoviSongs.forEach((title, i) => {
    const id = `bonjovi000${i}`.slice(0, 11)
    pool.set(id, { t: makeTrack(id, title, 'Bon Jovi'), rank: 0.98 - i * 0.01, votes: 2 })
  })
  const adjacentArtists = [
    ['Journey', 'Dont Stop Believin'],
    ['Aerosmith', 'Dream On'],
    ['Scorpions', 'Wind Of Change'],
    ['Def Leppard', 'Pour Some Sugar On Me'],
    ['Bryan Adams', 'Summer Of 69'],
    ['Guns N Roses', 'Sweet Child O Mine'],
    ['Whitesnake', 'Here I Go Again'],
    ['Europe', 'The Final Countdown'],
    ['Foreigner', 'I Want To Know What Love Is'],
    ['Toto', 'Africa'],
    ['Kiss', 'I Was Made For Lovin You'],
    ['Van Halen', 'Jump'],
    ['AC DC', 'Back In Black'],
    ['Heart', 'Alone'],
    ['Survivor', 'Eye Of The Tiger'],
    ['Boston', 'More Than A Feeling'],
    ['Kansas', 'Carry On Wayward Son'],
    ['Queen', 'Dont Stop Me Now'],
  ]
  adjacentArtists.forEach(([artist, title], i) => {
    const id = `adjrock${String(i).padStart(4, '0')}`
    pool.set(id, { t: makeTrack(id, title, artist), rank: 0.85 - i * 0.01, votes: 2 })
  })

  const profile = { genres: ['rock'], subs: ['Clássico'], artists: ['Bon Jovi'] }
  const m = scoreTaste(profile, [], {}, now)
  const { tracks } = blendCandidates(pool, m, 20, { ids: new Set(), keys: [] }, [], undefined, () => 0.1)
  assert.equal(tracks.length, 20)
  const bonJoviCount = tracks.filter(t => t.artist === 'Bon Jovi').length
  assert.ok(bonJoviCount >= 2 && bonJoviCount <= 3, `expected 2–3 Bon Jovi tracks (no monopoly), got ${bonJoviCount}`)
  for (let i = 1; i < tracks.length; i++) {
    assert.notEqual(tracks[i].artist, tracks[i - 1].artist, 'adjacent tracks must not repeat artist')
  }
})

test('hitToTrack extracts artist from title separators and avoids Desconhecido', async () => {
  const { hitToTrack } = await import('./taste.ts')
  const fromSep = hitToTrack({ id: 'abcdefghijk', title: 'AC/DC - Back In Black', artist: '', album: null, duration: 255 })
  assert.equal(fromSep.artist, 'AC/DC')
  assert.equal(fromSep.title, 'Back In Black')

  const noArtist = hitToTrack({ id: '12345678901', title: 'Instrumental Piece', artist: '', album: null, duration: 180 })
  assert.notEqual(noArtist.artist, 'Desconhecido')
  assert.equal(noArtist.sub, '')
})

test('eligibleTracks blocks remastered/alternate ytId variations of recently heard songs and deduplicates them', async t => {
  const map = new Map<string, string>()
  const prevStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
      removeItem: (k: string) => { map.delete(k) },
    },
  })
  t.after(() => { Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage }) })

  const { eligibleTracks, markPlayed, reloadTaste } = await import('./taste.ts')
  reloadTaste()
  const now = 20_000_000_000
  const original = makeTrack('origsand001', 'Enter Sandman', 'Metallica')
  const remaster = makeTrack('remasand002', 'Enter Sandman (Remastered)', 'Metallica')
  const another1 = makeTrack('oneorig0001', 'One', 'Metallica')
  const another2 = makeTrack('onerem00002', 'One (Remastered)', 'Metallica')
  markPlayed(original, now - 60_000)

  const out = eligibleTracks([remaster, another1, another2], now)
  assert.deepEqual(out.map(x => x.ytId), ['oneorig0001'])
})

test('repeat cooldown blocks Artist - Title official videos, VEVO channels, generic artists, and active queue songs without false collisions', async t => {
  const map = new Map<string, string>()
  const prevStorage = globalThis.localStorage
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
      removeItem: (k: string) => { map.delete(k) },
    },
  })
  t.after(() => { Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage }) })

  const { setRepeatDays } = await import('./listeningPolicy.ts')
  const { eligibleTracks, isSameTrackSong, markPlayed, reloadTaste, titleKey } = await import('./taste.ts')
  reloadTaste()
  setRepeatDays(7)

  const espressoAudio = makeTrack('kIft-LUHHVA', 'Espresso', 'Sabrina Carpenter', 'pop')
  const espressoVideo = makeTrack('eVli-tstM5E', 'Sabrina Carpenter - Espresso (Official Video)', 'Sabrina Carpenter', 'pop')
  const espressoVevo = makeTrack('espressovv1', 'Sabrina Carpenter - Espresso', 'SabrinaCarpenterVEVO', 'pop')
  const espressoGeneric = makeTrack('espressogn1', 'Espresso (Sped Up)', 'Artista', 'pop')
  const tasteVideo = makeTrack('KEG7b851Ric', 'Sabrina Carpenter - Taste (Official Video)', 'Sabrina Carpenter', 'pop')

  assert.equal(titleKey(espressoVideo.title, espressoVideo.artist), 'espresso')
  assert.equal(titleKey(tasteVideo.title, tasteVideo.artist), 'taste')
  assert.equal(isSameTrackSong(espressoAudio, espressoVideo), true)
  assert.equal(isSameTrackSong(espressoAudio, espressoVevo), true)
  assert.equal(isSameTrackSong(espressoAudio, espressoGeneric), true)
  assert.equal(isSameTrackSong(espressoVideo, tasteVideo), false)

  // Even before markPlayed fires (e.g., track just started), excludeTracks blocks all alternate versions immediately
  const now = 30_000_000_000
  const immediateOut = eligibleTracks([espressoVideo, espressoVevo, espressoGeneric, tasteVideo], now, [espressoAudio])
  assert.deepEqual(immediateOut.map(x => x.ytId), ['KEG7b851Ric'])

  // Once played, 7-day repeat window blocks all alternate versions for 7 days
  markPlayed(espressoAudio, now - 3 * 86400000)
  const cooldownOut = eligibleTracks([espressoVideo, espressoVevo, espressoGeneric, tasteVideo], now)
  assert.deepEqual(cooldownOut.map(x => x.ytId), ['KEG7b851Ric'])
})

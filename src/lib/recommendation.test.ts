import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GENRES, TRACKS, type Track } from './data.ts'
import { isLikelyDerivativeEdit, isLikelyInstrumental, isLikelyLiveOrAudience, isUnwantedTrack } from './musicFilter.ts'
import { blendCandidates, rankRadioCandidates, scoreTaste, type Cand } from './taste.ts'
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

test('onboarding artists anchor pickSeeds, match Topic/VEVO channel variants, and populate buildBlock without unchosen catalog takeover', async t => {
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

  const { pickSeeds, rememberArtistSeed, rememberArtistTracks, reloadTaste } = await import('./taste.ts')
  const { buildBlock } = await import('./supermix.ts')
  reloadTaste()

  const customArtists = ['Bon Jovi', 'AC/DC', 'Twenty One Pilots', 'Djavan', 'Radiohead']
  customArtists.forEach((artist, i) => {
    const t1 = makeTrack(`seed${i}track1`.padEnd(11, '0'), `${artist} Hit 1`, artist, 'yt')
    const t2 = makeTrack(`seed${i}track2`.padEnd(11, '0'), `${artist} Hit 2`, artist, 'yt')
    rememberArtistSeed(artist, t1)
    rememberArtistTracks(artist, [t1, t2])
  })

  const profile = { genres: ['rock', 'pop', 'mpb'], subs: ['Clássico'], artists: customArtists }
  const m = scoreTaste(profile, [], {}, 40_000_000_000)
  const seeds = pickSeeds(profile, m, 6, 3)
  assert.equal(seeds.length, 5, 'fresh profile with 5 chosen artists anchors seeds on all 5 chosen artists')
  const seedArtists = new Set(seeds.map(s => s.artist))
  for (const artist of customArtists) {
    assert.ok(seedArtists.has(artist), `expected chosen artist ${artist} in Supermix seeds`)
  }

  // Topic and VEVO variants must match onboarding artist affinity
  const pool = new Map<string, Cand>()
  pool.set('acdc0000001', { t: makeTrack('acdc0000001', 'Back In Black', 'AC/DC - Topic', 'rock'), rank: 0.7, votes: 1 })
  pool.set('bonj0000001', { t: makeTrack('bonj0000001', 'Livin On A Prayer', 'BonJoviVEVO', 'rock'), rank: 0.7, votes: 1 })
  for (let i = 0; i < 8; i++) {
    const id = `random0000${i}`.slice(0, 11)
    pool.set(id, { t: makeTrack(id, `Random Song ${i}`, `Other Band ${i}`, 'rock'), rank: 0.8, votes: 1 })
  }
  const { tracks, kinds } = blendCandidates(pool, m, 10, { ids: new Set(), keys: [] }, [], undefined, () => 0.1)
  assert.equal(kinds['acdc0000001'], 'fav', 'AC/DC - Topic must match onboarding artist AC/DC as validated comfort')
  assert.equal(kinds['bonj0000001'], 'fav', 'BonJoviVEVO must match onboarding artist Bon Jovi as validated comfort')
  assert.ok(tracks.slice(0, 3).some(tr => tr.ytId === 'acdc0000001' || tr.ytId === 'bonj0000001'))

  // Local fallback buildBlock must surface cached custom onboarding artist tracks immediately
  const localBlock = buildBlock(profile, { liked: [], disliked: [], played: [] }, 'all', [], 10)
  const customInBlock = localBlock.filter(tr => customArtists.includes(tr.artist))
  assert.ok(customInBlock.length >= 4, `expected >= 4 chosen onboarding artist tracks in local block, got ${customInBlock.length}`)
})

test('isLikelyDerivativeEdit blocks slowed/sped-up/nightcore/8d/pot-pourri edits without false positives on studio songs', () => {
  const blocked = [
    'Nightcall (Slowed + Reverb)',
    'Apocalypse - (slowed and reverb)',
    'let it happen - slowed+pitched down',
    'Espresso (Sped Up)',
    'Blinding Lights [Nightcore]',
    'Midnight City (8D Audio)',
    'Quer Voar (Bass Boosted)',
    'Pot-Pourri: Sinônimos / Pense Em Mim',
    'Classic Rock (Medley)',
    'Snowfall (1 Hour Loop)',
  ]
  for (const title of blocked) {
    assert.equal(isLikelyDerivativeEdit(title), true, `expected derivative edit rejection for: ${title}`)
  }

  const allowed = [
    'Slow Dancing in a Burning Room',
    'Slow Hands',
    'Speed of Sound',
    'Reverb',
    'Nightcall',
    'Under Your Spell',
    'Sleepwalking',
  ]
  for (const title of allowed) {
    assert.equal(isLikelyDerivativeEdit(title), false, `must not falsely reject studio title: ${title}`)
  }
})

test('rankRadioCandidates stays strictly locked to search seed without leaking Supermix/profile history, balances same-artist and similar artists, and suppresses drift', () => {
  const now = 50_000_000_000
  const seed = makeTrack('LfgNorryffc', 'Nightcall', 'Kavinsky', 'eletronica')

  // Polluted user listening history across completely unrelated genres (Sertanejo, Funk, MPB)
  const unrelatedMeta: Record<string, { title: string; artist: string; dur: number; sub: string; genre?: string }> = {
    sert0000001: { title: 'Evidências', artist: 'Chitãozinho & Xororó', dur: 280, sub: 'Raiz', genre: 'sertanejo' },
    funk0000001: { title: 'Bum Bum Tam Tam', artist: 'MC Fioti', dur: 214, sub: 'Funk Carioca', genre: 'funk' },
    mpb00000001: { title: 'Flor de Lis', artist: 'Djavan', dur: 226, sub: 'MPB', genre: 'mpb' },
  }
  const events: { y: string; k: 'like' | 'listen'; at: number }[] = [
    { y: 'sert0000001', k: 'like', at: now - 15 * 86400000 },
    { y: 'funk0000001', k: 'like', at: now - 15 * 86400000 },
    { y: 'mpb00000001', k: 'like', at: now - 15 * 86400000 },
  ]
  const profile = { genres: ['sertanejo', 'funk', 'mpb'], subs: ['Raiz', 'Funk Carioca'], artists: ['Chitãozinho & Xororó', 'MC Fioti', 'Djavan'] }
  const m = scoreTaste(profile, events, unrelatedMeta, now, { 'mc fioti': 8, djavan: 8 })

  const upNext = [
    { id: 'kav00000001', title: 'Odd Look', artist: 'Kavinsky', album: 'OutRun', duration: 252, year: 2013 },
    { id: 'm8300000001', title: 'Midnight City', artist: 'M83', album: 'Hurry Up', duration: 244, year: 2011 },
    { id: 'dft00000001', title: 'Veridis Quo', artist: 'Daft Punk', album: 'Discovery', duration: 345, year: 2001 },
    { id: 'tc000000001', title: 'On the Run', artist: 'Timecop1983', album: 'Night Drive', duration: 301, year: 2018 },
    { id: 'kav00000002', title: 'Trigger', artist: 'Kavinsky', album: 'Reborn', duration: 220, year: 2022 },
    { id: 'jst00000001', title: 'D.A.N.C.E.', artist: 'Justice', album: 'Cross', duration: 242, year: 2007 },
    { id: 'cov00000001', title: 'Nightcall', artist: 'London Grammar', album: 'If You Wait', duration: 270, year: 2013 }, // cover of seed -> must be blocked
    { id: 'slw00000001', title: 'After Dark (Slowed + Reverb)', artist: 'Mr.Kitty', album: null, duration: 260, year: 2020 }, // derivative edit -> must be blocked
    { id: 'drf00000001', title: 'Evidências', artist: 'Chitãozinho & Xororó', album: null, duration: 280, year: 1990 }, // cross-genre drift -> demoted
    { id: 'col00000001', title: 'A Real Hero', artist: 'College & Electric Youth', album: 'Drive', duration: 267, year: 2011 },
    { id: 'kav00000003', title: 'Pacific Coast Highway', artist: 'Kavinsky', album: 'OutRun', duration: 345, year: 2012 },
    { id: 'des00000001', title: 'Under Your Spell', artist: 'Desire', album: 'II', duration: 237, year: 2009 },
    { id: 'cg000000001', title: 'Sleepwalking', artist: 'The Chain Gang of 1974', album: 'Daydream Forever', duration: 218, year: 2014 },
    { id: 'tox00000001', title: 'My Only Chance', artist: 'The Toxic Avenger', album: 'Furi', duration: 240, year: 2016 },
    { id: 'mrk00000001', title: 'After Dark', artist: 'Mr.Kitty', album: 'Time', duration: 259, year: 2014 },
    { id: 'avd00000001', title: 'Blocked Song', artist: 'Disliked Synth Band', album: null, duration: 210, year: 2014 },
  ]
  const related = [
    { id: 'des00000001', title: 'Under Your Spell', artist: 'Desire', album: 'II', duration: 237, year: 2009 },
    { id: 'col00000001', title: 'A Real Hero', artist: 'College & Electric Youth', album: 'Drive', duration: 267, year: 2011 },
    { id: 'cg000000001', title: 'Sleepwalking', artist: 'The Chain Gang of 1974', album: 'Daydream Forever', duration: 218, year: 2014 },
    { id: 'kav00000001', title: 'Odd Look', artist: 'Kavinsky', album: 'OutRun', duration: 252, year: 2013 },
  ]
  const subgenreTracks = [
    { id: 'm8300000001', title: 'Midnight City', artist: 'M83', album: 'Hurry Up', duration: 244, year: 2011 },
    { id: 'col00000001', title: 'A Real Hero', artist: 'College & Electric Youth', album: 'Drive', duration: 267, year: 2011 },
    { id: 'dft00000001', title: 'Veridis Quo', artist: 'Daft Punk', album: 'Discovery', duration: 345, year: 2001 },
    { id: 'jst00000001', title: 'D.A.N.C.E.', artist: 'Justice', album: 'Cross', duration: 242, year: 2007 },
    { id: 'tox00000001', title: 'My Only Chance', artist: 'The Toxic Avenger', album: 'Furi', duration: 240, year: 2016 },
    { id: 'kav00000001', title: 'Odd Look', artist: 'Kavinsky', album: 'OutRun', duration: 252, year: 2013 },
  ]

  const { tracks } = rankRadioCandidates(
    seed,
    [{
      seed,
      response: {
        results: upNext,
        radio: {
          seedArtist: 'Kavinsky',
          seedYear: 2013,
          subgenre: 'Dance alternativo',
          tags: ['Eletrônica', 'Dance alternativo'],
          similarArtists: ['Justice', 'College', 'Daft Punk', 'M83', 'Electric Youth', 'The Toxic Avenger'],
          upNext,
          related,
          subgenreTracks,
          sameArtistTracks: [],
        },
      },
    }],
    m,
    {
      size: 12,
      avoidArtists: ['Disliked Synth Band'],
      jitter: () => 0,
    },
  )

  const ids = tracks.map(tr => tr.ytId)
  // Zero Supermix / unrelated user favorites leaked
  assert.ok(!ids.includes('sert0000001'), 'unrelated liked Sertanejo track must not leak into Synthwave radio')
  assert.ok(!ids.includes('funk0000001'), 'unrelated liked Funk track must not leak into Synthwave radio')
  assert.ok(!ids.includes('mpb00000001'), 'unrelated liked MPB track must not leak into Synthwave radio')
  // Cover of seed, derivative edit, and session-disliked artist blocked
  assert.ok(!ids.includes('cov00000001'), 'cover of seed song must be blocked')
  assert.ok(!ids.includes('slw00000001'), 'slowed + reverb edit must be blocked')
  assert.ok(!ids.includes('avd00000001'), 'session-disliked artist must be blocked')
  // Position 0 (queue #2) must NOT be back-to-back Kavinsky; position 2 (queue #4) brings similar same-artist track
  assert.notEqual(tracks[0].artist, 'Kavinsky', 'first recommended track after seed should be a similar peer artist')
  assert.equal(tracks[2].artist, 'Kavinsky', 'same-artist similar track should appear cleanly at queue slot #4 (tail index 2)')
  assert.equal(tracks[2].ytId, 'kav00000001', 'highest-consensus same-artist track (Odd Look) should rank first')
  // Cross-genre drift (Chitãozinho & Xororó) must be demoted below all coherent synthwave peers
  const driftIdx = ids.indexOf('drf00000001')
  assert.ok(driftIdx === -1 || driftIdx >= 8, `cross-genre drift must be demoted, found at index ${driftIdx}`)
  // No back-to-back artist repetition anywhere
  for (let i = 1; i < tracks.length; i++) {
    assert.notEqual(tracks[i].artist, tracks[i - 1].artist, 'radio queue must never play same artist back-to-back')
  }
})

import { artistCompactKey, artistKey, eligibleTracks, isSameTrackSong, loadArtistSeeds, loadArtistTracks, sameArtistKey } from './taste.ts'
import { TRACKS, type Track, type Mood } from './data.ts'
import { loadSpotifyTaste } from './spotifyImport.ts'

export type Profile = { genres: string[]; subs: string[]; artists: string[] }
export type Feedback = { liked: string[]; disliked: string[]; played: string[] }

type ScoreContext = {
  likedSet: Set<string>
  dislikedSet: Set<string>
  genreSet: Set<string>
  subSet: Set<string>
  artistSet: Set<string>
  artistCompactList: string[]
  likedArtistCount: Map<string, number>
  likedSubCount: Map<string, number>
  dislikedArtistCount: Map<string, number>
  dislikedSubCount: Map<string, number>
  likedMeanEnergy: number | null
  recentPlayedCount: Map<string, number>
  spotifyWeights: Record<string, number> | undefined
}

function buildScoreContext(p: Profile, f: Feedback): ScoreContext {
  const likedSet = new Set(f.liked)
  const dislikedSet = new Set(f.disliked)
  const likedArtistCount = new Map<string, number>()
  const likedSubCount = new Map<string, number>()
  const dislikedArtistCount = new Map<string, number>()
  const dislikedSubCount = new Map<string, number>()
  let likedEnergySum = 0
  let likedEnergyN = 0
  for (let i = 0; i < TRACKS.length; i++) {
    const x = TRACKS[i]
    if (likedSet.has(x.id)) {
      likedArtistCount.set(x.artist, (likedArtistCount.get(x.artist) ?? 0) + 1)
      likedSubCount.set(x.sub, (likedSubCount.get(x.sub) ?? 0) + 1)
      likedEnergySum += x.energy
      likedEnergyN++
    }
    if (dislikedSet.has(x.id)) {
      dislikedArtistCount.set(x.artist, (dislikedArtistCount.get(x.artist) ?? 0) + 1)
      dislikedSubCount.set(x.sub, (dislikedSubCount.get(x.sub) ?? 0) + 1)
    }
  }
  const recentPlayedCount = new Map<string, number>()
  for (const id of f.played.slice(-12)) {
    recentPlayedCount.set(id, (recentPlayedCount.get(id) ?? 0) + 1)
  }
  return {
    likedSet,
    dislikedSet,
    genreSet: new Set(p.genres),
    subSet: new Set(p.subs),
    artistSet: new Set(p.artists.map(a => artistKey(a))),
    artistCompactList: p.artists.map(a => artistCompactKey(a)).filter(Boolean),
    likedArtistCount,
    likedSubCount,
    dislikedArtistCount,
    dislikedSubCount,
    likedMeanEnergy: likedEnergyN ? likedEnergySum / likedEnergyN : null,
    recentPlayedCount,
    spotifyWeights: loadSpotifyTaste()?.artistWeights,
  }
}

function matchesProfileArtist(artist: string, ctx: ScoreContext): boolean {
  if (ctx.artistSet.has(artistKey(artist))) return true
  const ck = artistCompactKey(artist)
  return !!ck && ctx.artistCompactList.some(chosen => sameArtistKey(chosen, ck))
}

function scoreWithContext(t: Track, ctx: ScoreContext, mood: Mood | 'all') {
  if (ctx.dislikedSet.has(t.id)) return -Infinity
  const chosenArtist = matchesProfileArtist(t.artist, ctx)
  if (!chosenArtist && t.genre !== 'yt' && !ctx.genreSet.has(t.genre)) return -Infinity // strictly inside interest tree
  let s = 1
  if (ctx.subSet.has(t.sub)) s += 2
  if (chosenArtist) s += 5
  const spotifyWeight = ctx.spotifyWeights?.[artistKey(t.artist)] ?? 0
  if (spotifyWeight > 0) s += Math.min(spotifyWeight, 4) * 0.9
  s += (ctx.likedArtistCount.get(t.artist) ?? 0) * 2.5 + (ctx.likedSubCount.get(t.sub) ?? 0) * 1.2
  s -= (ctx.dislikedArtistCount.get(t.artist) ?? 0) * 3 + (ctx.dislikedSubCount.get(t.sub) ?? 0) * 1.2
  if (ctx.likedMeanEnergy !== null) s -= Math.abs(t.energy - ctx.likedMeanEnergy) * 2
  if (mood !== 'all') s += t.moods.includes(mood) ? 4 : -4
  if (ctx.likedSet.has(t.id)) s += 1.5
  s -= (ctx.recentPlayedCount.get(t.id) ?? 0) * 3 // freshness
  return s + Math.random() * 0.8
}

// Score every track against the interest tree + live feedback; then interleave
// validated taste (artist chosen / liked) with discovery (same genre tree, new artist).
export function score(t: Track, p: Profile, f: Feedback, mood: Mood | 'all') {
  return scoreWithContext(t, buildScoreContext(p, f), mood)
}

export const isKnown = (t: Track, p: Profile, f: Feedback) =>
  p.artists.some(a => artistKey(a) === artistKey(t.artist) || (artistCompactKey(a) && sameArtistKey(artistCompactKey(a), artistCompactKey(t.artist)))) ||
  f.liked.includes(t.id) ||
  TRACKS.some((x) => f.liked.includes(x.id) && x.artist === t.artist)

export function buildBlock(p: Profile, f: Feedback, mood: Mood | 'all', exclude: string[] = [], size = 10): Track[] {
  const ctx = buildScoreContext(p, f)
  const excludeSet = new Set(exclude)
  const customTracks: Track[] = []
  if (p.artists.length) {
    const catalog = loadArtistTracks()
    const seeds = loadArtistSeeds()
    for (const name of p.artists) {
      const ak = artistKey(name)
      if (catalog[ak]?.length) customTracks.push(...catalog[ak])
      else if (seeds[ak]) customTracks.push(seeds[ak])
    }
  }
  const ranked = eligibleTracks([...customTracks, ...TRACKS])
    .filter((t) => !excludeSet.has(t.id))
    .map((t) => ({ t, s: scoreWithContext(t, ctx, mood) }))
    .filter((x) => x.s > -Infinity)
    .sort((a, b) => b.s - a.s)

  const known = ranked.filter((x) => matchesProfileArtist(x.t.artist, ctx) || ctx.likedSet.has(x.t.id) || ctx.likedArtistCount.has(x.t.artist)).map((x) => x.t)
  const disc = ranked.filter((x) => !(matchesProfileArtist(x.t.artist, ctx) || ctx.likedSet.has(x.t.id) || ctx.likedArtistCount.has(x.t.artist))).map((x) => x.t)
  const out: Track[] = []

  const takeDifferentArtist = (list: Track[]) => {
    if (!list.length) return undefined
    const prev = out.length ? artistKey(out[out.length - 1].artist) : ''
    const idx = list.findIndex(t => artistKey(t.artist) !== prev && !out.some(existing => isSameTrackSong(existing, t)))
    if (idx >= 0) return list.splice(idx, 1)[0]
    const nonDup = list.findIndex(t => !out.some(existing => isSameTrackSong(existing, t)))
    return nonDup >= 0 ? list.splice(nonDup, 1)[0] : undefined
  }

  while (out.length < size && (known.length || disc.length)) {
    // ~70% validated / ~30% exploratory, gracefully adapting if either pool is narrowed by cooldowns
    const wantDisc = out.length % 10 === 2 || out.length % 10 === 5 || out.length % 10 === 8
    const pick = wantDisc
      ? (takeDifferentArtist(disc) ?? takeDifferentArtist(known))
      : (takeDifferentArtist(known) ?? takeDifferentArtist(disc))
    if (!pick) break
    out.push(pick)
  }
  return out
}

import { ApiError, extract, Lru, videoId } from './runtime.ts'
import { isUnplayable } from './resolver.ts'

/** Self-contained filters so packaged desktop resources/server/ never depends on ../src. */
function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

const UNWANTED_INSTRUMENTAL_RE = /(?:^|[^a-z])(karaoke|backing track|playback|no vocals?|without vocals?|sem (?:voz|vocal)|minus one|beat only|instrumental version|versao instrumental|instrumental cover|karaoke version)(?:$|[^a-z])/

const DERIVATIVE_EDIT_EXPLICIT_RE = /(?:^|[^a-z0-9])(slowed\s*(?:\+|&|and|e|\/|\s)\s*(?:reverb|pitched)|reverb\s*(?:\+|&|and|e|\/)\s*slowed|sped\s*up|speed\s*up\s*(?:version|edit|remix)?|nightcore|8d\s*(?:audio|music|version|mix)?|bass\s*boosted|bassboosted|pitched\s*(?:down|up)|tiktok\s*(?:version|edit|remix)|1\s*hour\s*(?:loop|version)|10\s*hours?|pot[- ]?pourri|pout[- ]?pourri)(?:$|[^a-z0-9])/
const QUALIFIER_DERIVATIVE_EDIT_RE = /(?:^|[^a-z0-9])(slowed|reverb|sped\s*up|nightcore|8d|pitched\s*(?:down|up)|chipmunk|mashup|megamix|medley|pot[- ]?pourri|looped|bass\s*boosted|tiktok)(?:$|[^a-z0-9])/

const AUDIENCE_EXPLICIT_RE = /(?:^|[^a-z0-9])(ao vivo|gravad[oa] ao vivo|gravacao ao vivo|gravacao do dvd|do dvd|no dvd|dvd oficial|dvd completo|clipe do dvd|video oficial do dvd|faixa do dvd|parte do dvd|com plateia|com publico|plateia cantando|publico cantando|galera cantando|multidao cantando|torcida cantando|palmas da plateia|no show|em show|show ao vivo|show completo|pocket show|acustico mtv|mtv ao vivo|luau mtv|mtv unplugged|unplugged|ministracao|espontaneo|pregacao|sermao|testemunho|culto ao vivo|conferencia ao vivo|oracao ao vivo|palavra ao vivo|louvor ao vivo|live at|live from|live in|live on|live @|live performance|live version|live concert|live recording|live session|live acoustic|live set|live show|live tour|live video|live audio|official live|live medley|live jam|live rip|live broadcast|live studio audience|in concert|concert version|concert film|concert recording|full concert|full show|full set|tiny desk|live lounge|vevo live|audiotree live|live on kexp|jools holland|later with jools|saturday night live|snl performance|jimmy fallon|jimmy kimmel|stephen colbert|graham norton|james corden|halftime show|crowd singing|audience singing|with crowd|with audience|crowd noise|crowd reaction|sing[- ]?along|fancam|fan cam|bootleg|soundboard|en vivo|en directo|grabado en vivo|sesion en vivo|desde el estadio|desde el auditorio|podcast|entrevista|interview|reagindo|reaction to|reacting to|reacao a|comentando|falando sobre|bastidores|behind the scenes|making of|soundcheck|passagem de som|rehearsal|ensaio|radio rip|dj talk|intro talk|audiobook)(?:$|[^a-z0-9])/

const QUALIFIER_AUDIENCE_RE = /(?:^|[^a-z0-9])(live|dvd|show|concert|concierto|plateia|publico|aplausos|applause|palmas|clapping|cheering|crowd|audience|encore|fancam|bootleg|acustico (?:em|no|na|do|da|barzinho|buteco|boteco)|barzinho|buteco|boteco|churrasquinho|tardezinha|rock in rio|lollapalooza|glastonbury|coachella|woodstock|wembley|madison square garden|royal albert hall|red rocks|budokan|maracana|allianz parque|villa mix|festeja|garota vip|barretos|credicard hall|citibank hall|tom brasil|vivo rio|espaco das americas|espaco unimed|canecao|movistar arena|auditorio nacional|luna park|vina del mar|reading festival|bonnaroo|tomorrowland|ultra music festival|festival|estadio|stadium|arena|tour|turne|snl|kexp|bbc radio 1|npr music|react|reaction|reacao|speech|discurso|palestra|cortes|snippet|trecho|teaser|trailer|recorded at|filmed at|gravado em|gravado no|gravado na|phone recording|fan video)(?:$|[^a-z0-9])/

const ALBUM_AUDIENCE_RE = /(?:^|[^a-z0-9])(ao vivo|en vivo|en directo|dvd|unplugged|acustico mtv|in concert|concierto|buteco|boteco|churrasquinho|tardezinha|plateia|publico|aplausos|crowd|audience|tour|turne|festival|estadio|stadium|arena|rock in rio|lollapalooza|glastonbury|coachella|wembley|madison square garden|royal albert hall|maracana|allianz parque|villa mix|festeja|garota vip|barretos|tiny desk|live lounge|kexp|bootleg|soundboard|podcast|entrevista)(?:$|[^a-z0-9])/

const ALBUM_LIVE_RE = /(?:^|[\s(\[-])live(?:\s*(?:at|from|in|on|@|\d{2,4}|album|version|session|concert|recording|performance|ep|lp|set|show|tour|acoustic)|[\s)\]]*$)/

const CHANNEL_AUDIENCE_RE = /(?:^|[^a-z0-9])(npr music|tiny desk|kexp|bbc radio 1|audiotree|jam in the van|the tonight show|jimmy fallon|jimmy kimmel|late show|stephen colbert|saturday night live|mtv unplugged|vevo live|rock in rio|lollapalooza|podcast|podpah|flow podcast|cortes d[eao])(?:$|[^a-z0-9])/

const DESCRIPTION_LIVE_RE = /(?:^|[^a-z0-9])(gravad[oa] ao vivo|gravacao ao vivo|gravad[oa] no show|gravad[oa] em show|gravacao do dvd|extraid[oa] do dvd|parte do dvd|faixa do dvd|video oficial do dvd|clipe oficial do dvd|show gravado|dvd gravado|com participacao da plateia|recorded live (?:at|in|from|on)|filmed live (?:at|in|from|on)|captured live (?:at|in|from|on)|performed live (?:at|in|from|on)|live performance from|live recording (?:from|at)|grabado en vivo|from the live album|from the dvd|do album ao vivo)(?:$|[^a-z0-9])/

const LIVE_TAGS = new Set([
  'ao vivo', 'dvd ao vivo', 'show ao vivo', 'gravacao ao vivo', 'live performance',
  'live concert', 'live version', 'live session', 'live recording', 'en vivo', 'en directo',
  'mtv unplugged', 'acustico mtv', 'tiny desk', 'tiny desk concert', 'fancam', 'fan cam',
  'bootleg', 'plateia', 'com plateia', 'crowd singing', 'audience singing', 'pocket show',
])

const CHAPTER_AUDIENCE_RE = /(?:^|[^a-z0-9])(aplausos|applause|plateia|crowd|cheering|fala|discurso|speech|talking|interview|entrevista|ministracao|oracao|palestra|encore|banter|audience)(?:$|[^a-z0-9])/

const BRACKETED_QUALIFIER_RE = /\(([^)]+)\)|\[([^\]]+)\]|\{([^}]+)\}/g
const TRAILING_QUALIFIER_RE = /\s(?:[-–—|/:])\s(.+)$/

function extractQualifiers(normalizedTitle: string): string[] {
  const qualifiers: string[] = []
  let match: RegExpExecArray | null
  BRACKETED_QUALIFIER_RE.lastIndex = 0
  while ((match = BRACKETED_QUALIFIER_RE.exec(normalizedTitle)) !== null) {
    qualifiers.push(match[1] || match[2] || match[3] || '')
  }
  const withoutBrackets = normalizedTitle.replace(BRACKETED_QUALIFIER_RE, ' ')
  const trailing = TRAILING_QUALIFIER_RE.exec(withoutBrackets)
  if (trailing?.[1]) qualifiers.push(trailing[1])
  return qualifiers
}

function isUnwantedInstrumental(title: string, artist = ''): boolean {
  const normalized = normalizeText(`${title} ${artist}`)
  return UNWANTED_INSTRUMENTAL_RE.test(normalized)
}

export function isLikelyDerivativeEdit(title: string): boolean {
  const normTitle = normalizeText(title || '')
  if (!normTitle) return false
  if (DERIVATIVE_EDIT_EXPLICIT_RE.test(normTitle)) return true
  for (const qualifier of extractQualifiers(normTitle)) {
    if (QUALIFIER_DERIVATIVE_EDIT_RE.test(qualifier)) return true
  }
  return false
}

export function isLikelyLiveOrAudience(title: string, artist = '', album = ''): boolean {
  const normTitle = normalizeText(title || '')
  const normArtist = normalizeText(artist || '')
  const normAlbum = normalizeText(album || '')

  if (normTitle && AUDIENCE_EXPLICIT_RE.test(normTitle)) return true
  if (normArtist && CHANNEL_AUDIENCE_RE.test(normArtist)) return true
  if (normAlbum && (AUDIENCE_EXPLICIT_RE.test(normAlbum) || ALBUM_AUDIENCE_RE.test(normAlbum) || ALBUM_LIVE_RE.test(normAlbum))) return true
  if (normTitle) {
    for (const qualifier of extractQualifiers(normTitle)) {
      if (QUALIFIER_AUDIENCE_RE.test(qualifier)) return true
    }
  }
  return false
}

export function isAudienceTrackInfo(info: Record<string, any> | null | undefined): boolean {
  if (!info) return false
  if (info.is_live || info.was_live || ['is_live', 'is_upcoming', 'was_live', 'post_live'].includes(String(info.live_status || ''))) {
    return true
  }
  const title = String(info.title || '')
  const channel = String(info.channel || info.uploader || '')
  const album = String(info.album || '')
  if (isLikelyLiveOrAudience(title, channel, album)) return true

  const description = typeof info.description === 'string' ? info.description : ''
  if (description) {
    if (description.startsWith('Provided to YouTube by ')) {
      const blocks = description.split(/\r?\n\s*\r?\n/).map(part => part.trim()).filter(Boolean)
      if (blocks.length >= 3 && !/^(?:℗|©|released on:|auto-generated)/i.test(blocks[2])) {
        if (isLikelyLiveOrAudience('', '', blocks[2])) return true
      }
    }
    if (DESCRIPTION_LIVE_RE.test(normalizeText(description.slice(0, 1800)))) return true
  }

  if (Array.isArray(info.tags)) {
    for (const rawTag of info.tags) {
      if (typeof rawTag === 'string' && LIVE_TAGS.has(normalizeText(rawTag).trim())) return true
    }
  }

  if (Array.isArray(info.chapters)) {
    for (const chapter of info.chapters) {
      const chapterTitle = typeof chapter?.title === 'string' ? chapter.title : ''
      if (chapterTitle && CHAPTER_AUDIENCE_RE.test(normalizeText(chapterTitle))) return true
    }
  }

  return false
}

const DEAD_TITLE = /^\[(deleted|private) video\]$/i
const YTM_INNERTUBE_BASE = 'https://music.youtube.com/youtubei/v1/'
const YTM_SONGS_PARAMS = 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D'
const YTM_ARTISTS_PARAMS = 'EgWKAQIgAWoKEAkQBRAKEAMQBA%3D%3D'
const DURATION_RE = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/
const YEAR_RE = /^(?:19|20)\d{2}$/
const ARTIST_SEP_RE = /^(.{2,60}?)\s+(?:-|–|—)\s+(.{2,})$/
const CHANNEL_SUFFIX_RE = /\s*(?:-?\s*Topic|VEVO|Official(?:\s+Channel)?|Oficial)\s*$/i
const CHANNEL_PREFIX_RE = /^Official\s+/i
const GENERIC_RADIO_CHIPS = new Set([
  'tudo', 'all', 'em alta', 'popular', 'descobrir', 'discover',
  'musicas pouco conhecidas', 'deep cuts', 'familiar', 'conhecidas',
  'para voce', 'for you',
])
const MOOD_RADIO_CHIPS = new Set([
  'agitada', 'relaxante', 'foco', 'festa', 'romance', 'para treinar', 'treino',
  'melancolia', 'triste', 'feliz', 'energia', 'energize', 'workout', 'chill',
  'focus', 'party', 'sad', 'happy', 'feel good', 'commute', 'sleep', 'instrumental',
])
const DECADE_CHIP_RE = /^(?:anos\s+\d{4}|(?:19|20)\d0s?)$/

export type Hit = { id: string; title: string; artist: string; album: string | null; duration: number | null; year?: number | null }
export type ArtistHit = { name: string; subtitle: string; image: string | null }
export type RadioBundle = {
  results: Hit[]
  radio?: {
    seedArtist: string
    seedYear: number | null
    subgenre: string | null
    tags: string[]
    similarArtists: string[]
    upNext: Hit[]
    related: Hit[]
    subgenreTracks: Hit[]
    sameArtistTracks: Hit[]
  }
}
const cache = new Lru<Hit[]>()
const pending = new Map<string, Promise<Hit[]>>()
const radioCache = new Lru<RadioBundle>()
const radioPending = new Map<string, Promise<RadioBundle>>()
const artistCache = new Lru<ArtistHit[]>()
const artistPending = new Map<string, Promise<ArtistHit[]>>()

function parseDurationText(raw: string): number | null {
  const m = DURATION_RE.exec(raw.trim())
  if (!m) return null
  const total = Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
  return total > 0 ? total : null
}

function cleanChannelArtist(channel: string): string {
  return channel.trim().replace(CHANNEL_SUFFIX_RE, '').replace(CHANNEL_PREFIX_RE, '').trim()
}

export function extractArtistAndTitle(rawTitle: string, rawArtists: unknown, rawChannel = ''): { artist: string; title: string } {
  let title = String(rawTitle || '').trim()
  let artist = ''
  if (Array.isArray(rawArtists)) {
    artist = rawArtists.filter((a): a is string => typeof a === 'string' && !!a.trim()).map(a => a.trim()).join(', ')
  } else if (typeof rawArtists === 'string') {
    artist = rawArtists.trim()
  }
  if (!artist) artist = cleanChannelArtist(rawChannel)
  const norm = normalizeText(artist)
  if (!artist || ['various artists', 'unknown', 'desconhecido', 'topic', 'music'].includes(norm)) {
    const sep = ARTIST_SEP_RE.exec(title)
    if (sep && sep[1].trim() && sep[2].trim()) {
      artist = sep[1].trim()
      title = sep[2].trim()
    }
  }
  return { artist, title }
}

async function ytmInnertubePost(endpoint: 'search' | 'next' | 'browse', payload: Record<string, unknown>, timeoutMs = 8000): Promise<any> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${YTM_INNERTUBE_BASE}${endpoint}?prettyPrint=false`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        origin: 'https://music.youtube.com',
        'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8',
      },
      body: JSON.stringify({
        context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20241201.01.00', hl: 'pt', gl: 'BR' } },
        ...payload,
      }),
    })
    if (!response.ok) {
      const err = new Error(`HTTP ${response.status}`) as Error & { status?: number }
      err.status = response.status
      throw err
    }
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function ytmInnertubeSearch(query: string, params: string): Promise<any> {
  return ytmInnertubePost('search', { query, params })
}

function joinRuns(runs: unknown): string {
  if (!Array.isArray(runs)) return ''
  return runs.map((r: any) => String(r?.text || '')).join('').trim()
}

function parseYtmResponsiveRow(row: any): any | null {
  const id = row?.playlistItemData?.videoId
  if (!videoId.test(id || '')) return null
  const cols = Array.isArray(row.flexColumns) ? row.flexColumns : []
  const title = joinRuns(cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs)
  const artists: string[] = []
  let album: string | null = null
  let duration: number | null = null
  let year: number | null = null
  const fallbackParts: string[] = []
  const runs1 = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
  for (const r of runs1) {
    const txt = String(r?.text || '').trim()
    if (!txt || ['•', '&', ',', '·', 'Música', 'Song', 'Vídeo', 'Video'].includes(txt)) continue
    const pageType = r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
    if (pageType === 'MUSIC_PAGE_TYPE_ARTIST') artists.push(txt)
    else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' && !album) album = txt
    else if (YEAR_RE.test(txt) && year === null) year = Number(txt)
    else {
      const dur = parseDurationText(txt)
      if (dur !== null) duration = dur
      else fallbackParts.push(txt)
    }
  }
  if (!artists.length && fallbackParts.length && !/tocou|plays|views|visualiza/i.test(fallbackParts[0])) {
    artists.push(fallbackParts[0])
  }
  return { id, title, artists, album, duration, year }
}

function iterYtmRows(data: any): any[] {
  const rows: any[] = []
  const tabs = data?.contents?.tabbedSearchResultsRenderer?.tabs || []
  for (const tab of tabs) {
    const sections = tab?.tabRenderer?.content?.sectionListRenderer?.contents || []
    for (const sec of sections) {
      const shelf = sec?.musicShelfRenderer
      if (!shelf || !Array.isArray(shelf.contents)) continue
      for (const item of shelf.contents) {
        if (item?.musicResponsiveListItemRenderer) rows.push(item.musicResponsiveListItemRenderer)
      }
    }
  }
  return rows
}

function parseYtmSongRows(data: any): any[] {
  const out: any[] = []
  for (const row of iterYtmRows(data)) {
    const parsed = parseYtmResponsiveRow(row)
    if (parsed) out.push(parsed)
  }
  return out
}

type ParsedNextRadio = {
  entries: any[]
  seedArtist: string
  seedYear: number | null
  relatedBrowseId: string | null
  subgenreChip: { label: string; params: string } | null
  tags: string[]
}

export function parseYtmNextRadio(data: any, seedId: string): ParsedNextRadio {
  const tabs = data?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || []
  const entries: any[] = []
  let seedArtist = ''
  let seedYear: number | null = null
  let relatedBrowseId: string | null = null
  const tags: string[] = []
  const genreChips: { label: string; params: string }[] = []

  for (const tab of tabs) {
    const tr = tab?.tabRenderer
    if (!tr) continue
    const bid = String(tr?.endpoint?.browseEndpoint?.browseId || '')
    if (bid.startsWith('MPTRt_') && !relatedBrowseId) relatedBrowseId = bid

    const mqr = tr?.content?.musicQueueRenderer
    if (!mqr) continue

    const contents = mqr?.content?.playlistPanelRenderer?.contents || []
    for (const item of contents) {
      const pvr = item?.playlistPanelVideoRenderer
        || item?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer
      if (!pvr) continue
      const id = String(pvr.videoId || '')
      if (!videoId.test(id)) continue
      const title = joinRuns(pvr.title?.runs)
      const duration = parseDurationText(joinRuns(pvr.lengthText?.runs))
      const artists: string[] = []
      let album: string | null = null
      let year: number | null = null
      const longRuns = pvr.longBylineText?.runs || []
      for (const r of longRuns) {
        const txt = String(r?.text || '').trim()
        if (!txt || ['•', '&', ',', '·', 'e', 'and'].includes(txt)) continue
        const pageType = r?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType
        if (pageType === 'MUSIC_PAGE_TYPE_ARTIST') artists.push(txt)
        else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' && !album) album = txt
        else if (YEAR_RE.test(txt) && year === null) year = Number(txt)
      }
      if (!artists.length) {
        const shortText = joinRuns(pvr.shortBylineText?.runs)
        const primary = shortText.split('•')[0].trim()
        if (primary && !/tocou|plays|views|visualiza/i.test(primary)) artists.push(primary)
      }
      if (id === seedId) {
        if (!seedArtist && artists.length) seedArtist = artists.join(', ')
        if (seedYear === null && year !== null) seedYear = year
      }
      entries.push({ id, title, artists, album, duration, year })
    }

    const chips = mqr?.subHeaderChipCloud?.chipCloudRenderer?.chips || []
    for (const ch of chips) {
      const cr = ch?.chipCloudChipRenderer
      if (!cr) continue
      const label = joinRuns(cr.text?.runs)
      if (!label) continue
      const norm = normalizeText(label)
      if (GENERIC_RADIO_CHIPS.has(norm)) continue
      tags.push(label)
      if (DECADE_CHIP_RE.test(norm) || MOOD_RADIO_CHIPS.has(norm)) continue
      const params = String(
        cr?.navigationEndpoint?.queueUpdateCommand?.fetchContentsCommand?.watchEndpoint?.params || '',
      ).trim()
      if (params) genreChips.push({ label, params })
    }
  }

  return {
    entries,
    seedArtist,
    seedYear,
    relatedBrowseId,
    subgenreChip: genreChips.length ? genreChips[genreChips.length - 1] : null,
    tags,
  }
}

export function parseYtmRelatedBrowse(data: any): { relatedEntries: any[]; similarArtists: string[] } {
  const relatedEntries: any[] = []
  const similarArtists: string[] = []
  const seenArtists = new Set<string>()
  const sections = data?.contents?.sectionListRenderer?.contents || []
  for (const sec of sections) {
    const carousel = sec?.musicCarouselShelfRenderer
    if (!carousel || !Array.isArray(carousel.contents)) continue
    const hdr = normalizeText(joinRuns(carousel.header?.musicCarouselShelfBasicHeaderRenderer?.title?.runs))
    const isSimilarSongs = hdr.includes('goste') || hdr.includes('you might also like') || hdr.includes('similar song') || hdr.includes('musicas parecid')
    const isSimilarArtists = hdr.includes('artistas parecid') || hdr.includes('similar artist')
    if (!isSimilarSongs && !isSimilarArtists) continue

    for (const item of carousel.contents) {
      if (isSimilarSongs && item?.musicResponsiveListItemRenderer) {
        const parsed = parseYtmResponsiveRow(item.musicResponsiveListItemRenderer)
        if (parsed) relatedEntries.push(parsed)
      } else if (isSimilarArtists && item?.musicTwoRowItemRenderer) {
        const name = joinRuns(item.musicTwoRowItemRenderer.title?.runs)
        const key = normalizeText(name).replace(/[^a-z0-9]+/g, ' ').trim()
        if (name && key && !seenArtists.has(key)) {
          seenArtists.add(key)
          similarArtists.push(name)
        }
      }
    }
  }
  return { relatedEntries, similarArtists }
}

function artistRankScore(name: string, subtitle: string, query: string): number {
  const normName = normalizeText(name).replace(/[^a-z0-9]+/g, '')
  const normQ = normalizeText(query).replace(/[^a-z0-9]+/g, '')
  let score = 0
  if (normName && normQ) {
    if (normName === normQ) score += 100
    else if (normName.startsWith(normQ)) score += 65
    else if (normName.includes(normQ)) score += 40
  }
  const sub = normalizeText(subtitle || '')
  if (sub.includes('ouvintes mensais') || sub.includes('monthly')) {
    score += 30
    if (` ${sub} `.includes(' mi ') || ` ${sub} `.includes(' m ')) score += 20
    else if (` ${sub} `.includes(' mil ') || ` ${sub} `.includes(' k ')) score += 10
  } else if (sub.includes('inscritos') || sub.includes('subscribers')) {
    score += 5
  }
  return score
}

function parseYtmArtistRows(data: any, query: string, limit: number): ArtistHit[] {
  const ranked = new Map<string, { score: number; hit: ArtistHit }>()
  for (const row of iterYtmRows(data)) {
    const cols = Array.isArray(row.flexColumns) ? row.flexColumns : []
    const runs0 = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    const name = runs0.map((r: any) => String(r?.text || '')).join('').trim()
    if (!name) continue
    const runs1 = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || []
    const subtitle = runs1.map((r: any) => String(r?.text || '')).join('').replace(/\u00a0/g, ' ').trim() || 'Artista'
    const thumbs = row?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || []
    const image = thumbs.length ? String(thumbs[thumbs.length - 1]?.url || '') || null : null
    const key = normalizeText(name).replace(/[^a-z0-9]+/g, ' ').trim()
    if (!key) continue
    const score = artistRankScore(name, subtitle, query)
    const prev = ranked.get(key)
    if (!prev || score > prev.score) ranked.set(key, { score, hit: { name, subtitle, image } })
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score).slice(0, limit).map(x => x.hit)
}

async function deezerArtistSearch(query: string, limit: number): Promise<ArtistHit[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 6000)
  try {
    const response = await fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(query)}&limit=${Math.min(Math.max(limit, 1), 20)}`, {
      signal: controller.signal,
      headers: { 'user-agent': 'Stormusic/1.4', accept: 'application/json' },
    })
    if (!response.ok) return []
    const payload = await response.json() as { data?: any[] }
    const out: ArtistHit[] = []
    const seen = new Set<string>()
    for (const row of payload.data || []) {
      const name = String(row?.name || '').trim()
      const key = normalizeText(name).replace(/[^a-z0-9]+/g, ' ').trim()
      if (!name || !key || seen.has(key)) continue
      seen.add(key)
      const fans = typeof row?.nb_fan === 'number' && row.nb_fan > 0 ? row.nb_fan : 0
      const subtitle = fans >= 1_000_000 ? `${(fans / 1_000_000).toFixed(1)} mi fãs` : fans >= 1_000 ? `${Math.round(fans / 1_000)} mil fãs` : 'Artista'
      out.push({ name, subtitle, image: row?.picture_medium || row?.picture || null })
      if (out.length >= limit) break
    }
    return out
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

export async function searchArtistsApi(value: string, limit = 12): Promise<ArtistHit[]> {
  const key = JSON.stringify([value.toLowerCase(), limit])
  const hit = artistCache.get(key)
  if (hit) return hit
  if (artistPending.has(key)) return artistPending.get(key)!
  const work = (async () => {
    const out: ArtistHit[] = []
    const seen = new Set<string>()
    const add = (items: ArtistHit[]) => {
      for (const item of items) {
        const k = normalizeText(item.name).replace(/[^a-z0-9]+/g, ' ').trim()
        if (!k || seen.has(k)) continue
        seen.add(k)
        out.push(item)
        if (out.length >= limit) break
      }
    }
    try {
      const ytm = await ytmInnertubeSearch(value, YTM_ARTISTS_PARAMS)
      add(parseYtmArtistRows(ytm, value, limit))
    } catch { /* fall through to Deezer */ }
    if (out.length < Math.min(limit, 5)) {
      add(await deezerArtistSearch(value, limit))
    }
    if (out.length) artistCache.set(key, out, Date.now() + 600_000)
    return out
  })()
  artistPending.set(key, work)
  try { return await work } finally { artistPending.delete(key) }
}

function songDedupKey(title: string, artist: string): string {
  const baseTitle = normalizeText(title)
    .replace(/\(.*?\)|\[.*?\]|\{.*?\}/g, ' ')
    .replace(/\s(?:[-–—|:])\s.*$/, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  const baseArtist = normalizeText(artist).split(/,|&| feat\.?| ft\.?/)[0].replace(/[^a-z0-9]+/g, ' ').trim()
  return baseTitle && baseArtist ? `${baseArtist}::${baseTitle}` : ''
}

export function musicEntries(entries: any[], limit: number, officialOnly: boolean, seed?: string, filterDerivativeEdits = false): Hit[] {
  const out: { hit: Hit; topic: boolean; key: string }[] = []
  const seen = new Set<string>()
  const bySong = new Map<string, number>()

  for (const en of entries) {
    const title = String(en?.title || '').trim()
    if (!en || !videoId.test(en.id) || seen.has(en.id) || en.id === seed || isUnplayable(en.id) || !title || DEAD_TITLE.test(title) || en.is_live || en.was_live || ['is_live', 'is_upcoming', 'was_live', 'post_live'].includes(en.live_status)) continue
    if (['private', 'premium_only', 'subscriber_only', 'needs_auth', 'unlisted'].includes(en.availability)) continue
    const duration = typeof en.duration === 'number' && Number.isFinite(en.duration) && en.duration > 0 ? en.duration : null
    if (duration !== null && (duration < 45 || duration > 720)) continue
    const channel = String(en.channel || en.uploader || '')
    const album = typeof en.album === 'string' ? en.album : null
    if (isUnwantedInstrumental(title, channel) || isLikelyLiveOrAudience(title, channel, album || '')) continue
    if (filterDerivativeEdits && isLikelyDerivativeEdit(title)) continue
    const isTopic = channel.endsWith(' - Topic')
    if (officialOnly && !isTopic && !/vevo/i.test(channel)) continue
    seen.add(en.id)
    const extracted = extractArtistAndTitle(title, en.artists ?? en.artist ?? en.creator, channel)
    const year = typeof en.year === 'number' && Number.isInteger(en.year) && en.year >= 1900 && en.year <= 2100 ? en.year : undefined
    const hit: Hit = year !== undefined
      ? { id: en.id, title: extracted.title, artist: extracted.artist, album, duration, year }
      : { id: en.id, title: extracted.title, artist: extracted.artist, album, duration }
    const key = songDedupKey(extracted.title, extracted.artist)
    const existingIndex = key ? bySong.get(key) : undefined
    if (existingIndex !== undefined) {
      // Upgrade an earlier non-Topic upload in place when an official studio Topic master is found.
      if ((isTopic && !out[existingIndex].topic) || (extracted.artist && !out[existingIndex].hit.artist)) {
        out[existingIndex] = { hit, topic: isTopic, key }
      }
      continue
    }
    if (out.length < limit) {
      if (key) bySong.set(key, out.length)
      out.push({ hit, topic: isTopic, key })
    }
  }
  return out.map(item => item.hit)
}

function compactArtistNorm(artist: string): string {
  return normalizeText(cleanChannelArtist(artist)).split(/,|&| x | e | feat\.?| ft\.?/)[0].replace(/[^a-z0-9]+/g, '')
}

function samePrimaryArtist(a: string, b: string): boolean {
  const ca = compactArtistNorm(a)
  const cb = compactArtistNorm(b)
  if (!ca || !cb) return false
  if (ca === cb) return true
  return Math.min(ca.length, cb.length) >= 4 && (ca.includes(cb) || cb.includes(ca))
}

export async function radioMusic(seedId: string, limit = 40): Promise<RadioBundle> {
  const key = JSON.stringify(['radio', seedId, limit])
  const cached = radioCache.get(key)
  if (cached) return cached
  if (radioPending.has(key)) return radioPending.get(key)!
  const work = (async (): Promise<RadioBundle> => {
    if (!process.env.FIXTURE_STATE) {
      try {
        const nextData = await ytmInnertubePost('next', {
          videoId: seedId,
          playlistId: `RDAMVM${seedId}`,
          isAudioOnly: true,
          enablePersistentPlaylistPanel: true,
        })
        const parsed = parseYtmNextRadio(nextData, seedId)
        const upNext = musicEntries(parsed.entries, Math.max(limit, 40), false, seedId, true)
        if (upNext.length) {
          const [browseRes, subgenreRes] = await Promise.allSettled([
            parsed.relatedBrowseId ? ytmInnertubePost('browse', { browseId: parsed.relatedBrowseId }, 7000) : Promise.resolve(null),
            parsed.subgenreChip?.params
              ? ytmInnertubePost('next', {
                videoId: seedId,
                playlistId: `RDAMVM${seedId}`,
                params: parsed.subgenreChip.params,
                isAudioOnly: true,
                enablePersistentPlaylistPanel: true,
              }, 7000)
              : Promise.resolve(null),
          ])
          let related: Hit[] = []
          let similarArtists: string[] = []
          if (browseRes.status === 'fulfilled' && browseRes.value) {
            const rel = parseYtmRelatedBrowse(browseRes.value)
            related = musicEntries(rel.relatedEntries, 25, false, seedId, true)
            similarArtists = rel.similarArtists.slice(0, 12)
          }
          let subgenreTracks: Hit[] = []
          if (subgenreRes.status === 'fulfilled' && subgenreRes.value) {
            const subParsed = parseYtmNextRadio(subgenreRes.value, seedId)
            subgenreTracks = musicEntries(subParsed.entries, Math.max(limit, 40), false, seedId, true)
          }

          // Ensure enough clean studio tracks by the same artist (only fetch if radio had < 3 after live/edit filtering).
          let sameArtistTracks: Hit[] = []
          if (parsed.seedArtist) {
            const seenSame = new Set<string>()
            for (const list of [upNext, related, subgenreTracks]) {
              for (const h of list) {
                if (samePrimaryArtist(h.artist, parsed.seedArtist)) seenSame.add(h.id)
              }
            }
            if (seenSame.size < 3) {
              try {
                const artistSearch = await ytmInnertubeSearch(parsed.seedArtist, YTM_SONGS_PARAMS)
                sameArtistTracks = musicEntries(parseYtmSongRows(artistSearch), 12, false, seedId, true)
                  .filter(h => samePrimaryArtist(h.artist, parsed.seedArtist))
                  .slice(0, 6)
              } catch { /* optional supplement */ }
            }
          }

          const merged: Hit[] = []
          const seenMerged = new Set<string>()
          for (const list of [upNext, related, subgenreTracks, sameArtistTracks]) {
            for (const h of list) {
              if (seenMerged.has(h.id)) continue
              seenMerged.add(h.id)
              merged.push(h)
              if (merged.length >= limit) break
            }
            if (merged.length >= limit) break
          }

          const bundle: RadioBundle = {
            results: merged,
            radio: {
              seedArtist: parsed.seedArtist,
              seedYear: parsed.seedYear,
              subgenre: parsed.subgenreChip?.label ?? null,
              tags: parsed.tags.slice(0, 12),
              similarArtists,
              upNext,
              related,
              subgenreTracks,
              sameArtistTracks,
            },
          }
          radioCache.set(key, bundle, Date.now() + 21600000)
          return bundle
        }
      } catch { /* fall back to standard related */ }
    }
    const fallback = await music('related', seedId, limit)
    const bundle: RadioBundle = { results: fallback }
    if (fallback.length) radioCache.set(key, bundle, Date.now() + 21600000)
    return bundle
  })()
  radioPending.set(key, work)
  try { return await work } finally { radioPending.delete(key) }
}

export async function music(kind: 'search' | 'related', value: string, limit: number): Promise<Hit[]> {
  const key = JSON.stringify([kind, value, limit]); const hit = cache.get(key)
  if (hit) return hit
  if (pending.has(key)) return pending.get(key)!
  const work = (async () => {
    const fetchWindow = Math.min(Math.max(limit * 3, 25), 60)
    if (!process.env.FIXTURE_STATE) {
      if (kind === 'search') {
        try {
          const ytmData = await ytmInnertubeSearch(value, YTM_SONGS_PARAMS)
          const ytmResults = musicEntries(parseYtmSongRows(ytmData), limit, false)
          if (ytmResults.length) {
            cache.set(key, ytmResults, Date.now() + 600000)
            return ytmResults
          }
        } catch (err) {
          const status = (err as { status?: number })?.status
          if (status === 403 || status === 429) {
            throw new ApiError('source_blocked', 'O YouTube limitou temporariamente esta rede. Troque de rede ou aguarde alguns minutos.', 502, true)
          }
        }
      } else {
        try {
          const nextData = await ytmInnertubePost('next', {
            videoId: value,
            playlistId: `RDAMVM${value}`,
            isAudioOnly: true,
            enablePersistentPlaylistPanel: true,
          })
          const parsed = parseYtmNextRadio(nextData, value)
          const ytmResults = musicEntries(parsed.entries, limit, false, value, true)
          if (ytmResults.length) {
            cache.set(key, ytmResults, Date.now() + 21600000)
            return ytmResults
          }
        } catch (err) {
          const status = (err as { status?: number })?.status
          if (status === 403 || status === 429) {
            throw new ApiError('source_blocked', 'O YouTube limitou temporariamente esta rede. Troque de rede ou aguarde alguns minutos.', 502, true)
          }
        }
      }
    }
    const urls = kind === 'search' ? [`https://music.youtube.com/search?q=${encodeURIComponent(value)}#songs`, `ytsearch${fetchWindow}:${value}`] : [`https://music.youtube.com/watch?v=${value}&list=RDAMVM${value}`, `https://www.youtube.com/watch?v=${value}&list=RD${value}`]
    let lastError: unknown
    for (const [i, url] of urls.entries()) {
      try {
        const data = await extract(['--flat-playlist', '-J', '--playlist-end', String(fetchWindow), '--', url], kind === 'search')
        const results = musicEntries(data.entries || [], limit, i === 1, kind === 'related' ? value : undefined, kind === 'related')
        if (results.length) { cache.set(key, results, Date.now() + (kind === 'search' ? 600000 : 21600000)); return results }
      } catch (e) { lastError = e }
    }
    if (lastError) throw lastError
    return []
  })()
  pending.set(key, work)
  try { return await work } finally { pending.delete(key) }
}

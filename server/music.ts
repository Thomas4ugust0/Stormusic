import { extract, Lru, videoId } from './runtime.ts'
import { isUnplayable } from './resolver.ts'

/** Self-contained filters so packaged desktop resources/server/ never depends on ../src. */
function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

const UNWANTED_INSTRUMENTAL_RE = /(?:^|[^a-z])(karaoke|backing track|playback|no vocals?|without vocals?|sem (?:voz|vocal)|minus one|beat only|instrumental version|versao instrumental|instrumental cover|karaoke version)(?:$|[^a-z])/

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

type Hit = { id: string; title: string; artist: string; album: string | null; duration: number | null }
const cache = new Lru<Hit[]>()
const pending = new Map<string, Promise<Hit[]>>()

function songDedupKey(title: string, artist: string): string {
  const baseTitle = normalizeText(title)
    .replace(/\(.*?\)|\[.*?\]|\{.*?\}/g, ' ')
    .replace(/\s(?:[-–—|:])\s.*$/, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
  const baseArtist = normalizeText(artist).split(/,|&| feat\.?| ft\.?/)[0].replace(/[^a-z0-9]+/g, ' ').trim()
  return baseTitle && baseArtist ? `${baseArtist}::${baseTitle}` : ''
}

export function musicEntries(entries: any[], limit: number, officialOnly: boolean, seed?: string): Hit[] {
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
    const isTopic = channel.endsWith(' - Topic')
    if (officialOnly && !isTopic && !/vevo/i.test(channel)) continue
    seen.add(en.id)
    const artists = Array.isArray(en.artists) ? en.artists.filter((a: unknown) => typeof a === 'string') : []
    const artist = artists.join(', ') || channel.replace(/ - Topic$|VEVO$/i, '').trim()
    const hit: Hit = { id: en.id, title, artist, album, duration }
    const key = songDedupKey(title, artist)
    const existingIndex = key ? bySong.get(key) : undefined
    if (existingIndex !== undefined) {
      // Upgrade an earlier non-Topic upload in place when an official studio Topic master is found.
      if (isTopic && !out[existingIndex].topic) {
        out[existingIndex] = { hit, topic: true, key }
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

export async function music(kind: 'search' | 'related', value: string, limit: number): Promise<Hit[]> {
  const key = JSON.stringify([kind, value, limit]); const hit = cache.get(key)
  if (hit) return hit
  if (pending.has(key)) return pending.get(key)!
  const work = (async () => {
    const fetchWindow = Math.min(Math.max(limit * 3, 25), 60)
    const urls = kind === 'search' ? [`https://music.youtube.com/search?q=${encodeURIComponent(value)}#songs`, `ytsearch${fetchWindow}:${value}`] : [`https://music.youtube.com/watch?v=${value}&list=RDAMVM${value}`, `https://www.youtube.com/watch?v=${value}&list=RD${value}`]
    let lastError: unknown
    for (const [i, url] of urls.entries()) {
      try {
        const data = await extract(['--flat-playlist', '-J', '--playlist-end', String(fetchWindow), '--', url], kind === 'search')
        const results = musicEntries(data.entries || [], limit, i === 1, kind === 'related' ? value : undefined)
        if (results.length) { cache.set(key, results, Date.now() + (kind === 'search' ? 600000 : 21600000)); return results }
      } catch (e) { lastError = e }
    }
    if (lastError) throw lastError
    return []
  })()
  pending.set(key, work)
  try { return await work } finally { pending.delete(key) }
}

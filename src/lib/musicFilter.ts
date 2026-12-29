const INSTRUMENTAL_OK = new Set(['lofi', 'classica', 'jazz', 'eletronica'])

function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

const UNWANTED_INSTRUMENTAL_ALWAYS_RE = /(?:^|[^a-z])(karaoke|backing track|playback|no vocals?|without vocals?|sem (?:voz|vocal)|minus one|beat only)(?:$|[^a-z])/
const UNWANTED_INSTRUMENTAL_VOCAL_GENRE_RE = /(?:^|[^a-z])(instrumental version|versao instrumental|instrumental cover|karaoke version)(?:$|[^a-z])/

const DERIVATIVE_EDIT_EXPLICIT_RE = /(?:^|[^a-z0-9])(slowed\s*(?:\+|&|and|e|\/|\s)\s*(?:reverb|pitched)|reverb\s*(?:\+|&|and|e|\/)\s*slowed|sped\s*up|speed\s*up\s*(?:version|edit|remix)?|nightcore|8d\s*(?:audio|music|version|mix)?|bass\s*boosted|bassboosted|pitched\s*(?:down|up)|tiktok\s*(?:version|edit|remix)|1\s*hour\s*(?:loop|version)|10\s*hours?|pot[- ]?pourri|pout[- ]?pourri)(?:$|[^a-z0-9])/
const QUALIFIER_DERIVATIVE_EDIT_RE = /(?:^|[^a-z0-9])(slowed|reverb|sped\s*up|nightcore|8d|pitched\s*(?:down|up)|chipmunk|mashup|megamix|medley|pot[- ]?pourri|looped|bass\s*boosted|tiktok)(?:$|[^a-z0-9])/

// Unmistakable live / audience / crowd / commentary markers anywhere in title or album.
const AUDIENCE_EXPLICIT_RE = /(?:^|[^a-z0-9])(ao vivo|gravad[oa] ao vivo|gravacao ao vivo|gravacao do dvd|do dvd|no dvd|dvd oficial|dvd completo|clipe do dvd|video oficial do dvd|faixa do dvd|parte do dvd|com plateia|com publico|plateia cantando|publico cantando|galera cantando|multidao cantando|torcida cantando|palmas da plateia|no show|em show|show ao vivo|show completo|pocket show|acustico mtv|mtv ao vivo|luau mtv|mtv unplugged|unplugged|ministracao|espontaneo|pregacao|sermao|testemunho|culto ao vivo|conferencia ao vivo|oracao ao vivo|palavra ao vivo|louvor ao vivo|live at|live from|live in|live on|live @|live performance|live version|live concert|live recording|live session|live acoustic|live set|live show|live tour|live video|live audio|official live|live medley|live jam|live rip|live broadcast|live studio audience|in concert|concert version|concert film|concert recording|full concert|full show|full set|tiny desk|live lounge|vevo live|audiotree live|live on kexp|jools holland|later with jools|saturday night live|snl performance|jimmy fallon|jimmy kimmel|stephen colbert|graham norton|james corden|halftime show|crowd singing|audience singing|with crowd|with audience|crowd noise|crowd reaction|sing[- ]?along|fancam|fan cam|bootleg|soundboard|en vivo|en directo|grabado en vivo|sesion en vivo|desde el estadio|desde el auditorio|podcast|entrevista|interview|reagindo|reaction to|reacting to|reacao a|comentando|falando sobre|bastidores|behind the scenes|making of|soundcheck|passagem de som|rehearsal|ensaio|radio rip|dj talk|intro talk|audiobook)(?:$|[^a-z0-9])/

// Context-sensitive markers: only trigger inside qualifiers ((...), [...], {...}, or after - / | :)
// or inside the album field so legitimate song titles like "Live Forever", "O Show Tem Que Continuar",
// "Applause", or "Festival" are never falsely rejected.
const QUALIFIER_AUDIENCE_RE = /(?:^|[^a-z0-9])(live|dvd|show|concert|concierto|plateia|publico|aplausos|applause|palmas|clapping|cheering|crowd|audience|encore|fancam|bootleg|acustico (?:em|no|na|do|da|barzinho|buteco|boteco)|barzinho|buteco|boteco|churrasquinho|tardezinha|rock in rio|lollapalooza|glastonbury|coachella|woodstock|wembley|madison square garden|royal albert hall|red rocks|budokan|maracana|allianz parque|villa mix|festeja|garota vip|barretos|credicard hall|citibank hall|tom brasil|vivo rio|espaco das americas|espaco unimed|canecao|movistar arena|auditorio nacional|luna park|vina del mar|reading festival|bonnaroo|tomorrowland|ultra music festival|festival|estadio|stadium|arena|tour|turne|snl|kexp|bbc radio 1|npr music|react|reaction|reacao|speech|discurso|palestra|cortes|snippet|trecho|teaser|trailer|recorded at|filmed at|gravado em|gravado no|gravado na|phone recording|fan video)(?:$|[^a-z0-9])/

const ALBUM_AUDIENCE_RE = /(?:^|[^a-z0-9])(ao vivo|en vivo|en directo|dvd|unplugged|acustico mtv|in concert|concierto|buteco|boteco|churrasquinho|tardezinha|plateia|publico|aplausos|crowd|audience|tour|turne|festival|estadio|stadium|arena|rock in rio|lollapalooza|glastonbury|coachella|wembley|madison square garden|royal albert hall|maracana|allianz parque|villa mix|festeja|garota vip|barretos|tiny desk|live lounge|kexp|bootleg|soundboard|podcast|entrevista)(?:$|[^a-z0-9])/

const ALBUM_LIVE_RE = /(?:^|[\s(\[-])live(?:\s*(?:at|from|in|on|@|\d{2,4}|album|version|session|concert|recording|performance|ep|lp|set|show|tour|acoustic)|[\s)\]]*$)/

const CHANNEL_AUDIENCE_RE = /(?:^|[^a-z0-9])(npr music|tiny desk|kexp|bbc radio 1|audiotree|jam in the van|the tonight show|jimmy fallon|jimmy kimmel|late show|stephen colbert|saturday night live|mtv unplugged|vevo live|rock in rio|lollapalooza|podcast|podpah|flow podcast|cortes d[eao])(?:$|[^a-z0-9])/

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

/**
 * Filters out unwanted karaoke, backing-track, and vocal-removed variants while
 * allowing legitimate instrumental genres (Lo-fi, Clássica, Jazz, Eletrônica).
 */
export function isLikelyInstrumental(title: string, artist = '', genre = '', _id = ''): boolean {
  const normalized = normalizeText(`${title} ${artist}`)
  if (UNWANTED_INSTRUMENTAL_ALWAYS_RE.test(normalized)) return true
  if (genre && INSTRUMENTAL_OK.has(genre)) return false
  return UNWANTED_INSTRUMENTAL_VOCAL_GENRE_RE.test(normalized)
}

/**
 * Detects live performances, audience/crowd recordings, DVDs, sing-alongs,
 * reactions, podcasts, and spoken commentary while preserving studio songs
 * whose own titles contain words like "Live", "Show", "Applause", or "Festival".
 */
export function isLikelyLiveOrAudience(title: string, artist = '', album = ''): boolean {
  const normTitle = normalizeText(title || '')
  const normArtist = normalizeText(artist || '')
  const normAlbum = normalizeText(album || '')

  if (normTitle && AUDIENCE_EXPLICIT_RE.test(normTitle)) return true
  if (normArtist && CHANNEL_AUDIENCE_RE.test(normArtist)) return true

  if (normAlbum) {
    if (AUDIENCE_EXPLICIT_RE.test(normAlbum) || ALBUM_AUDIENCE_RE.test(normAlbum) || ALBUM_LIVE_RE.test(normAlbum)) {
      return true
    }
  }

  if (normTitle) {
    for (const qualifier of extractQualifiers(normTitle)) {
      if (QUALIFIER_AUDIENCE_RE.test(qualifier)) return true
    }
  }

  return false
}

const unwantedCache = new Map<string, boolean>()

/**
 * Detects fan/social derivative edits (slowed + reverb, sped up, nightcore, 8D,
 * bass boosted, medleys/pot-pourri) for auto-recommendations without blocking
 * legitimate studio songs whose titles happen to contain "Slow", "Speed", or "Reverb".
 */
export function isLikelyDerivativeEdit(title: string): boolean {
  const normTitle = normalizeText(title || '')
  if (!normTitle) return false
  if (DERIVATIVE_EDIT_EXPLICIT_RE.test(normTitle)) return true
  for (const qualifier of extractQualifiers(normTitle)) {
    if (QUALIFIER_DERIVATIVE_EDIT_RE.test(qualifier)) return true
  }
  return false
}

/** Unified quality gate: studio/pure music only (no karaoke/backing tracks, no crowd/live/talking). */
export function isUnwantedTrack(title: string, artist = '', genre = '', album = '', id = ''): boolean {
  const key = `${genre}\0${title}\0${artist}\0${album}`
  const cached = unwantedCache.get(key)
  if (cached !== undefined) return cached
  const result = isLikelyInstrumental(title, artist, genre, id) || isLikelyLiveOrAudience(title, artist, album)
  if (unwantedCache.size > 2000) unwantedCache.clear()
  unwantedCache.set(key, result)
  return result
}

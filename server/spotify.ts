import { ApiError, Lru } from './runtime.ts'

export type SpotifyPublicTrack = {
  title: string
  artist: string
  album?: string
  uri?: string
  durationSec?: number
}

export type SpotifyPublicPlaylist = {
  id: string
  name: string
  description?: string
  owner?: string
  tracks: SpotifyPublicTrack[]
  truncated?: boolean
}

const PLAYLIST_ID_RE = /^[A-Za-z0-9]{16,32}$/
const NEXT_DATA_RE = /<script\s+id="__NEXT_DATA__"\s+type="application\/json">([\s\S]*?)<\/script>/i
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36'
const cache = new Lru<SpotifyPublicPlaylist>()

export function parseSpotifyPlaylistId(input: string): string | null {
  const trimmed = (input || '').trim()
  if (!trimmed) return null
  if (PLAYLIST_ID_RE.test(trimmed)) return trimmed
  const uriMatch = /^spotify:playlist:([A-Za-z0-9]{16,32})$/i.exec(trimmed)
  if (uriMatch) return uriMatch[1]
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`)
    if (!/(^|\.)spotify\.com$/i.test(parsed.hostname)) return null
    const m = /\/(?:intl-[a-z-]+\/)?(?:embed\/)?playlist\/([A-Za-z0-9]{16,32})/i.exec(parsed.pathname)
    return m ? m[1] : null
  } catch {
    return null
  }
}

export function extractEmbedPlaylist(html: string, id: string): SpotifyPublicPlaylist {
  const match = NEXT_DATA_RE.exec(html)
  if (!match?.[1]) {
    throw new ApiError('spotify_unavailable', 'Não foi possível ler esta playlist do Spotify. Verifique se ela está pública.', 502)
  }
  let parsed: any
  try {
    parsed = JSON.parse(match[1])
  } catch {
    throw new ApiError('spotify_unavailable', 'Resposta inesperada do Spotify ao carregar a playlist.', 502)
  }

  const entity = parsed?.props?.pageProps?.state?.data?.entity
  if (!entity || typeof entity !== 'object') {
    throw new ApiError('spotify_not_found', 'Playlist não encontrada ou privada no Spotify.', 404)
  }

  const name = String(entity.name || entity.title || 'Playlist do Spotify').trim()
  const description = typeof entity.description === 'string' && entity.description.trim()
    ? entity.description.trim()
    : undefined
  const owner = typeof entity.subtitle === 'string' && entity.subtitle.trim()
    ? entity.subtitle.trim()
    : undefined
  const rawList = Array.isArray(entity.trackList) ? entity.trackList : []
  const tracks: SpotifyPublicTrack[] = []
  const seen = new Set<string>()

  for (const item of rawList) {
    const title = typeof item?.title === 'string' ? item.title.trim() : ''
    const artist = typeof item?.subtitle === 'string' ? item.subtitle.replace(/\u00a0/g, ' ').trim() : ''
    if (!title || !artist) continue
    const uri = typeof item?.uri === 'string' && item.uri.startsWith('spotify:track:') ? item.uri : undefined
    const dedup = uri || `${artist.toLowerCase()}::${title.toLowerCase()}`
    if (seen.has(dedup)) continue
    seen.add(dedup)
    const durationMs = typeof item?.duration === 'number' && Number.isFinite(item.duration) && item.duration > 0 ? item.duration : 0
    tracks.push({
      title,
      artist,
      uri,
      durationSec: durationMs ? Math.round(durationMs / 1000) : undefined,
    })
  }

  if (!tracks.length) {
    throw new ApiError('spotify_empty', 'A playlist do Spotify está vazia ou não tem faixas acessíveis.', 404)
  }

  // Spotify's public embed returns up to 100 tracks per playlist.
  return { id, name, description, owner, tracks, truncated: tracks.length >= 100 }
}

export async function fetchPublicSpotifyPlaylist(input: string): Promise<SpotifyPublicPlaylist> {
  const id = parseSpotifyPlaylistId(input)
  if (!id) {
    throw new ApiError('invalid_input', 'Link de playlist do Spotify inválido. Use um link como https://open.spotify.com/playlist/...', 400)
  }
  const hit = cache.get(id)
  if (hit) return hit

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const response = await fetch(`https://open.spotify.com/embed/playlist/${id}`, {
      signal: controller.signal,
      headers: {
        'user-agent': UA,
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8',
      },
    })
    if (response.status === 404) {
      throw new ApiError('spotify_not_found', 'Playlist não encontrada ou privada no Spotify.', 404)
    }
    if (!response.ok) {
      throw new ApiError('spotify_unavailable', `O Spotify retornou HTTP ${response.status}. Tente novamente.`, 502)
    }
    const html = await response.text()
    const playlist = extractEmbedPlaylist(html, id)
    cache.set(id, playlist, Date.now() + 15 * 60_000)
    return playlist
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('spotify_network', 'Não foi possível acessar o Spotify. Verifique sua conexão.', 503)
  } finally {
    clearTimeout(timer)
  }
}

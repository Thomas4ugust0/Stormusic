const INSTRUMENTAL_OK = new Set(['lofi', 'classica', 'jazz', 'eletronica'])

/**
 * Filters out unwanted karaoke, backing-track, and vocal-removed variants while
 * allowing legitimate instrumental genres (Lo-fi, Clássica, Jazz, Eletrônica).
 */
export function isLikelyInstrumental(title: string, artist = '', genre = '', _id = ''): boolean {
  const normalized = `${title} ${artist}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  if (/(?:^|[^a-z])(karaoke|backing track|playback|no vocals?|without vocals?|sem (?:voz|vocal)|minus one|beat only)(?:$|[^a-z])/.test(normalized)) {
    return true
  }
  if (genre && INSTRUMENTAL_OK.has(genre)) return false
  return /(?:^|[^a-z])(instrumental version|versao instrumental|instrumental cover|karaoke version)(?:$|[^a-z])/.test(normalized)
}

/** Shared, persistent policy for automatic plans, queues and offline copies. */
export const DAY_MS = 86400000
export const REPEAT_DAYS_KEY = 'ytm.repeatDays'
export const REPEAT_ENABLED_KEY = 'ytm.repeatEnabled'
const REMOVED_KEY = 'ytm.removedDownloads'
const UNPLAYABLE_KEY = 'ytm.unplayable.v2'
const UNPLAYABLE_TTL_MS = 7 * DAY_MS
export function normalizeRepeatDays(value: unknown): number {
  const days = Number(value)
  return Number.isInteger(days) && days >= 0 && days <= 10 ? days : 1
}
export function normalizeRepeatInterval(value: unknown): number {
  const days = Number(value)
  return Number.isInteger(days) && days >= 1 && days <= 10 ? days : 1
}
export function isRepeatLimitEnabled(): boolean {
  try { return localStorage.getItem(REPEAT_ENABLED_KEY) !== '0' } catch { return true }
}
export function setRepeatLimitEnabled(enabled: boolean) {
  localStorage.setItem(REPEAT_ENABLED_KEY, enabled ? '1' : '0')
}
export function getRepeatIntervalDays(): number {
  try { return normalizeRepeatInterval(localStorage.getItem(REPEAT_DAYS_KEY)) } catch { return 1 }
}
export function getRepeatDays(): number {
  if (!isRepeatLimitEnabled()) return 0
  return getRepeatIntervalDays()
}
export function setRepeatDays(days: number) {
  if (days === 0) { setRepeatLimitEnabled(false); return }
  localStorage.setItem(REPEAT_DAYS_KEY, String(normalizeRepeatInterval(days)))
}
export function removedDownloads(): string[] {
  try { const ids = JSON.parse(localStorage.getItem(REMOVED_KEY) || '[]'); return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [] } catch { return [] }
}
export const isDownloadRemoved = (id: string) => removedDownloads().includes(id)
export function rememberRemovedDownloads(ids: string[]) {
  localStorage.setItem(REMOVED_KEY, JSON.stringify([...new Set([...removedDownloads(), ...ids])]))
}
export function recentIds(events: { y: string; k: string; at: number }[], now: number, days = getRepeatDays()) {
  const windowDays = normalizeRepeatDays(days)
  if (windowDays <= 0) return new Set<string>()
  return new Set(events.filter(e => e.at <= now && now - e.at < windowDays * DAY_MS && ['listen', 'skip'].includes(e.k)).map(e => e.y))
}
export function dislikedIds(events: { y: string; k: string }[]) {
  const ids = new Set<string>()
  for (const e of events) {
    if (e.k === 'dislike') ids.add(e.y)
    else if (e.k === 'like' || e.k === 'unlike') ids.delete(e.y)
  }
  return ids
}

function loadUnplayableMap(now = Date.now()): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(UNPLAYABLE_KEY) || '{}') as Record<string, unknown>
    if (!raw || typeof raw !== 'object') return {}
    const active: Record<string, number> = {}
    for (const [id, at] of Object.entries(raw)) {
      if (typeof at === 'number' && now - at < UNPLAYABLE_TTL_MS) active[id] = at
    }
    return active
  } catch {
    return {}
  }
}

export function unplayableIds(now = Date.now()): Set<string> {
  return new Set(Object.keys(loadUnplayableMap(now)))
}

export const isUnplayable = (id: string, now = Date.now()) => unplayableIds(now).has(id)

export function markUnplayable(id: string, now = Date.now()) {
  if (!id) return
  markUnplayableBatch([id], now)
}

export function markUnplayableBatch(ids: string[], now = Date.now()): string[] {
  const valid = [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0))]
  if (!valid.length) return []
  try {
    const map = loadUnplayableMap(now)
    const added: string[] = []
    for (const id of valid) {
      if (!(id in map)) added.push(id)
      map[id] = now
    }
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 500)
    localStorage.setItem(UNPLAYABLE_KEY, JSON.stringify(Object.fromEntries(entries)))
    return added
  } catch { /* ignore storage quota errors */ return [] }
}

/** True only for track-specific failures (not temporary offline/network/rate-limit errors). */
export function isPermanentTrackFailure(message: string): boolean {
  const text = (message || '').toLowerCase()
  if (!text) return false
  if (/recusou esta conex|verifique a conex|sem conex|não respondeu|timeout|429|403|limite de armazenamento|interrompido|servidor parado/.test(text)) {
    return false
  }
  return /indisponível|ao vivo|plateia|público|publico|audience_not_supported|não retornou|inválido|removida|privada|restrição de idade|copyright|404|private|unavailable|track_unavailable|live_not_supported|video_private|video_age_restricted|format/.test(text)
}

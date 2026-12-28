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
let cachedRemovedRaw: string | null | undefined = undefined
let cachedRemovedList: string[] = []
let cachedRemovedSet = new Set<string>()

function readRemovedCache(): { list: string[]; set: Set<string> } {
  try {
    const raw = localStorage.getItem(REMOVED_KEY)
    if (raw === cachedRemovedRaw) return { list: cachedRemovedList, set: cachedRemovedSet }
    const parsed = raw ? JSON.parse(raw) : []
    const list = Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
    cachedRemovedRaw = raw
    cachedRemovedList = list
    cachedRemovedSet = new Set(list)
    return { list, set: cachedRemovedSet }
  } catch {
    return { list: [], set: new Set() }
  }
}

export function removedDownloads(): string[] {
  return readRemovedCache().list
}
export function removedDownloadSet(): Set<string> {
  return readRemovedCache().set
}
export const isDownloadRemoved = (id: string) => readRemovedCache().set.has(id)
export function rememberRemovedDownloads(ids: string[]) {
  const next = [...new Set([...removedDownloads(), ...ids])]
  const serialized = JSON.stringify(next)
  localStorage.setItem(REMOVED_KEY, serialized)
  cachedRemovedRaw = serialized
  cachedRemovedList = next
  cachedRemovedSet = new Set(next)
}
export function recentIds(events: { y: string; k: string; at: number }[], now: number, days = getRepeatDays()) {
  const windowDays = normalizeRepeatDays(days)
  if (windowDays <= 0) return new Set<string>()
  const cutoff = now - windowDays * DAY_MS
  const out = new Set<string>()
  for (let i = 0; i < events.length; i++) {
    const e = events[i]
    if (e.at <= now && e.at > cutoff && (e.k === 'listen' || e.k === 'skip')) out.add(e.y)
  }
  return out
}
export function dislikedIds(events: { y: string; k: string }[]) {
  const ids = new Set<string>()
  for (let i = 0; i < events.length; i++) {
    const e = events[i]
    if (e.k === 'dislike') ids.add(e.y)
    else if (e.k === 'like' || e.k === 'unlike') ids.delete(e.y)
  }
  return ids
}

let cachedUnplayableRaw: string | null | undefined = undefined
let cachedUnplayableParsed: Record<string, number> = {}

function readUnplayableRawMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(UNPLAYABLE_KEY)
    if (raw === cachedUnplayableRaw) return cachedUnplayableParsed
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null
    const clean: Record<string, number> = {}
    if (parsed && typeof parsed === 'object') {
      for (const [id, at] of Object.entries(parsed)) {
        if (typeof at === 'number') clean[id] = at
      }
    }
    cachedUnplayableRaw = raw
    cachedUnplayableParsed = clean
    return clean
  } catch {
    return {}
  }
}

function loadUnplayableMap(now = Date.now()): Record<string, number> {
  const rawMap = readUnplayableRawMap()
  const active: Record<string, number> = {}
  for (const [id, at] of Object.entries(rawMap)) {
    if (now - at < UNPLAYABLE_TTL_MS) active[id] = at
  }
  return active
}

export function unplayableIds(now = Date.now()): Set<string> {
  const rawMap = readUnplayableRawMap()
  const out = new Set<string>()
  for (const [id, at] of Object.entries(rawMap)) {
    if (now - at < UNPLAYABLE_TTL_MS) out.add(id)
  }
  return out
}

export const isUnplayable = (id: string, now = Date.now()) => {
  const at = readUnplayableRawMap()[id]
  return at !== undefined && now - at < UNPLAYABLE_TTL_MS
}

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
    const nextMap = Object.fromEntries(entries)
    const serialized = JSON.stringify(nextMap)
    localStorage.setItem(UNPLAYABLE_KEY, serialized)
    cachedUnplayableRaw = serialized
    cachedUnplayableParsed = nextMap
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

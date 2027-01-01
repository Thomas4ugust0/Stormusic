import { GENRES } from './data.ts'

const keys = ['ytm.profile', 'ytm.fb', 'ytm.taste'] as const
type Values = Record<typeof keys[number], string>
const object = (x: any) => x && typeof x === 'object' && !Array.isArray(x)
const strings = (x: any) => Array.isArray(x) && x.length <= 10000 && x.every(v => typeof v === 'string' && v.length <= 1000)
const stamp = (x: any) => typeof x === 'number' && Number.isFinite(x) && x >= 0
const id = (x: string) => /^[A-Za-z0-9_-]{11}$/.test(x)

export function readProfileTransfer(raw: string): Values {
  if (raw.length > 8 * 1024 * 1024) throw new Error('Código grande demais.')
  let envelope: any
  try { envelope = JSON.parse(raw) } catch { throw new Error('Código inválido ou incompleto.') }
  if (envelope?.version !== 1 || envelope.kind !== 'stormusic-profile' || !object(envelope.values)
    || Object.keys(envelope.values).length !== keys.length) throw new Error('Este código não é uma transferência de perfil Stormusic.')
  const values = envelope.values
  try {
    if (keys.some(k => typeof values[k] !== 'string')) throw new Error()
    const p = JSON.parse(values['ytm.profile']), f = JSON.parse(values['ytm.fb']), t = JSON.parse(values['ytm.taste'])
    if (!object(p) || !strings(p.genres) || !p.genres.length || !strings(p.subs) || !strings(p.artists)
      || p.genres.some((g: string) => !GENRES.some(known => known.id === g))) throw new Error()
    if (!object(f) || !['liked', 'disliked', 'played'].every(k => strings(f[k]))) throw new Error()
    if (!object(t) || !Array.isArray(t.ev) || t.ev.length > 10000 || !object(t.meta)) throw new Error()
    if (t.ev.some((e: any) => !object(e) || typeof e.y !== 'string' || !id(e.y)
      || !['listen', 'skip', 'like', 'dislike', 'unlike'].includes(e.k) || !stamp(e.at))) throw new Error()
    for (const [key, m] of Object.entries(t.meta) as [string, any][]) {
      if (!id(key) || !object(m) || !['title', 'artist', 'sub'].every(k => typeof m[k] === 'string' && m[k].length <= 1000) || !stamp(m.dur)) throw new Error()
    }
    if (t.playedAt !== undefined && (!object(t.playedAt) || Object.entries(t.playedAt).some(([key, at]) => !id(key) || !stamp(at)))) throw new Error()
  } catch { throw new Error('Perfil, curtidas ou histórico inválidos. Gere o código novamente no app de origem.') }
  return Object.fromEntries(keys.map(k => [k, values[k]])) as Values
}

function cleanStringList(raw: unknown, maxLen = 10000): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const v of raw) {
    if (typeof v !== 'string') continue
    out.push(v.slice(0, 1000))
    if (out.length >= maxLen) break
  }
  return out
}

function sanitizeExportValues(storage: Storage): Values {
  // 1. Sanitize profile
  let rawProfile: any = null
  try { rawProfile = JSON.parse(storage.getItem('ytm.profile') || 'null') } catch { rawProfile = null }
  if (!object(rawProfile)) {
    throw new Error('Nenhum perfil configurado para exportar ainda.')
  }
  const knownGenreIds = new Set(GENRES.map(g => g.id))
  const validGenres = cleanStringList(rawProfile.genres).filter(g => knownGenreIds.has(g))
  const profileObj = {
    genres: validGenres.length ? validGenres : ['pop'],
    subs: cleanStringList(rawProfile.subs),
    artists: cleanStringList(rawProfile.artists),
  }

  // 2. Sanitize feedback
  let rawFb: any = {}
  try { rawFb = JSON.parse(storage.getItem('ytm.fb') || '{}') } catch { rawFb = {} }
  const fbObj = {
    liked: cleanStringList(rawFb?.liked),
    disliked: cleanStringList(rawFb?.disliked),
    played: cleanStringList(rawFb?.played),
  }

  // 3. Sanitize taste events, metadata, and playedAt
  let rawTaste: any = {}
  try { rawTaste = JSON.parse(storage.getItem('ytm.taste') || '{}') } catch { rawTaste = {} }
  const validKinds = new Set(['listen', 'skip', 'like', 'dislike', 'unlike'])
  const rawEvents = Array.isArray(rawTaste?.ev) ? rawTaste.ev : []
  const cleanEvents: { y: string; k: string; at: number }[] = []
  for (const e of rawEvents) {
    if (!object(e) || typeof e.y !== 'string' || !id(e.y) || !validKinds.has(e.k)) continue
    const at = typeof e.at === 'number' && Number.isFinite(e.at) && e.at >= 0 ? e.at : 0
    cleanEvents.push({ y: e.y, k: e.k, at })
  }
  let ev = cleanEvents
  if (ev.length > 10000) {
    const latestVoteIdx = new Map<string, number>()
    for (let i = 0; i < ev.length; i++) {
      if (ev[i].k === 'like' || ev[i].k === 'dislike' || ev[i].k === 'unlike') latestVoteIdx.set(ev[i].y, i)
    }
    const pinned = new Set(latestVoteIdx.values())
    const cutoff = ev.length - 10000
    ev = ev.filter((_, i) => i >= cutoff || pinned.has(i)).slice(-10000)
  }

  const cleanMeta: Record<string, { title: string; artist: string; sub: string; dur: number; genre?: string }> = {}
  if (object(rawTaste?.meta)) {
    for (const [key, m] of Object.entries(rawTaste.meta) as [string, any][]) {
      if (!id(key) || !object(m)) continue
      const entry: { title: string; artist: string; sub: string; dur: number; genre?: string } = {
        title: typeof m.title === 'string' ? m.title.slice(0, 1000) : '',
        artist: typeof m.artist === 'string' ? m.artist.slice(0, 1000) : '',
        sub: typeof m.sub === 'string' ? m.sub.slice(0, 1000) : '',
        dur: typeof m.dur === 'number' && Number.isFinite(m.dur) && m.dur >= 0 ? m.dur : 0,
      }
      if (typeof m.genre === 'string' && m.genre.length <= 100) entry.genre = m.genre
      cleanMeta[key] = entry
    }
  }

  const tasteObj: Record<string, unknown> = { ev, meta: cleanMeta }
  if (object(rawTaste?.playedAt)) {
    const cleanPlayedAt: Record<string, number> = {}
    for (const [key, at] of Object.entries(rawTaste.playedAt)) {
      if (id(key) && typeof at === 'number' && Number.isFinite(at) && at >= 0) {
        cleanPlayedAt[key] = at
      }
    }
    tasteObj.playedAt = cleanPlayedAt
  }

  return {
    'ytm.profile': JSON.stringify(profileObj),
    'ytm.fb': JSON.stringify(fbObj),
    'ytm.taste': JSON.stringify(tasteObj),
  }
}

export function exportProfile(storage: Storage = localStorage) {
  const rawValues = Object.fromEntries(keys.map(k => [k, storage.getItem(k) ?? (k === 'ytm.fb' ? '{"liked":[],"disliked":[],"played":[]}' : k === 'ytm.taste' ? '{"ev":[],"meta":{}}' : 'null')]))
  const rawCode = JSON.stringify({ version: 1, kind: 'stormusic-profile', values: rawValues })
  try {
    readProfileTransfer(rawCode)
    return rawCode
  } catch {
    const sanitizedValues = sanitizeExportValues(storage)
    const cleanCode = JSON.stringify({ version: 1, kind: 'stormusic-profile', values: sanitizedValues })
    readProfileTransfer(cleanCode)
    return cleanCode
  }
}

export function importProfile(raw: string, storage: Storage = localStorage) {
  const values = readProfileTransfer(raw)
  const affected = [...keys, 'ytm.backup', 'ytm.supermix', 'ytm.dailyPlan']
  const before = new Map(affected.map(k => [k, storage.getItem(k)]))
  try {
    storage.setItem('ytm.backup', JSON.stringify({ version: 1, at: Date.now(), values: Object.fromEntries(keys.map(k => [k, before.get(k)])) }))
    for (const k of keys) storage.setItem(k, values[k])
    storage.removeItem('ytm.supermix'); storage.removeItem('ytm.dailyPlan')
  } catch (error) {
    for (const [k, v] of before) { if (v === null) storage.removeItem(k); else storage.setItem(k, v!) }
    throw error
  }
}

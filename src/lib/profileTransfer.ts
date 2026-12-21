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

export function exportProfile(storage: Storage = localStorage) {
  const values = Object.fromEntries(keys.map(k => [k, storage.getItem(k) ?? (k === 'ytm.fb' ? '{"liked":[],"disliked":[],"played":[]}' : k === 'ytm.taste' ? '{"ev":[],"meta":{}}' : 'null')]))
  const code = JSON.stringify({ version: 1, kind: 'stormusic-profile', values })
  readProfileTransfer(code)
  return code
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

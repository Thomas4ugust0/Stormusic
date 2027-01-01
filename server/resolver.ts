import { AsyncResource } from 'node:async_hooks'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ApiError, extract, videoId } from './runtime.ts'
import { noteCache, noteExtraction } from './metrics.ts'
import { isAudienceTrackInfo } from './music.ts'

export type Purpose = 'play' | 'prefetch' | 'download'
export type Resolved = {
  url: string
  headers?: Record<string, string>
  duration: number
  source: string
  mime: string
  bitrate: number
  codec?: string
  sampleRate?: number
  loudnessDb?: number | null
  expires: number
}
function codecLabel(acodec: unknown, ext: unknown): string {
  const raw = String(acodec || '').toLowerCase()
  if (raw.includes('opus')) return 'Opus'
  if (raw.includes('mp4a') || raw.includes('aac')) return 'AAC'
  if (raw.includes('vorbis')) return 'Vorbis'
  if (raw.includes('flac')) return 'FLAC'
  return String(ext || '').toLowerCase() === 'webm' ? 'Opus' : 'AAC'
}
type Job = { id: string; priority: number; run: () => Promise<void> }
const UNPLAYABLE_TTL_MS = 7 * 86400_000
const PERMANENT_CODES = new Set(['track_unavailable', 'live_not_supported', 'audience_not_supported', 'video_private', 'video_age_restricted'])
export function createResolver(options: { workerFactory?: () => ChildProcessWithoutNullStreams; timeoutMs?: number; clock?: () => number } = {}) {
const clock = options.clock || Date.now
const priorities = { play: 0, prefetch: 1, download: 2 }
const cache = new Map<string, Resolved>()
const unplayable = new Map<string, number>()
const pending = new Map<string, Promise<Resolved>>()
const queue: Job[] = []
const attempts: number[] = []
let busy = false, serial = 0, recycle = false
let worker: ChildProcessWithoutNullStreams | undefined
let answer: { id: number; done: (value: any) => void; fail: (error: Error) => void } | undefined
let buffer = ''
const failure = () => new ApiError('extractor_outdated', 'Atualize o yt-dlp no painel Motor local.', 503, true)
function isUnplayable(id: string) {
  const at = unplayable.get(id)
  if (at === undefined) return false
  if (clock() - at >= UNPLAYABLE_TTL_MS) { unplayable.delete(id); return false }
  return true
}
function markUnplayable(id: string) {
  if (!videoId.test(id)) return
  unplayable.delete(id); unplayable.set(id, clock()); cache.delete(id)
  if (unplayable.size > 500) unplayable.delete(unplayable.keys().next().value!)
}
function unplayableIds() {
  const now = clock(), ids: string[] = []
  for (const [id, at] of unplayable) {
    if (now - at >= UNPLAYABLE_TTL_MS) unplayable.delete(id)
    else ids.push(id)
  }
  return ids
}
function boot() {
  if (worker) return worker
  const child = options.workerFactory ? options.workerFactory() : spawn(process.env.RELAY_PYTHON || 'python', [fileURLToPath(new URL('./ytdlp_worker.py', import.meta.url))], {
    windowsHide: true, stdio: 'pipe', env: { ...process.env, STORMUSIC_NODE: process.execPath },
  })
  worker = child; buffer = ''
  const died = () => { if (worker !== child) return; worker = undefined; const a = answer; answer = undefined; a?.fail(failure()) }
  child.on('error', died); child.on('exit', died)
  child.stdin.on('error', died)
  child.stderr.on('data', () => {})
  child.stdout.on('data', chunk => {
    buffer += chunk.toString()
    if (buffer.length > 256 * 1024) { died(); child.kill(); return }
    let end: number
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
      try { const value = JSON.parse(line); if (value.id === answer?.id) { const a = answer; answer = undefined; a?.done(value) } }
      catch { died(); child.kill() }
    }
  })
  return child
}
function request(id: string, fast: boolean): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = boot(), requestId = ++serial
    const timer = setTimeout(() => { answer = undefined; if (worker === child) worker = undefined; child.kill(); reject(new ApiError('extract_timeout', 'Resolução demorou demais. Tente novamente.', 504, true)) }, options.timeoutMs ?? 12000)
    answer = { id: requestId, done: value => {
      clearTimeout(timer)
      if (!value.error) { resolve(value.result); return }
      const permanent = PERMANENT_CODES.has(value.error)
      const message = value.error === 'source_blocked'
        ? 'O YouTube recusou a extração. O lote fará uma pausa.'
        : value.error === 'live_not_supported'
          ? 'Transmissões ao vivo não são suportadas.'
          : value.error === 'audience_not_supported'
            ? 'Faixa ao vivo ou com plateia ignorada.'
            : value.error === 'track_unavailable'
              ? 'Faixa indisponível.'
              : 'Não foi possível resolver esta faixa.'
      reject(new ApiError(value.error, message, permanent ? 404 : 502, !permanent))
    }, fail: error => { clearTimeout(timer); reject(error) } }
    child.stdin.write(JSON.stringify({ id: requestId, video: id, fast }) + '\n')
  })
}
async function drain() {
  if (busy) return
  busy = true
  try { while (queue.length) { queue.sort((a, b) => a.priority - b.priority); await queue.shift()!.run() } }
  finally { busy = false }
}
function recycleWorker() { const child = worker; worker = undefined; recycle = false; child?.kill() }
function resetResolver() { cache.clear(); unplayable.clear(); recycle = true; if (!busy) recycleWorker() }
function invalidateResolved(id: string) {
  const hit = cache.get(id)
  if (hit) hit.expires = 0
}
function extractAudio(id: string, fast: boolean, purpose: Purpose) {
  if (process.env.RELAY_RESOLVER !== 'spawn') return request(id, fast)
  const options = fast ? ['--extractor-args', 'youtube:player_client=visionos;skip=dash,hls;player_skip=initial_data'] : []
  const format = fast
    ? 'bestaudio[protocol=https][acodec^=opus][format_id!*=drc][format_note!*=DRC]/bestaudio[protocol=https][ext=webm][format_id!*=drc][format_note!*=DRC]/bestaudio[protocol=https][ext=m4a][format_id!*=drc][format_note!*=DRC]/bestaudio[protocol=https][ext~="^(webm|m4a)$"]'
    : 'bestaudio[acodec^=opus][format_id!*=drc][format_note!*=DRC]/bestaudio[ext=webm][format_id!*=drc][format_note!*=DRC]/bestaudio[ext=m4a][format_id!*=drc][format_note!*=DRC]/bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio'
  return extract(['-j', '--no-playlist', ...options, '-f', format, '--', 'https://www.youtube.com/watch?v=' + id], purpose === 'play')
}
function resolveTrack(id: string, purpose: Purpose = 'play'): Promise<Resolved> {
  if (!videoId.test(id)) return Promise.reject(new ApiError('invalid_input', 'ID inválido.', 400))
  if (isUnplayable(id)) return Promise.reject(new ApiError('track_unavailable', 'Faixa indisponível.', 404, false))
  const hit = cache.get(id)
  if (hit && hit.expires > clock()) { cache.delete(id); cache.set(id, hit); noteCache('hit'); return Promise.resolve(hit) }
  if (pending.has(id)) { const job = queue.find(j => j.id === id); if (job) job.priority = Math.min(job.priority, priorities[purpose]); noteCache('shared'); return pending.get(id)! }
  if (queue.length >= 120) return Promise.reject(new ApiError('rate_limited', 'Fila cheia. Tente mais tarde.', 429, true))
  noteCache('miss')
  const queued = performance.now()
  const promise = new Promise<Resolved>((resolve, reject) => {
    queue.push({ id, priority: priorities[purpose], run: AsyncResource.bind(async () => {
      const start = performance.now(); let code: string | null = null
      try {
        const now = clock(); while (attempts.length && attempts[0] < now - 3600000) attempts.shift()
        if (attempts.length >= (Number(process.env.RELAY_MAX_RESOLVES_PER_HOUR) || 120)) throw new ApiError('rate_limited', 'Limite de extrações atingido. Tente mais tarde.', 429, true)
        attempts.push(now)
        const fast = hit?.expires !== 0
        let j
        try { j = await extractAudio(id, fast, purpose) }
        catch (error) {
          if (!fast || !(error instanceof ApiError) || !['format_unavailable', 'source_blocked'].includes(error.code)) throw error
          if (purpose === 'prefetch' && error.code === 'source_blocked') throw error
          j = await extractAudio(id, false, purpose)
        }
        if (j.is_live || j.was_live || ['is_live', 'is_upcoming', 'was_live', 'post_live'].includes(j.live_status)) throw new ApiError('live_not_supported', 'Transmissões ao vivo não são suportadas.', 404, false)
        if (isAudienceTrackInfo(j)) throw new ApiError('audience_not_supported', 'Faixa ao vivo ou com plateia ignorada.', 404, false)
        const url = new URL(j.url)
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw failure()
        const expires = Math.min(clock() + 5 * 3600000, (Number(url.searchParams.get('expire')) * 1000 || Infinity) - 60000)
        const mime = j.ext === 'webm' ? 'audio/webm' : j.ext === 'ogg' || j.ext === 'opus' ? 'audio/ogg' : 'audio/mp4'
        const codec = codecLabel(j.acodec, j.ext)
        const bitrate = Math.round(((j.abr || j.tbr || 0) as number) * 1000)
        const sampleRate = Number(j.asr) > 0 ? Math.round(Number(j.asr)) : (codec === 'Opus' ? 48000 : 44100)
        const loudnessDb = typeof j.loudness_db === 'number' && Number.isFinite(j.loudness_db) ? j.loudness_db : null
        const value: Resolved = {
          url: url.href,
          headers: j.http_headers,
          duration: Number(j.duration) || 0,
          source: 'yt-dlp local',
          mime,
          bitrate,
          codec,
          sampleRate,
          loudnessDb,
          expires,
        }
        cache.delete(id); cache.set(id, value)
        if (cache.size > 300) cache.delete(cache.keys().next().value!)
        resolve(value)
      } catch (error) {
        const mapped = error instanceof ApiError ? error : failure()
        code = mapped.code
        if (PERMANENT_CODES.has(code)) markUnplayable(id)
        reject(mapped)
      }
      finally { if (process.env.RELAY_RESOLVER !== 'spawn') noteExtraction(start - queued, performance.now() - start, code); pending.delete(id); if (recycle) recycleWorker() }
    }) })
  })
  pending.set(id, promise); void drain(); return promise
}

return { resolveTrack, invalidateResolved, resetResolver, isUnplayable, markUnplayable, unplayableIds }
}
export const { resolveTrack, invalidateResolved, resetResolver, isUnplayable, markUnplayable, unplayableIds } = createResolver()

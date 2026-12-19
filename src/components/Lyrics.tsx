import { useEffect, useState } from 'react'
import type { Track } from '../lib/data'

type Result = { plainLyrics?: string | null; instrumental?: boolean }
const cache = new Map<string, Result>()

export default function Lyrics({ track }: { track: Track }) {
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let disposed = false
    setResult(null); setError('')
    const saved = cache.get(track.ytId)
    if (saved) { setResult(saved); return }
    const timeout = setTimeout(() => controller.abort(), 12000)
    const params = new URLSearchParams({ artist_name: track.artist, track_name: track.title })
    void fetch(`https://lrclib.net/api/get?${params}`, { signal: controller.signal }).then(async response => {
      if (response.status === 404) return {} as Result
      if (!response.ok) throw new Error('Serviço de letras indisponível.')
      const data = await response.json()
      return { plainLyrics: typeof data.plainLyrics === 'string' ? data.plainLyrics : null, instrumental: data.instrumental === true } as Result
    }).then(data => {
      if (disposed) return
      cache.set(track.ytId, data); setResult(data)
    }).catch(() => {
      if (!disposed) setError(navigator.onLine ? 'Não foi possível carregar a letra. Tente novamente.' : 'Conecte-se à internet para buscar esta letra.')
    }).finally(() => clearTimeout(timeout))
    return () => { disposed = true; clearTimeout(timeout); controller.abort() }
  }, [track.ytId, track.title, track.artist, attempt])

  return (
    <section className="py-5" aria-label="Letra da música">
      <div className="mb-5">
        <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-white">{track.title}</h2>
        <p className="text-[13px] text-white/55 mt-0.5">{track.artist}</p>
      </div>
      {error ? (
        <div role="status" className="rounded-2xl bg-white/[0.05] p-5">
          <p className="text-[14px] text-white/70">{error}</p>
          <button
            className="pressable mt-4 h-10 rounded-full bg-white text-[#0a0a0c] px-5 text-[14px] font-semibold"
            onClick={() => setAttempt(n => n + 1)}
          >
            Tentar novamente
          </button>
        </div>
      ) : !result ? (
        <div role="status" className="space-y-3 py-2">
          <p className="text-[14px] text-white/60">Buscando letra…</p>
          <div className="space-y-2.5 pt-2">
            <div className="h-4 w-3/4 rounded-full bg-white/[0.08]" />
            <div className="h-4 w-1/2 rounded-full bg-white/[0.06]" />
            <div className="h-4 w-5/6 rounded-full bg-white/[0.06]" />
            <div className="h-4 w-2/3 rounded-full bg-white/[0.05]" />
          </div>
        </div>
      ) : result.plainLyrics ? (
        <>
          <p className="whitespace-pre-wrap text-[20px] font-semibold leading-[1.6] tracking-[-0.015em] text-white/92">
            {result.plainLyrics}
          </p>
          <a
            href="https://lrclib.net"
            target="_blank"
            rel="noreferrer"
            className="inline-block mt-8 text-[12px] text-white/45 hover:text-white/75 underline underline-offset-4 transition"
          >
            Letras por LRCLIB
          </a>
        </>
      ) : (
        <p role="status" className="rounded-2xl bg-white/[0.05] p-5 text-[14px] text-white/65">
          {result.instrumental ? 'Esta versão está identificada como instrumental.' : 'Nenhuma letra encontrada para esta versão.'}
        </p>
      )}
    </section>
  )
}

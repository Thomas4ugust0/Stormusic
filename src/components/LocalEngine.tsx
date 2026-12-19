import { useEffect, useState } from 'react'
import { getMode, localRequest, resolveAudio, setMode } from '../lib/stream'

type Health = { status: string; js_runtime: string; ytdlp_version: string | null; state: 'idle' | 'running' | 'ok' | 'failed'; updated_at: number | null; message: string; app_version?: string }
export default function LocalEngine() {
  const [health, setHealth] = useState<Health | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [mode, updateMode] = useState(getMode)
  const check = async () => {
    try { const h = await (await localRequest('/health', {}, 15000)).json(); setHealth(h); setError(''); return h as Health }
    catch (e) { setError(String(e instanceof Error ? e.message : e)); return null }
  }
  useEffect(() => { void check() }, [])
  useEffect(() => {
    if (health?.state !== 'running' || busy) return
    const timer = setInterval(() => void check(), 2000)
    return () => clearInterval(timer)
  }, [health?.state, busy])
  const update = async (target: 'app' | 'ytdlp') => {
    if (target === 'app' && !confirm('Atualizar o Stormusic? A reprodução será interrompida e o app será recarregado.')) return
    setBusy(true); setError('')
    const old = health?.ytdlp_version
    try {
      await localRequest('/api/admin/update-' + target, { method: 'POST', headers: { 'X-Stormusic': '1' } }, 15000)
      setMessage('Atualização em andamento…')
      const deadline = Date.now() + 660000
      let restartDeadline = 0
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000))
        const h = await check()
        if (!h) {
          if (target === 'app') { restartDeadline ||= Date.now() + 30000; if (Date.now() > restartDeadline) throw new Error('Servidor não voltou. Toque no atalho Stormusic e tente novamente.') }
          continue
        }
        if (h.state === 'failed') throw new Error(h.message)
        if (h.state === 'running') continue
        if (target === 'app') {
          await new Promise((r) => setTimeout(r, 2000))
          const ready = await check(); if (!ready) continue
          const registration = await navigator.serviceWorker?.getRegistration()
          await registration?.update()
          const worker = registration?.installing || registration?.waiting
          if (worker && worker.state !== 'activated') await new Promise<void>((resolve, reject) => {
            const finish = () => {
              if (worker.state === 'activated') { clearTimeout(timer); worker.removeEventListener('statechange', finish); resolve() }
              else if (worker.state === 'redundant') { clearTimeout(timer); worker.removeEventListener('statechange', finish); reject(new Error('Falha ao instalar a nova interface. Feche e abra o app.')) }
            }
            const timer = setTimeout(() => { worker.removeEventListener('statechange', finish); reject(new Error('A nova interface ainda está sendo instalada. Feche e abra o app.')) }, 15000)
            worker.addEventListener('statechange', finish); finish()
          })
          location.reload(); return
        }
        setMessage(`yt-dlp ${old || '-'} → ${h.ytdlp_version || '-'}. ${h.message}`); return
      }
      throw new Error('A atualização está demorando. Consulte o status novamente.')
    } catch (e) { setMessage(''); setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  const button = 'pressable h-9 px-3.5 rounded-full bg-white/[0.08] hover:bg-white/[0.14] text-[13px] font-medium disabled:opacity-35'
  return (
    <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-3 text-[14px]">
      <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Motor local</h2>
      <p className="text-[14px] text-white/85">
        {health ? `${health.status === 'ok' ? 'Disponível' : 'Precisa de instalação'} • yt-dlp ${health.ytdlp_version || 'ausente'}` : 'Verificando servidor…'}
      </p>
      {health && (
        <p className="text-[12px] text-white/55 tabular-nums">
          {health.js_runtime} • última atualização: {health.updated_at ? new Date(health.updated_at).toLocaleString('pt-BR') : 'ainda não registrada'}
        </p>
      )}
      {health?.updated_at && Date.now() - health.updated_at > 14 * 86400000 ? <p className="text-[13px] text-amber-300">yt-dlp sem atualização há mais de 14 dias.</p> : null}
      {(message || health?.message) && <p role="status" className="text-[13px] text-white/75">{message || health?.message}</p>}
      {error && <p role="alert" className="text-[13px] text-amber-300">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} onClick={() => void check()}>Tentar de novo</button>
        <button
          className={button}
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try { const r = await resolveAudio('9bZkp7q19f0', 0, true); setMessage(`Faixa resolvida • ${r.source} (${Math.round(r.duration || 0)} s)`); setError('') }
            catch (e) { setError(e instanceof Error ? e.message : String(e)) }
            finally { setBusy(false) }
          }}
        >
          Testar com uma faixa
        </button>
        <button className={button} disabled={busy || health?.state === 'running'} onClick={() => void update('ytdlp')}>Atualizar yt-dlp</button>
        <button className={button} disabled={busy || health?.state === 'running'} onClick={() => void update('app')}>Atualizar app</button>
      </div>
      <details className="pt-1">
        <summary className="cursor-pointer text-[13px] text-white/60 select-none">Avançado</summary>
        <label className="mt-3 flex items-center justify-between gap-2 text-[13px]">
          <span>Modo</span>
          <select
            className="rounded-lg bg-[#1a1a20] border border-white/10 px-2.5 py-1.5 text-[13px]"
            value={mode}
            onChange={(e) => { const v = e.target.value as 'local' | 'audioflow'; setMode(v); updateMode(v); location.reload() }}
          >
            <option value="local">Local (este celular)</option>
            <option value="audioflow">AudioFlow (legado)</option>
          </select>
        </label>
      </details>
    </section>
  )
}

export function AndroidUpdates() {
  const [health, setHealth] = useState<Health | null>(null)
  useEffect(() => {
    let active = true
    void localRequest('/health', {}, 15000).then(response => response.json()).then(value => {
      if (active) setHealth(value)
    }).catch(() => {})
    return () => { active = false }
  }, [])
  return (
    <section className="mt-4 rounded-2xl bg-[#121216] border border-white/[0.07] p-4 space-y-2.5 text-[14px]">
      <h2 className="text-[18px] font-semibold tracking-[-0.015em]">Atualizações do Android</h2>
      {health?.app_version && <p className="text-[13px] tabular-nums text-white/80">Stormusic {health.app_version} • yt-dlp {health.ytdlp_version}</p>}
      <p className="text-[13px] leading-relaxed text-white/60">O APK atualiza interface e motor de áudio juntos. Instale a nova versão por cima da atual.</p>
      <a className="pressable inline-flex h-9 items-center rounded-full bg-white/[0.08] hover:bg-white/[0.14] px-4 text-[13px] font-medium" href="https://github.com/Thomas4ugust0/Stormusic/releases">Ver versões no GitHub</a>
    </section>
  )
}

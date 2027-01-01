import { useId, useRef, useState } from 'react'
import { exportProfile, importProfile, readProfileTransfer } from '../lib/profileTransfer'
import { clearSpotifyTaste } from '../lib/spotifyImport'
import { pauseSpotifySync } from '../lib/spotifySync'
import { reloadTaste } from '../lib/taste'
import Confirm from './Confirm'

export default function ProfileTransfer({ onImported, locked = false, importingOnly = false }: { onImported: () => void; locked?: boolean; importingOnly?: boolean }) {
  const [code, setCode] = useState('')
  const [message, setMessage] = useState('')
  const [confirm, setConfirm] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const label = useId()
  const run = (action: () => void) => { try { action() } catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível transferir o perfil.') } }
  return (
    <details className="my-4 rounded-xl bg-white/[0.05] p-3.5 text-[14px]">
      <summary className="cursor-pointer font-medium text-white/90 select-none">Transferir perfil entre navegador e Android</summary>
      <p className="mt-2.5 text-[13px] leading-relaxed text-white/60">Gere e copie o código na origem, depois cole e importe no destino. Transfere perfil, curtidas e histórico.</p>
      {!importingOnly && (
        <button
          disabled={locked}
          className="pressable mt-3 h-9 rounded-full bg-white/[0.1] hover:bg-white/[0.16] px-4 text-[13px] font-medium disabled:opacity-40"
          onClick={() => run(() => { setCode(exportProfile()); setMessage('Código gerado. Copie e cole no outro app.') })}
        >
          Gerar código
        </button>
      )}
      <label htmlFor={label} className="mt-3 block text-[13px] text-white/70">Código de transferência</label>
      <textarea
        id={label}
        ref={field}
        value={code}
        onChange={e => { setCode(e.target.value); setMessage('') }}
        rows={3}
        spellCheck={false}
        autoCapitalize="off"
        className="my-2 w-full rounded-lg border border-white/10 bg-[#0a0a0c] p-2.5 text-[13px] text-white placeholder:text-white/35"
      />
      <div className="flex gap-2">
        <button
          disabled={!code}
          className="pressable h-9 rounded-full bg-white/[0.1] hover:bg-white/[0.16] px-4 text-[13px] font-medium disabled:opacity-35"
          onClick={async () => {
            try { await navigator.clipboard.writeText(code); setMessage('Código copiado.') }
            catch { field.current?.focus(); field.current?.select(); setMessage('Texto selecionado. Use Copiar no menu do celular.') }
          }}
        >
          Copiar código
        </button>
        <button
          disabled={locked || !code}
          className="pressable h-9 rounded-full bg-white text-[#0a0a0c] px-4 text-[13px] font-semibold disabled:opacity-35"
          onClick={() => run(() => { readProfileTransfer(code); setConfirm(true) })}
        >
          Importar perfil
        </button>
      </div>
      {message && <p role="status" className="mt-2.5 text-[13px] text-white/75">{message}</p>}
      {confirm && (
        <Confirm
          title="Importar perfil"
          message="Perfil, curtidas e histórico deste app serão substituídos. O perfil anterior ficará no backup de gosto por sete dias. O mix será recalculado."
          onCancel={() => setConfirm(false)}
          onConfirm={async () => {
            if (locked) throw new Error('Aguarde as operações em andamento.')
            pauseSpotifySync()
            clearSpotifyTaste()
            importProfile(code); reloadTaste(); setConfirm(false); setCode(''); setMessage('Perfil importado.'); onImported()
          }}
        />
      )}
    </details>
  )
}

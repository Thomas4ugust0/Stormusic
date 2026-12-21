import { useEffect, useId, useRef, useState } from 'react'

export default function Confirm({ title, message, onCancel, onConfirm, returnFocus, requireAcknowledgement = true }: {
  title: string; message: string; onCancel: () => void; onConfirm: () => Promise<void>; returnFocus?: HTMLElement | null; requireAcknowledgement?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const titleId = useId(); const messageId = useId()
  const [understood, setUnderstood] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const previous = returnFocus ?? document.activeElement as HTMLElement | null
    dialog.current?.showModal(); cancel.current?.focus()
    return () => { dialog.current?.close(); queueMicrotask(() => { if (previous?.isConnected) previous.focus() }) }
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-describedby={messageId}
      onCancel={e => { e.preventDefault(); if (!busy) onCancel() }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-white/10 bg-[#141418] p-5 text-[#f5f5f7] shadow-2xl"
    >
      <h2 id={titleId} className="text-[18px] font-semibold tracking-[-0.015em]">{title}</h2>
      <p id={messageId} className="mt-2.5 text-[14px] leading-relaxed text-white/65">{message}</p>
      {requireAcknowledgement && (
        <label className="mt-5 flex items-center gap-3 rounded-xl bg-white/[0.05] px-3.5 py-3 text-[14px] cursor-pointer">
          <input type="checkbox" checked={understood} disabled={busy} onChange={e => setUnderstood(e.target.checked)} className="h-4 w-4 accent-[#e50c16]" />
          <span>Entendi</span>
        </label>
      )}
      {error && <p role="alert" className="mt-3 text-[13px] text-[#ff4e6b]">{error}</p>}
      <div className="mt-5 flex gap-2.5">
        <button ref={cancel} disabled={busy} onClick={onCancel} className="pressable flex-1 h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.12] text-[14px] font-medium disabled:opacity-40">Cancelar</button>
        <button
          disabled={(requireAcknowledgement && !understood) || busy}
          onClick={async () => {
            setBusy(true); setError('')
            try { await onConfirm() } catch (e) { setError(e instanceof Error ? e.message : 'Não foi possível concluir.'); setBusy(false) }
          }}
          className="pressable flex-1 h-11 rounded-full bg-[#e50c16] hover:bg-[#f01923] text-[14px] font-semibold text-white disabled:opacity-40"
        >
          {busy ? 'Aguarde…' : 'Confirmar'}
        </button>
      </div>
    </dialog>
  )
}

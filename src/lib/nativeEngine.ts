type EngineBridge = {
  postMessage: (value: string) => void
  onmessage?: (event: MessageEvent<string>) => void
}
declare global { interface Window { StormusicEngine?: EngineBridge } }

export const hasNativeEngine = () => typeof window !== 'undefined' && !!window.StormusicEngine
let sequence = 0
let boundBridge: EngineBridge | null = null
const pending = new Map<number, (status: number, body: unknown) => void>()

export function nativeEngineRequest(path: string, init: RequestInit, timeout: number): Promise<Response> {
  const bridge = window.StormusicEngine
  if (!bridge) return Promise.reject(new Error('Motor Android indisponível.'))
  if (boundBridge !== bridge || !bridge.onmessage) {
    boundBridge = bridge
    bridge.onmessage = event => {
      let message: { requestId: number; status: number; body: unknown }
      try { message = JSON.parse(event.data) } catch { return }
      if (Number.isInteger(message?.status) && message.status >= 200 && message.status <= 599) {
        pending.get(message.requestId)?.(message.status, message.body)
      }
    }
  }
  return new Promise((resolve, reject) => {
    const requestId = ++sequence
    const cleanup = () => { clearTimeout(timer); pending.delete(requestId) }
    const timer = setTimeout(() => { cleanup(); reject(new Error('O motor Android demorou para responder. Tente novamente.')) }, timeout)
    pending.set(requestId, (status, body) => {
      cleanup()
      resolve(new Response([204, 205, 304].includes(status) ? null : JSON.stringify(body), {
        status, headers: { 'Content-Type': 'application/json' },
      }))
    })
    try { bridge.postMessage(JSON.stringify({ requestId, path, method: init.method || 'GET', body: init.body })) }
    catch (error) { cleanup(); reject(error) }
  })
}

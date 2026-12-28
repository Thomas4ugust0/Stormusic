import { hasNativeEngine } from './nativeEngine.ts'
import { localRequest } from './stream.ts'

export type UpdateChannel = 'stable' | 'beta'

export type RemoteRelease = {
  channel: UpdateChannel
  version: string
  versionCode: number
  title: string
  notes: string[]
  publishedAt?: string
  apkUrl: string
  apkSize?: number
  apkSha256?: string
  releaseUrl?: string
  commit?: string
}

export type UpdateCheckResult = {
  channel: UpdateChannel
  installedVersion: string
  installedVersionCode: number
  installedChannel: UpdateChannel
  status: 'up_to_date' | 'available' | 'downgrade_pending'
  checkedAt: number
  remote: RemoteRelease | null
}

export type UpdateInstallStatus = {
  state: 'idle' | 'downloading' | 'verifying' | 'ready' | 'permission_required' | 'error'
  percent: number
  bytes: number
  total: number
  message: string
  targetVersion?: string
  canInstall?: boolean
}

const CHANNEL_KEY = 'ytm.updateChannel'
const DISMISSED_KEY = 'ytm.updateDismissed'

export function normalizeChannel(raw: unknown): UpdateChannel {
  return raw === 'beta' ? 'beta' : 'stable'
}

export function getUpdateChannel(): UpdateChannel {
  try {
    return normalizeChannel(localStorage.getItem(CHANNEL_KEY))
  } catch {
    return 'stable'
  }
}

export function setUpdateChannel(channel: UpdateChannel) {
  const normalized = normalizeChannel(channel)
  try {
    localStorage.setItem(CHANNEL_KEY, normalized)
    localStorage.removeItem(DISMISSED_KEY)
  } catch { /* ignore storage errors */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('stormusic-update-channel', { detail: normalized }))
  }
}

export function dismissUpdateVersion(key: string) {
  if (!key) return
  try { localStorage.setItem(DISMISSED_KEY, key) } catch { /* ignore */ }
}

export function isUpdateDismissed(key: string): boolean {
  if (!key) return false
  try { return localStorage.getItem(DISMISSED_KEY) === key } catch { return false }
}

export function updateKey(result: UpdateCheckResult | null): string {
  if (!result?.remote) return ''
  return `${result.channel}:${result.remote.versionCode || result.remote.version}:${result.remote.commit || ''}`
}

export function hasDesktopUpdater(): boolean {
  return typeof window !== 'undefined' && typeof window.stormusicDesktop?.checkUpdate === 'function'
}

export function hasAppUpdater(): boolean {
  return hasNativeEngine() || hasDesktopUpdater()
}

export async function checkAndroidUpdate(channel = getUpdateChannel()): Promise<UpdateCheckResult> {
  const response = await localRequest(`/api/v1/updates/check?channel=${encodeURIComponent(channel)}`, {}, 20000)
  return await response.json() as UpdateCheckResult
}

export async function getAndroidInstallStatus(): Promise<UpdateInstallStatus> {
  const response = await localRequest('/api/v1/updates/status', {}, 10000)
  return await response.json() as UpdateInstallStatus
}

export async function startAndroidInstall(remote: RemoteRelease): Promise<UpdateInstallStatus> {
  const response = await localRequest('/api/v1/updates/install', {
    method: 'POST',
    headers: { 'X-Stormusic': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      apkUrl: remote.apkUrl,
      apkSha256: remote.apkSha256 || '',
      apkSize: remote.apkSize || 0,
      version: remote.version,
    }),
  }, 15000)
  return await response.json() as UpdateInstallStatus
}

export async function checkAppUpdate(channel = getUpdateChannel()): Promise<UpdateCheckResult> {
  if (hasDesktopUpdater()) {
    return await window.stormusicDesktop!.checkUpdate!(channel)
  }
  return checkAndroidUpdate(channel)
}

export async function getAppInstallStatus(): Promise<UpdateInstallStatus> {
  if (hasDesktopUpdater() && window.stormusicDesktop?.getUpdateStatus) {
    return (await window.stormusicDesktop.getUpdateStatus()) ?? { state: 'idle', percent: 0, bytes: 0, total: 0, message: '' }
  }
  return getAndroidInstallStatus()
}

export async function startAppInstall(remote: RemoteRelease): Promise<UpdateInstallStatus> {
  if (hasDesktopUpdater() && window.stormusicDesktop?.installUpdate) {
    return await window.stormusicDesktop.installUpdate(remote)
  }
  return startAndroidInstall(remote)
}

export function formatMegabytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB'
  return `${(bytes / 1048576).toFixed(1)} MB`
}

export function channelLabel(channel: UpdateChannel): string {
  return channel === 'beta' ? 'Beta' : 'Estável'
}

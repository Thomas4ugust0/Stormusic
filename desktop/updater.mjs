import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

const REPO = 'Thomas4ugust0/Stormusic'
const MANIFEST_URL = (channel) => `https://github.com/${REPO}/releases/download/channel-${channel}/desktop-manifest.json`
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=10`
const RELEASES_PAGE = `https://github.com/${REPO}/releases`
const MAX_EXE_BYTES = 350 * 1024 * 1024
const ALLOWED_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
])

export function normalizeChannel(raw) {
  return String(raw || '').trim().toLowerCase() === 'beta' ? 'beta' : 'stable'
}

export function isAllowedUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2048) return false
  try {
    const uri = new URL(raw)
    if (uri.protocol !== 'https:') return false
    const host = uri.hostname.toLowerCase()
    if (!ALLOWED_HOSTS.has(host)) return false
    if (host === 'github.com' && !uri.pathname.startsWith(`/${REPO}/`)) return false
    return true
  } catch {
    return false
  }
}

export function parseNotes(body) {
  if (typeof body !== 'string' || !body.trim()) return []
  const notes = []
  for (const rawLine of body.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('<!--') || /^sha256/i.test(trimmed)) continue
    const cleaned = trimmed.replace(/^[-*•+]\s+/, '').trim()
    if (!cleaned) continue
    notes.push(cleaned.length > 220 ? cleaned.slice(0, 220) + '…' : cleaned)
    if (notes.length >= 12) break
  }
  return notes
}

export function evaluateDesktopStatus({ installedCode, installedChannel, targetChannel, remoteCode, installedVersion, remoteVersion }) {
  const curCh = normalizeChannel(installedChannel)
  const wantCh = normalizeChannel(targetChannel)
  // Windows portable exe supports both upgrade and switching back (downgrade) cleanly.
  if (curCh !== wantCh) return 'available'
  if (remoteCode > 0 && installedCode > 0) {
    if (remoteCode > installedCode) return 'available'
    // Same versionCode on the same channel means this build is already installed (ignoring -beta.<sha> suffix).
    return 'up_to_date'
  }
  const base = (v) => String(v || '').trim().replace(/-beta(?:\.[A-Za-z0-9._-]+)?$/, '')
  if (remoteVersion && base(remoteVersion) !== base(installedVersion)) return 'available'
  return 'up_to_date'
}

export function parseGitHubRelease(releases, rawChannel) {
  const channel = normalizeChannel(rawChannel)
  let chosen = null
  let fallback = null
  for (const rel of releases || []) {
    if (!rel || rel.draft) continue
    const asset = (rel.assets || []).find(a => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.exe'))
    if (!asset?.browser_download_url || !isAllowedUrl(asset.browser_download_url)) continue
    const tag = String(rel.tag_name || '')
    const isBeta = Boolean(rel.prerelease) || tag.toLowerCase().includes('beta')
    const built = buildRemote(rel, channel, asset)
    if (channel === 'stable') {
      if (!isBeta) { chosen = built; break }
    } else {
      if (isBeta) { chosen = built; break }
      if (!fallback) fallback = built
    }
  }
  return chosen || fallback
}

function buildRemote(rel, channel, asset) {
  const version = String(rel.tag_name || '').replace(/^(channel-stable|channel-beta|v)/, '') || String(rel.name || '')
  const body = String(rel.body || '')
  const match = /versionCode\s*[:=]\s*(\d+)/i.exec(body)
  return {
    channel,
    version,
    versionCode: match ? Number(match[1]) : 0,
    title: String(rel.name || '').trim() || `Stormusic ${version}`,
    notes: parseNotes(body),
    publishedAt: String(rel.published_at || ''),
    apkUrl: asset.browser_download_url,
    apkSize: Number(asset.size) || 0,
    apkSha256: '',
    releaseUrl: String(rel.html_url || RELEASES_PAGE),
  }
}

async function fetchFollow(startUrl, headers, fetchImpl = fetch) {
  let current = startUrl
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetchImpl(current, {
      redirect: 'manual',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, max-age=0',
        Pragma: 'no-cache',
        ...headers,
      },
      signal: AbortSignal.timeout(25000),
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (!location || !isAllowedUrl(location)) throw new Error('Redirecionamento inválido.')
      current = location
      continue
    }
    return response
  }
  throw new Error('Muitos redirecionamentos.')
}

export async function readDesktopMetadata(desktopDir) {
  const pkg = JSON.parse(await readFile(join(desktopDir, 'package.json'), 'utf8'))
  return {
    version: String(pkg.version || '1.0.0'),
    versionCode: Number(pkg.stormusicVersionCode) || 0,
    channel: normalizeChannel(pkg.stormusicChannel),
  }
}

export function createDesktopUpdater({
  meta,
  updatesDir,
  portableExe = process.env.PORTABLE_EXECUTABLE_FILE || '',
  platform = process.platform,
  fetchImpl = fetch,
  onQuit = () => {},
  onReveal = () => {},
}) {
  let status = { state: 'idle', percent: 0, bytes: 0, total: 0, message: '', targetVersion: '' }
  let activePromise = null
  const ua = `Stormusic-Desktop/${meta.version}`

  async function check(rawChannel) {
    const channel = normalizeChannel(rawChannel)
    const bust = Date.now()
    let remote = null
    try {
      const res = await fetchFollow(`${MANIFEST_URL(channel)}?t=${bust}`, { 'User-Agent': ua }, fetchImpl)
      if (res.ok) {
        const parsed = await res.json()
        const downloadUrl = parsed.exeUrl || parsed.apkUrl || ''
        if (isAllowedUrl(downloadUrl)) {
          remote = {
            channel: normalizeChannel(parsed.channel || channel),
            version: String(parsed.version || ''),
            versionCode: Number(parsed.versionCode) || 0,
            commit: String(parsed.commit || ''),
            title: String(parsed.title || `Stormusic ${parsed.version || ''}`),
            notes: Array.isArray(parsed.notes) ? parsed.notes.filter(x => typeof x === 'string') : [],
            publishedAt: String(parsed.publishedAt || ''),
            apkUrl: downloadUrl,
            apkSize: Number(parsed.exeSize || parsed.apkSize) || 0,
            apkSha256: String(parsed.exeSha256 || parsed.apkSha256 || ''),
            releaseUrl: String(parsed.releaseUrl || RELEASES_PAGE),
          }
        }
      }
    } catch { /* fall back to GitHub Releases API */ }

    if (!remote) {
      const res = await fetchFollow(`${RELEASES_API}&t=${bust}`, { 'User-Agent': ua, Accept: 'application/vnd.github+json' }, fetchImpl)
      if (res.ok) remote = parseGitHubRelease(await res.json(), channel)
      else if (res.status !== 404) throw new Error(`Falha ao consultar GitHub (HTTP ${res.status}).`)
    }

    return {
      channel,
      installedVersion: meta.version,
      installedVersionCode: meta.versionCode,
      installedChannel: meta.channel,
      checkedAt: Date.now(),
      status: remote ? evaluateDesktopStatus({
        installedCode: meta.versionCode,
        installedChannel: meta.channel,
        targetChannel: channel,
        remoteCode: remote.versionCode,
        installedVersion: meta.version,
        remoteVersion: remote.version,
      }) : 'up_to_date',
      remote,
    }
  }

  function getStatus() {
    return { ...status }
  }

  function startInstall(payload) {
    const downloadUrl = String(payload?.apkUrl || '').trim()
    const expectedSha = String(payload?.apkSha256 || '').trim().toLowerCase()
    const version = String(payload?.version || '').trim()
    if (!isAllowedUrl(downloadUrl)) throw new Error('URL de atualização inválida.')
    if (activePromise) return getStatus()

    status = {
      state: 'downloading',
      percent: 0,
      bytes: 0,
      total: Math.max(0, Number(payload?.apkSize) || 0),
      message: 'Baixando atualização…',
      targetVersion: version,
    }

    activePromise = (async () => {
      const partPath = join(updatesDir, 'Stormusic-update.exe.part')
      const finalPath = join(updatesDir, 'Stormusic-update.exe')
      try {
        await mkdir(updatesDir, { recursive: true })
        await rm(partPath, { force: true })
        const res = await fetchFollow(downloadUrl, { 'User-Agent': ua }, fetchImpl)
        if (!res.ok || !res.body) throw new Error(`Falha ao baixar executável (HTTP ${res.status}).`)
        const contentLength = Number(res.headers.get('content-length') || 0)
        if (contentLength > MAX_EXE_BYTES) throw new Error('Arquivo excede o limite permitido.')
        if (contentLength > 0) status.total = contentLength

        const hash = createHash('sha256')
        const out = createWriteStream(partPath)
        const reader = res.body.getReader()
        let count = 0
        let magicChecked = false
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const chunk = Buffer.from(value)
            if (!magicChecked && chunk.length >= 2) {
              if (chunk[0] !== 0x4d || chunk[1] !== 0x5a) throw new Error('Arquivo baixado não é um executável Windows válido.')
              magicChecked = true
            }
            count += chunk.length
            if (count > MAX_EXE_BYTES) throw new Error('Arquivo excede o limite permitido.')
            hash.update(chunk)
            await new Promise((resolve, reject) => out.write(chunk, err => err ? reject(err) : resolve()))
            status.bytes = count
            if (status.total > 0) status.percent = Math.min(100, Math.floor((count * 100) / status.total))
          }
          await new Promise((resolve, reject) => out.end(err => err ? reject(err) : resolve()))
        } catch (err) {
          out.destroy()
          throw err
        }
        if (contentLength > 0 && count !== contentLength) throw new Error('Download incompleto. Tente novamente.')

        status = { ...status, state: 'verifying', percent: 100, message: 'Verificando integridade…' }
        if (expectedSha) {
          const actualSha = hash.digest('hex')
          if (actualSha !== expectedSha) throw new Error('Verificação SHA-256 falhou. Download descartado por segurança.')
        }
        await rename(partPath, finalPath)

        if (platform === 'win32' && portableExe) {
          const scriptPath = join(updatesDir, 'apply-update.cmd')
          const escapedTarget = portableExe.replace(/"/g, '""')
          const escapedNew = finalPath.replace(/"/g, '""')
          const script = [
            '@echo off',
            'setlocal',
            `set "PID=${process.pid}"`,
            'set /a tries=0',
            ':waitloop',
            'tasklist /FI "PID eq %PID%" 2>NUL | findstr /B /C:"Stormusic" /C:"electron" >NUL',
            'if %errorlevel%==0 (',
            '  set /a tries+=1',
            '  if %tries% LSS 40 (',
            '    timeout /t 1 /nobreak >NUL',
            '    goto waitloop',
            '  )',
            ')',
            `move /Y "${escapedNew}" "${escapedTarget}" >NUL`,
            'if %errorlevel%==0 (',
            `  start "" "${escapedTarget}"`,
            ') else (',
            `  start "" "${escapedNew}"`,
            ')',
            'del "%~f0" >NUL 2>&1',
          ].join('\r\n') + '\r\n'
          await writeFile(scriptPath, script, 'utf8')
          status = { ...status, state: 'ready', percent: 100, message: 'Reiniciando o Stormusic para concluir a atualização…' }
          const child = spawn('cmd.exe', ['/c', scriptPath], { detached: true, stdio: 'ignore', windowsHide: true })
          child.unref()
          setTimeout(() => onQuit(), 500)
        } else {
          status = { ...status, state: 'ready', percent: 100, message: 'Atualização baixada e verificada. Abra o arquivo para atualizar.' }
          onReveal(finalPath)
        }
      } catch (err) {
        await rm(partPath, { force: true }).catch(() => {})
        status = { ...status, state: 'error', message: err instanceof Error ? err.message : 'Falha ao baixar a atualização.' }
      } finally {
        activePromise = null
      }
    })()

    return getStatus()
  }

  return { check, getStatus, startInstall }
}

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  createDesktopUpdater,
  evaluateDesktopStatus,
  isAllowedUrl,
  parseGitHubRelease,
  parseNotes,
} from './updater.mjs'

test('desktop updater allowlist, status transitions (including beta opt-out), and note parsing', () => {
  assert.equal(isAllowedUrl('https://github.com/Thomas4ugust0/Stormusic/releases/download/channel-stable/Stormusic-Windows-x64.exe'), true)
  assert.equal(isAllowedUrl('https://objects.githubusercontent.com/asset/Stormusic.exe'), true)
  assert.equal(isAllowedUrl('http://github.com/Thomas4ugust0/Stormusic/releases/download/a/b.exe'), false)
  assert.equal(isAllowedUrl('https://evil.example/Stormusic.exe'), false)

  assert.equal(evaluateDesktopStatus({ installedCode: 11, installedChannel: 'stable', targetChannel: 'stable', remoteCode: 12, installedVersion: '1.3.1', remoteVersion: '1.3.2' }), 'available')
  assert.equal(evaluateDesktopStatus({ installedCode: 12, installedChannel: 'stable', targetChannel: 'stable', remoteCode: 12, installedVersion: '1.3.2', remoteVersion: '1.3.2' }), 'up_to_date')
  assert.equal(evaluateDesktopStatus({ installedCode: 27, installedChannel: 'beta', targetChannel: 'beta', remoteCode: 27, installedVersion: '1.5.0', remoteVersion: '1.5.0-beta.2faa9ee' }), 'up_to_date')
  assert.equal(evaluateDesktopStatus({ installedCode: 27, installedChannel: 'beta', targetChannel: 'beta', remoteCode: 28, installedVersion: '1.5.0', remoteVersion: '1.5.0-beta.abc1234' }), 'available')
  assert.equal(evaluateDesktopStatus({ installedCode: 12, installedChannel: 'beta', targetChannel: 'stable', remoteCode: 11, installedVersion: '1.4.0-beta', remoteVersion: '1.3.1' }), 'available')
  assert.deepEqual(parseNotes('# Título\n- Nota 1\n• Nota 2\nSHA256: 123'), ['Nota 1', 'Nota 2'])
})

test('desktop updater checks channel manifest and downloads SHA-256 verified PE executable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'stormusic-desktop-upd-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const payload = Buffer.concat([Buffer.from('MZ'), Buffer.from('stormusic-desktop-binary-fixture')])
  const sha = createHash('sha256').update(payload).digest('hex')
  const exeUrl = 'https://github.com/Thomas4ugust0/Stormusic/releases/download/channel-stable/Stormusic-Windows-stable-x64.exe'
  let revealed = ''

  const updater = createDesktopUpdater({
    meta: { version: '1.3.1', versionCode: 11, channel: 'stable' },
    updatesDir: dir,
    portableExe: '',
    platform: 'linux',
    onReveal: p => { revealed = p },
    fetchImpl: async (url) => {
      if (String(url).includes('desktop-manifest.json')) {
        assert.match(String(url), /\?t=\d+/)
        return new Response(JSON.stringify({
          channel: 'stable',
          version: '1.3.2',
          versionCode: 12,
          title: 'Atualizações Desktop',
          notes: ['Auto-update no Windows com notas da versão'],
          exeUrl,
          exeSize: payload.length,
          exeSha256: sha,
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (String(url) === exeUrl) {
        return new Response(payload, { status: 200, headers: { 'content-length': String(payload.length) } })
      }
      return new Response(null, { status: 404 })
    },
  })

  const check = await updater.check('stable')
  assert.equal(check.status, 'available')
  assert.equal(check.remote.version, '1.3.2')
  assert.deepEqual(check.remote.notes, ['Auto-update no Windows com notas da versão'])

  updater.startInstall(check.remote)
  for (let i = 0; i < 40 && !['ready', 'error'].includes(updater.getStatus().state); i++) {
    await new Promise(r => setTimeout(r, 25))
  }
  assert.equal(updater.getStatus().state, 'ready')
  assert.ok(revealed.endsWith('Stormusic-update.exe'))

  const fallback = parseGitHubRelease([{
    tag_name: 'v1.4.0-beta.1',
    name: 'Stormusic 1.4.0 Beta',
    prerelease: true,
    draft: false,
    body: 'versionCode: 13\n- Recurso beta',
    assets: [{ name: 'Stormusic-Windows-beta-x64.exe', size: 123, browser_download_url: exeUrl }],
  }], 'beta')
  assert.equal(fallback.version, '1.4.0-beta.1')
  assert.equal(fallback.versionCode, 13)
})

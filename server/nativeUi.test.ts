import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { JSDOM } from 'jsdom'

test('native UI restores service queue and history without browser audio or restarting the current track', async t => {
  const dir = await mkdtemp(resolve('.tmp-native-ui-'))
  async function compile(folder: string) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      const path = folder + '/' + item.name
      if (item.isDirectory()) { await compile(path); continue }
      if (!/\.tsx?$/.test(path) || /\.test\.|\/sw\.ts$|\/main\.tsx$/.test(path)) continue
      let source = await readFile(path, 'utf8')
      source = source.replace(/from '(\.[^']+)'/g, (_, p) => `from '${p.replace(/\.ts$/, '')}.mjs'`).replaceAll('import.meta.env.BASE_URL', "'/'").replaceAll('import.meta.env.PROD', 'true')
      const out = resolve(dir, path.replace(/^src\//, '').replace(/\.tsx?$/, '.mjs'))
      await mkdir(dirname(out), { recursive: true })
      await writeFile(out, ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText)
    }
  }
  await compile('src')
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://appassets.androidplatform.net/index.html', pretendToBeVisual: true })
  const w = dom.window
  Object.assign(globalThis, { window: w, document: w.document, location: w.location, localStorage: w.localStorage, Event: w.Event, HTMLElement: w.HTMLElement, addEventListener: w.addEventListener.bind(w), removeEventListener: w.removeEventListener.bind(w), IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: w.navigator.userAgent, onLine: false, storage: { estimate: async () => ({ usage: 0, quota: 1e9 }), persisted: async () => true } } })
  Object.assign(globalThis, { Audio: class { constructor() { throw Error('Native mode must not create browser audio') } } })
  const song = (ytId: string) => ({ id: 'yt:' + ytId, ytId, title: ytId, artist: ytId, sub: 'Music', genre: 'rock', moods: [], energy: 0.5, dur: 180 })
  const tracks = [song('native00001'), song('native00002')]
  const now = Date.now()
  localStorage.setItem('ytm.profile', JSON.stringify({ genres: ['rock'], subs: [], artists: [] }))
  localStorage.setItem('ytm.supermix', JSON.stringify({ at: now, tracks, kinds: {}, online: true }))
  localStorage.setItem('ytm.dailyPlan', JSON.stringify({ at: now, tracks }))
  let state = { status: 'playing', wantPlay: true, trackId: tracks[0].ytId, position: 45, duration: 180, tracks, index: 0, ended: false, error: '', history: { [tracks[0].ytId]: { at: now, startedAt: now - 45000, seconds: 45, track: tracks[0] } }, feedback: { revision: 0, votes: {} as Record<string, { kind: string; at: number; revision: number; track: typeof tracks[number] }> } }
  let playShortcutId = 0
  const commands: any[] = []
  Object.assign(w, { StormusicNative: { postMessage(raw: string) {
    const command = JSON.parse(raw); commands.push(command)
    if (command.type === 'pause') state = { ...state, status: 'paused', wantPlay: false }
    if (command.type === 'play') state = { ...state, status: 'playing', wantPlay: true }
    if (command.type === 'feedback') {
      assert.equal(command.id, state.trackId)
      const revision = state.feedback.revision + 1
      state.feedback = { revision, votes: { ...state.feedback.votes, [state.trackId]: {
        kind: command.kind === 'like' && state.feedback.votes[state.trackId]?.kind === 'like' ? 'unlike' : command.kind,
        at: now + revision, revision, track: state.tracks[state.index],
      } } }
    }
    if (command.type === 'queue' && command.preserve) state = { ...state, tracks: command.tracks }
    if (command.type === 'queue' && !command.preserve) state = {
      ...state, tracks: command.tracks, trackId: command.selected, index: 0,
      position: 0, wantPlay: command.play, status: command.play ? 'playing' : 'paused',
    }
    queueMicrotask(() => w.dispatchEvent(new w.CustomEvent('stormusic-native', { detail: { requestId: command.requestId, payload: structuredClone({ ...state, playShortcutId }) } })))
  } } })
  const requests: string[] = []
  globalThis.fetch = async input => assert.fail('Unexpected network request ' + String(input))
  Object.assign(w, { StormusicEngine: { postMessage(raw: string) {
    const { path, requestId } = JSON.parse(raw)
    requests.push(path)
    const body = path === '/api/v1/library' ? { tracks: tracks.map(t => ({ id: t.ytId, title: t.title, artist: t.artist, duration: 180, status: 'done', bytes: 10 })), removedIds: [], summary: { done: 2, total: 2, minutes: 6, bytes: 20, running: false } }
      : path === '/api/v1/plan' ? { accepted: 2, missing: 0 }
      : path === '/health' ? { app_version: '1.1.0', ytdlp_version: 'test' }
      : assert.fail('Unexpected engine request ' + path)
    queueMicrotask(() => w.StormusicEngine!.onmessage!(new w.MessageEvent('message', { data: JSON.stringify({ requestId, status: 200, body }) })))
  } } })
  const { act, createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { default: App } = await import(pathToFileURL(resolve(dir, 'App.mjs')).href)
  const root = createRoot(document.getElementById('root')!)
  const settle = () => new Promise(r => setImmediate(r))
  t.after(async () => { await act(async () => root.unmount()); dom.window.close(); await rm(dir, { recursive: true, force: true }) })
  await act(async () => { root.render(createElement(App)); await settle(); await settle() })
  assert.equal(document.querySelector('[aria-label="Abrir player"]')?.textContent, tracks[0].title + tracks[0].artist)
  assert.ok(document.querySelector('[aria-label="Pausar"]'))
  assert.ok(JSON.parse(localStorage.getItem('ytm.taste')!).playedAt[tracks[0].ytId])
  assert.ok(requests.includes('/api/v1/library'))
  assert.equal(commands.filter(c => c.type === 'queue' && !c.preserve).length, 0)
  // A like from the notification must arrive after suspension and be imported only once.
  state.feedback = { revision: 1, votes: { [tracks[0].ytId]: { kind: 'like', at: now + 1, revision: 1, track: tracks[0] } } }
  await act(async () => { document.dispatchEvent(new w.Event('visibilitychange')); await settle(); await settle() })
  assert.ok(document.querySelector('[aria-label="Remover curtida"]'))
  assert.ok(JSON.parse(localStorage.getItem('ytm.fb')!).liked.includes(tracks[0].id))
  await act(async () => { document.dispatchEvent(new w.Event('visibilitychange')); await settle() })
  assert.equal(JSON.parse(localStorage.getItem('ytm.taste')!).ev.filter((e: any) => e.y === tracks[0].ytId && e.k === 'like').length, 1)
  // In-app votes use the same native state rather than creating a second local vote.
  await act(async () => { document.querySelector('[aria-label="Remover curtida"]')!.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle(); await settle() })
  assert.equal(commands.filter(c => c.type === 'feedback').length, 1)
  assert.ok(!JSON.parse(localStorage.getItem('ytm.fb')!).liked.includes(tracks[0].id))
  assert.equal(JSON.parse(localStorage.getItem('ytm.taste')!).ev.filter((e: any) => e.y === tracks[0].ytId && e.k === 'unlike').length, 1)
  await act(async () => { document.querySelector('[aria-label="Pausar"]')!.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle() })
  assert.equal(commands.filter(c => c.type !== 'snapshot').at(-1)?.type, 'pause')
  assert.ok(document.querySelector('[aria-label="Reproduzir"]'))
  // Service moves to the second track while the web page has been suspended.
  state = { ...state, status: 'playing', wantPlay: true, trackId: tracks[1].ytId, index: 1, position: 5 }
  state.feedback = { revision: 3, votes: { [tracks[0].ytId]: { kind: 'dislike', at: now + 3, revision: 3, track: tracks[0] } } }
  await act(async () => { document.dispatchEvent(new w.Event('visibilitychange')); await settle(); await settle() })
  assert.equal(document.querySelector('[aria-label="Abrir player"]')?.textContent, tracks[1].title + tracks[1].artist)
  assert.equal(commands.filter(c => c.type === 'queue' && !c.preserve).length, 0)
  assert.ok(JSON.parse(localStorage.getItem('ytm.fb')!).disliked.includes(tracks[0].id))
  assert.equal(JSON.parse(localStorage.getItem('ytm.nativeFeedbackConsumed')!), 3)
  await act(async () => { document.querySelector('[aria-label="Próxima faixa"]')!.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle() })
  assert.equal(commands.filter(c => c.type === 'next').length, 1)
  await act(async () => { document.querySelector('[aria-label="Abrir player"]')!.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle() })
  await act(async () => { document.querySelector('[aria-label="Faixa anterior"]')!.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle() })
  assert.equal(commands.filter(c => c.type === 'previous').length, 1)
  await act(async () => {
    document.querySelector('[aria-label="Fechar player"]')?.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
    await settle()
    const library = [...document.querySelectorAll('button')].find(button => button.textContent?.startsWith('Baixadas ·'))
    assert.ok(library)
    library.click()
    await settle()
  })
  assert.equal(document.querySelector('[href="https://github.com/Thomas4ugust0/Stormusic/releases"]')?.textContent, 'Ver versões no GitHub')
  assert.ok(document.body.textContent?.includes('Stormusic 1.1.0'))
  assert.ok(!document.body.textContent?.includes('Atualizar yt-dlp'))
  // Launching the shortcut resumes the native queue at its current position.
  state = { ...state, status: 'paused', wantPlay: false }
  playShortcutId = 1
  await act(async () => { document.dispatchEvent(new w.Event('visibilitychange')); await settle(); await settle() })
  assert.equal(commands.filter(c => c.type === 'play').length, 1)
  assert.equal(state.position, 5)
  assert.equal(commands.filter(c => c.type === 'queue' && !c.preserve).length, 0)
  // Later snapshots with the same shortcut ID must not undo a manual pause.
  await act(async () => { document.querySelector('[aria-label="Pausar"]')!.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); await settle() })
  await act(async () => { document.dispatchEvent(new w.Event('visibilitychange')); await settle() })
  assert.equal(commands.filter(c => c.type === 'play').length, 1)
  assert.ok(document.querySelector('[aria-label="Reproduzir"]'))
  // Android Auto can extend the queue independently of the WebView while offline.
  const extra = song('native00003')
  const queueCommands = commands.filter(c => c.type === 'queue').length
  state = { ...state, tracks: [...state.tracks, extra] }
  await act(async () => { document.dispatchEvent(new w.Event('visibilitychange')); await settle(); await settle() })
  await act(async () => {
    document.querySelector('[aria-label="Abrir player"]')!.dispatchEvent(new w.MouseEvent('click', { bubbles: true }))
    await settle()
    const queueButton = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === 'A seguir')
    assert.ok(queueButton)
    queueButton.click()
    await settle()
  })
  assert.ok(document.body.textContent?.includes(extra.title))
  assert.equal(commands.filter(c => c.type === 'queue').length, queueCommands)
  // With an empty queue and no internet, the shortcut starts an eligible download.
  state = { ...state, tracks: [], trackId: '', position: 0 }
  playShortcutId = 2
  await act(async () => { document.dispatchEvent(new w.Event('visibilitychange')); await settle(); await settle() })
  const starts = commands.filter(c => c.type === 'queue' && !c.preserve)
  assert.equal(starts.length, 1)
  assert.equal(starts[0].selected, tracks[1].ytId)
  assert.equal(starts[0].play, true)
  const before = commands.length
  await act(async () => root.unmount())
  assert.equal(commands.length, before, 'unmount does not stop service playback')
})

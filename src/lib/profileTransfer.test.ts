import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exportProfile, importProfile, readProfileTransfer } from './profileTransfer.ts'

function storage() {
  const map = new Map<string, string>()
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) }, removeItem: (k: string) => { map.delete(k) }, map } as unknown as Storage & { map: Map<string, string> }
}
function source() {
  const store = storage()
  store.setItem('ytm.profile', JSON.stringify({ genres: ['rock'], subs: ['Indie'], artists: ['Arctic Monkeys'] }))
  store.setItem('ytm.fb', JSON.stringify({ liked: ['yt:native00001'], disliked: [], played: [] }))
  store.setItem('ytm.taste', JSON.stringify({ ev: [{ y: 'native00001', k: 'like', at: 42 }], meta: { native00001: { title: 'Song', artist: 'Artist', sub: 'Indie', dur: 180 } }, playedAt: { native00001: 42 } }))
  store.setItem('secret', 'must stay here')
  return store
}
test('profile transfer preserves preferences, likes and history without exporting unrelated data', () => {
  const from = source(), to = storage(), code = exportProfile(from)
  assert.ok(!code.includes('secret')); assert.ok(!code.includes('must stay here'))
  to.setItem('ytm.profile', 'null'); to.setItem('ytm.supermix', 'old mix'); to.setItem('secret', 'destination')
  importProfile(code, to)
  for (const key of ['ytm.profile', 'ytm.fb', 'ytm.taste']) assert.equal(to.getItem(key), from.getItem(key))
  assert.equal(to.getItem('secret'), 'destination'); assert.equal(to.getItem('ytm.supermix'), null)
  assert.equal(JSON.parse(to.getItem('ytm.backup')!).values['ytm.profile'], 'null')
})
test('invalid profiles and history are rejected before any writes', () => {
  const original = JSON.parse(exportProfile(source()))
  for (const [key, value] of [
    ['ytm.profile', { genres: ['unknown'], subs: [], artists: [] }],
    ['ytm.taste', { ev: [{ y: 'native00001', k: 'invalid', at: 1 }], meta: {} }],
    ['ytm.taste', { ev: [], meta: { native00001: { title: null } } }],
  ]) {
    const data = structuredClone(original); data.values[key as string] = JSON.stringify(value)
    const to = storage(); assert.throws(() => importProfile(JSON.stringify(data), to)); assert.equal(to.map.size, 0)
  }
  assert.throws(() => readProfileTransfer('{broken'))
  original.values.secret = 'secret'; assert.throws(() => readProfileTransfer(JSON.stringify(original)))
})
test('partial storage failure rolls back imported values and previous backup', () => {
  const to = source(); to.setItem('ytm.backup', 'previous'); to.setItem('ytm.dailyPlan', 'existing plan')
  const before = new Map(to.map), write = to.setItem.bind(to)
  let calls = 0
  to.setItem = (key, value) => { if (++calls === 3) throw new Error('quota'); write(key, value) }
  assert.throws(() => importProfile(exportProfile(source()), to), /quota/)
  assert.deepEqual(to.map, before)
})
test('exportProfile self-heals messy local metadata, missing sub/dur, legacy genres, and malformed IDs', () => {
  const messy = storage()
  messy.setItem('ytm.profile', JSON.stringify({ genres: ['legacy_removed', 'rock'], subs: ['Indie', null], artists: ['Arctic Monkeys'] }))
  messy.setItem('ytm.fb', JSON.stringify({ liked: ['yt:native00001'], disliked: null }))
  messy.setItem('ytm.taste', JSON.stringify({
    ev: [
      { y: 'native00001', k: 'like', at: 42 },
      { y: 'bad_id', k: 'listen', at: 10 },
      { y: 'native00001', k: 'listen', at: -5 },
    ],
    meta: {
      native00001: { title: 'Song', artist: 'Artist', dur: null }, // missing sub + null dur
      bad_key: { title: 'Broken', artist: 'X', sub: '', dur: 10 },
    },
    playedAt: { native00001: 42, bad_id: 99 },
  }))

  const code = exportProfile(messy)
  const dest = storage()
  importProfile(code, dest)

  const prof = JSON.parse(dest.getItem('ytm.profile')!)
  assert.deepEqual(prof.genres, ['rock'])
  assert.deepEqual(prof.subs, ['Indie'])
  const taste = JSON.parse(dest.getItem('ytm.taste')!)
  assert.equal(taste.meta.native00001.sub, '')
  assert.equal(taste.meta.native00001.dur, 0)
  assert.equal(taste.meta.bad_key, undefined)
  assert.equal(taste.ev.length, 2)
  assert.deepEqual(taste.playedAt, { native00001: 42 })
})

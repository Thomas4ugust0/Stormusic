import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractEmbedPlaylist, parseSpotifyPlaylistId } from './spotify.ts'

test('parseSpotifyPlaylistId validates Spotify playlist URLs, URIs, and IDs', () => {
  assert.equal(parseSpotifyPlaylistId('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=123'), '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(parseSpotifyPlaylistId('https://open.spotify.com/intl-pt/playlist/37i9dQZF1DXcBWIGoYBM5M'), '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(parseSpotifyPlaylistId('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M'), '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(parseSpotifyPlaylistId('37i9dQZF1DXcBWIGoYBM5M'), '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(parseSpotifyPlaylistId('https://example.com/playlist/37i9dQZF1DXcBWIGoYBM5M'), null)
  assert.equal(parseSpotifyPlaylistId('not-a-playlist'), null)
})

test('extractEmbedPlaylist extracts title, owner, and tracks from embed HTML', () => {
  const payload = {
    props: {
      pageProps: {
        state: {
          data: {
            entity: {
              name: 'Rock Classics',
              subtitle: 'Spotify',
              description: 'Best rock hits',
              trackList: [
                { title: 'Bohemian Rhapsody', subtitle: 'Queen', duration: 355000, uri: 'spotify:track:1' },
                { title: '505', subtitle: 'Arctic\u00a0Monkeys', duration: 253000, uri: 'spotify:track:2' },
                { title: '505', subtitle: 'Arctic Monkeys', duration: 253000, uri: 'spotify:track:2' }, // duplicate
              ],
            },
          },
        },
      },
    },
  }
  const html = `<html><head></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(payload)}</script></body></html>`
  const pl = extractEmbedPlaylist(html, '37i9dQZF1DXcBWIGoYBM5M')
  assert.equal(pl.name, 'Rock Classics')
  assert.equal(pl.owner, 'Spotify')
  assert.equal(pl.tracks.length, 2)
  assert.equal(pl.tracks[0].durationSec, 355)
  assert.equal(pl.tracks[1].artist, 'Arctic Monkeys')
  assert.equal(pl.truncated, false)
})

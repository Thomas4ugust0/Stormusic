import { createInterface } from 'node:readline'
createInterface({ input: process.stdin }).on('line', async line => {
  const request = JSON.parse(line)
  if (request.video === 'formats0000' && request.fast) {
    process.stdout.write(JSON.stringify({ id: request.id, error: 'format_unavailable' }) + '\n')
    return
  }
  if (request.video === 'blocked0000' && request.fast) {
    process.stdout.write(JSON.stringify({ id: request.id, error: 'source_blocked' }) + '\n')
    return
  }
  if (request.video === 'deadtrack00') {
    process.stdout.write(JSON.stringify({ id: request.id, error: 'track_unavailable' }) + '\n')
    return
  }
  if (request.video === 'audiencetrk') {
    process.stdout.write(JSON.stringify({ id: request.id, error: 'audience_not_supported' }) + '\n')
    return
  }
  if (request.video === 'crash000000') process.exit(1)
  if (request.video === 'timeout0000') return
  if (request.video === 'slow0000000') await new Promise(done => setTimeout(done, 50))
  process.stdout.write(JSON.stringify({ id: request.id, result: { url: 'https://fixture.invalid/' + request.video + (request.video === 'renew000000' ? '?fast=' + request.fast : ''), duration: 180, ext: 'm4a', abr: 128 } }) + '\n')
})

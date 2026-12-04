import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { request } from 'node:http'
import { createServer } from 'node:net'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}
async function waitFor(get, label) {
  for (let i = 0; i < 180; i++) {
    const value = await get()
    if (value) return value
    await sleep(100)
  }
  throw new Error('Timed out: ' + label)
}
async function peer(origin, cookie, role) {
  const ws = new WebSocket(origin.replace('http', 'ws') + '/ws', { origin, headers: { cookie } })
  const messages = []
  ws.on('message', raw => { messages.push(JSON.parse(raw)) })
  await once(ws, 'open')
  const send = values => ws.send(JSON.stringify({ version: 1, ...values }))
  send({ type: 'hello', role })
  await waitFor(() => messages.some(item => item.type === 'state'), role + ' state')
  return { ws, send, messages }
}
test('host, uploads, ranges, pairing, playlist persistence and display protocol', { timeout: 90000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neon-test-'))
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const env = { ...process.env, NEON_PORT: String(port), NEON_DATA: dir, NEON_BIND: '127.0.0.1', NEON_CERT: '', NEON_KEY: '' }
  let child = spawn(process.execPath, ['server.js'], { env, stdio: 'ignore' })
  const peers = []
  t.after(async () => {
    peers.forEach(ws => ws.terminate())
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit') }
    await fs.rm(dir, { recursive: true, force: true })
  })
  const get = (url, headers) => fetch(origin + url, { headers })
  let cookie = ''
  const post = (url, value, auth = true) => fetch(origin + url, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...(auth ? { cookie } : {}) }, body: JSON.stringify(value) })
  const json = async response => {
    const body = await response.json()
    assert.equal(response.ok, true, JSON.stringify(body))
    return body
  }
  const act = (action, values) => post('/api/action', { action, ...values }).then(json)
  await waitFor(() => get('/api/me').catch(() => null), 'startup')
  assert.equal((await get('/display')).status, 200)
  assert.equal((await get('/api/host')).status, 401)
  assert.equal((await post('/api/action', { action: 'live' }, false)).status, 401)
  const pair = await post('/api/pair', {}, false)
  assert.equal((await pair.json()).role, 'host')
  cookie = pair.headers.get('set-cookie').split(';')[0]
  assert.equal((await fetch(origin + '/api/action', { method: 'POST', headers: { cookie, origin: 'https://external.invalid', 'content-type': 'application/json' }, body: '{}' })).status, 403)
  const host = await get('/api/host', { cookie }).then(json)
  assert.match(host.pairing, /^\d{6}$/)
  assert.equal((await get('/api/qr', { cookie })).headers.get('content-type'), 'image/png')
  const remotePair = (pin, role) => new Promise((resolve, reject) => {
    const body = JSON.stringify({ pin, role })
    const req = request(origin + '/api/pair', { method: 'POST', localAddress: '127.0.0.2', headers: { origin, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, response => {
      response.resume()
      response.on('end', () => resolve(response))
    })
    req.on('error', reject)
    req.end(body)
  })
  assert.equal((await remotePair('abc')).statusCode, 403)
  const remote = await remotePair(host.pairing, 'controller')
  assert.equal(remote.statusCode, 200)
  const remoteCookie = remote.headers['set-cookie'][0].split(';')[0]
  assert.equal((await get('/api/host', { cookie: remoteCookie })).status, 401)
  const control = await peer(origin, remoteCookie, 'controller')
  const display = await peer(origin, cookie, 'display')
  peers.push(control.ws, display.ws)
  display.send({ type: 'report', report: { initialized: true, fullscreen: true } })
  await waitFor(() => control.messages.some(m => m.type === 'report' && m.report.initialized), 'display report')
  const fixture = path.join(dir, 'fixture.mp4')
  const ff = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=2', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', fixture])
  assert.equal(ff.status, 0, String(ff.stderr))
  const bytes = await fs.readFile(fixture)
  const newUpload = (name, data, add = true) => post('/api/uploads', { name, size: data.length, modified: 1, add }).then(json)
  const put = (upload, buffer, offset) => fetch(origin + '/api/uploads/' + upload.id, { method: 'PATCH', body: buffer, headers: { origin, cookie, 'content-type': 'application/octet-stream', 'upload-offset': String(offset) } })
  const completion = async upload => {
    const result = await post(`/api/uploads/${upload.id}/finish`, {}).then(json)
    return waitFor(() => control.messages.flatMap(m => m.jobs || []).find(job => job.id === result.job && ['Done', 'Failed'].includes(job.status)), 'import processing')
  }
  const upload = await newUpload('fixture.mp4', bytes)
  assert.equal((await put(upload, bytes.subarray(0, 500), 100)).status, 409)
  assert.equal((await put(upload, bytes.subarray(0, 500), 0).then(json)).offset, 500)
  const interrupted = request(origin + '/api/uploads/' + upload.id, {
    method: 'PATCH', headers: { cookie, origin, 'content-type': 'application/octet-stream', 'content-length': '6000', 'upload-offset': '500' }
  })
  interrupted.on('error', () => {})
  interrupted.write(bytes.subarray(500, 750))
  await sleep(150)
  interrupted.destroy()
  await sleep(100)
  const resumed = await newUpload('fixture.mp4', bytes)
  assert.deepEqual(resumed, { id: upload.id, offset: 500 })
  await put(upload, bytes.subarray(500), 500).then(json)
  const result = await completion(upload)
  assert.equal(result.status, 'Done', result.error)
  const mediaId = result.result.mediaId
  const duplicate = await newUpload('duplicate.mp4', bytes)
  await put(duplicate, bytes, 0).then(json)
  assert.equal((await completion(duplicate)).result.duplicate, true)
  const bad = await newUpload('invalid.mp4', Buffer.from('invalid stream'), false)
  await put(bad, Buffer.from('invalid stream'), 0).then(json)
  assert.equal((await completion(bad)).status, 'Failed')
  const range = await get(`/media/${mediaId}.mp4`, { cookie, range: 'bytes=10-49' })
  assert.equal(range.status, 206)
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(10, 50))
  assert.equal((await get(`/media/${mediaId}-thumb.jpg`, { cookie })).status, 200)
  assert.equal((await get(`/media/${mediaId}.mp4`)).status, 401)
  const exportList = () => get('/api/export/playlist', { cookie }).then(json)
  const [a, b] = (await exportList()).entries
  await act('edit', { id: a.id, values: { loop: { type: 'Ping-Pong', count: 3, combined: true, start: .2, end: 1.7 }, transition: { type: 'Crossfade', duration: .5 } } })
  await act('move', { id: a.id, to: 1 })
  const reordered = (await exportList()).entries
  assert.deepEqual(reordered.map(cue => cue.id), [b.id, a.id])
  assert.equal(reordered[1].transition.type, 'Crossfade')
  const reverse = (await act('prepare', { id: a.id })).result
  const prepared = await waitFor(() => control.messages.flatMap(m => m.jobs || []).find(job => job.id === reverse && ['Done', 'Failed'].includes(job.status)), 'reverse processing')
  assert.equal(prepared.status, 'Done', prepared.error)
  assert.equal((await get('/media/' + prepared.result.file, { cookie })).status, 200)
  assert.match(prepared.result.combined, /-cycle\.mp4$/)
  assert.equal((await get('/media/' + prepared.result.combined, { cookie })).status, 200)
  const reuse = (await act('prepare', { id: a.id })).result
  assert.equal((await waitFor(() => control.messages.flatMap(m => m.jobs || []).find(job => job.id === reuse && job.status === 'Done'), 'reverse reuse')).result.file, prepared.result.file)
  control.send({ type: 'command', action: 'take', id: a.id, request: 1 })
  assert.equal((await waitFor(() => display.messages.find(m => m.type === 'command'), 'transport command')).id, a.id)
  control.send({ type: 'command', action: 'speed', value: -2, request: 2 })
  assert.match((await waitFor(() => control.messages.find(m => m.type === 'error' && m.request === 2), 'invalid speed')).error, /Invalid playback speed/)
  assert.equal((await post('/api/action', { action: 'deleteMedia', mediaId })).status, 400)
  await act('playlist', { mode: 'duplicate' })
  assert.equal((await exportList()).entries.length, 2)
  assert.notEqual((await exportList()).entries[0].id, b.id)
  await post('/api/revoke', {}, true).then(json)
  assert.equal((await get('/api/export/playlist', { cookie: remoteCookie })).status, 401)
  child.kill()
  await once(child, 'exit')
  child = spawn(process.execPath, ['server.js'], { env, stdio: 'ignore' })
  await waitFor(() => get('/api/me').catch(() => null), 'restart')
  cookie = (await post('/api/pair', {}, false)).headers.get('set-cookie').split(';')[0]
  assert.equal((await exportList()).entries.length, 2)
})

import express from 'express'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createServer } from 'node:http'
import { createServer as secureServer } from 'node:https'
import os from 'node:os'
import { WebSocketServer } from 'ws'
import QRCode from 'qrcode'
import { state, name, playlist, save, id, entry, effects, newPlaylist, mediaDir, tempDir } from './storage.js'
import { formats, toolsReady, jobs, queue, drain, publicJobs, register, reverse, reverseKey, sizeFree, convert } from './processing.js'
import { number, limit } from './public/model.js'

const root = path.dirname(fileURLToPath(import.meta.url))
const app = express()
app.disable('x-powered-by')
if (Boolean(process.env.NEON_CERT) !== Boolean(process.env.NEON_KEY)) throw new Error('Set both NEON_CERT and NEON_KEY to enable HTTPS')
const tls = !!(process.env.NEON_CERT && process.env.NEON_KEY)
const port = Number(process.env.NEON_PORT || (tls ? 8443 : 8080))
const addresses = () => {
  try { return Object.values(os.networkInterfaces()).flat().filter(x => x?.family === 'IPv4' && !x.internal).map(x => x.address) }
  catch { return [] }
}
const url = address => `http${tls ? 's' : ''}://${address}:${port}`
const local = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
const hostNames = (process.env.NEON_HOSTNAMES || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean)
const allowedHost = req => {
  const value = req.headers.host?.toLowerCase() || ''
  const host = value.replace(/:\d+$/, '')
  return ['localhost', '127.0.0.1', '[::1]', ...addresses(), ...hostNames].includes(host)
}
const sameOrigin = req => allowedHost(req) && req.headers.origin === `http${tls ? 's' : ''}://${req.headers.host}`
const sessions = new Map()
const attempts = new Map()
const access = req => {
  const match = /(?:^|; *)neon_live=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')
  const session = match ? sessions.get(match[1]) : null
  return session?.expires > Date.now() ? session : null
}
let pairing = ''
function rotatePin() { pairing = randomInt(100000, 1000000).toString() }
rotatePin()
const requireRole = (...roles) => (req, res, next) => {
  const session = access(req)
  if (!session || !roles.includes(session.role)) return res.status(401).json({ error: 'Pair with the host first' })
  req.session = session
  next()
}
const control = requireRole('host', 'controller')
const admin = requireRole('host')
const any = requireRole('host', 'controller', 'monitor')
const uploads = new Map()
for (const file of fs.readdirSync(tempDir)) {
  if (/^(?:[a-f0-9-]{36}(?:-thumb|-avc)?\.[a-z0-9]+|reverse-[a-zA-Z0-9]+)$/.test(file)) {
    fs.rmSync(path.join(tempDir, file), { recursive: true, force: true })
  }
}
const lockBytes = 256 * 1024 ** 2
const server = tls ? secureServer({ cert: fs.readFileSync(process.env.NEON_CERT), key: fs.readFileSync(process.env.NEON_KEY) }, app) : createServer(app)
server.requestTimeout = 120000
const wss = new WebSocketServer({ noServer: true, maxPayload: 65536 })
let display = null
let latest = null
let displayWarning = ''
let lastCheckpoint = 0
let commandSeq = 0
let errors = 0
const logs = []
function event(message) {
  const record = { at: new Date().toISOString(), message: String(message).slice(0, 500) }
  logs.unshift(record)
  logs.splice(100)
  console.log(JSON.stringify(record))
}
function send(ws, payload) {
  if (ws?.readyState === 1 && ws.bufferedAmount < 2 * 1024 ** 2) ws.send(JSON.stringify(payload))
}
function snapshot() {
  const { restore, ...config } = state
  return { type: 'state', version: 1, ...config, restore, display: !!display, warning: displayWarning, report: latest, jobs: publicJobs(), controllerCount: [...wss.clients].filter(ws => ws.role === 'controller').length }
}
function broadcast(payload) { for (const ws of wss.clients) if (ws.role) send(ws, payload) }
function update() { broadcast(snapshot()) }
function commit() { state.revision++; save(); update() }
function processUpdate() {
  if ([...jobs.values()].some(job => job.status === 'Done')) save()
  update()
}
function sendCommand(action, data = {}) {
  if (!display) throw new Error('Open Display Mode on the host first')
  if (display.bufferedAmount >= 2 * 1024 ** 2) throw new Error('The display connection is backed up')
  send(display, { type: 'command', action, seq: ++commandSeq, ...data })
}
function allowPrep() { if (state.live) throw new Error('Disable Live Event Mode to process media') }

app.use((req, res, next) => {
  if (!allowedHost(req)) return res.status(403).json({ error: 'Use the address printed by NEON LIVE, or configure NEON_HOSTNAMES' })
  const socketOrigin = `ws${tls ? 's' : ''}://${req.headers.host}`
  res.set({
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ${socketOrigin}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'`,
    'Permissions-Policy': 'fullscreen=(self), screen-wake-lock=(self)'
  })
  if (!['GET', 'HEAD'].includes(req.method) && !sameOrigin(req)) return res.status(403).json({ error: 'Origin rejected' })
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store')
  next()
})
app.use(express.json({ limit: '1mb' }))
app.get('/api/me', (req, res) => res.json({ role: access(req)?.role || '', local: local(req) }))
app.post('/api/pair', (req, res) => {
  const { pin, role } = req.body || {}
  const desired = local(req) ? 'host' : role === 'monitor' ? 'monitor' : 'controller'
  if (!local(req)) {
    const address = req.socket.remoteAddress
    const previous = attempts.get(address)
    const attempt = previous?.until > Date.now() ? previous : { count: 0, until: Date.now() + 60000 }
    if (++attempt.count > 8 || attempts.size >= 2048 && !attempts.has(address)) return res.status(429).json({ error: 'Too many pairing attempts. Wait one minute.' })
    attempts.set(address, attempt)
    if (typeof pin !== 'string' || !/^\d{6}$/.test(pin) || !timingSafeEqual(Buffer.from(pin), Buffer.from(pairing))) return res.status(403).json({ error: 'Incorrect pairing code' })
    attempts.delete(address)
  }
  const existing = access(req)
  if (existing?.role === desired) return res.json({ role: desired })
  if (sessions.size >= 200) return res.status(429).json({ error: 'Session limit reached. Revoke paired devices in Host Management.' })
  const token = randomBytes(32).toString('hex')
  sessions.set(token, { role: desired, expires: Date.now() + 12 * 3600000 })
  res.cookie('neon_live', token, { path: '/', httpOnly: true, sameSite: 'strict', secure: tls, maxAge: 12 * 3600000 })
  res.json({ role: desired })
})
app.post('/api/revoke', admin, (req, res) => {
  for (const [token, session] of sessions) if (session.role !== 'host') sessions.delete(token)
  for (const ws of wss.clients) if (!ws.host) ws.close(4003, 'Pair again')
  rotatePin()
  res.json({ ok: true })
})
app.get('/api/host', admin, async (req, res) => res.json({
  name: state.name, pairing, urls: addresses().map(address => url(address) + '/controller'), displayUrl: url('localhost') + '/display', tls, toolsReady,
  disk: await sizeFree(), ram: { total: os.totalmem(), free: os.freemem(), server: process.memoryUsage().rss },
  cpu: os.cpus().length, load: os.platform() === 'win32' ? null : os.loadavg()[0], uptime: process.uptime(), logs, errors, uploads: uploads.size,
  clients: [...wss.clients].filter(ws => ws.role).map(ws => ({ role: ws.role, label: ws.label, latency: ws.latency ?? null }))
}))
app.get('/api/qr', admin, async (req, res) => {
  const host = addresses().find(address => req.query.address === address) || addresses()[0] || 'localhost'
  res.type('png').send(await QRCode.toBuffer(url(host) + '/controller', { width: 208, margin: 2 }))
})

function uploadFor(req, res) {
  const upload = uploads.get(req.params.id)
  if (!upload || upload.owner !== req.session) { res.status(404).json({ error: 'Upload expired or unavailable' }); return null }
  return upload
}
function queueImport(upload) {
  upload.busy = true
  upload.job = queue('Import', upload.name, async signal => {
    try {
      const hash = createHash('sha256')
      await pipeline(fs.createReadStream(upload.file), hash, { signal })
      const result = await register(upload.file, upload, hash.digest('hex'), signal)
      if (upload.add) {
        const target = state.playlists.find(item => item.id === upload.playlist)
        if (target && target.entries.length < 1500) target.entries.push(entry(result.media.id))
      }
      commit()
      return { mediaId: result.media.id, duplicate: result.duplicate }
    } finally {
      uploads.delete(upload.id)
      await fsp.rm(upload.file, { force: true })
    }
  }, processUpdate)
  jobs.get(upload.job).onCancel = () => {
    uploads.delete(upload.id)
    return fsp.rm(upload.file, { force: true })
  }
  return upload.job
}
app.post('/api/uploads', control, async (req, res) => {
  allowPrep()
  if (!toolsReady) throw new Error('Install FFmpeg and FFprobe')
  const uploadName = name(req.body?.name, '')
  const ext = path.extname(uploadName).toLowerCase()
  const size = req.body?.size
  if (!Object.hasOwn(formats, ext) || !Number.isSafeInteger(size) || size < 1 || size > 128 * 1024 ** 3) return res.status(400).json({ error: 'Unsupported file extension or size' })
  if (formats[ext][1].startsWith('image/') && size > 64 * 1024 ** 2) return res.status(400).json({ error: 'Image exceeds 64 MiB' })
  const old = [...uploads.values()].find(x => x.owner === req.session && x.name === uploadName && x.size === size && x.modified === req.body.modified && !x.busy)
  if (old) return res.json({ id: old.id, offset: old.offset })
  if (uploads.size >= 32) return res.status(429).json({ error: 'Too many unfinished uploads' })
  const committed = [...uploads.values()].reduce((sum, x) => sum + x.size - x.offset, 0)
  if (await sizeFree() < size + committed + lockBytes) return res.status(507).json({ error: 'Insufficient disk space' })
  const uploadId = id()
  const upload = { id: uploadId, owner: req.session, file: path.join(tempDir, uploadId + ext), name: uploadName, size, ext, modified: req.body.modified, offset: 0, seen: Date.now(), busy: true, add: req.body.add !== false, playlist: state.active }
  uploads.set(uploadId, upload)
  try { await fsp.writeFile(upload.file, '', { flag: 'wx' }) } catch (error) { uploads.delete(uploadId); throw error }
  upload.busy = false
  res.status(201).json({ id: uploadId, offset: 0 })
})
app.patch('/api/uploads/:id', control, async (req, res) => {
  allowPrep()
  const upload = uploadFor(req, res)
  if (!upload) return
  const bytes = Number(req.headers['content-length'])
  if (req.headers['content-type'] !== 'application/octet-stream' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 8 * 1024 ** 2 || upload.offset + bytes > upload.size) return res.status(400).json({ error: 'Invalid chunk size or type' })
  if (upload.busy || req.headers['upload-offset'] !== String(upload.offset)) return res.status(409).json({ error: 'Upload offset changed', offset: upload.offset })
  upload.busy = true
  let actual = 0
  try {
    if (await sizeFree() < bytes + lockBytes) throw new Error('Disk space reserve reached')
    const counter = new Transform({
      transform(chunk, encoding, callback) {
        actual += chunk.length
        callback(actual > bytes ? new Error('Chunk exceeds declared size') : null, chunk)
      }
    })
    await pipeline(req, counter, fs.createWriteStream(upload.file, { flags: 'a' }))
    if (actual !== bytes) throw new Error('Incomplete chunk')
    upload.offset += bytes
    upload.seen = Date.now()
    res.json({ offset: upload.offset })
  } catch (error) {
    await fsp.truncate(upload.file, upload.offset)
    if (!res.destroyed) res.status(400).json({ error: error.message })
  } finally { upload.busy = false }
})
app.post('/api/uploads/:id/finish', control, (req, res) => {
  allowPrep()
  const upload = uploadFor(req, res)
  if (!upload) return
  if (upload.job) return res.json({ job: upload.job })
  if (upload.busy || upload.offset !== upload.size) return res.status(409).json({ error: 'Upload is incomplete' })
  try { res.json({ job: queueImport(upload) }) } catch (error) { upload.busy = false; throw error }
})
app.delete('/api/uploads/:id', control, async (req, res) => {
  const upload = uploadFor(req, res)
  if (!upload) return
  if (upload.busy) return res.status(409).json({ error: 'Wait for the current chunk or cancel the processing job' })
  uploads.delete(upload.id)
  await fsp.rm(upload.file, { force: true })
  res.json({ ok: true })
})
app.get('/media/:file', any, (req, res) => {
  const file = req.params.file
  if (!/^[a-f0-9-]+(?:-(?:thumb|avc|cycle))?\.[a-z0-9]+$/.test(file)) return res.sendStatus(404)
  const media = Object.values(state.media).find(x => [x.original, x.optimized, x.thumb].includes(file))
  const asset = !media && Object.values(state.assets).find(x => [x.file, x.combined].includes(file))
  if (!media && !asset) return res.sendStatus(404)
  res.type(file.endsWith('-thumb.jpg') ? 'image/jpeg' : file === media?.original ? media.mime : 'video/mp4')
  res.sendFile(file, { root: mediaDir, dotfiles: 'deny', cacheControl: false, headers: { 'Cache-Control': 'private, no-store' } })
})

const findEntry = key => playlist().entries.find(item => item.id === key)
function prep(item) {
  const media = state.media[item?.mediaId]
  if (!media || item.loop.type !== 'Ping-Pong') throw new Error('Select a Ping-Pong video entry')
  const key = reverseKey(item, media)
  const pending = [...jobs.values()].find(job => job.key === key && ['Queued', 'Running'].includes(job.status))
  if (pending) return pending.id
  const task = queue('Reverse', item.name, signal => reverse(item, media, signal), processUpdate)
  jobs.get(task).key = key
  return task
}
function prepConversion(media) {
  const pending = [...jobs.values()].find(job => job.mediaId === media.id && ['Queued', 'Running'].includes(job.status))
  if (pending) return pending.id
  const task = queue('Convert', media.name, signal => convert(media, signal), processUpdate)
  jobs.get(task).mediaId = media.id
  return task
}
function importedPlaylist(source) {
  const next = newPlaylist(name(source?.name, 'Imported playlist'))
  if (!Array.isArray(source?.entries) || source.entries.length > 1500) throw new Error('Invalid playlist file')
  next.entries = source.entries.map(raw => {
    const media = Object.values(state.media).find(item => raw.hash ? item.hash === raw.hash : item.id === raw.mediaId)
    if (!media) throw new Error(`Import the original media before importing this playlist: ${name(raw.name)}`)
    const endTarget = raw.endTargetHash ? Object.values(state.media).find(item => item.hash === raw.endTargetHash)?.id : raw.loop?.endTarget
    return entry(media.id, { ...raw, loop: { ...raw.loop, endTarget } })
  })
  next.repeat = source.repeat === true
  next.mode = ['Manual', 'Shuffle'].includes(source.mode) ? source.mode : 'Sequential'
  return next
}
app.get('/api/export/:type', control, (req, res) => {
  const portable = item => ({ ...item, entries: item.entries.map(raw => ({ ...raw, hash: state.media[raw.mediaId]?.hash, endTargetHash: state.media[raw.loop.endTarget]?.hash })) })
  const type = req.params.type
  const value = type === 'playlist' ? portable(playlist()) : type === 'event' ? { version: 1, playlists: state.playlists.map(portable), active: state.active, settings: { name: state.name, performance: state.performance, fallback: state.fallback, fallbackHash: state.media[state.fallback]?.hash, quick: state.quick, globalEffects: state.globalEffects } } : null
  if (!value) return res.sendStatus(404)
  res.attachment(`neon-live-${type}.json`).json(value)
})
app.get('/api/readiness', control, async (req, res) => {
  const warnings = []
  const exists = file => fsp.access(path.join(mediaDir, file)).then(() => true, () => false)
  if (!display) warnings.push('Open Display Mode on the host')
  if (display && !latest?.initialized) warnings.push('Initialize Display Mode before taking a cue')
  if (display && !latest?.fullscreen) warnings.push('Verify fullscreen or kiosk output on the projector')
  if (displayWarning) warnings.push(displayWarning)
  if (!toolsReady) warnings.push('Install FFmpeg and FFprobe')
  if (!playlist().entries.length) warnings.push('Add media to the active playlist')
  if (!state.fallback) warnings.push('Choose fallback media')
  if (uploads.size || [...jobs.values()].some(job => ['Queued', 'Running'].includes(job.status))) warnings.push('Uploads or processing jobs are pending')
  if (await sizeFree() < 1024 ** 3) warnings.push('Less than 1 GiB of free storage')
  const needs = new Map(playlist().entries.map(item => [item.mediaId, state.media[item.mediaId]]))
  if (state.fallback) needs.set(state.fallback, state.media[state.fallback])
  for (const media of needs.values()) {
    if (!media || !await exists(media.optimized || media.original)) warnings.push(`${media?.name || 'Media'} is missing`)
    else {
      if (!media.compatible) warnings.push(`${media.name} may need an H.264 conversion`)
      if (!await exists(media.thumb)) warnings.push(`${media.name} has no thumbnail`)
    }
  }
  for (const item of playlist().entries) {
    const media = state.media[item.mediaId]
    if (media && item.loop.type === 'Ping-Pong') {
      const asset = state.assets[reverseKey(item, media)]
      if (!asset || !await exists(asset.file)) warnings.push(`${item.name} needs a prepared reverse file`)
      else if (item.loop.combined && (item.loop.end || media.duration) - item.loop.start >= .2 && (item.loop.end || media.duration) - item.loop.start <= 20 && (!asset.combined || !await exists(asset.combined))) warnings.push(`${item.name} needs a prepared combined clip`)
    }
  }
  res.json({ warnings, manual: ['Rehearse sample transitions and loops on the projector', 'Verify the projector aspect ratio, audio and host power settings', 'Disconnect the controller during rehearsal and verify playback continues'] })
})

app.post('/api/action', control, async (req, res) => {
  const b = req.body || {}
  const p = playlist()
  const item = findEntry(b.id)
  const media = state.media[b.mediaId]
  let result
  switch (b.action) {
    case 'add':
      if (!Array.isArray(b.ids) || b.ids.length > 1500 - p.entries.length) throw new Error('Playlist limit is 1500 entries')
      p.entries.push(...b.ids.map(key => entry(key)))
      break
    case 'edit':
      if (!item) throw new Error('Entry no longer exists')
      Object.assign(item, { ...entry(item.mediaId, { ...item, ...b.values }), id: item.id })
      break
    case 'transitionAll':
      if (!item) throw new Error('Entry no longer exists')
      for (const cue of p.entries) cue.transition = entry(cue.mediaId, { transition: b.values }).transition
      break
    case 'move': {
      if (!item) throw new Error('Entry no longer exists')
      const from = p.entries.indexOf(item)
      p.entries.splice(from, 1)
      p.entries.splice(Math.floor(limit(number(b.to, from), 0, p.entries.length)), 0, item)
      break
    }
    case 'remove':
      if (state.live || b.id === latest?.id && latest?.playing) throw new Error('Stop playback and leave Live Event Mode before removing cues')
      p.entries = p.entries.filter(x => x.id !== b.id)
      break
    case 'duplicate':
      if (item) p.entries.splice(p.entries.indexOf(item) + 1, 0, entry(item.mediaId, item))
      break
    case 'quick':
      if (!item) throw new Error('Entry no longer exists')
      state.quick = state.quick.includes(item.id) ? state.quick.filter(key => key !== item.id) : [...state.quick, item.id].slice(-9)
      break
    case 'playlist':
      if (state.live && !['rename', 'options'].includes(b.mode)) throw new Error('Leave Live Event Mode to replace the playlist')
      if (b.mode === 'new') {
        const next = newPlaylist(name(b.name))
        state.playlists.push(next)
        state.active = next.id
      } else if (b.mode === 'rename') p.name = name(b.name)
      else if (b.mode === 'options') {
        p.mode = ['Manual', 'Shuffle'].includes(b.playMode) ? b.playMode : 'Sequential'
        p.repeat = b.repeat === true
      } else if (b.mode === 'select' && state.playlists.some(x => x.id === b.id)) state.active = b.id
      else if (b.mode === 'duplicate') {
        const next = importedPlaylist({ ...p, name: p.name + ' copy' })
        state.playlists.push(next)
        state.active = next.id
      } else if (b.mode === 'delete' && state.playlists.length > 1) {
        state.playlists = state.playlists.filter(x => x.id !== state.active)
        state.active = state.playlists[0].id
      } else throw new Error('Choose a valid playlist action')
      break
    case 'import':
      if (state.live) throw new Error('Leave Live Event Mode to import an event')
      if (Array.isArray(b.content?.playlists)) {
        if (req.session.role !== 'host') throw new Error('Restore event configuration from Host Management')
        if (b.content.version !== 1 || !b.content.playlists.length || b.content.playlists.length > 100) throw new Error('Unsupported event configuration')
        const imported = b.content.playlists.map(importedPlaylist)
        const index = b.content.playlists.findIndex(candidate => candidate.id === b.content.active)
        state.playlists.push(...imported)
        state.active = imported[Math.max(0, index)].id
        const config = b.content.settings || {}
        state.name = name(config.name, state.name)
        state.globalEffects = effects(config.globalEffects || {})
        state.performance = config.performance === true
        state.fallback = config.fallbackHash ? Object.values(state.media).find(media => media.hash === config.fallbackHash)?.id || '' : state.media[config.fallback] ? config.fallback : ''
        const quick = new Set(Array.isArray(config.quick) ? config.quick : [])
        state.quick = imported.flatMap((list, i) => list.entries.filter((_, j) => quick.has(b.content.playlists[i].entries[j].id)).map(cue => cue.id)).slice(0, 9)
      } else {
        const next = importedPlaylist(b.content)
        state.playlists.push(next)
        state.active = next.id
      }
      break
    case 'media':
      if (!media) throw new Error('Media no longer exists')
      media.name = name(b.name, media.name)
      media.favorite = b.favorite === true
      media.tags = name(b.tags, '')
      break
    case 'deleteMedia':
      if (!media || req.session.role !== 'host' || state.live) throw new Error('Deletion is available in Host Management outside Live Event Mode')
      if (Object.values(state.playlists).some(x => x.entries.some(y => y.mediaId === media.id)) || state.fallback === media.id || latest?.mediaId === media.id || [...jobs.values()].some(job => ['Queued', 'Running'].includes(job.status))) throw new Error('Remove references and finish processing before deleting media')
      delete state.media[media.id]
      const files = [media.original, media.optimized, media.thumb].filter(Boolean)
      for (const [key, asset] of Object.entries(state.assets)) if (asset.mediaId === media.id) {
        delete state.assets[key]
        files.push(...[asset.file, asset.combined].filter(Boolean))
      }
      commit()
      await Promise.all(files.map(file => fsp.rm(path.join(mediaDir, file), { force: true })))
      return res.json({ ok: true })
    case 'live':
      if (b.enabled && (uploads.size || [...jobs.values()].some(job => ['Queued', 'Running'].includes(job.status)))) throw new Error('Complete or cancel active uploads and processing before entering Live Event Mode')
      state.live = b.enabled === true
      if (!state.live) void drain(processUpdate)
      break
    case 'preferences':
      state.name = name(b.name, state.name)
      state.performance = b.performance === true
      state.fallback = media?.id || ''
      break
    case 'effects':
      state.globalEffects = effects(b.values || {})
      break
    case 'prepare':
      allowPrep()
      result = prep(item)
      break
    case 'prepareAll':
      allowPrep()
      result = [
        ...new Set(p.entries.map(cue => cue.mediaId).concat(state.fallback ? [state.fallback] : []))
      ].map(id => state.media[id]).filter(media => media?.kind === 'video' && !media.compatible).map(prepConversion)
      result.push(...p.entries.filter(x => x.loop.type === 'Ping-Pong').map(prep))
      break
    case 'convert':
      allowPrep()
      if (media?.kind !== 'video') throw new Error('Select a video')
      result = prepConversion(media)
      break
    case 'cancel': {
      const job = jobs.get(b.id)
      if (!job || !['Queued', 'Running'].includes(job.status)) throw new Error('Job is no longer active')
      job.controller.abort()
      if (job.status === 'Queued') {
        job.status = 'Cancelled'
        await job.onCancel?.()
      }
      break
    }
    default: throw new Error('Unknown action')
  }
  commit()
  res.json({ ok: true, result })
})

const transport = new Set(['take', 'toggle', 'stop', 'restart', 'next', 'previous', 'seek', 'speed', 'skipLoop', 'exitLoop', 'restartLoop', 'restartAll', 'reverseDirection', 'blackout', 'freeze', 'audio', 'fallback', 'return', 'restore'])
function validMediaAction(message) {
  const { action } = message
  if (!transport.has(action)) throw new Error('Unknown transport action')
  if (action === 'take' && !findEntry(message.id)) throw new Error('That cue is unavailable')
  if (action === 'seek' && (!Number.isFinite(message.value) || message.value < 0)) throw new Error('Invalid seek position')
  if (action === 'speed' && (!Number.isFinite(message.value) || message.value < 0.25 || message.value > 4)) throw new Error('Invalid playback speed')
  if (action === 'audio' && (!Number.isFinite(message.volume) || message.volume < 0 || message.volume > 1)) throw new Error('Invalid volume')
  if (action === 'fallback' && !state.fallback) throw new Error('Choose fallback media first')
  if (action === 'restore' && !state.restore) throw new Error('No checkpoint to restore')
  return {
    id: typeof message.id === 'string' ? message.id : undefined,
    value: number(message.value, undefined), muted: message.muted !== false, volume: number(message.volume, undefined),
    exit: ['Now', 'Direction', 'Cycle'].includes(message.exit) ? message.exit : 'Cycle'
  }
}
server.on('upgrade', (req, socket, head) => {
  const session = access(req)
  if (!sameOrigin(req) || req.url !== '/ws' || !session || wss.clients.size >= 64) { socket.destroy(); return }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, session))
})
wss.on('connection', (ws, req, session) => {
  ws.alive = true
  ws.host = session.role === 'host'
  ws.expires = session.expires
  const hello = setTimeout(() => { if (!ws.role) ws.close(4000, 'Hello required') }, 5000)
  ws.on('pong', () => { ws.alive = true; ws.latency = Date.now() - ws.lastPing })
  ws.on('error', error => event(error.message))
  ws.on('close', () => {
    clearTimeout(hello)
    if (ws === display) {
      display = null
      displayWarning = 'Display disconnected'
    }
    update()
  })
  ws.on('message', raw => {
    let m
    try {
      m = JSON.parse(raw)
      if (!m || typeof m !== 'object' || m.version !== 1) throw new Error('Invalid message version')
      if (m.type === 'hello' && !ws.role) {
        if (m.role === 'display') {
          if (!local(req) || !ws.host) throw new Error('Open Display Mode on the host')
          if (display && display !== ws) { display.close(4009, 'A newer display connected'); }
          display = ws
          displayWarning = ''
        }
        ws.role = m.role === 'display' ? 'display' : session.role === 'monitor' ? 'monitor' : 'controller'
        ws.label = name(m.label, ws.role)
        update()
      } else if (m.type === 'report' && ws === display) {
        const report = m.report || {}
        const fields = ['id', 'mediaId', 'position', 'duration', 'cycle', 'elapsed', 'direction', 'playing', 'paused', 'blackout', 'freeze', 'speed', 'muted', 'volume', 'initialized', 'fullscreen', 'width', 'height', 'dropped', 'frames', 'buffering', 'pending', 'wakeLock', 'playlistId', 'exit', 'usingFallback']
        latest = Object.fromEntries(fields.flatMap(key => ['number', 'string', 'boolean'].includes(typeof report[key]) ? [[key, typeof report[key] === 'string' ? report[key].slice(0, 150) : report[key]]] : []))
        if (report.error) { displayWarning = name(report.error, 'Playback error'); errors++; event(displayWarning) }
        else if (latest.playing && !latest.usingFallback) displayWarning = ''
        if (latest.id && Date.now() - lastCheckpoint > 4000) {
          lastCheckpoint = Date.now()
          state.restore = latest
          save()
        }
        broadcast({ type: 'report', report: latest, warning: displayWarning })
      } else if (m.type === 'command' && ws.role === 'controller') {
        sendCommand(m.action, validMediaAction(m))
        send(ws, { type: 'ack', request: m.request })
      } else throw new Error('Message or role is not permitted')
    } catch (error) {
      send(ws, { type: 'error', request: m?.request, error: error.message })
    }
  })
})
const maintenance = setInterval(() => {
  const now = Date.now()
  broadcast({ type: 'heartbeat' })
  for (const ws of wss.clients) {
    if (!ws.alive || ws.expires < now) ws.terminate()
    else { ws.alive = false; ws.lastPing = now; ws.ping() }
  }
  for (const [token, session] of sessions) if (session.expires < now) sessions.delete(token)
  for (const [address, attempt] of attempts) if (attempt.until < now) attempts.delete(address)
  for (const [key, upload] of uploads) if (!upload.busy && now - upload.seen > 3600000) {
    uploads.delete(key)
    void fsp.rm(upload.file, { force: true }).catch(error => event(error.message))
  }
}, 15000)
maintenance.unref()
app.get(['/', '/controller', '/display', '/host', '/settings'], (req, res) => {
  const page = req.path === '/' ? 'index' : req.path === '/settings' ? 'controller' : req.path.slice(1)
  res.sendFile(page + '.html', { root: path.join(root, 'public') })
})
app.use(express.static(path.join(root, 'public'), { index: false }))
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  const status = Number.isInteger(error.status) ? error.status : error.code ? 500 : 400
  if (status >= 500) { errors++; event(error.message) }
  res.status(status).json({ error: status >= 500 ? 'Host operation failed. See Host Management logs.' : error.message })
})
server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Set NEON_PORT to another port.` : error.message); process.exitCode = 1 })
server.listen(port, process.env.NEON_BIND || '0.0.0.0', () => {
  event('NEON LIVE started')
  console.log('Host Management  ' + url('localhost') + '/host')
  console.log('Projector        ' + url('localhost') + '/display')
  for (const address of addresses()) console.log('LAN Controller   ' + url(address) + '/controller')
  if (!toolsReady) console.log('FFmpeg and FFprobe are required for media imports and processing.')
})

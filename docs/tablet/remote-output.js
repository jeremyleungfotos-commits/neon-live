import { Peer, QRCode } from '../vendor/pairing.js'

const signalOptions = {
  debug: 0,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      {
        urls: [
          'turn:eu-0.turn.peerjs.com:3478',
          'turn:us-0.turn.peerjs.com:3478',
          'turn:eu-0.turn.peerjs.com:3478?transport=tcp',
          'turn:us-0.turn.peerjs.com:3478?transport=tcp'
        ],
        username: 'peerjs',
        credential: 'peerjsp'
      }
    ]
  }
}
const protocol = 'neon-receiver-1'
const maxBytes = 128 * 1024 * 1024
const chunkBytes = 16 * 1024
const validId = /^neon-[a-f0-9]{32}$/
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const put = (conn, value) => { if (conn?.open) conn.send(JSON.stringify(value)) }
const message = input => {
  if (typeof input !== 'string' || input.length > 4096) return null
  try { return JSON.parse(input) } catch { return null }
}

function fileType(clip) {
  if (clip.file.type.startsWith(clip.kind + '/') && clip.file.type !== 'image/svg+xml') return clip.file.type
  if (clip.kind === 'video') return /\.webm$/i.test(clip.name) ? 'video/webm' : 'video/mp4'
  return 'image/jpeg'
}

export function createRemoteOutput(read, status, receiverLink, ready) {
  let peer
  let connection
  let sentCue
  let completedCue
  let lastFrame
  let lastSent = 0
  let generation = 0
  let transferTimer
  let state = ''

  function display(text) {
    state = text
    status(text)
  }

  function disconnect() {
    generation++
    clearTimeout(transferTimer)
    lastFrame = sentCue = completedCue = null
    const previous = connection
    connection = null
    previous?.close()
    if (previous) ready(null)
  }

  async function sendFile(clip, conn, version) {
    display(`Sending ${clip.name} to receiver…`)
    put(conn, { type: 'begin', cue: clip.id, kind: clip.kind, size: clip.file.size, mime: fileType(clip) })
    let offset = 0
    while (offset < clip.file.size) {
      if (version !== generation || !conn.open) return
      if (conn.dataChannel.bufferedAmount > 512 * 1024) {
        await wait(20)
        continue
      }
      const part = await clip.file.slice(offset, offset + chunkBytes).arrayBuffer()
      if (version !== generation || !conn.open) return
      conn.send(part)
      offset += part.byteLength
    }
    put(conn, { type: 'end', cue: clip.id })
  }

  function update(force = false) {
    if (!connection?.open) return
    const current = read()
    const clip = current.clip
    const now = performance.now()
    const frame = {
      type: 'frame', cue: clip?.id ?? null, time: current.time,
      transition: current.transition, speed: current.speed,
      playing: current.playing, reverse: current.reverse, blackout: current.blackout
    }
    const changed = !lastFrame || ['cue', 'playing', 'reverse', 'blackout'].some(key => frame[key] !== lastFrame[key])
    if (!force && !changed && now - lastSent < (current.reverse ? 100 : 250)) return
    const conn = connection
    if (conn.dataChannel.bufferedAmount < 610 * 1024) {
      put(conn, frame)
      lastFrame = frame
      lastSent = now
    }
    if (frame.cue === sentCue) return
    const version = ++generation
    clearTimeout(transferTimer)
    sentCue = frame.cue
    completedCue = null
    if (!clip) {
      display('Receiver connected. Select a cue.')
      return
    }
    if (!clip.file.size || clip.file.size > maxBytes) {
      display('This file exceeds the 128 MiB receiver limit or is empty.')
      put(conn, { type: 'unavailable', cue: clip.id })
      ready(null)
      return
    }
    transferTimer = setTimeout(() => {
      if (version !== generation) return
      generation++
      display('The media transfer timed out. Try reconnecting the receiver.')
      put(conn, { type: 'unavailable', cue: clip.id })
      ready(null)
    }, 120000)
    sendFile(clip, conn, version).catch(() => {
      if (version !== generation) return
      clearTimeout(transferTimer)
      display('The media could not be sent to the receiver.')
      put(conn, { type: 'unavailable', cue: clip.id })
      ready(null)
    })
  }

  function accept(conn) {
    if (conn.metadata?.protocol !== protocol || conn.serialization !== 'raw' || connection) {
      conn.close()
      return
    }
    connection = conn
    conn.on('open', () => {
      if (connection !== conn) return
      display('Receiver connected.')
      update(true)
    })
    conn.on('data', input => {
      const data = message(input)
      if (connection !== conn || data?.type !== 'ready' || data.cue !== sentCue) return
      completedCue = data.cue
      clearTimeout(transferTimer)
      display('Receiver connected · media ready')
      ready(completedCue)
      update(true)
    })
    const lost = () => {
      if (connection !== conn) return
      disconnect()
      display('Receiver disconnected. Open the pairing link again.')
    }
    conn.on('error', lost)
    conn.on('close', lost)
  }

  return {
    open() {
      if (peer) {
        status(state)
        return
      }
      display('Creating a private receiver link…')
      const id = 'neon-' + crypto.randomUUID().replaceAll('-', '')
      peer = new Peer(id, signalOptions)
      peer.on('open', () => {
        const link = new URL('../receiver/', location.href)
        link.hash = 'pair=' + id
        receiverLink(link.href)
        display('Open this link on the other device.')
      })
      peer.on('connection', accept)
      peer.on('error', () => {
        if (connection?.open) return
        peer?.destroy()
        peer = null
        receiverLink('')
        display('Pairing service unavailable. Try again or use the projector host setup.')
      })
    },
    close() {
      disconnect()
      peer?.destroy()
      peer = null
      receiverLink('')
      display('Pairing closed.')
    },
    canPrepare(clip) {
      return Boolean(connection?.open && clip.file.size > 0 && clip.file.size <= maxBytes && completedCue !== clip.id)
    },
    update
  }
}

export function parsePairing(input) {
  try {
    const link = new URL(input)
    if (link.origin !== location.origin || link.pathname !== location.pathname) return null
    const id = new URLSearchParams(link.hash.slice(1)).get('pair')
    return validId.test(id || '') ? id : null
  } catch { return null }
}

export function connectRemoteOutput(id, apply, status) {
  let conn
  let pending
  let displayed
  let frame
  let closed = false
  let timeout
  const peer = new Peer(signalOptions)
  status('Connecting to the dashboard…')
  const fail = text => {
    if (closed) return
    status(text)
    closed = true
    clearTimeout(timeout)
    pending = null
    peer.destroy()
  }
  timeout = setTimeout(() => fail('Connection timed out. Check that the dashboard is open and try again.'), 16000)
  peer.on('open', () => {
    conn = peer.connect(id, { reliable: true, serialization: 'raw', metadata: { protocol } })
    conn.on('open', () => {
      clearTimeout(timeout)
      status('Dashboard connected. Select a cue on the dashboard.')
    })
    conn.on('data', input => {
      if (input instanceof ArrayBuffer) {
        if (!pending || !input.byteLength || input.byteLength > chunkBytes || pending.bytes + input.byteLength > pending.size) return
        pending.parts.push(input)
        pending.bytes += input.byteLength
        return
      }
      const data = message(input)
      if (!data) return
      if (data.type === 'frame') {
        frame = data
        if (!data.cue || displayed === data.cue) apply(data)
        else apply({ ...data, cue: null, kind: null, loading: true })
      } else if (data.type === 'begin') {
        if (typeof data.cue !== 'string' || !Number.isSafeInteger(data.size) || data.size <= 0 || data.size > maxBytes ||
          !['image', 'video'].includes(data.kind) || typeof data.mime !== 'string' ||
          !data.mime.startsWith(data.kind + '/') || data.mime === 'image/svg+xml') return
        pending = { ...data, bytes: 0, parts: [] }
        status('Receiving media from the dashboard…')
      } else if (data.type === 'end' && pending?.cue === data.cue && pending.bytes === pending.size) {
        displayed = pending.cue
        apply({
          ...frame, cue: displayed, kind: pending.kind,
          file: new Blob(pending.parts, { type: pending.mime })
        })
        pending = null
        put(conn, { type: 'ready', cue: displayed })
        status('Dashboard connected · media ready')
      } else if (data.type === 'unavailable') {
        pending = null
        status('This cue is unavailable. The other device can send files up to 128 MiB.')
      }
    })
    conn.on('close', () => fail('Dashboard disconnected. Reopen the pairing link to reconnect.'))
    conn.on('error', () => fail('The devices could not connect. Try the same Wi-Fi and reopen the link.'))
  })
  peer.on('error', () => fail('The devices could not connect. Check the dashboard and network, then reopen the link.'))
  return () => {
    closed = true
    clearTimeout(timeout)
    pending = null
    peer.destroy()
  }
}

export function drawPairingCode(canvas, link) {
  return QRCode.toCanvas(canvas, link, { width: 216, margin: 2, errorCorrectionLevel: 'M' })
}

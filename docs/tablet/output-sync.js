const channelName = 'neon-live-output-v1'

export function createOutputSender(read, connectionStatus = () => {}) {
  if (!globalThis.BroadcastChannel) return null
  const channel = new BroadcastChannel(channelName)
  const id = crypto.randomUUID()
  const viewers = new Map()
  let previous = null
  let sampled = 0

  function update(force = false) {
    const now = performance.now()
    const current = read()
    const clip = current.clip
    const state = {
      type: 'output', sender: id, cue: clip?.id ?? null, kind: clip?.kind ?? null,
      transition: current.transition, speed: current.speed,
      time: current.time, playing: current.playing, reverse: current.reverse, blackout: current.blackout
    }
    const changed = !previous || ['cue', 'playing', 'reverse', 'blackout'].some(key => state[key] !== previous[key])
    if (!force && !changed && now - sampled < (current.reverse ? 95 : 250)) return
    for (const [viewer, session] of viewers) {
      if (now - session.seen > 12000) {
        viewers.delete(viewer)
        continue
      }
      channel.postMessage({
        ...state, viewer,
        ...(clip && session.cue !== clip.id ? { file: clip.file } : {})
      })
      session.cue = state.cue
    }
    connectionStatus(viewers.size > 0)
    previous = state
    sampled = now
  }

  channel.onmessage = ({ data }) => {
    if (!data || typeof data.viewer !== 'string' || (data.sender && data.sender !== id)) return
    if (data.type === 'receiver-leave') {
      viewers.delete(data.viewer)
      connectionStatus(viewers.size > 0)
    } else if (data.type === 'receiver-hello') {
      viewers.set(data.viewer, { seen: performance.now(), cue: null })
      update(true)
    } else if (data.type === 'receiver-heartbeat' && viewers.has(data.viewer)) {
      viewers.get(data.viewer).seen = performance.now()
      update(true)
    }
  }
  return { id, update }
}

export function receiveOutput(onFrame, sender = null) {
  if (!globalThis.BroadcastChannel) return null
  const channel = new BroadcastChannel(channelName)
  const viewer = crypto.randomUUID()
  let selected = sender
  let lastFrame = 0
  let hasCue = false
  const send = type => channel.postMessage({ type, viewer, sender: selected })
  channel.onmessage = ({ data }) => {
    if (data?.type !== 'output' || data.viewer !== viewer || selected && data.sender !== selected) return
    if (!selected && data.cue) selected = data.sender
    if (selected && !data.cue && !hasCue) {
      lastFrame = performance.now()
      return
    }
    hasCue = Boolean(data.cue)
    lastFrame = performance.now()
    onFrame(data)
  }
  const timer = setInterval(() => {
    if (performance.now() - lastFrame > 5500) {
      selected = sender
      send('receiver-hello')
    } else send('receiver-heartbeat')
  }, 2000)
  function greet() { send('receiver-hello') }
  window.addEventListener('pageshow', greet)
  window.addEventListener('pagehide', () => send('receiver-leave'))
  greet()
  return () => {
    clearInterval(timer)
    send('receiver-leave')
    channel.close()
  }
}

import { identity, connection } from './connection.js'
import { blankLoop, blankEffects, bounds, limit, loopBoundary } from './model.js'

const stage = document.querySelector('#stage')
const blackout = document.querySelector('#blackout')
const slots = [0, 1].map(() => {
  const shell = document.createElement('div')
  shell.className = 'deck'
  stage.append(shell)
  return { shell, node: null, file: '' }
})
let state, link, session, focus = null, active = null, pending, serial = 0, wake
let preloadKey = '', boundaryBusy = false, black = false, frozen = false, initialized = false, muted = true, volume = 1, warning = ''
let resumeFallback, lastReport = 0, lastTick = performance.now()
const list = () => state?.playlists.find(item => item.id === state.active)
const key = (cue, media) => {
  const [start, end] = bounds(cue, media)
  return Object.values(state.assets).find(asset => asset.mediaId === media.id && asset.start === start && asset.end === end)
}
function report(force = false) {
  const now = performance.now()
  if (!force && now - lastReport < 450) return
  lastReport = now
  const video = focus?.node instanceof HTMLVideoElement ? focus.node : null
  const quality = video?.getVideoPlaybackQuality?.()
  const position = active && currentPosition()
  if (link?.send({
    type: 'report', report: {
      id: active?.cue.id || '', mediaId: active?.media.id || '', playlistId: list()?.id, position: position || 0,
      duration: active ? bounds(active.cue, active.media)[1] : 0, cycle: active?.cycle || 1, elapsed: active?.elapsed || 0,
      direction: active?.direction || 'Forward', playing: !!active && !active.paused && !frozen, paused: !active || active.paused,
      speed: active?.speed || 1, blackout: black, freeze: frozen, initialized,
      fullscreen: !!document.fullscreenElement, width: window.innerWidth, height: window.innerHeight,
      muted, volume, dropped: quality?.droppedVideoFrames, frames: quality?.totalVideoFrames, wakeLock: !!wake && !wake.released,
      buffering: !!video && !video.paused && video.readyState < 3, pending: pending?.id || '',
      exit: active?.exit || '', usingFallback: !!active?.fallback, error: warning
    }
  })) warning = ''
}
function caution(error) { warning = error instanceof Error ? error.message : String(error); report(true) }
function currentPosition() {
  if (!active) return 0
  if (active.media.kind === 'image') return active.position
  if (active.direction === 'Reverse') {
    const [start, end] = bounds(active.cue, active.media)
    return limit(end - (focus?.node?.currentTime || 0) + (active.combined?.forward || 0), start, end)
  }
  return (focus?.node?.currentTime || 0) + (active.combined ? bounds(active.cue, active.media)[0] : 0)
}
function clean(slot) {
  if (!slot?.node) return
  if (slot.node instanceof HTMLVideoElement) {
    slot.node.pause()
    slot.node.removeAttribute('src')
    slot.node.load()
  }
  slot.shell.replaceChildren()
  slot.node = null
  slot.file = ''
  slot.shell.style.opacity = '0'
}
function waitFor(node, checks, eventNames, signal) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Timed out while loading media')), 12000)
    function finish(error) {
      clearTimeout(timeout)
      for (const event of eventNames) node.removeEventListener(event, ready)
      node.removeEventListener('error', fail)
      signal.removeEventListener('abort', cancel)
      error ? reject(error) : resolve()
    }
    function ready() { if (checks()) finish() }
    function fail() { finish(new Error('The host browser could not decode or load this media')) }
    function cancel() { finish(new DOMException('Cue replaced', 'AbortError')) }
    for (const event of eventNames) node.addEventListener(event, ready)
    node.addEventListener('error', fail)
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    else if (node.error) fail()
    else ready()
  })
}
function applyLook(node, cue) {
  if (!node) return
  const local = cue.effects, global = state.globalEffects
  const mix = (key, unit = '%') => `${key === 'saturation' ? 'saturate' : key === 'hue' ? 'hue-rotate' : key}(${local[key]}${unit}) ${key === 'saturation' ? 'saturate' : key === 'hue' ? 'hue-rotate' : key}(${global[key]}${unit})`
  node.style.objectFit = cue.fit
  node.style.filter = state.performance ? '' : ['brightness', 'contrast', 'saturation', 'grayscale', 'invert'].map(x => mix(x)).concat(mix('hue', 'deg'), mix('blur', 'px')).join(' ')
  const scale = local.zoom * global.zoom / 10000
  node.style.transform = `rotate(${local.rotation + global.rotation}deg) scale(${scale * (local.flipX !== global.flipX ? -1 : 1)}, ${scale * (local.flipY !== global.flipY ? -1 : 1)})`
}
const imageAnimations = { 'Ken Burns': 'ken', 'Pan horizontal': 'pan-x', 'Pan vertical': 'pan-y', Rotate: 'rotate', Fade: 'fade' }
function configured(slot, item, file) {
  if (slot.file === file && slot.node && !slot.node.error && !(slot.node instanceof HTMLImageElement && slot.node.complete && !slot.node.naturalWidth)) return slot.node
  clean(slot)
  const node = document.createElement(item.kind === 'video' ? 'video' : 'img')
  if (item.kind === 'video') {
    node.playsInline = true
    node.preload = 'auto'
    node.muted = true
    node.disablePictureInPicture = true
    node.disableRemotePlayback = true
  } else node.alt = ''
  slot.node = node
  slot.file = file
  slot.shell.append(node)
  node.src = '/media/' + file
  return node
}
function effectFrames(type) {
  const slide = { 'Slide Left': ['100%', 0], 'Slide Right': ['-100%', 0], 'Slide Up': [0, '100%'], 'Slide Down': [0, '-100%'] }[type]
  if (slide) return [{ transform: `translate(${slide.join(',')})` }, { transform: 'translate(0,0)' }]
  if (type === 'Horizontal Wipe') return [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0)' }]
  if (type === 'Vertical Wipe') return [{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0)' }]
  if (type === 'Zoom') return [{ opacity: 0, transform: 'scale(1.2)' }, { opacity: 1, transform: 'scale(1)' }]
  if (type === 'Blur') return [{ opacity: 0, filter: 'blur(16px)' }, { opacity: 1, filter: 'blur(0)' }]
  return [{ opacity: 0 }, { opacity: 1 }]
}
function animate(slot, frames, duration, easing) {
  const animation = slot.shell.animate(frames, { duration, easing })
  return animation.finished.catch(() => {})
}
function readyPlayback(node) {
  if (node instanceof HTMLVideoElement) return node.play()
  return Promise.resolve()
}
function syncPause() {
  if (!active || !focus?.node) return
  const paused = active.paused || frozen
  if (focus.node instanceof HTMLVideoElement) {
    if (paused) focus.node.pause()
    else void focus.node.play().catch(caution)
  } else focus.node.style.animationPlayState = paused ? 'paused' : 'running'
}
async function take(cue, options = {}) {
  if (!cue || !initialized) {
    if (!initialized) caution('Click the black Display Mode window once to initialize it')
    return false
  }
  const media = state.media[cue.mediaId]
  if (!media) { caution('The selected media is unavailable'); return false }
  const asset = cue.loop.type === 'Ping-Pong' ? key(cue, media) : null
  const reverse = options.direction === 'Reverse' ? asset : null
  const combined = cue.loop.combined && asset?.combined ? asset : null
  if (options.direction === 'Reverse' && !reverse) { caution('Reverse asset is missing. Prepare it in the controller.'); return false }
  const turn = ++serial
  pending?.abort.abort()
  const abort = new AbortController()
  pending = { id: cue.id, abort }
  report(true)
  const prev = focus, old = active, slot = slots.find(deck => deck !== focus)
  for (const deck of slots) deck.shell.getAnimations().forEach(animation => animation.cancel())
  if (prev) { prev.shell.style.opacity = '1'; prev.shell.style.zIndex = '1' }
  slot.shell.style.opacity = '0'
  slot.shell.style.zIndex = '2'
  const file = combined?.combined || reverse?.file || media.optimized || media.original
  const node = configured(slot, media, file)
  const [start, end] = bounds(cue, media)
  const position = limit(options.position ?? (reverse ? end : start), start, end)
  const paused = options.paused === true
  const speed = options.speed || cue.speed
  try {
    applyLook(node, cue)
    if (node instanceof HTMLVideoElement) {
      await waitFor(node, () => node.readyState >= 1, ['loadedmetadata'], abort.signal)
      const target = limit(reverse ? (combined?.forward || 0) + end - position : combined ? position - start : position, 0, Math.max(0, node.duration - 0.001))
      if (Math.abs(node.currentTime - target) > 0.001) node.currentTime = target
      node.playbackRate = speed
      await waitFor(node, () => node.readyState >= 2 && !node.seeking, ['seeked', 'loadeddata', 'canplay'], abort.signal)
      if (!paused && !frozen) await readyPlayback(node)
    } else {
      await waitFor(node, () => node.complete && node.naturalWidth > 0, ['load'], abort.signal)
      node.className = imageAnimations[cue.animation] || ''
      node.style.setProperty('--cue-duration', `${(cue.duration || 20) / speed}s`)
      node.style.animationPlayState = paused || frozen ? 'paused' : 'running'
    }
    if (turn !== serial) return false
    if (prev?.node instanceof HTMLVideoElement) { prev.node.muted = true; prev.node.pause() }
    const transition = options.cut || state.performance ? { type: 'Cut' } : old?.cue.transition || { type: 'Cut' }
    focus = slot
    active = { cue, media, paused, speed, position, combined, cycle: options.cycle || 1, direction: reverse ? 'Reverse' : 'Forward', elapsed: options.elapsed || 0, exit: options.exit || '', fallback: options.fallback === true, held: false }
    preloadKey = ''
    pending = null
    boundaryBusy = false
    if (node instanceof HTMLVideoElement) {
      node.volume = volume
      node.muted = muted || !!reverse || !!combined
      node.onended = () => {
        if (focus !== slot) return
        if (active.combined) active.direction = 'Reverse'
        void boundary()
      }
      node.onerror = () => { if (focus === slot) void mediaError(cue, 'The current video stopped decoding') }
    }
    slot.shell.style.opacity = '1'
    if (prev && transition.type !== 'Cut' && transition.duration) {
      const ms = transition.duration * 1000
      if (transition.type === 'Dip to Black' || transition.type === 'Fade') {
        prev.shell.style.opacity = '0'
        void Promise.all([
          animate(prev, [{ opacity: 1 }, { opacity: 1, offset: .001 }, { opacity: 0, offset: .5 }, { opacity: 0 }], ms, transition.easing),
          animate(slot, [{ opacity: 0 }, { opacity: 0, offset: .5 }, { opacity: 1 }], ms, transition.easing)
        ]).then(() => { if (turn === serial) clean(prev) })
      } else {
        void animate(slot, effectFrames(transition.type), ms, transition.easing).then(() => { if (turn === serial) clean(prev) })
      }
    } else clean(prev)
    report(true)
    return true
  } catch (error) {
    if (turn !== serial || error.name === 'AbortError') return false
    pending = null
    boundaryBusy = false
    clean(slot)
    await mediaError(cue, error.message, options.fallback)
    return false
  }
}
function fallbackCue(media) {
  return { id: 'fallback', mediaId: media.id, name: media.name, speed: 1, duration: 0, fit: 'contain', loop: { ...blankLoop(), type: media.kind === 'video' ? 'Normal' : 'Off', count: 0 }, effects: blankEffects(), transition: { type: 'Cut' } }
}
async function fallback(useId = state.fallback) {
  const media = state.media[useId]
  if (!media) { caution('No fallback media is configured'); return false }
  if (active && !active.fallback) resumeFallback = { cue: active.cue, options: { ...active, position: currentPosition(), cut: true } }
  frozen = false
  return take(fallbackCue(media), { fallback: true, cut: true })
}
async function mediaError(cue, message, wasFallback = false) {
  caution(`${cue.name}: ${message}`)
  if (active) { active.paused = true; active.held = true; syncPause() }
  if (!wasFallback && state.fallback && cue.mediaId !== state.fallback) await fallback()
}
function adjacent(step, automatic = false) {
  const p = list()
  if (!p?.entries.length || automatic && p.mode === 'Manual') return null
  const index = p.entries.findIndex(item => item.id === active?.cue.id)
  if (automatic && p.mode === 'Shuffle') {
    const options = p.entries.filter(item => item.id !== active?.cue.id)
    return options.length ? options[Math.floor(Math.random() * options.length)] : p.repeat ? p.entries[0] : null
  }
  const target = index < 0 ? step < 0 ? p.entries.length - 1 : 0 : index + step
  return p.entries[target] || (p.repeat ? p.entries[(target + p.entries.length) % p.entries.length] : null)
}
async function finish() {
  if (!active) return
  const current = active
  const action = active.cue.loop.endAction
  if (action === 'Fallback' && !active.fallback && await fallback()) return
  if (action === 'Specific media' && state.media[active.cue.loop.endTarget] && await fallback(active.cue.loop.endTarget)) return
  if (action === 'Blackout') { black = true; blackout.classList.add('active') }
  if (action === 'Next') {
    const next = adjacent(1, true)
    if (next) { await take(next); return }
  }
  if (active !== current) return
  active.paused = true
  active.held = true
  syncPause()
  if (action === 'Hold first frame' || action === 'Hold last frame') {
    const [start, end] = bounds(active.cue, active.media)
    await seek(action === 'Hold first frame' ? start : Math.max(start, end - 0.035))
  }
  report(true)
}
async function nextCycle(direction = 'Forward', cycle = active.cycle, position) {
  const current = active
  const [start, end] = bounds(current.cue, current.media)
  const target = position ?? (direction === 'Reverse' ? Math.max(start, end - 1 / 30) : start)
  if ((current.combined || direction === current.direction) && focus?.node instanceof HTMLVideoElement) {
    current.direction = direction
    current.cycle = cycle
    current.held = false
    focus.node.currentTime = direction === 'Reverse' ? (current.combined?.forward || 0) + end - target : current.combined ? target - start : target
    syncPause()
    report(true)
    return true
  }
  return take(current.cue, { direction, cycle, elapsed: current.elapsed, exit: current.exit, cut: true, fallback: current.fallback, speed: current.speed, paused: current.paused, position: target })
}
async function boundary() {
  if (!active || active.paused || frozen || pending || boundaryBusy) return
  boundaryBusy = true
  try {
    const result = active.fallback && active.media.kind === 'video' ? 'repeat' : loopBoundary({ ...active, loop: active.cue.loop })
    if (result === 'end') await finish()
    else if (result === 'reverse') {
      if (!key(active.cue, active.media)) await mediaError(active.cue, 'A prepared reverse file is required for Ping-Pong')
      else await nextCycle('Reverse')
    } else {
      const [start, end] = bounds(active.cue, active.media)
      const sameEndpoint = active.direction === 'Reverse' && active.media.kind === 'video'
      await nextCycle('Forward', active.cycle + 1, sameEndpoint ? Math.min(start + 1 / 30, end - 0.005) : undefined)
    }
  } finally { boundaryBusy = false }
}
async function seek(position) {
  if (!active || !focus?.node) return
  const [start, end] = bounds(active.cue, active.media)
  const target = limit(position, start, end)
  active.held = false
  if (focus.node instanceof HTMLVideoElement) focus.node.currentTime = limit(active.direction === 'Reverse' ? (active.combined?.forward || 0) + end - target : active.combined ? target - start : target, 0, Math.max(0, focus.node.duration - 0.001))
  else active.position = target
}
async function command(m) {
  if (m.action === 'take') return take(list()?.entries.find(cue => cue.id === m.id))
  if (m.action === 'restore') {
    const checkpoint = state.restore
    const cue = list()?.entries.find(cue => cue.id === checkpoint?.id)
    if (!cue) return caution('Select the playlist from the checkpoint before restoring')
    const ok = await take(cue, { ...checkpoint, paused: true, cut: true })
    if (ok) {
      frozen = !!checkpoint.freeze
      black = !!checkpoint.blackout
      blackout.classList.toggle('active', black)
      muted = checkpoint.muted !== false
      volume = checkpoint.volume ?? 1
      if (focus.node instanceof HTMLVideoElement) { focus.node.muted = muted || !!active.combined || active.direction === 'Reverse'; focus.node.volume = volume }
    }
    return
  }
  if (m.action === 'fallback') return fallback()
  if (m.action === 'return') { if (resumeFallback) return take(resumeFallback.cue, resumeFallback.options); return }
  if (m.action === 'blackout') { black = !black; blackout.classList.toggle('active', black); return }
  if (m.action === 'freeze') { frozen = !frozen; syncPause(); return }
  if (m.action === 'audio') {
    muted = m.muted; volume = m.volume
    if (focus?.node instanceof HTMLVideoElement) { focus.node.muted = muted || !!active?.combined || active?.direction === 'Reverse'; focus.node.volume = volume }
    return
  }
  if (m.action === 'next' || m.action === 'previous') { const next = adjacent(m.action === 'next' ? 1 : -1); if (next) return take(next); return }
  if (!active) { if (m.action === 'toggle') return take(list()?.entries[0]); return }
  if (m.action === 'toggle') {
    if (active.held) { await seek(bounds(active.cue, active.media)[0]); active.paused = false }
    else active.paused = !active.paused
    syncPause()
  } else if (m.action === 'stop' || m.action === 'restart') {
    return take(active.cue, { paused: m.action === 'stop', cut: true, fallback: active.fallback, speed: active.speed })
  } else if (m.action === 'seek') await seek(m.value)
  else if (m.action === 'speed') {
    active.speed = m.value
    if (focus.node instanceof HTMLVideoElement) focus.node.playbackRate = m.value
  } else if (active.cue.loop.type !== 'Off') {
    if (m.action === 'exitLoop') {
      if (m.exit === 'Now') return finish()
      active.exit = m.exit
    } else if (m.action === 'skipLoop') {
      if (!active.cue.loop.seconds && active.cue.loop.count && active.cycle >= active.cue.loop.count) return finish()
      return nextCycle('Forward', active.cycle + 1)
    } else if (m.action === 'restartAll') {
      active.elapsed = 0
      return nextCycle('Forward', 1)
    } else if (m.action === 'restartLoop') return nextCycle('Forward')
    else if (m.action === 'reverseDirection' && key(active.cue, active.media)) return nextCycle(active.direction === 'Reverse' ? 'Forward' : 'Reverse', active.cycle, currentPosition())
  }
}
function receive(message) {
  if (message.type === 'state') {
    state = message
    const changed = active && list()?.entries.find(cue => cue.id === active.cue.id)
    if (changed) {
      const before = active.cue
      const rangeChanged = changed.loop.type !== before.loop.type || changed.loop.start !== before.loop.start || changed.loop.end !== before.loop.end || changed.loop.combined !== before.loop.combined
      if (rangeChanged && (active.direction === 'Reverse' || active.combined)) {
        caution('Loop range edit takes effect when the cue is taken again')
        active.cue = { ...changed, loop: before.loop }
      } else {
        active.cue = changed
        if (changed.speed !== before.speed) {
          active.speed = changed.speed
          if (focus.node instanceof HTMLVideoElement) focus.node.playbackRate = changed.speed
        }
      }
      applyLook(focus.node, active.cue)
    }
    report(true)
  }
  if (message.type === 'command' && state) void command(message).then(() => report(true), caution)
}
function preload() {
  if (!active || pending || state.performance || active.paused || frozen || active.combined && active.direction === 'Forward') return
  const [, end] = bounds(active.cue, active.media)
  if (!end || active.direction === 'Forward' && end - currentPosition() > 8 || active.direction === 'Reverse' && focus.node.duration - focus.node.currentTime > 8) return
  const result = loopBoundary({ ...active, loop: active.cue.loop })
  const next = result === 'end' && active.cue.loop.endAction === 'Next' ? adjacent(1, true) : null
  const nextMedia = state.media[next?.mediaId]
  const target = result === 'reverse' ? key(active.cue, active.media)?.file
    : result === 'repeat' && active.direction === 'Reverse' ? active.media.optimized || active.media.original
      : nextMedia?.optimized || nextMedia?.original
  const spare = slots.find(deck => deck !== focus)
  if (!target || target === preloadKey || spare.shell.getAnimations().length) return
  preloadKey = target
  configured(spare, nextMedia || active.media, target)
}
function tick() {
  const now = performance.now()
  const step = (now - lastTick) / 1000
  lastTick = now
  if (active && !active.paused && !frozen) {
    const image = active.media.kind === 'image'
    if (image) active.position += step * active.speed
    if (image || focus?.node?.readyState >= 3 && !focus.node.paused) active.elapsed += step
    if (!pending && !boundaryBusy) {
      if (active.combined && active.direction === 'Forward' && focus.node.currentTime >= active.combined.forward) {
        if (active.exit === 'Direction' || active.cue.loop.seconds && active.cue.loop.timing === 'Direction' && active.elapsed >= active.cue.loop.seconds) {
          boundaryBusy = true
          void finish().finally(() => { boundaryBusy = false })
          report()
          return
        }
        active.direction = 'Reverse'
      }
      const [, end] = bounds(active.cue, active.media)
      const loop = active.cue.loop
      if (loop.type !== 'Off' && loop.seconds && loop.timing === 'Now' && active.elapsed >= loop.seconds) {
        boundaryBusy = true
        void finish().finally(() => { boundaryBusy = false })
      } else if (!active.combined && end && active.direction === 'Forward' && currentPosition() >= end) void boundary()
      else preload()
    }
  }
  report()
}
document.addEventListener('click', async () => {
  initialized = true
  report(true)
  try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen() } catch {}
  try { if (!wake || wake.released) wake = await navigator.wakeLock?.request('screen') } catch {}
  report(true)
})
document.addEventListener('fullscreenchange', () => report(true))
document.addEventListener('visibilitychange', async () => {
  if (initialized && !document.hidden) try { wake = await navigator.wakeLock?.request('screen') } catch {}
})
if ((await identity().catch(() => ({}))).role === 'host') {
  link = connection('display', receive, status => {
    if (status === 'Replaced') {
      ++serial
      pending?.abort.abort()
      active = focus = pending = null
      slots.forEach(clean)
    }
  })
  setInterval(tick, 33)
}

export const transitionTypes = [
  ['cut', 'Hard Cut', '→'], ['crossfade', 'Crossfade', '×'], ['fade', 'Fade', '◐'], ['dip', 'Dip to Black', '●'],
  ['slide-left', 'Slide Left', '←'], ['slide-right', 'Slide Right', '→'], ['slide-up', 'Slide Up', '↑'],
  ['slide-down', 'Slide Down', '↓'], ['wipe', 'Wipe', '≋'], ['wipe-vertical', 'Vertical Wipe', '⋮'],
  ['zoom', 'Zoom', '⊕'], ['blur', 'Blur', '◌']
]
export const defaultTransition = { type: 'crossfade', duration: 1, easing: 'ease-in-out' }
export const cut = { type: 'cut', duration: 0, easing: 'linear' }
const easings = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out']

export function normalizeTransition(value = defaultTransition) {
  const type = transitionTypes.some(([id]) => id === value?.type) ? value.type : defaultTransition.type
  const duration = typeof value?.duration === 'number' && Number.isFinite(value.duration) ? value.duration : 1
  return {
    type,
    duration: type === 'cut' ? 0 : Math.max(0, Math.min(10, duration)),
    easing: easings.includes(value?.easing) ? value.easing : defaultTransition.easing
  }
}

function frames(type) {
  const slides = {
    'slide-left': 'translateX(-100%)',
    'slide-right': 'translateX(100%)',
    'slide-up': 'translateY(-100%)',
    'slide-down': 'translateY(100%)'
  }
  if (Object.hasOwn(slides, type)) return [{ transform: 'translate(0)' }, { transform: slides[type] }]
  if (type === 'wipe') return [{ clipPath: 'inset(0)' }, { clipPath: 'inset(0 0 0 100%)' }]
  if (type === 'wipe-vertical') return [{ clipPath: 'inset(0)' }, { clipPath: 'inset(100% 0 0 0)' }]
  if (type === 'zoom') return [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.22)' }]
  if (type === 'blur') return [{ opacity: 1, filter: 'blur(0)' }, { opacity: 0, filter: 'blur(22px)' }]
  if (type === 'fade' || type === 'dip') return [
    { opacity: 1, filter: 'brightness(1)' }, { opacity: 1, filter: 'brightness(0)', offset: .5 },
    { opacity: type === 'dip' ? 1 : 0, filter: 'brightness(0)', offset: .58 }, { opacity: 0, filter: 'brightness(0)' }
  ]
  return [{ opacity: 1 }, { opacity: 0 }]
}

export function playTransition(overlay, config) {
  const { type, duration, easing } = normalizeTransition(config)
  if (!duration) return null
  return overlay.animate(frames(type), { duration: duration * 1000, easing, fill: 'both' })
}

export function createFrameTransition(stage) {
  const overlay = document.createElement('canvas')
  overlay.className = 'transition-frame'
  overlay.hidden = true
  stage.append(overlay)
  let animation
  let cleanup
  let version = 0

  function clear() {
    version++
    cleanup?.()
    cleanup = null
    animation?.cancel()
    animation = null
    overlay.hidden = true
  }

  function hold(outgoing) {
    if (!overlay.hidden && !animation) return
    clear()
    if (!outgoing || outgoing.hidden) return
    const video = outgoing instanceof HTMLVideoElement
    const width = video ? outgoing.videoWidth : outgoing.naturalWidth
    const height = video ? outgoing.videoHeight : outgoing.naturalHeight
    if (!width || !height || video && outgoing.readyState < 2) return
    const displayWidth = stage.clientWidth || width
    const displayHeight = stage.clientHeight || height
    const size = Math.min(1, 1920 / displayWidth, 1080 / displayHeight)
    overlay.width = Math.max(1, Math.round(displayWidth * size))
    overlay.height = Math.max(1, Math.round(displayHeight * size))
    const scale = Math.min(overlay.width / width, overlay.height / height)
    const ctx = overlay.getContext('2d')
    if (!ctx) return
    try {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, overlay.width, overlay.height)
      ctx.drawImage(outgoing, (overlay.width - width * scale) / 2, (overlay.height - height * scale) / 2, width * scale, height * scale)
      overlay.hidden = false
    } catch { overlay.hidden = true }
  }

  function reveal(incoming, transition) {
    if (overlay.hidden) return
    cleanup?.()
    const request = ++version
    const video = incoming instanceof HTMLVideoElement
    const event = video ? 'loadeddata' : 'load'
    const ready = () => video ? incoming.readyState >= 2 && !incoming.seeking : incoming.complete && incoming.naturalWidth
    const timeout = setTimeout(clear, 10000)
    function enter() {
      if (request !== version || !ready()) return
      cleanup()
      const result = playTransition(overlay, transition)
      if (!result) { clear(); return }
      animation = result
      result.finished.then(() => { if (version === request) clear() }).catch(() => {})
    }
    cleanup = () => {
      clearTimeout(timeout)
      incoming.removeEventListener(event, enter)
      incoming.removeEventListener('seeked', enter)
      incoming.removeEventListener('error', clear)
    }
    incoming.addEventListener(event, enter)
    incoming.addEventListener('seeked', enter)
    incoming.addEventListener('error', clear)
    enter()
  }

  return { hold, reveal, clear }
}

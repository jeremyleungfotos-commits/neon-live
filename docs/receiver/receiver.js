import { receiveOutput } from '../tablet/output-sync.js'

const get = id => document.getElementById(id)
const stage = get('stage')
const video = get('video')
const image = get('image')
const curtain = get('curtain')
const setup = get('setup')
let cue = null
let url = null
let active = false
let currentFrame = null

function position(frame) {
  if (video.readyState < HTMLMediaElement.HAVE_METADATA) return
  const end = Number.isFinite(video.duration) ? Math.max(0, video.duration - .025) : frame.time
  const target = Math.min(frame.time, end)
  if (!video.seeking && Math.abs(video.currentTime - target) > (frame.reverse || !frame.playing ? .045 : .38)) {
    video.currentTime = target
  }
}

function apply(frame) {
  if (frame.cue !== cue) {
    if (frame.cue && !(frame.file instanceof Blob)) return
    cue = frame.cue
    video.pause()
    video.removeAttribute('src')
    video.load()
    image.removeAttribute('src')
    if (url) URL.revokeObjectURL(url)
    url = frame.file ? URL.createObjectURL(frame.file) : null
    video.hidden = frame.kind !== 'video'
    image.hidden = frame.kind !== 'image'
    if (url) (frame.kind === 'video' ? video : image).src = url
  }
  currentFrame = frame
  curtain.hidden = !frame.blackout
  if (!video.hidden) {
    if (!frame.playing || frame.reverse) video.pause()
    position(frame)
    if (frame.playing && !frame.reverse && video.paused) video.play().catch(() => {})
  }
  if (frame.cue && !active) {
    get('state').textContent = 'Dashboard connected. Start fullscreen to show the output.'
  }
}

const closeChannel = receiveOutput(apply, new URLSearchParams(location.search).get('from'))
if (!closeChannel) get('state').textContent = 'This browser cannot connect to a dashboard window. Use the projector host setup.'
video.addEventListener('loadedmetadata', () => { if (currentFrame) position(currentFrame) })
get('start').onclick = async () => {
  active = true
  setup.hidden = true
  try { await stage.requestFullscreen() } catch {}
  if (currentFrame) apply(currentFrame)
}
document.addEventListener('fullscreenchange', () => {
  if (active && !document.fullscreenElement) {
    active = false
    setup.hidden = false
  }
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && active && !document.fullscreenElement) {
    active = false
    setup.hidden = false
  }
})
stage.addEventListener('click', () => {
  if (active && !document.fullscreenElement) {
    active = false
    setup.hidden = false
  }
})

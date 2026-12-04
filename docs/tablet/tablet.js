import { createOutputSender } from './output-sync.js'
import { createRemoteOutput, drawPairingCode } from './remote-output.js?v=pairing-2'

const get = id => document.getElementById(id)
const video = get('video')
const image = get('image')
const list = get('playlist')
const seek = get('seek')
const settings = get('settings')
const fields = settings.querySelector('form').elements
const app = {
  clips: [], current: null, url: null, playing: false, cycle: 1, reverse: false,
  finished: false, tick: 0, imageTime: 0, imageStart: 0, timer: 0, generation: 0
}
let savedDatabase
const outputState = () => ({
  clip: app.current,
  time: app.current?.kind === 'video' ? video.currentTime : 0,
  playing: app.playing, reverse: app.reverse, blackout: !get('blackout-layer').hidden
})
const sender = createOutputSender(outputState)
const pairing = get('pairing')
let waitingForReceiver = null
const remote = createRemoteOutput(outputState, text => {
  get('pair-state').textContent = text
  get('pair-receiver').title = text
}, link => {
  get('pair-code').hidden = !link
  get('pair-link').value = link
  if (link) drawPairingCode(get('pair-qr'), link).catch(() => {})
}, cue => {
  if (!waitingForReceiver || cue && cue !== waitingForReceiver || !app.current) return
  waitingForReceiver = null
  showStatus('')
  resume()
})
get('pair-receiver').onclick = () => { pairing.showModal(); remote.open() }
get('close-pair').onclick = () => pairing.close()
get('reset-pair').onclick = () => remote.close()
get('copy-pair').onclick = async () => {
  const input = get('pair-link')
  try {
    await navigator.clipboard.writeText(input.value)
    get('pair-state').textContent = 'Link copied. Open it on the other device.'
  } catch {
    input.focus()
    input.select()
  }
}
get('receiver').onclick = () => {
  const receiver = new URL('../receiver/', location.href)
  if (sender) receiver.searchParams.set('from', sender.id)
  window.open(receiver, '_blank', 'noopener')
}
const showStatus = message => { get('status').textContent = message }
const tell = error => showStatus(error.message || String(error))
const clock = seconds => {
  const total = Math.max(0, Math.floor(seconds || 0))
  return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0')
}
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('neon-tablet', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('playlist')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Close other NEON LIVE tabs to update storage.'))
  })
}
const database = openDatabase()
database.catch(() => {})
function dbOperation(mode, value) {
  return database.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('playlist', mode)
    const store = tx.objectStore('playlist')
    const request = mode === 'readonly' ? store.get('current') : store.put(value, 'current')
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('Storage transaction interrupted.'))
  }))
}
function save() {
  const value = { clips: app.clips, advance: get('advance').checked }
  savedDatabase = (savedDatabase || Promise.resolve()).catch(() => {}).then(() => dbOperation('readwrite', value))
  savedDatabase.catch(() => showStatus('The playlist can still play. This device could not save it for the next visit.'))
}
function mediaKind(file) {
  if (file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name)) return 'video'
  if (/^image\/(jpeg|png|webp|avif|gif)$/.test(file.type) || /\.(jpe?g|png|webp|avif|gif)$/i.test(file.name)) return 'image'
  return null
}
function makeButton(label, title, handler) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.setAttribute('aria-label', title)
  button.onclick = handler
  return button
}
function paint() {
  const clip = app.current
  get('current').textContent = clip ? clip.name + (clip.kind === 'video' && clip.loop !== 'off' ? ` · Loop ${app.cycle}/${clip.count || '∞'}${app.reverse ? ' · Reverse' : ''}` : '') : 'Select a cue to play.'
  get('play').textContent = app.playing ? 'Pause' : 'Play'
  get('play').disabled = !app.clips.length || !!waitingForReceiver
  get('previous').disabled = !app.clips.length
  get('next').disabled = !app.clips.length
  get('skip').disabled = !clip || clip.kind === 'image' || clip.loop === 'off'
  get('fullscreen').disabled = !clip
  const canSeek = clip?.kind === 'video' && Number.isFinite(video.duration)
  seek.disabled = !canSeek
  seek.max = canSeek ? video.duration : 1
  if (!seeking) seek.value = canSeek ? video.currentTime : 0
  get('time').textContent = canSeek ? `${clock(video.currentTime)} / ${clock(video.duration)}` : clip?.kind === 'image' ? clock(clip.duration) : '0:00'
  for (const row of list.children) row.classList.toggle('active', row.dataset.id === clip?.id)
  sender?.update()
  remote.update()
}
function cards() {
  list.replaceChildren()
  app.clips.forEach((clip, index) => {
    const row = document.createElement('li')
    row.className = 'cue'
    row.dataset.id = clip.id
    const take = makeButton(`${index + 1}. ${clip.name}`, `Play ${clip.name}`, () => takeClip(clip))
    take.className = 'take'
    const detail = document.createElement('small')
    detail.textContent = clip.kind === 'image' ? `Image · ${clip.duration} s` : clip.loop === 'off' ? 'Video' : `${clip.loop === 'normal' ? 'Normal' : 'Ping-Pong'} · ${clip.count || '∞'}`
    take.append(detail)
    const actions = document.createElement('div')
    actions.className = 'cue-actions'
    const edit = makeButton('Edit', `Edit ${clip.name}`, () => openSettings(clip))
    const previous = makeButton('↑', `Move ${clip.name} up`, () => move(index, -1))
    previous.disabled = index === 0
    const next = makeButton('↓', `Move ${clip.name} down`, () => move(index, 1))
    next.disabled = index === app.clips.length - 1
    const remove = makeButton('×', `Remove ${clip.name}`, () => {
      if (app.current === clip) unload()
      app.clips = app.clips.filter(item => item !== clip)
      cards()
      save()
    })
    actions.append(edit, previous, next, remove)
    row.append(take, actions)
    list.append(row)
  })
  paint()
}
function move(index, delta) {
  const [clip] = app.clips.splice(index, 1)
  app.clips.splice(index + delta, 0, clip)
  cards()
  const row = list.children[index + delta]
  row.querySelector('.take').focus()
  save()
}
function stopTimers() {
  cancelAnimationFrame(app.tick)
  clearTimeout(app.timer)
  app.tick = app.timer = 0
}
function unload({ broadcast = true } = {}) {
  stopTimers()
  ++app.generation
  app.playing = false
  app.reverse = false
  app.current = null
  waitingForReceiver = null
  video.pause()
  video.removeAttribute('src')
  video.load()
  image.removeAttribute('src')
  if (app.url) URL.revokeObjectURL(app.url)
  app.url = null
  video.hidden = image.hidden = true
  get('empty').hidden = false
  if (broadcast) paint()
}
function takeClip(clip) {
  if (!clip) return
  if (app.current === clip) return toggle()
  unload({ broadcast: false })
  showStatus('')
  app.current = clip
  app.finished = false
  app.cycle = 1
  app.imageTime = clip.duration
  app.url = URL.createObjectURL(clip.file)
  get('empty').hidden = true
  if (clip.kind === 'image') {
    image.src = app.url
    image.hidden = false
  } else {
    video.src = app.url
    video.hidden = false
  }
  if (remote.canPrepare(clip)) {
    waitingForReceiver = clip.id
    video.muted = true
    showStatus('Sending this cue to the receiver…')
    paint()
  } else {
    video.muted = false
    resume()
  }
}
function resume() {
  if (!app.current) return
  const generation = app.generation
  if (app.finished) {
    app.finished = false
    app.cycle = 1
    if (app.current.kind === 'video') video.currentTime = 0
  }
  app.playing = true
  if (app.current.kind === 'image') {
    if (app.imageTime <= 0) app.imageTime = app.current.duration
    app.imageStart = performance.now()
    app.timer = setTimeout(endCue, app.imageTime * 1000)
  } else if (app.reverse) {
    reverseLeg()
  } else {
    if (video.ended) video.currentTime = 0
    video.play().catch(error => {
      if (generation !== app.generation || !app.playing || error.name === 'AbortError') return
      app.playing = false
      tell(error)
      paint()
    })
  }
  paint()
}
function pause() {
  if (app.current?.kind === 'image') app.imageTime -= (performance.now() - app.imageStart) / 1000
  stopTimers()
  app.playing = false
  video.pause()
  paint()
}
function toggle() {
  if (!app.current) return takeClip(app.clips[0])
  if (app.playing) pause()
  else resume()
}
function endCue() {
  const next = app.clips[app.clips.indexOf(app.current) + 1]
  if (get('advance').checked && next) takeClip(next)
  else {
    pause()
    app.finished = true
    app.imageTime = 0
  }
}
function nextCycle() {
  const clip = app.current
  if (!clip) return
  stopTimers()
  app.reverse = false
  if (clip.count !== 0 && app.cycle >= clip.count) {
    endCue()
    return
  }
  app.cycle++
  video.currentTime = 0
  if (app.playing) resume()
  else paint()
}
function reverseLeg() {
  video.pause()
  app.reverse = true
  let previousFrame = performance.now()
  function frame(now) {
    if (!app.playing || !app.reverse) return
    if (!video.seeking && now - previousFrame >= 42) {
      const step = Math.min((now - previousFrame) / 1000, .15)
      previousFrame = now
      if (video.currentTime <= step) {
        video.currentTime = 0
        nextCycle()
        return
      }
      video.currentTime -= step
      paint()
    }
    app.tick = requestAnimationFrame(frame)
  }
  app.tick = requestAnimationFrame(frame)
  paint()
}
function adjacent(delta) {
  const index = app.clips.indexOf(app.current)
  const target = index < 0 ? app.clips[delta < 0 ? app.clips.length - 1 : 0] : app.clips[index + delta]
  if (target) takeClip(target)
}
let editing
let seeking = false
function openSettings(clip) {
  editing = clip
  fields.name.value = clip.name
  fields.loop.value = clip.loop
  fields.count.value = clip.count
  fields.duration.value = clip.duration
  get('duration-field').hidden = clip.kind !== 'image'
  get('loop-field').hidden = clip.kind !== 'video'
  get('count-field').hidden = clip.kind !== 'video'
  settings.returnValue = ''
  settings.showModal()
}
settings.addEventListener('close', () => {
  if (settings.returnValue !== 'save' || !editing) return
  editing.name = fields.name.value.trim() || editing.name
  editing.loop = fields.loop.value
  editing.count = Number(fields.count.value)
  editing.duration = Number(fields.duration.value)
  if (editing === app.current && app.reverse && editing.loop !== 'pingpong') {
    stopTimers()
    app.reverse = false
    if (app.playing) resume()
  }
  cards()
  save()
})
get('media-input').addEventListener('change', event => {
  const files = Array.from(event.target.files)
  const accepted = files.map(file => ({ file, kind: mediaKind(file) })).filter(item => item.kind)
  if (files.length !== accepted.length) showStatus('Some files were skipped. Choose videos or supported images.')
  app.clips.push(...accepted.map(({ file, kind }) => ({
    id: crypto.randomUUID(), file, kind, name: file.name.slice(0, 140), loop: 'off', count: 3, duration: 10
  })))
  event.target.value = ''
  cards()
  save()
})
video.addEventListener('loadedmetadata', paint)
video.addEventListener('timeupdate', paint)
video.addEventListener('ended', () => {
  if (!app.current || !app.playing) return
  if (app.current.loop === 'pingpong') reverseLeg()
  else if (app.current.loop === 'normal') nextCycle()
  else endCue()
})
video.addEventListener('error', () => {
  if (app.current?.kind !== 'video' || !video.error) return
  pause()
  showStatus('This browser could not play the video. Try an H.264 MP4.')
})
image.addEventListener('error', () => {
  if (app.current?.kind !== 'image') return
  pause()
  showStatus('This browser could not display the image.')
})
seek.addEventListener('input', () => { seeking = true; get('time').textContent = clock(Number(seek.value)) })
seek.addEventListener('change', () => {
  if (Number.isFinite(video.duration)) video.currentTime = Number(seek.value)
  seeking = false
  paint()
})
get('advance').addEventListener('change', save)
get('play').onclick = toggle
get('previous').onclick = () => adjacent(-1)
get('next').onclick = () => adjacent(1)
get('skip').onclick = nextCycle
get('blackout').onclick = () => {
  const layer = get('blackout-layer')
  layer.hidden = !layer.hidden
  get('blackout').setAttribute('aria-pressed', String(!layer.hidden))
  sender?.update()
  remote.update()
}
const output = get('output')
get('fullscreen').onclick = async () => {
  try {
    await output.requestFullscreen()
  } catch {
    output.classList.add('cinema')
    showStatus('Tap the fullscreen output to return to the playlist.')
  }
}
output.addEventListener('click', () => {
  if (output.classList.contains('cinema')) output.classList.remove('cinema')
  else if (document.fullscreenElement === output) document.exitFullscreen().catch(() => {})
})
get('media-input').disabled = true
try {
  const value = await dbOperation('readonly')
  if (value) {
    app.clips = value.clips
    get('advance').checked = value.advance
  }
} catch {
  showStatus('Device storage is unavailable. Media can play during this visit.')
} finally {
  get('media-input').disabled = false
  cards()
}

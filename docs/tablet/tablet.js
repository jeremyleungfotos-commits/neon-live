import { loadProjects, nextCue } from './projects.js'
import { createOutputSender } from './output-sync.js?v=dashboard-3'
import { createFrameTransition, cut, defaultTransition, normalizeTransition, playTransition, transitionTypes } from './transitions.js'
import { createPosters } from './posters.js'
import { createRemoteOutput, drawPairingCode } from './remote-output.js?v=dashboard-3'

const get = id => document.getElementById(id)
const video = get('video')
const image = get('image')
const list = get('playlist')
const seek = get('seek')
const settings = get('settings')
const fields = settings.querySelector('form').elements
const output = get('output')
const stage = createFrameTransition(output)
const transitionDialog = get('transition-dialog')
const transitionFields = transitionDialog.querySelector('form').elements
const exitDialog = get('exit-dialog')
const posters = createPosters()
const rows = new Map()
const projectRows = new Map()
const projectList = get('projects')
const projectDialog = get('project-dialog')
const projectName = get('project-name')
const autoNextProject = get('advance-project')
let editingProject = null
for (const [id, label] of transitionTypes) transitionFields.type.add(new Option(label, id))
let outgoing
let drag
let localDisplay = false
let remoteDisplay = false
function updateDisplay() {
  const connected = localDisplay || remoteDisplay
  get('display-status').textContent = connected ? 'Display Connected' : 'Connect display'
  get('pair-receiver').classList.toggle('connected', connected)
}
const app = {
  projects: [], selected: null, onAirProject: null,
  get clips() { return this.selected?.clips ?? [] },
  current: null, url: null, playing: false, cycle: 1, reverse: false,
  finished: false, transition: cut, exit: '', frozen: false, elapsed: 0, started: 0, tick: 0, imageTime: 0, imageStart: 0, timer: 0, generation: 0
}
let savedDatabase
const outputState = () => ({
  clip: app.current,
  time: app.current?.kind === 'video' ? video.currentTime : 0,
  transition: app.transition, speed: app.current?.speed || 1,
  playing: app.playing, reverse: app.reverse, blackout: !get('blackout-layer').hidden
})
const sender = createOutputSender(outputState, connected => { localDisplay = connected; updateDisplay() })
const pairing = get('pairing')
let waitingForReceiver = null
const remote = createRemoteOutput(outputState, text => {
  get('pair-state').textContent = text
  get('pair-receiver').title = text
  remoteDisplay = text.startsWith('Receiver connected') || text.startsWith('Sending ')
  updateDisplay()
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
get('add-top').onclick = () => {
  if (app.selected) get('media-input').click()
  else editProject()
}
get('project-back').onclick = () => enterProject(null)
autoNextProject.addEventListener('change', save)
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
  const value = {
    projects: app.projects.map(project => ({ ...project, clips: project.clips.map(clip => ({ ...clip })) })),
    advance: get('advance').checked,
    advanceProject: autoNextProject.checked
  }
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
  const onAirTitle = app.onAirProject && app.onAirProject !== app.selected ? app.onAirProject.name + ' · ' : ''
  get('current').textContent = clip ? onAirTitle + clip.name + (clip.kind === 'video' && clip.loop !== 'off' ? ` · Loop ${app.cycle}/${clip.count || '∞'}${app.reverse ? ' · Reverse' : ''}` : '') : 'Select a cue to play.'
  get('play').textContent = app.playing ? 'Pause' : 'Play'
  const transportClips = app.onAirProject?.clips || app.clips
  get('play').disabled = !transportClips.length || !!waitingForReceiver
  get('previous').disabled = !transportClips.length
  get('next').disabled = !transportClips.length
  get('skip').disabled = !clip || !!waitingForReceiver || clip.kind === 'image' || clip.loop === 'off'
  get('exit-loop').disabled = get('skip').disabled
  get('freeze').disabled = !clip
  get('freeze').setAttribute('aria-pressed', String(app.frozen))
  get('fullscreen').disabled = !clip
  const canSeek = clip?.kind === 'video' && Number.isFinite(video.duration)
  seek.disabled = !canSeek
  seek.max = canSeek ? video.duration : 1
  if (!seeking) seek.value = canSeek ? video.currentTime : 0
  get('time').textContent = canSeek ? `${clock(video.currentTime)} / ${clock(video.duration)}` : clip?.kind === 'image' ? clock(clip.duration) : '0:00'
  for (const [project, row] of projectRows) {
    const active = project === app.onAirProject && !!clip
    row.node.classList.toggle('project-active', active)
    row.live.hidden = !active
    row.live.textContent = waitingForReceiver ? 'Loading' : app.playing ? '● LIVE' : 'On air · paused'
  }
  for (const [id, ui] of rows) {
    const active = id === clip?.id
    ui.card.classList.toggle('active', active)
    ui.live.hidden = !active
    ui.play.classList.toggle('is-playing', active && app.playing)
    ui.play.setAttribute('aria-label', (active && app.playing ? 'Pause ' : 'Play ') + ui.clip.name)
    ui.play.disabled = !!waitingForReceiver && active
    const duration = active && Number.isFinite(video.duration) && ui.clip.kind === 'video' ? video.duration : ui.clip.mediaDuration || (ui.clip.kind === 'image' ? ui.clip.duration : 0)
    ui.scrub.disabled = !active || !canSeek
    ui.scrub.max = duration || 1
    if (!seeking || !active) ui.scrub.value = active && canSeek ? video.currentTime : 0
    ui.scrub.style.setProperty('--progress', `${100 * Number(ui.scrub.value) / (duration || 1)}%`)
    ui.time.textContent = `${clock(active && canSeek ? video.currentTime : 0)} / ${duration ? clock(duration) : '–:–'}`
    ui.loop.textContent = ui.clip.loop === 'off' ? 'Loop' : active
      ? `${app.reverse ? '←' : '→'} Loop ${app.cycle}${ui.clip.seconds ? ' · ' + clock(Math.min(ui.clip.seconds, loopElapsed())) : '/' + (ui.clip.count || '∞')}`
      : `${ui.clip.loop === 'pingpong' ? '↔' : '↻'} Loop ${ui.clip.seconds ? clock(ui.clip.seconds) : ui.clip.count ? '×' + ui.clip.count : '∞'}`
  }
  sender?.update()
  remote.update()
}

function enterProject(project, focus = true) {
  app.selected = project
  get('view-title').textContent = project?.name ?? 'Projects'
  get('project-back').hidden = !project
  get('add-top').textContent = project ? '＋ Add Media' : '＋ New Project'
  list.hidden = !project
  projectList.hidden = !!project
  if (project) {
    projectRows.clear()
    projectList.replaceChildren()
    cards()
  } else {
    rows.clear()
    list.replaceChildren()
    showProjects()
  }
  if (focus) {
    if (project) get('project-back').focus()
    else get('add-top').focus()
  }
}

function showProjects() {
  projectList.replaceChildren()
  projectRows.clear()
  for (const project of app.projects) {
    const cell = document.createElement('li')
    cell.className = 'cue-cell'
    const card = document.createElement('article')
    card.className = 'project-card'
    const open = makeButton('', `Open project ${project.name}`, () => enterProject(project))
    open.className = 'project-open'
    const cover = document.createElement('div')
    cover.className = 'project-cover'
    const clips = project.clips.slice(0, 4)
    cover.dataset.count = clips.length
    cover.setAttribute('aria-hidden', 'true')
    for (const clip of clips) {
      const tile = document.createElement('img')
      tile.alt = ''
      tile.hidden = true
      posters.get(clip).then(src => {
        if (src && tile.isConnected) { tile.src = src; tile.hidden = false }
      })
      cover.append(tile)
    }
    if (!clips.length) {
      const folder = document.createElement('span')
      folder.className = 'folder-icon'
      cover.append(folder)
    }
    const caption = document.createElement('span')
    caption.className = 'project-caption'
    const title = document.createElement('strong')
    title.textContent = project.name
    const count = document.createElement('span')
    count.textContent = `${project.clips.length} ${project.clips.length === 1 ? 'clip' : 'clips'}`
    caption.append(title, count)
    open.append(cover, caption)
    const edit = makeButton('•••', `Edit project ${project.name}`, () => editProject(project))
    edit.className = 'project-edit'
    const live = document.createElement('span')
    live.className = 'project-live'
    live.hidden = true
    card.append(open, edit, live)
    cell.append(card)
    projectRows.set(project, { node: card, live })
    projectList.append(cell)
  }
  const cell = document.createElement('li')
  cell.className = 'cue-cell add-cell'
  cell.append(addCard('New Project', 'Create a project', () => editProject()))
  projectList.append(cell)
  paint()
}

function editProject(project = null) {
  editingProject = project
  const index = app.projects.indexOf(project)
  get('project-dialog-title').textContent = project ? 'Edit Project' : 'New Project'
  get('project-save').textContent = project ? 'Save Project' : 'Create Project'
  get('project-order').hidden = !project
  get('project-earlier').disabled = index <= 0
  get('project-later').disabled = index >= app.projects.length - 1
  projectName.setCustomValidity('')
  projectName.value = project?.name ?? ''
  projectDialog.returnValue = ''
  projectDialog.showModal()
}
projectDialog.querySelector('form').onsubmit = event => {
  if (event.submitter?.value === 'save' && !projectName.value.trim()) {
    projectName.setCustomValidity('Enter a project name.')
    projectName.reportValidity()
    event.preventDefault()
  }
}
projectName.oninput = () => projectName.setCustomValidity('')
projectDialog.addEventListener('close', () => {
  if (projectDialog.returnValue !== 'save') return
  const name = projectName.value.trim()
  if (!name) return
  if (editingProject) {
    editingProject.name = name
    showProjects()
  } else {
    const project = { id: crypto.randomUUID(), name, clips: [] }
    app.projects.push(project)
    enterProject(project)
  }
  save()
})
function reorderProject(delta) {
  const index = app.projects.indexOf(editingProject)
  const target = index + delta
  if (index < 0 || target < 0 || target >= app.projects.length) return
  app.projects.splice(index, 1)
  app.projects.splice(target, 0, editingProject)
  projectDialog.close()
  showProjects()
  projectRows.get(editingProject)?.node.querySelector('.project-open').focus()
  save()
}
get('project-earlier').onclick = () => reorderProject(-1)
get('project-later').onclick = () => reorderProject(1)

function addCard(text, name, onClick) {
  const add = makeButton('', name, onClick)
  add.className = 'cue-add'
  const plus = document.createElement('span')
  plus.textContent = '+'
  plus.setAttribute('aria-hidden', 'true')
  const label = document.createElement('span')
  label.textContent = text
  add.append(plus, label)
  return add
}

function cards() {
  rows.clear()
  list.replaceChildren()
  if (!app.selected) { showProjects(); return }
  app.clips.forEach((clip, index) => {
    const cell = document.createElement('li')
    cell.className = 'cue-cell'
    cell.dataset.index = index
    const card = document.createElement('article')
    card.className = 'cue'
    const poster = document.createElement('img')
    poster.alt = ''
    poster.className = 'poster'
    poster.hidden = true
    posters.get(clip).then(src => {
      if (!src || !poster.isConnected) return
      poster.src = src
      poster.hidden = false
      paint()
    })
    const shade = document.createElement('div')
    shade.className = 'cue-shade'
    const number = makeButton(String(index + 1), `Cue ${index + 1}. Reorder or edit ${clip.name}`, () => openSettings(clip))
    number.className = 'cue-index'
    number.title = 'Drag to reorder'
    bindDrag(number, index)
    const take = makeButton('', `Play ${clip.name}`, () => takeClip(clip))
    take.className = 'take'
    const edit = makeButton('•••', `Edit ${clip.name}`, () => openSettings(clip))
    edit.className = 'cue-edit'
    const live = document.createElement('span')
    live.className = 'cue-live'
    live.textContent = '● LIVE'
    const meta = document.createElement('div')
    meta.className = 'cue-meta'
    const name = document.createElement('strong')
    name.className = 'cue-name'
    name.textContent = clip.name
    const info = document.createElement('div')
    info.className = 'cue-info'
    const progress = document.createElement('div')
    progress.className = 'cue-progress'
    const scrub = document.createElement('input')
    scrub.type = 'range'
    scrub.min = 0
    scrub.max = 1
    scrub.step = '.01'
    scrub.setAttribute('aria-label', `Seek ${clip.name}`)
    const time = document.createElement('span')
    bindSeek(scrub, time)
    progress.append(scrub, time)
    const loop = makeButton('Loop', `Loop settings for ${clip.name}`, () => openSettings(clip))
    loop.className = 'loop-badge' + (clip.loop === 'off' ? ' loop-off' : '')
    loop.hidden = clip.kind !== 'video'
    info.append(progress, loop)
    meta.append(name, info)
    card.append(poster, shade, number, take, edit, live, meta)
    cell.append(card)
    if (index < app.clips.length - 1) {
      const config = normalizeTransition(clip.transition)
      const [, text, icon] = transitionTypes.find(([id]) => id === config.type)
      const transition = makeButton('', `Transition ${index + 1} to ${index + 2}: ${text}`, () => openTransition(clip, index))
      transition.className = 'transition-card'
      const symbol = document.createElement('strong')
      symbol.textContent = icon
      const label = document.createElement('span')
      label.textContent = text
      const duration = document.createElement('small')
      duration.textContent = `${config.duration.toFixed(1)} s`
      transition.append(symbol, label, duration)
      cell.append(transition)
    }
    rows.set(clip.id, { card, play: take, live, scrub, loop, time, clip })
    list.append(cell)
  })
  const cell = document.createElement('li')
  cell.className = 'cue-cell add-cell'
  cell.append(addCard('Add Media', 'Add Media to playlist', () => get('media-input').click()))
  list.append(cell)
  paint()
}

function bindDrag(handle, index) {
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    drag = { pointer: event.pointerId, index, target: index, x: event.clientX, y: event.clientY, moved: false }
    handle.setPointerCapture(event.pointerId)
  })
  handle.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return
    drag.moved ||= Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 8
    if (!drag.moved) return
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-index]')
    if (!target) return
    list.children[drag.target]?.classList.remove('drop')
    drag.target = Number(target.dataset.index)
    target.classList.add('drop')
  })
  function end(event) {
    if (!drag || event.pointerId !== drag.pointer) return
    const { index, target, moved } = drag
    drag = null
    list.children[target]?.classList.remove('drop')
    if (event.type === 'pointerup' && moved) {
      handle.onclick = () => {}
      setTimeout(() => { handle.onclick = () => openSettings(app.clips[index]) }, 0)
      if (target !== index) move(index, target - index)
    }
  }
  handle.addEventListener('pointerup', end)
  handle.addEventListener('pointercancel', end)
}

function move(index, delta) {
  if (index + delta < 0 || index + delta >= app.clips.length || index < 0) return
  const [clip] = app.clips.splice(index, 1)
  app.clips.splice(index + delta, 0, clip)
  cards()
  rows.get(clip.id)?.play.focus()
  save()
}

function readTransition() {
  return normalizeTransition({
    type: transitionFields.type.value, duration: Number(transitionFields.duration.value), easing: transitionFields.easing.value
  })
}
function fillTransition(value) {
  transitionFields.type.value = value.type
  transitionFields.duration.value = value.duration
  transitionFields.easing.value = value.easing
  transitionFields.duration.disabled = value.type === 'cut'
}
function openTransition(clip, index) {
  outgoing = clip
  get('transition-heading').textContent = `Transition ${index + 1} → ${index + 2}`
  fillTransition(normalizeTransition(clip.transition))
  const preview = get('transition-preview')
  const layers = [preview.firstElementChild, preview]
  const destinations = [clip, app.clips[index + 1]]
  for (const [i, layer] of layers.entries()) {
    layer.style.backgroundImage = ''
    if (destinations[i]) posters.get(destinations[i]).then(src => {
      if (outgoing === clip && src) layer.style.backgroundImage = `url("${src}")`
    })
  }
  const targets = get('transition-targets')
  targets.replaceChildren()
  app.clips.slice(0, -1).forEach((item, position) => {
    if (item === clip) return
    const label = document.createElement('label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.value = item.id
    label.append(check, ` ${position + 1} → ${position + 2} · ${item.name}`)
    targets.append(label)
  })
  get('copy-options').hidden = !targets.children.length
  get('copy-options').open = false
  transitionDialog.returnValue = ''
  transitionDialog.showModal()
}
get('reset-transition').onclick = () => fillTransition(defaultTransition)
transitionFields.type.onchange = () => {
  if (transitionFields.type.value !== 'cut' && Number(transitionFields.duration.value) === 0) transitionFields.duration.value = 1
  fillTransition(readTransition())
}
get('preview-transition').onclick = () => {
  const layer = get('transition-preview').firstElementChild
  for (const animation of layer.getAnimations()) animation.cancel()
  const preview = playTransition(layer, readTransition())
  if (!preview) {
    const cutPreview = layer.animate([{ opacity: 1 }, { opacity: 0, offset: .5 }, { opacity: 0 }], { duration: 350 })
    cutPreview.finished.catch(() => {})
  }
}
get('all-transitions').onclick = () => {
  if (!transitionFields.duration.reportValidity()) return
  const config = readTransition()
  for (const clip of app.clips) clip.transition = config
  transitionDialog.close('all')
  cards()
  save()
}
get('copy-transitions').onclick = () => {
  if (!transitionFields.duration.reportValidity()) return
  const selected = new Set([...get('transition-targets').querySelectorAll(':checked')].map(node => node.value))
  if (!selected.size) return
  const config = readTransition()
  for (const clip of app.clips) if (selected.has(clip.id)) clip.transition = config
  transitionDialog.close('copied')
  cards()
  save()
}
transitionDialog.addEventListener('close', () => {
  if (outgoing && transitionDialog.returnValue === 'save') {
    outgoing.transition = readTransition()
    cards()
    save()
  }
})

function stopTimers() {
  cancelAnimationFrame(app.tick)
  clearTimeout(app.timer)
  app.tick = app.timer = 0
}
function unload({ broadcast = true } = {}) {
  stopTimers()
  ++app.generation
  app.playing = false
  app.frozen = false
  app.started = app.elapsed = 0
  app.reverse = false
  app.current = null
  app.onAirProject = null
  waitingForReceiver = null
  video.pause()
  video.removeAttribute('src')
  video.load()
  image.removeAttribute('src')
  if (app.url) URL.revokeObjectURL(app.url)
  app.url = null
  video.hidden = image.hidden = true
  get('empty').hidden = false
  if (broadcast) { stage.clear(); paint() }
}
function takeClip(clip, project = app.selected) {
  if (!clip || !project) return
  if (app.current === clip) return toggle()
  const transition = app.current ? normalizeTransition(app.current.transition) : cut
  stage.hold(app.current?.kind === 'video' ? video : image)
  unload({ broadcast: false })
  showStatus('')
  app.current = clip
  app.onAirProject = project
  app.transition = transition
  app.exit = ''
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
    video.playbackRate = clip.speed || 1
  }
  stage.reveal(clip.kind === 'video' ? video : image, transition)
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
    app.elapsed = 0
    if (app.current.kind === 'video') video.currentTime = loopStart()
  }
  if (!app.playing) app.started = performance.now()
  app.playing = true
  app.frozen = false
  if (app.current.kind === 'image') {
    if (app.imageTime <= 0) app.imageTime = app.current.duration
    app.imageStart = performance.now()
    app.timer = setTimeout(endCue, app.imageTime * 1000)
  } else if (app.reverse) {
    reverseLeg()
  } else {
    if (video.ended) video.currentTime = loopStart()
    video.play().catch(error => {
      if (generation !== app.generation || !app.playing || error.name === 'AbortError') return
      pause()
      tell(error)
      paint()
    })
  }
  paint()
}
function pause() {
  if (app.current?.kind === 'image' && app.playing) app.imageTime -= (performance.now() - app.imageStart) / 1000
  stopTimers()
  app.elapsed = loopElapsed()
  app.started = 0
  app.playing = false
  video.pause()
  paint()
}
function toggle() {
  if (waitingForReceiver) return
  if (!app.current) return takeClip(app.clips[0])
  if (app.playing) pause()
  else resume()
}
function endCue() {
  const action = app.current?.finish || 'auto'
  app.exit = ''
  if (action === 'blackout') setBlackout(true)
  const follows = action === 'auto' || action === 'next'
  const next = follows ? nextCue(app.projects, app.onAirProject, app.current, {
    autoClip: action === 'next' || get('advance').checked,
    autoProject: autoNextProject.checked
  }) : null
  if (next) {
    const followView = app.selected === app.onAirProject && next.project !== app.selected
    takeClip(next.clip, next.project)
    if (followView) enterProject(next.project, false)
  } else {
    pause()
    app.finished = true
    app.imageTime = 0
  }
}
function loopStart() {
  if (app.current?.loop === 'off' || !Number.isFinite(video.duration)) return 0
  return Math.min(app.current?.start || 0, Math.max(0, video.duration - .05))
}
function loopEnd() {
  const end = app.current?.end || 0
  return end > loopStart() ? Math.min(video.duration, end) : video.duration
}
function loopElapsed() {
  return app.elapsed + (app.playing && app.started ? (performance.now() - app.started) / 1000 : 0)
}
function reachedTime() {
  return !!app.current?.seconds && loopElapsed() >= app.current.seconds
}
function nextCycle() {
  const clip = app.current
  if (!clip || waitingForReceiver) return
  stopTimers()
  app.reverse = false
  if (app.exit || (clip.seconds ? reachedTime() : clip.count !== 0 && app.cycle >= clip.count)) {
    endCue()
    return
  }
  app.cycle++
  video.currentTime = loopStart()
  if (app.playing) resume()
  else paint()
}
function forwardEnded() {
  if (!app.current || !app.playing || app.reverse) return
  if (app.exit === 'direction' || reachedTime() && app.current.timeExit !== 'cycle') endCue()
  else if (app.current.loop === 'pingpong') reverseLeg()
  else if (app.current.loop === 'normal') nextCycle()
  else endCue()
}
function reverseLeg() {
  video.pause()
  app.reverse = true
  let previousFrame = performance.now()
  function frame(now) {
    if (!app.playing || !app.reverse) return
    if (reachedTime() && app.current.timeExit === 'now') { endCue(); return }
    if (!video.seeking && now - previousFrame >= 42) {
      const step = Math.min((now - previousFrame) / 1000, .15) * (app.current.speed || 1)
      previousFrame = now
      const start = loopStart()
      if (video.currentTime <= start + step) {
        video.currentTime = start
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
  const project = app.onAirProject ?? app.selected
  if (!project) return
  const index = project.clips.indexOf(app.current)
  const target = index < 0 ? project.clips[delta < 0 ? project.clips.length - 1 : 0] : project.clips[index + delta]
  if (target) takeClip(target, project)
}
let editing
let seeking = false
function openSettings(clip) {
  editing = clip
  fields.name.value = clip.name
  fields.loop.value = clip.loop
  fields.count.value = clip.count
  fields.duration.value = clip.duration
  fields.start.value = clip.start || 0
  fields.end.value = clip.end || 0
  fields.end.setCustomValidity('')
  for (const id of ['mark-start', 'mark-end']) get(id).disabled = clip !== app.current || !Number.isFinite(video.duration)
  fields.speed.value = clip.speed || 1
  fields.seconds.value = clip.seconds || 0
  fields.timeExit.value = clip.timeExit || 'cycle'
  fields.finish.value = clip.finish || 'auto'
  get('loop-advanced').hidden = clip.kind !== 'video'
  get('move-up').disabled = app.clips.indexOf(clip) < 1
  get('move-down').disabled = app.clips.indexOf(clip) === app.clips.length - 1
  get('duration-field').hidden = clip.kind !== 'image'
  get('loop-field').hidden = clip.kind !== 'video'
  get('count-field').hidden = clip.kind !== 'video'
  settings.returnValue = ''
  settings.showModal()
}
fields.end.oninput = fields.start.oninput = () => {
  const end = Number(fields.end.value)
  const start = Number(fields.start.value)
  const total = editing?.mediaDuration
  const invalid = end > 0 && end <= start || Number.isFinite(total) && (start >= total || end > total)
  fields.end.setCustomValidity(invalid ? 'Choose a range within the video, with the end after the start.' : '')
}
settings.querySelector('form').onsubmit = event => {
  if (event.submitter?.value !== 'save') return
  fields.end.oninput()
  if (!fields.end.reportValidity()) event.preventDefault()
}
get('mark-start').onclick = () => {
  fields.start.value = Math.floor(video.currentTime * 10) / 10
  fields.end.oninput()
}
get('mark-end').onclick = () => {
  fields.end.value = Math.floor(video.currentTime * 10) / 10
  fields.end.oninput()
}
get('reset-range').onclick = () => {
  fields.start.value = fields.end.value = 0
  fields.end.setCustomValidity('')
}
get('move-up').onclick = () => { settings.close(); move(app.clips.indexOf(editing), -1) }
get('move-down').onclick = () => { settings.close(); move(app.clips.indexOf(editing), 1) }
get('remove-cue').onclick = () => {
  if (!editing) return
  if (app.current === editing) unload()
  posters.remove(editing.id)
  app.selected.clips = app.clips.filter(item => item !== editing)
  settings.close()
  cards()
  save()
}
settings.addEventListener('close', () => {
  if (settings.returnValue !== 'save' || !editing) return
  editing.name = fields.name.value.trim() || editing.name
  editing.loop = fields.loop.value
  editing.count = Number(fields.count.value)
  editing.duration = Number(fields.duration.value)
  editing.start = Number(fields.start.value)
  editing.end = Number(fields.end.value)
  editing.speed = Number(fields.speed.value)
  editing.seconds = Number(fields.seconds.value)
  editing.timeExit = fields.timeExit.value
  editing.finish = fields.finish.value
  if (editing === app.current && editing.kind === 'video') video.playbackRate = editing.speed
  if (editing === app.current && app.reverse && editing.loop !== 'pingpong') {
    stopTimers()
    app.reverse = false
    if (app.playing) resume()
  }
  cards()
  save()
})
get('media-input').addEventListener('change', event => {
  if (!app.selected) return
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
video.addEventListener('loadedmetadata', () => {
  if (app.current?.kind === 'video' && Number.isFinite(video.duration)) {
    app.current.mediaDuration = video.duration
    if (video.currentTime < loopStart()) video.currentTime = loopStart()
  }
  paint()
})
video.addEventListener('timeupdate', () => {
  if (app.current?.kind === 'video' && app.current.loop !== 'off' &&
    app.playing && !app.reverse) {
    if (reachedTime() && app.current.timeExit === 'now') { endCue(); return }
    if (app.current.end && !video.seeking && video.currentTime >= loopEnd()) forwardEnded()
  }
  paint()
})
video.addEventListener('ended', forwardEnded)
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
function bindSeek(input, time) {
  input.addEventListener('input', () => {
    seeking = true
    time.textContent = clock(Number(input.value))
    input.style.setProperty('--progress', `${100 * Number(input.value) / Number(input.max)}%`)
  })
  input.addEventListener('change', () => {
    if (Number.isFinite(video.duration)) video.currentTime = Number(input.value)
    seeking = false
    paint()
  })
  input.addEventListener('blur', () => { if (seeking) { seeking = false; paint() } })
}
bindSeek(seek, get('time'))
get('advance').addEventListener('change', save)
get('play').onclick = toggle
get('previous').onclick = () => adjacent(-1)
get('next').onclick = () => adjacent(1)
get('skip').onclick = nextCycle
get('freeze').onclick = () => {
  if (!app.current || waitingForReceiver) return
  if (app.frozen) resume()
  else {
    app.frozen = true
    pause()
  }
}
get('exit-loop').onclick = () => { exitDialog.returnValue = ''; exitDialog.showModal() }
exitDialog.addEventListener('close', () => {
  const choice = exitDialog.returnValue
  if (choice === 'now') endCue()
  else if (choice === 'direction' || choice === 'cycle') {
    app.exit = choice
    if (!app.playing) resume()
    showStatus(choice === 'direction' ? 'Exiting after the current direction.' : 'Exiting after this loop.')
  }
})
function setBlackout(value) {
  get('blackout-layer').hidden = !value
  get('blackout').setAttribute('aria-pressed', String(value))
  sender?.update()
  remote.update()
}
get('blackout').onclick = () => setBlackout(get('blackout-layer').hidden)
get('fullscreen').onclick = async () => {
  get('monitor').open = true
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
document.addEventListener('keydown', event => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || event.target.closest('button,input,select,textarea,a,[contenteditable]') ||
    document.querySelector('dialog[open]')) return
  const key = event.key.toLowerCase()
  const actions = {
    ' ': toggle, arrowright: () => adjacent(1), arrowleft: () => adjacent(-1),
    b: () => get('blackout').click(), f: () => get('freeze').click(),
    s: () => get('skip').click(), x: () => get('exit-loop').click()
  }
  if (/^[1-9]$/.test(key)) { event.preventDefault(); takeClip(app.clips[Number(key) - 1]) }
  else if (Object.hasOwn(actions, key)) { event.preventDefault(); actions[key]() }
})
get('media-input').disabled = true
try {
  const value = await dbOperation('readonly')
  app.projects = loadProjects(value)
  get('advance').checked = value?.advance !== false
  autoNextProject.checked = value?.advanceProject === true
  if (value && !Array.isArray(value.projects) && app.projects.length) save()
} catch {
  showStatus('Device storage is unavailable. Media can play during this visit.')
} finally {
  get('media-input').disabled = false
  get('add-top').disabled = false
  enterProject(null, false)
}

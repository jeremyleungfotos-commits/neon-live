import { api, identity, connection } from './connection.js'
import { blankEffects, clock, estimate, transitions, endActions } from './model.js'
import { uploadQueue } from './uploads.js'

const $ = selector => document.querySelector(selector)
const el = (tag, classes = '', content) => {
  const node = document.createElement(tag)
  node.className = classes
  if (content !== undefined) node.textContent = content
  return node
}
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const button = (label, fn, classes = 'secondary') => {
  const node = el('button', classes, label)
  node.type = 'button'
  node.onclick = fn
  return node
}
const grid = $('#grid'), dialog = $('#dialog'), content = $('#dialog-content')
const cards = new Map()
const defaults = { theme: 'dark', accent: '#ff790e', layout: 'auto', mode: '/controller' }
let appearance
try { appearance = { ...defaults, ...JSON.parse(localStorage.getItem('neon-ui') || '{}') } } catch { appearance = { ...defaults } }
let current, status = 'Connecting', client, user, noticeTimer, addToPlaylist = true, drag, lastDrag = 0, preparedEntry = '', pendingUpdate
let hotkeys = {}
try { hotkeys = JSON.parse(localStorage.getItem('neon-hotkeys') || '{}') || {} } catch {}
const activePlaylist = () => current?.playlists.find(p => p.id === current.active)
const report = () => current?.report || {}
const currentCue = () => activePlaylist()?.entries.find(cue => cue.id === report().id)
const mediaFor = cue => current?.media[cue?.mediaId]
function toast(message) {
  const node = $('#toast')
  node.textContent = message
  node.hidden = false
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { node.hidden = true }, 4400)
}
const uploads = uploadQueue($('#uploads'), el, toast)
function saveAppearance() {
  localStorage.setItem('neon-ui', JSON.stringify(appearance))
  document.documentElement.dataset.theme = appearance.theme
  document.documentElement.style.setProperty('--accent', appearance.accent)
  grid.dataset.layout = appearance.layout
  $('#layout').value = appearance.layout
}
saveAppearance()
localStorage.setItem('neon-mode', '/controller')
function modal(title, body) {
  const header = el('div', 'dialog-head')
  const close = button('×', () => dialog.close(), 'icon-button')
  close.setAttribute('aria-label', 'Close dialog')
  const heading = el('h2', '', title)
  heading.id = 'dialog-heading'
  header.append(heading, close)
  content.replaceChildren(header, body)
  dialog.setAttribute('aria-labelledby', heading.id)
  if (!dialog.open) dialog.showModal()
  return body
}
function form(fields, options = {}) {
  const node = el('form')
  node.innerHTML = `<div class="form-grid">${fields}</div><div class="dialog-actions"></div>`
  if (options.submit) node.querySelector('.dialog-actions').append(el('button', 'primary', options.submit))
  return node
}
const options = (items, currentValue) => items.map(item => {
  const [value, title] = Array.isArray(item) ? item : [item, item]
  return `<option value="${esc(value)}"${value === currentValue ? ' selected' : ''}>${esc(title)}</option>`
}).join('')
const select = (name, label, values, value, wide = '') => `<label class="${wide}">${label}<select name="${name}">${options(values, value)}</select></label>`
const input = (name, label, value, attrs = '', wide = '') => `<label class="${wide}">${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`
const check = (name, label, checked) => `<label><input type="checkbox" name="${name}"${checked ? ' checked' : ''}> ${label}</label>`
const action = async (type, values = {}) => {
  try { return await api('/action', 'POST', { action: type, ...values }) } catch (error) { toast(error.message); return null }
}
function submit(node, callback) {
  node.onsubmit = async event => {
    event.preventDefault()
    const submitter = event.submitter
    if (submitter) submitter.disabled = true
    try { await callback(Object.fromEntries(new FormData(node))) } finally { if (submitter) submitter.disabled = false }
  }
}
const send = (type, fields = {}) => {
  if (status !== 'Connected' || !current?.display || !client?.send({ type: 'command', action: type, ...fields })) {
    toast('Open Display Mode on the host and check the connection.')
    return false
  }
  return true
}
function selected(cue) {
  if (Date.now() - lastDrag < 250) return
  if (report().id === cue.id && !report().pending) send('toggle')
  else send('take', { id: cue.id })
}
function nextCue() {
  const p = activePlaylist()
  if (!p || p.mode !== 'Sequential') return null
  const index = p.entries.findIndex(cue => cue.id === report().id)
  return p.entries[index + 1] || (p.repeat ? p.entries[0] : null)
}
const transitionSymbols = { Cut: '›', Crossfade: '⤨', Fade: '◐', 'Dip to Black': '◒', 'Horizontal Wipe': '⇥', 'Vertical Wipe': '↧', Zoom: '⤢', Blur: '≋', 'Slide Left': '←', 'Slide Right': '→', 'Slide Up': '↑', 'Slide Down': '↓' }
function bindGrip(grip, cue) {
  let start, moved
  grip.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag) return
    grip.setPointerCapture(event.pointerId)
    start = { x: event.clientX, y: event.clientY }
    moved = false
  })
  grip.addEventListener('pointermove', event => {
    if (!start || !grip.hasPointerCapture(event.pointerId)) return
    if (!moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 8) return
    moved = true
    if (!drag) drag = { cue, target: null }
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-cue]')
    if (drag.target !== target) {
      drag.target?.classList.remove('drop-target')
      drag.target = target
      target?.classList.add('drop-target')
    }
    cards.get(cue.id)?.card.classList.add('drag-source')
  })
  function end(event) {
    if (!start) return
    start = null
    const target = drag?.target
    target?.classList.remove('drop-target')
    cards.get(cue.id)?.card.classList.remove('drag-source')
    drag = null
    if (moved) {
      lastDrag = Date.now()
      const to = activePlaylist()?.entries.findIndex(entry => entry.id === target?.dataset.cue)
      if (event.type === 'pointerup' && to >= 0 && target.dataset.cue !== cue.id) void action('move', { id: cue.id, to })
    }
    if (pendingUpdate) { pendingUpdate = false; draw() }
  }
  grip.addEventListener('pointerup', end)
  grip.addEventListener('pointercancel', end)
  grip.addEventListener('click', () => { if (Date.now() - lastDrag > 250) cueMenu(cue) })
}
function cardNode(cue, index, next) {
  const media = mediaFor(cue)
  const cell = el('div', 'cue-cell' + (next ? '' : ' last'))
  const card = el('article', 'card')
  card.dataset.cue = cue.id
  const thumb = el('img', 'poster')
  thumb.src = '/media/' + media.thumb
  thumb.alt = ''
  thumb.loading = 'lazy'
  card.append(thumb)
  const top = el('div', 'card-top')
  const grip = button(String(index + 1), null, 'position')
  grip.title = 'Drag to reorder or open cue actions'
  grip.setAttribute('aria-label', `Cue ${index + 1}, reorder or open actions`)
  bindGrip(grip, cue)
  const badge = el('span', 'badge')
  const menu = button('•••', () => cueMenu(cue), 'context')
  menu.setAttribute('aria-label', 'Actions for ' + cue.name)
  top.append(grip, badge, menu)
  const play = button('', () => selected(cue), 'cue-play')
  const bottom = el('div', 'card-bottom')
  const timeline = el('input')
  timeline.type = 'range'
  timeline.min = 0
  timeline.step = '.01'
  timeline.value = 0
  timeline.setAttribute('aria-label', 'Seek ' + cue.name)
  timeline.oninput = () => timeline.style.setProperty('--played', 100 * Number(timeline.value) / Number(timeline.max) + '%')
  timeline.onchange = () => send('seek', { value: Number(timeline.value) })
  const caption = el('div', 'card-caption')
  const ident = el('div', 'card-ident')
  const title = el('span', 'card-title', cue.name)
  title.title = cue.name
  const time = el('span', 'card-time')
  ident.append(title, time)
  const loop = button('', () => cueSettings(cue), 'loop-badge')
  caption.append(ident, loop)
  bottom.append(timeline, caption)
  card.append(top, play, bottom)
  card.oncontextmenu = event => { event.preventDefault(); cueMenu(cue) }
  cell.append(card)
  if (next) {
    const transition = button('', () => transitionEditor(cue, index), 'transition-card')
    transition.title = `Transition from cue ${index + 1} to cue ${index + 2}`
    transition.setAttribute('aria-label', transition.title)
    transition.append(el('strong', '', transitionSymbols[cue.transition.type]), el('span', '', cue.transition.type), el('small', '', cue.transition.type === 'Cut' ? `→ ${index + 2}` : `${cue.transition.duration.toFixed(1)} s · ${index + 2}`))
    cell.append(transition)
  }
  cards.set(cue.id, { card, badge, play, timeline, time, loop })
  return cell
}
function draw() {
  if (drag) { pendingUpdate = true; return }
  const p = activePlaylist()
  if (!p) return
  $('#playlist-name').textContent = p.name
  const total = p.entries.reduce((sum, cue) => sum + estimate(cue, mediaFor(cue)), 0)
  $('#playlist-meta').textContent = [`${p.entries.length} ${p.entries.length === 1 ? 'cue' : 'cues'}`, clock(total), p.mode, ...(p.repeat ? ['Repeat on'] : [])].join(' · ')
  document.body.classList.toggle('live-event', current.live)
  $('#live-mode').setAttribute('aria-pressed', current.live)
  cards.clear()
  const index = p.entries.findIndex(cue => cue.id === document.activeElement?.closest('[data-cue]')?.dataset.cue)
  const entries = p.entries.map((cue, i) => cardNode(cue, i, i < p.entries.length - 1))
  const add = button('', () => mediaLibrary(true), 'add-tile')
  add.append(el('span', '', '+'), el('strong', '', 'Add Media'))
  grid.replaceChildren(...entries, add)
  if (index >= 0 && index < p.entries.length) cards.get(p.entries[index].id)?.play.focus({ preventScroll: true })
  paint()
}
function playbackButton(node, playing) { node.dataset.icon = playing ? 'pause' : 'play' }
function paint() {
  const r = report(), p = activePlaylist()
  const connected = status === 'Connected' && current?.display
  const hasWarning = current?.warning || (connected && !r.initialized ? 'Click the black Display Mode window on the host to initialize fullscreen playback.' : '')
  const connectionButton = $('#connection')
  const label = status !== 'Connected' ? status : !current?.display ? 'Display Offline' : hasWarning ? 'Display Warning' : 'Display Connected'
  connectionButton.dataset.state = connected ? hasWarning ? 'warn' : 'online' : ''
  connectionButton.querySelector('span').textContent = label
  connectionButton.title = label
  connectionButton.setAttribute('aria-label', label)
  const next = nextCue()?.id
  for (const cue of p?.entries || []) {
    const refs = cards.get(cue.id)
    if (!refs) continue
    const media = mediaFor(cue)
    const live = r.id === cue.id && connected
    const playing = live && r.playing
    const ready = cue.loop.type !== 'Ping-Pong' || Object.values(current.assets).some(a => a.mediaId === cue.mediaId && a.start === cue.loop.start && a.end === (cue.loop.end || media.duration))
    const build = current.jobs.some(job => job.type === 'Reverse' && ['Queued', 'Running'].includes(job.status) && job.label === cue.name)
    const duration = media.kind === 'image' ? cue.duration : media.duration
    const position = live ? r.position || 0 : 0
    refs.card.classList.toggle('live', live)
    refs.badge.textContent = r.pending === cue.id ? 'LOADING' : live ? (playing ? '● LIVE' : 'PAUSED') : build ? 'PROCESSING' : !ready || !media.compatible ? 'NOT READY' : next === cue.id ? (p.entries.length > 1 ? 'NEXT' : '') : ''
    playbackButton(refs.play, playing)
    refs.play.setAttribute('aria-label', (playing ? 'Pause ' : 'Play ') + cue.name)
    refs.play.disabled = !connected || user?.role === 'monitor'
    refs.timeline.disabled = !live || !duration || user?.role === 'monitor'
    if (refs.timeline.max !== String(duration || 1)) refs.timeline.max = duration || 1
    if (document.activeElement !== refs.timeline) refs.timeline.value = position
    refs.timeline.style.setProperty('--played', Math.min(100, 100 * (Number(refs.timeline.value) / (duration || 1))) + '%')
    refs.time.textContent = `${clock(position)} / ${duration ? clock(duration) : '∞'}`
    const loop = cue.loop
    const limit = loop.seconds ? clock(loop.seconds) : loop.count || '∞'
    refs.loop.textContent = loop.type === 'Off' ? 'Loop' : live ? `${loop.type === 'Ping-Pong' ? '↔' : '↻'} ${r.direction === 'Reverse' ? '← ' : ''}${loop.seconds ? clock(r.elapsed || 0) : (r.cycle || 1)}/${limit}` : `${loop.type === 'Ping-Pong' ? '↔' : '↻'} ${loop.seconds ? limit : '×' + limit}`
    refs.loop.hidden = media.kind === 'image'
    refs.loop.title = ready ? 'Loop settings' : 'Reverse file needs preparation'
  }
  const curtain = r.blackout ? 'BLACKOUT' : r.freeze ? 'FROZEN' : r.playing ? 'LIVE' : r.id ? 'PAUSED' : 'STANDBY'
  $('#program-badge').textContent = curtain
  $('#program-badge').dataset.live = r.playing && !r.blackout && !r.freeze
  $('#program-name').textContent = currentCue()?.name || current?.media[r.mediaId]?.name || 'No cue on air'
  $('#program-detail').textContent = r.id ? `${clock(r.position || 0)} / ${clock(r.duration || 0)} · ${r.direction || 'Forward'}` : next ? 'Next · ' + (nextCue()?.name || '') : ''
  playbackButton($('#transport-toggle'), r.playing)
  if (document.activeElement !== $('#speed')) $('#speed').value = [...$('#speed').options].find(item => Number(item.value) === r.speed)?.value || '1'
  for (const node of document.querySelectorAll('[data-transport]')) {
    node.disabled = !connected || user?.role === 'monitor' || node.dataset.transport === 'skipLoop' && (!currentCue() || currentCue().loop.type === 'Off')
    if (node.hasAttribute('aria-pressed')) node.setAttribute('aria-pressed', !!r[node.dataset.transport])
  }
  $('#exit-loop').disabled = !connected || !currentCue() || currentCue().loop.type === 'Off'
  $('#warning').textContent = status !== 'Connected' && current ? 'Connection interrupted. Showing the last confirmed state.' : hasWarning
  $('#warning').hidden = !$('#warning').textContent
}
function transitionEditor(cue, index) {
  const node = form(
    select('type', 'Type', transitions, cue.transition.type) +
    input('duration', 'Duration in seconds', cue.transition.duration, 'type="number" min="0" max="10" step=".1" required') +
    select('easing', 'Easing', ['ease-in-out', 'linear', 'ease-in', 'ease-out'], cue.transition.easing, 'wide'),
    { submit: 'Apply' }
  )
  const actions = node.querySelector('.dialog-actions')
  const preview = el('div', 'preview transition-preview')
  preview.style.background = 'linear-gradient(110deg,#151720,#211331)'
  preview.hidden = true
  node.insertBefore(preview, actions)
  actions.prepend(button('Reset', () => { node.elements.type.value = 'Cut'; node.elements.duration.value = 1; node.elements.easing.value = 'ease-in-out' }), button('Preview', () => {
    preview.hidden = false
    const next = activePlaylist()?.entries[index + 1]
    preview.style.backgroundImage = next ? `url("/media/${mediaFor(next).thumb}")` : ''
    preview.style.backgroundSize = 'cover'
    const type = node.elements.type.value
    const movement = { 'Slide Left': 'translateX(20%)', 'Slide Right': 'translateX(-20%)', 'Slide Up': 'translateY(20%)', 'Slide Down': 'translateY(-20%)', Zoom: 'scale(1.1)' }[type] || 'none'
    if (type !== 'Cut') preview.animate([{ opacity: 0, transform: movement }, { opacity: 1, transform: 'none' }], { duration: Number(node.elements.duration.value) * 1000, easing: node.elements.easing.value })
  }), button('Apply to all', async () => {
    const values = Object.fromEntries(new FormData(node))
    if (await action('transitionAll', { id: cue.id, values: { ...values, duration: Number(values.duration) } })) dialog.close()
  }))
  submit(node, async values => {
    if (await action('edit', { id: cue.id, values: { transition: { ...values, duration: Number(values.duration) } } })) dialog.close()
  })
  modal(`Transition · ${index + 1} → ${index + 2}`, node)
}
function cueSettings(cue) {
  const m = mediaFor(cue), loop = cue.loop
  const video = m.kind === 'video'
  const mediaOptions = [['', 'Select media'], ...Object.values(current.media).map(media => [media.id, media.name])]
  const fields = input('name', 'Cue name', cue.name, 'required maxlength="150"', 'wide') +
    input('speed', 'Playback speed', cue.speed, 'type="number" min=".25" max="4" step=".05" required') +
    select('fit', 'Scaling', [['contain', 'Fit'], ['cover', 'Fill'], ['fill', 'Stretch'], ['none', 'Original size']], cue.fit) +
    (video ? select('type', 'Loop type', ['Off', 'Normal', 'Ping-Pong'], loop.type) +
    input('count', 'Loop count (0 = infinite)', loop.count, 'type="number" min="0" step="1" required') +
    input('seconds', 'Time limit (0 = use count)', loop.seconds, 'type="number" min="0" max="86400" step=".1" required') +
    select('timing', 'Time-limit exit', [['Cycle', 'Finish cycle'], ['Direction', 'Finish direction'], ['Now', 'Immediately']], loop.timing) +
    input('start', 'Loop start (seconds)', loop.start, `type="number" min="0" max="${m.duration}" step="any" required`) +
    input('end', 'Loop end (0 = full length)', loop.end, `type="number" min="0" max="${m.duration}" step="any" required`) +
    select('endAction', 'On completion', endActions, loop.endAction) + select('endTarget', 'Specific media', mediaOptions, loop.endTarget) +
    check('combined', 'Use combined silent clip when available (up to 20 s)', loop.combined)
    : input('duration', 'Image duration (0 = hold)', cue.duration, 'type="number" min="0" max="86400" step=".1" required') +
    select('animation', 'Image animation', ['Off', 'Ken Burns', 'Pan horizontal', 'Pan vertical', 'Rotate', 'Fade'], cue.animation) +
    select('endAction', 'On completion', endActions, loop.endAction) + select('endTarget', 'Specific media', mediaOptions, loop.endTarget))
  const node = form(fields, { submit: 'Save cue' })
  const widgets = node.querySelector('.dialog-actions')
  const details = el('p', 'muted')
  node.insertBefore(details, widgets)
  function values() {
    const values = Object.fromEntries(new FormData(node))
    return {
      name: values.name, speed: Number(values.speed), fit: values.fit, duration: video ? cue.duration : Number(values.duration), animation: values.animation,
      loop: { ...loop, type: values.type || 'Off', count: Number(values.count || 0), seconds: Number(values.seconds || 0), start: Number(values.start || 0), end: Number(values.end || 0), timing: values.timing, endAction: values.endAction, endTarget: values.endTarget, combined: !!values.combined }
    }
  }
  const update = () => {
    const next = { ...cue, ...values() }
    const assetReady = Object.values(current.assets).some(asset => asset.mediaId === m.id && asset.start === next.loop.start && asset.end === (next.loop.end || m.duration))
    details.textContent = `Estimated runtime ${clock(estimate(next, m))}${next.loop.type === 'Ping-Pong' ? assetReady ? ' · Reverse ready' : ' · Reverse preparation required' : ''}`
  }
  node.oninput = update
  update()
  if (video) {
    const setMarker = key => {
      if (report().id !== cue.id) return toast('Take this cue before using the current position')
      node.elements[key].value = report().position.toFixed(2)
      update()
    }
    widgets.prepend(button('Set start here', () => setMarker('start')), button('Set end here', () => setMarker('end')), button('Prepare Reverse', async () => {
      if (!node.reportValidity()) return
      if (values().loop.type !== 'Ping-Pong') return toast('Select Ping-Pong first')
      if (await action('edit', { id: cue.id, values: values() }) && await action('prepare', { id: cue.id })) { toast('Reverse job queued'); dialog.close() }
    }))
  }
  submit(node, async () => { if (await action('edit', { id: cue.id, values: values() })) dialog.close() })
  modal(cue.name, node)
}
function effectEditor(cue) {
  const currentValue = cue?.effects || current.globalEffects
  const names = { brightness: 'Brightness %', contrast: 'Contrast %', saturation: 'Saturation %', hue: 'Hue °', grayscale: 'Grayscale %', invert: 'Invert %', blur: 'Blur px', zoom: 'Zoom %', rotation: 'Rotation °' }
  const node = form(Object.entries(names).map(([key, label]) => input(key, label, currentValue[key], 'type="number" step="1" required')).join('') + check('flipX', 'Flip horizontally', currentValue.flipX) + check('flipY', 'Flip vertically', currentValue.flipY), { submit: 'Apply live' })
  node.querySelector('.dialog-actions').prepend(button('Reset', () => {
    for (const [key, value] of Object.entries(blankEffects())) {
      if (typeof value === 'boolean') node.elements[key].checked = value
      else node.elements[key].value = value
    }
  }))
  submit(node, async values => {
    const effects = Object.fromEntries(Object.keys(names).map(key => [key, Number(values[key])]))
    effects.flipX = !!values.flipX
    effects.flipY = !!values.flipY
    if (await action(cue ? 'edit' : 'effects', cue ? { id: cue.id, values: { effects } } : { values: effects })) dialog.close()
  })
  modal(cue ? 'Cue effects' : 'Global effects', node)
}
function preview(cue, media = mediaFor(cue)) {
  const body = el('div')
  const node = el(media.kind === 'video' ? 'video' : 'img', 'preview')
  node.src = '/media/' + (media.optimized || media.original)
  if (media.kind === 'video') { node.controls = true; node.playsInline = true; node.preload = 'metadata' }
  else node.alt = media.name
  body.append(node)
  if (cue) {
    preparedEntry = cue.id
    const bar = el('div', 'dialog-actions')
    bar.append(button('Cue settings', () => cueSettings(cue)), button('TAKE', () => { if (send('take', { id: cue.id })) dialog.close() }, 'primary'))
    body.append(bar)
  }
  modal('Preview · ' + (cue?.name || media.name), body)
}
function cueMenu(cue) {
  const p = activePlaylist(), index = p.entries.findIndex(c => c.id === cue.id)
  const body = el('div', 'action-row')
  const add = (title, fn) => body.append(button(title, fn))
  add('Preview', () => preview(cue))
  add('Cue Settings', () => cueSettings(cue))
  add('Effects', () => effectEditor(cue))
  if (index < p.entries.length - 1) add('Edit transition', () => transitionEditor(cue, index))
  add(current.quick.includes(cue.id) ? 'Unpin Quick Launch' : 'Pin Quick Launch', async () => { if (await action('quick', { id: cue.id })) dialog.close() })
  add('Duplicate', async () => { if (await action('duplicate', { id: cue.id })) dialog.close() })
  for (const [text, to] of [['Move earlier', index - 1], ['Move later', index + 1], ['Move to first', 0], ['Move to last', p.entries.length - 1]]) {
    if (to >= 0 && to < p.entries.length && to !== index) add(text, async () => { if (await action('move', { id: cue.id, to })) dialog.close() })
  }
  if (!current.live) add('Remove cue', async () => { if (await action('remove', { id: cue.id })) dialog.close() })
  modal(cue.name, body)
}
function mediaEditor(media) {
  const node = form(input('name', 'Media name', media.name, 'required maxlength="150"', 'wide') + input('tags', 'Tags or category', media.tags, 'maxlength="150"') + check('favorite', 'Favorite', media.favorite), { submit: 'Save media' })
  submit(node, async values => {
    if (await action('media', { mediaId: media.id, ...values, favorite: !!values.favorite })) mediaLibrary(false)
  })
  modal(media.name, node)
}
function mediaLibrary(add) {
  if (!current) return toast('Waiting for the host')
  const body = el('div')
  const toolbar = el('div', 'action-row')
  const search = el('input')
  search.type = 'search'; search.placeholder = 'Search media or tags'; search.setAttribute('aria-label', 'Search media')
  const sort = el('select')
  sort.setAttribute('aria-label', 'Sort media')
  sort.innerHTML = options(['Newest', 'Name', 'Favorites', 'Videos', 'Images'], 'Newest')
  const view = el('select')
  view.setAttribute('aria-label', 'Library layout')
  view.innerHTML = options(['List', 'Grid'], 'List')
  toolbar.append(search, sort, view)
  const list = el('div', 'media-list')
  const footer = el('div', 'dialog-actions')
  const checked = new Set()
  const pick = selector => { addToPlaylist = add; $(selector).click() }
  const upload = button('Upload files', () => pick('#file'), add ? 'primary' : 'secondary')
  const folder = button('Select folder', () => pick('#folder'))
  upload.disabled = folder.disabled = current.live
  footer.append(upload, folder)
  const append = button('Add selected', async () => {
    if (checked.size && await action('add', { ids: [...checked] })) dialog.close()
  }, 'primary')
  if (add) { append.disabled = true; footer.append(append) }
  const redraw = () => {
    const filter = search.value.toLowerCase()
    const items = Object.values(current.media)
      .filter(m => (m.name + ' ' + m.tags).toLowerCase().includes(filter) && (sort.value !== 'Favorites' || m.favorite) && (sort.value !== 'Videos' || m.kind === 'video') && (sort.value !== 'Images' || m.kind === 'image'))
      .sort((a, b) => sort.value === 'Name' ? a.name.localeCompare(b.name) : b.added.localeCompare(a.added))
    list.style.gridTemplateColumns = view.value === 'Grid' ? 'repeat(auto-fit,minmax(210px,1fr))' : ''
    list.replaceChildren(...items.map(m => {
      const row = el('div', 'media-row')
      if (add) {
        const check = el('input')
        check.type = 'checkbox'
        check.checked = checked.has(m.id)
        check.setAttribute('aria-label', 'Select ' + m.name)
        check.onchange = () => { if (check.checked) checked.add(m.id); else checked.delete(m.id); append.disabled = !checked.size }
        row.append(check)
      }
      const img = el('img')
      img.src = '/media/' + m.thumb; img.alt = ''; img.loading = 'lazy'
      const text = el('div')
      text.append(el('strong', '', (m.favorite ? '★ ' : '') + m.name), el('small', '', `${m.width}×${m.height} · ${m.kind === 'image' ? m.codec : clock(m.duration) + ' · ' + m.codec}${m.compatible ? '' : ' · Conversion suggested'}`))
      row.append(img, text, button('View', () => preview(null, m)))
      if (!add) row.append(button('Edit', () => mediaEditor(m)))
      return row
    }))
    if (!items.length) list.append(el('p', 'muted', 'No matching media. Upload a video or image to get started.'))
  }
  search.oninput = sort.onchange = view.onchange = redraw
  redraw()
  body.append(toolbar, list, footer)
  modal(add ? 'Add Media' : 'Media Library', body)
}
function playlistEditor() {
  if (!current) return
  const p = activePlaylist()
  const node = form(select('id', 'Active playlist', current.playlists.map(p => [p.id, p.name]), p.id, 'wide') +
    input('name', 'Name', p.name, 'required maxlength="150"', 'wide') +
    select('playMode', 'Playback order', ['Sequential', 'Manual', 'Shuffle'], p.mode) + check('repeat', 'Repeat playlist', p.repeat), { submit: 'Save playlist' })
  node.elements.id.onchange = async () => { if (await action('playlist', { mode: 'select', id: node.elements.id.value })) playlistEditor() }
  const widgets = node.querySelector('.dialog-actions')
  widgets.prepend(button('New playlist', () => {
    const create = form(input('name', 'Name', '', 'required maxlength="150"', 'wide'), { submit: 'Create' })
    submit(create, async values => { if (await action('playlist', { mode: 'new', name: values.name })) dialog.close() })
    modal('Create playlist', create)
  }), button('Duplicate', async () => { if (await action('playlist', { mode: 'duplicate' })) dialog.close() }))
  if (current.playlists.length > 1 && !current.live) widgets.prepend(button('Delete', async () => {
    if (confirm(`Delete playlist “${p.name}”?`) && await action('playlist', { mode: 'delete' })) dialog.close()
  }))
  const out = el('a', 'secondary', 'Export playlist')
  out.href = '/api/export/playlist'; out.download = ''
  widgets.prepend(out, button('Import playlist', () => $('#import').click()))
  submit(node, async values => {
    if (await action('playlist', { mode: 'rename', name: values.name }) && await action('playlist', { mode: 'options', playMode: values.playMode, repeat: !!values.repeat })) dialog.close()
  })
  modal('Playlists', node)
}
function quickLaunch() {
  const body = el('div', 'media-list')
  const entries = activePlaylist()?.entries || []
  for (let i = 0; i < (current?.quick || []).length; i++) {
    const cue = entries.find(item => item.id === current.quick[i])
    if (!cue) continue
    const row = el('div', 'media-row')
    row.append(el('div', '', `${i + 1} · ${cue.name}`), button('Preview', () => preview(cue)), button('TAKE', () => { if (send('take', { id: cue.id })) dialog.close() }, 'primary'))
    body.append(row)
  }
  if (!body.childElementCount) body.append(el('p', 'muted', 'Pin cues from their actions menu to show them here.'))
  modal('Quick Launch', body)
}
function program() {
  const r = report(), media = current?.media[r.mediaId]
  const body = el('div')
  if (media && !r.blackout) {
    const thumbnail = el('img', 'preview')
    thumbnail.src = '/media/' + media.thumb
    thumbnail.alt = media.name + ' thumbnail'
    body.append(thumbnail)
  }
  body.append(el('p', 'muted', media ? [media.name, r.playing ? 'Playing' : 'Paused', r.direction, clock(r.position), r.speed + '×'].join(' · ') : 'No cue on air'))
  if (r.blackout) body.append(el('p', '', 'Blackout active'))
  if (r.freeze) body.append(el('p', '', 'Freeze active'))
  if (r.id && currentCue()?.loop.type !== 'Off') body.append(el('p', '', 'Loop ' + r.cycle))
  modal('Program', body)
}
function liveMenu() {
  const node = form(input('volume', 'Output volume %', Number((report().volume ?? 1) * 100).toFixed(0), 'type="number" min="0" max="100" required') + check('mute', 'Mute output', report().muted !== false), { submit: 'Set audio' })
  const actions = node.querySelector('.dialog-actions')
  for (const [label, type] of [['Stop', 'stop'], ['Restart cue', 'restart'], ['Restart loop', 'restartLoop'], ['Restart all loops', 'restartAll'], ['Switch direction', 'reverseDirection'], ['Fallback', 'fallback'], ['Return to playlist', 'return']]) {
    actions.prepend(button(label, () => { if (send(type)) dialog.close() }))
  }
  submit(node, values => { if (send('audio', { muted: !!values.mute, volume: Number(values.volume) / 100 })) dialog.close() })
  modal('Live playback', node)
}
const shortcutDefaults = { ' ': 'toggle', Enter: 'take', ArrowRight: 'next', ArrowLeft: 'previous', b: 'blackout', f: 'freeze', r: 'restart', m: 'mute', l: 'loop', p: 'pingpong', s: 'skipLoop', x: 'exitLoop', R: 'restartLoop', '+': 'increment', '-': 'decrement' }
function keyboardEditor() {
  const rows = Object.entries(shortcutDefaults)
  const node = form(rows.map(([key, label], i) => input('key' + i, label, hotkeys[label] ?? (key === ' ' ? 'Space' : key), 'maxlength="22"')).join(''), { submit: 'Save shortcuts' })
  node.querySelector('.dialog-actions').prepend(button('Reset', () => { hotkeys = {}; localStorage.removeItem('neon-hotkeys'); keyboardEditor() }))
  submit(node, values => {
    const keys = Object.values(values).filter(Boolean)
    if (new Set(keys).size !== keys.length) return toast('Assign each shortcut a unique key')
    hotkeys = Object.fromEntries(rows.map(([, label], i) => [label, values['key' + i]]))
    localStorage.setItem('neon-hotkeys', JSON.stringify(hotkeys))
    dialog.close()
  })
  modal('Keyboard shortcuts', node)
}
function settings() {
  const fields = select('theme', 'Theme', [['dark', 'Dark'], ['light', 'Light']], appearance.theme) +
    input('accent', 'Accent', appearance.accent, 'type="color"') +
    input('name', 'Session name', current?.name || '', 'maxlength="150"', 'wide') +
    select('fallback', 'Fallback media', [['', 'None'], ...Object.values(current?.media || {}).map(m => [m.id, m.name])], current?.fallback, 'wide') +
    check('performance', 'Performance mode (cuts, reduced effects)', current?.performance)
  const node = form(fields, { submit: 'Save settings' })
  node.querySelector('.dialog-actions').prepend(button('Reset appearance', () => { appearance = { ...defaults }; saveAppearance(); settings() }), button('Global effects', () => { if (current) effectEditor() }), button('Keyboard shortcuts', keyboardEditor))
  submit(node, async values => {
    if (current && !await action('preferences', { name: values.name, mediaId: values.fallback, performance: !!values.performance })) return
    appearance = { ...appearance, theme: values.theme, accent: values.accent }
    saveAppearance()
    dialog.close()
  })
  modal('Settings', node)
}
function connectionInfo() {
  const body = el('div')
  body.append(el('p', 'muted', `Controller ${status.toLowerCase()} · ${current?.display ? '1 display connected' : 'No display connected'}`))
  if (status !== 'Connected') body.append(el('p', '', 'Check the host address and port, join the same network, and check the Windows firewall and wireless client isolation. HTTPS requires a trusted certificate.'))
  const host = el('a', 'secondary', 'Host Management')
  host.href = '/host'
  const out = el('a', 'secondary', 'Open Display ↗')
  out.href = '/display'; out.target = '_blank'; out.rel = 'noopener'
  if (user?.role === 'host') body.append(host, out)
  body.append(button('Run readiness check', async () => {
    try {
      const r = await api('/readiness')
      const block = el('div')
      block.append(el('p', '', r.warnings.length ? 'Items to review' : 'Automated checks passed'))
      for (const value of [...r.warnings, ...r.manual]) block.append(el('p', 'muted', value))
      modal('Event readiness', block)
    } catch (error) { toast(error.message) }
  }))
  modal('Connection', body)
}
function receive(message) {
  if (message.type === 'state') {
    const old = current
    current = message
    uploads.jobs(message.jobs)
    if (old?.revision !== message.revision || old?.display !== message.display || old?.assets && Object.keys(old.assets).length !== Object.keys(message.assets).length) draw()
    else paint()
  } else if (message.type === 'report' && current) {
    current.report = message.report
    current.warning = message.warning
    paint()
  } else if (message.type === 'error') toast(message.error)
}
function connect() {
  client?.close()
  client = connection('controller', receive, next => {
    status = next
    paint()
    if (next === 'Pair again' && !$('#pairing').open) $('#pairing').showModal()
  })
}
for (const id of ['#file', '#folder']) $(id).onchange = event => {
  if (!event.target.files.length) return
  uploads.add(event.target.files, addToPlaylist)
  event.target.value = ''
  dialog.close()
}
$('#import').onchange = async event => {
  try {
    const file = event.target.files[0]
    if (file && await action('import', { content: JSON.parse(await file.text()) })) dialog.close()
  } catch (error) { toast(error.message) }
  event.target.value = ''
}
$('#pairing').addEventListener('cancel', event => event.preventDefault())
submit($('#pair-form'), async values => {
  try {
    user = await api('/pair', 'POST', { pin: values.pin })
    $('#pairing').close()
    connect()
  } catch (error) { $('#pair-error').textContent = error.message }
})
$('#settings').onclick = settings
$('#playlist-menu').onclick = playlistEditor
$('#connection').onclick = connectionInfo
$('#add').onclick = () => mediaLibrary(true)
$('#library').onclick = () => mediaLibrary(false)
$('#quick-launch').onclick = quickLaunch
$('#more-live').onclick = liveMenu
$('#program-button').onclick = program
$('#layout').onchange = event => { appearance.layout = event.target.value; saveAppearance() }
$('#live-mode').onclick = () => { if (current) void action('live', { enabled: !current.live }) }
$('#speed').onchange = () => send('speed', { value: Number($('#speed').value) })
$('#exit-loop').onclick = () => {
  const body = el('div', 'action-row')
  for (const [exit, label] of [['Now', 'Exit now'], ['Direction', 'Finish direction'], ['Cycle', 'Finish loop']]) body.append(button(label, () => { if (send('exitLoop', { exit })) dialog.close() }))
  modal('Exit Loop', body)
}
document.querySelectorAll('[data-transport]').forEach(node => { node.onclick = () => send(node.dataset.transport) })
dialog.addEventListener('close', () => content.replaceChildren())
grid.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() })
grid.addEventListener('drop', event => {
  if (!event.dataTransfer.files.length) return
  event.preventDefault()
  if (current?.live) return toast('Disable Live Event Mode to upload files')
  uploads.add(event.dataTransfer.files, true)
})
document.addEventListener('keydown', event => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || dialog.open || $('#pairing').open || event.target.closest('input,select,textarea,button,[contenteditable],a')) return
  const type = Object.entries(shortcutDefaults).find(([key, label]) => (hotkeys[label] ?? (key === ' ' ? 'Space' : key)) === (event.key === ' ' ? 'Space' : event.key))?.[1]
  const quick = /^[1-9]$/.test(event.key) && current?.quick[Number(event.key) - 1]
  if (!type && !quick) return
  event.preventDefault()
  if (quick) send('take', { id: quick })
  else if (type === 'take') { if (preparedEntry) send('take', { id: preparedEntry }) }
  else if (type === 'mute') send('audio', { muted: report().muted === false, volume: report().volume ?? 1 })
  else if (['loop', 'pingpong', 'increment', 'decrement'].includes(type)) {
    const cue = currentCue()
    if (!cue) return
    const loop = { ...cue.loop }
    if (type === 'loop') loop.type = loop.type === 'Off' ? 'Normal' : 'Off'
    if (type === 'pingpong') loop.type = 'Ping-Pong'
    if (type === 'increment') loop.count++
    if (type === 'decrement') loop.count = Math.max(1, loop.count - 1)
    void action('edit', { id: cue.id, values: { loop } })
  } else send(type)
})
try {
  user = await identity()
  if (user.role) connect()
  else $('#pairing').showModal()
} catch { status = 'Offline'; paint(); connect() }
if (location.pathname === '/settings') settings()
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('/sw.js').catch(error => toast('Offline install: ' + error.message))

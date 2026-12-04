import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { blankLoop, blankEffects, transitions, endActions, limit, number } from './public/model.js'

export const dataDir = path.resolve(process.env.NEON_DATA || 'data')
export const mediaDir = path.join(dataDir, 'media')
export const tempDir = path.join(dataDir, 'temp')
for (const dir of [dataDir, mediaDir, tempDir]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
const file = path.join(dataDir, 'session.json')
export const name = (value, fallback = 'Untitled') => typeof value === 'string' && value.trim() ? value.trim().slice(0, 150) : fallback
export const id = () => randomUUID()
export const newPlaylist = (title = 'Neon Night') => ({ id: id(), name: title, mode: 'Sequential', repeat: false, entries: [] })
const first = newPlaylist()
const initial = {
  version: 1, revision: 0, name: 'Neon Night', media: {}, assets: {}, playlists: [first], active: first.id,
  fallback: '', performance: false, live: false, restore: null, quick: [], globalEffects: blankEffects()
}
export let state = initial
if (fs.existsSync(file)) {
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (saved.version !== 1) throw new Error('Unsupported session schema')
  state = { ...initial, ...saved, live: false }
}
state.media = Object.assign(Object.create(null), state.media)
state.assets = Object.assign(Object.create(null), state.assets)
export function save() {
  const temp = file + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600, flush: true })
  fs.renameSync(temp, file)
}
export function playlist() {
  return state.playlists.find(item => item.id === state.active)
}
export function effects(raw = {}) {
  const defaults = blankEffects()
  const limits = { brightness: [0, 220], contrast: [0, 250], saturation: [0, 300], hue: [-360, 360], grayscale: [0, 100], invert: [0, 100], blur: [0, 16], zoom: [25, 300], rotation: [-360, 360] }
  for (const [key, [min, max]] of Object.entries(limits)) defaults[key] = limit(number(raw[key], defaults[key]), min, max)
  defaults.flipX = raw.flipX === true
  defaults.flipY = raw.flipY === true
  return defaults
}
export function entry(mediaId, raw = {}) {
  const media = state.media[mediaId]
  if (!media) throw new Error('Media is unavailable')
  const loop = { ...blankLoop(), ...raw.loop }
  const enabled = media.kind === 'video' && ['Normal', 'Ping-Pong'].includes(loop.type)
  const start = enabled ? limit(number(loop.start, 0), 0, Math.max(0, media.duration - 0.04)) : 0
  const end = enabled ? limit(number(loop.end, 0), 0, media.duration) : 0
  if (end && end - start < 0.04) throw new Error('Loop end must follow its start by at least 0.04 seconds')
  return {
    id: id(), mediaId, name: name(raw.name, media.name), speed: limit(number(raw.speed, 1), 0.25, 4),
    duration: limit(number(raw.duration, 10), 0, 86400), fit: ['cover', 'fill', 'none'].includes(raw.fit) ? raw.fit : 'contain',
    animation: ['Ken Burns', 'Pan horizontal', 'Pan vertical', 'Rotate', 'Fade'].includes(raw.animation) ? raw.animation : 'Off',
    loop: {
      type: enabled ? loop.type : 'Off', combined: loop.combined === true, start, end, count: Math.floor(limit(number(loop.count, 3), 0, Number.MAX_SAFE_INTEGER)),
      seconds: limit(number(loop.seconds, 0), 0, 86400), endAction: endActions.includes(loop.endAction) ? loop.endAction : 'Next',
      timing: ['Now', 'Direction'].includes(loop.timing) ? loop.timing : 'Cycle',
      endTarget: typeof loop.endTarget === 'string' && state.media[loop.endTarget] ? loop.endTarget : ''
    },
    transition: {
      type: transitions.includes(raw.transition?.type) ? raw.transition.type : 'Cut',
      duration: limit(number(raw.transition?.duration, 1), 0, 10),
      easing: ['linear', 'ease-in', 'ease-out'].includes(raw.transition?.easing) ? raw.transition.easing : 'ease-in-out'
    },
    effects: effects(raw.effects || {})
  }
}

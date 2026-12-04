export const transitions = ['Cut', 'Crossfade', 'Fade', 'Dip to Black', 'Slide Left', 'Slide Right', 'Slide Up', 'Slide Down', 'Horizontal Wipe', 'Vertical Wipe', 'Zoom', 'Blur']
export const endActions = ['Next', 'Hold first frame', 'Hold last frame', 'Pause', 'Fallback', 'Blackout', 'Wait', 'Specific media']
export const limit = (value, min, max) => Math.max(min, Math.min(max, value))
export const number = (value, fallback) => typeof value === 'number' && Number.isFinite(value) ? value : fallback
export const blankLoop = () => ({ type: 'Off', count: 3, seconds: 0, start: 0, end: 0, endAction: 'Next', endTarget: '', timing: 'Cycle', combined: false })
export const blankEffects = () => ({ brightness: 100, contrast: 100, saturation: 100, hue: 0, grayscale: 0, invert: 0, blur: 0, zoom: 100, rotation: 0, flipX: false, flipY: false })
export function bounds(entry, media) {
  const duration = media.kind === 'image' ? entry.duration : media.duration
  if (entry.loop.type === 'Off' || media.kind === 'image') return [0, duration]
  return [entry.loop.start, entry.loop.end || duration]
}
export function estimate(entry, media) {
  const [start, end] = bounds(entry, media)
  if (media.kind === 'image' && !end) return Infinity
  const leg = (end - start) / entry.speed
  if (entry.loop.type === 'Off' || media.kind === 'image') return leg
  if (entry.loop.seconds) return entry.loop.seconds
  return entry.loop.count === 0 ? Infinity : leg * entry.loop.count * (entry.loop.type === 'Ping-Pong' ? 2 : 1)
}
export function loopBoundary({ loop, direction, cycle, elapsed, exit }) {
  const onReverse = direction === 'Reverse'
  const cycleFinished = loop.type !== 'Ping-Pong' || onReverse
  if (loop.type === 'Off' || exit === 'Direction' || (exit === 'Cycle' && cycleFinished)) return 'end'
  const timedOut = loop.seconds > 0 && elapsed >= loop.seconds
  if (timedOut && (loop.timing !== 'Cycle' || cycleFinished)) return 'end'
  if (!cycleFinished) return 'reverse'
  if (!loop.seconds && loop.count && cycle >= loop.count) return 'end'
  return 'repeat'
}
export function clock(seconds) {
  if (!Number.isFinite(seconds)) return '∞'
  const t = Math.max(0, Math.floor(seconds))
  const mins = String(Math.floor(t / 60) % 60).padStart(2, '0')
  const secs = String(t % 60).padStart(2, '0')
  return t >= 3600 ? `${Math.floor(t / 3600)}:${mins}:${secs}` : `${Number(mins)}:${secs}`
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { blankLoop, bounds, clock, estimate, loopBoundary } from '../public/model.js'

const base = { loop: { ...blankLoop(), type: 'Ping-Pong', count: 3, start: 5, end: 15 }, direction: 'Forward', cycle: 1, elapsed: 0, exit: '' }
test('one Ping-Pong cycle contains two legs and count applies at the end of reverse', () => {
  assert.equal(loopBoundary(base), 'reverse')
  assert.equal(loopBoundary({ ...base, cycle: 3 }), 'reverse')
  assert.equal(loopBoundary({ ...base, cycle: 2, direction: 'Reverse' }), 'repeat')
  assert.equal(loopBoundary({ ...base, cycle: 3, direction: 'Reverse' }), 'end')
  assert.equal(estimate({ loop: base.loop, speed: 1 }, { kind: 'video', duration: 120 }), 60)
})
test('normal and infinite loops apply at the forward boundary', () => {
  const loop = { ...base.loop, type: 'Normal' }
  assert.equal(loopBoundary({ ...base, loop }), 'repeat')
  assert.equal(loopBoundary({ ...base, loop, cycle: 3 }), 'end')
  assert.equal(loopBoundary({ ...base, loop: { ...loop, count: 0 }, cycle: 500 }), 'repeat')
})
test('timed loops finish the chosen direction or cycle', () => {
  assert.equal(loopBoundary({ ...base, elapsed: 25, loop: { ...base.loop, seconds: 25 } }), 'reverse')
  assert.equal(loopBoundary({ ...base, elapsed: 25, loop: { ...base.loop, seconds: 25, timing: 'Direction' } }), 'end')
  assert.equal(loopBoundary({ ...base, elapsed: 25, direction: 'Reverse', loop: { ...base.loop, seconds: 25 } }), 'end')
})
test('requested loop exits respect boundary policy', () => {
  assert.equal(loopBoundary({ ...base, exit: 'Cycle' }), 'reverse')
  assert.equal(loopBoundary({ ...base, direction: 'Reverse', exit: 'Cycle' }), 'end')
  assert.equal(loopBoundary({ ...base, exit: 'Direction' }), 'end')
})
test('ranges and image hold times are distinct', () => {
  const cue = { loop: base.loop, speed: 2, duration: 0 }
  assert.deepEqual(bounds(cue, { kind: 'video', duration: 120 }), [5, 15])
  assert.equal(estimate(cue, { kind: 'video', duration: 120 }), 30)
  assert.equal(estimate(cue, { kind: 'image' }), Infinity)
  assert.equal(clock(4432), '1:13:52')
})

import assert from 'node:assert/strict'
import { Tracker } from '../web/engine.js'

// Isolate tracker decisions from acoustic quality. The long window can keep
// matching a transient that has already dropped out of the newest samples.
function fakeTracker() {
  const dsp = {
    reset() {},
    feed() {
      return 8
    },
    fresh: false,
    wideOnly: false,
    locate(window) {
      const lost = this.wideOnly
        ? window !== 3.2
        : window === 0.64 && !this.fresh
      const pos = 100 + this.t + (this.wideOnly ? 0 : 1.9)
      return {
        pos,
        rate: 1,
        score: lost ? 0.09 : 0.43,
        gap: lost ? 0.02 : 0.18,
      }
    },
  }
  const tracker = new Tracker(dsp)
  tracker.accept({ pos: 100, rate: 1, score: 0.5 }, 0)
  return {
    dsp,
    next(t) {
      dsp.t = t
      return tracker.push(new Float32Array(1600), 16000, t)
    },
  }
}
{
  const { dsp, next } = fakeTracker()
  for (let i = 1; i <= 95; i++) {
    const event = next(i / 10)
    if (event)
      assert.equal(event.pos, undefined, 'stale evidence caused a seek')
  }
  dsp.fresh = true
  let recovered
  for (let i = 96; i <= 110; i++) recovered ||= next(i / 10)?.jump
  assert.ok(recovered, 'fresh confirmation did not allow a real seek')
}
{
  const { dsp, next } = fakeTracker()
  dsp.wideOnly = true
  let free = false
  for (let i = 1; i <= 16; i++) {
    const event = next(i / 10)
    if (event) free = event.mode === 'free'
  }
  assert.ok(free, 'wide-window echo delayed free playback')
}
{
  const calls = []
  const miss = { score: 0, gap: 0, pos: 0, rate: 1 }
  const tracker = new Tracker({
    reset() {},
    feed: () => 8,
    scan: () => miss,
    locate(window, pos) {
      calls.push([window, pos])
      return miss
    },
  })
  const pcm = new Float32Array(1600)
  const hit = { pos: 2166.024, rate: 0.938, score: 0.389 }
  tracker.accept(hit, 100, true)
  tracker.deferSeek(100, 2173.592)
  tracker.push(pcm, 16000, 101.2)
  assert.equal(tracker.anchor.pos, hit.pos)
  calls.length = 0
  assert.equal(tracker.push(pcm, 16000, 101.5).pos, undefined)
  assert.equal(tracker.anchor, null)
  assert.ok(calls.some(([w, p]) => w === 2.6 && Math.abs(p - 2175.092) < 0.001))
  tracker.accept(hit, 102, true)
  tracker.deferSeek(102, 2175.592)
  tracker.accept({ ...hit, pos: 2166.5 }, 102.5)
  tracker.deferSeek(102, 2175.592)
  tracker.push(pcm, 16000, 104)
  assert.equal(tracker.anchor.pos, 2166.5)
  tracker.deferSeek(102.5, 2176)
  tracker.restart()
  assert.equal(tracker.pendingSeek, null)
}
console.log('Confirmation PASS')

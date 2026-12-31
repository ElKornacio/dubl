import assert from 'node:assert/strict'
import { Tracker } from '../web/engine.js'

// A noisy scene gives low scores individually. Check agreement across
// separate windows without accepting repeats of one fading sound.
function simulate(scenario) {
  let now
  const dsp = {
    reset() {},
    feed() {
      return Math.min(now, 10)
    },
    scan() {
      return { pos: 0, score: 0, gap: 0, rate: 1 }
    },
    locate(window) {
      if (window !== 3.6 && window !== 2)
        return { pos: 0, score: 0, gap: 0, rate: 1 }
      const offset = scenario(now, window)
      return { pos: offset + now, score: 0.105, gap: 0.018, rate: 1 }
    },
  }
  const tracker = new Tracker(dsp)
  for (let i = 1; i < 120; i++) {
    now = i / 10
    const h = tracker.push(new Float32Array(800), 8000, now)
    if (h?.pos != null) return h
  }
}
assert.equal(
  simulate((t, w) => (w === 2 ? 102 : 100)),
  undefined,
)
assert.equal(
  simulate((t) => (t < 6 ? 100 : 1000 + 100 * t)),
  undefined,
)
assert.equal(
  simulate((t) => 100 + t * 0.4),
  undefined,
)
const h = simulate((t) => 100 + t * 0.04)
assert.ok(h.t >= 7 && h.t < 9)
assert.ok(Math.abs(h.rate - 1.04) < 0.001)
console.log('Independent weak-window consensus PASS')

// Strong overlapping opening windows are scheduling hints only. A new
// disjoint two-second global match must independently identify the scene.
{
  let fresh = 103.9
  const tracker = new Tracker({
    reset() {},
    locate(window) {
      assert.equal(window, 2)
      return { pos: fresh, rate: 1, score: 0.175, gap: 0.08 }
    },
  })
  const vote = (t, score, gap) =>
    tracker.openingVote({ pos: 3031.9 + t, rate: 1, score, gap }, t)
  vote(4.5, 0.118, 0.015)
  vote(5.5, 0.13, 0.027)
  vote(5.9, 0.193, 0.076)
  vote(6.7, 0.16, 0.022)
  assert.equal(tracker.confirmOpening(6.9), undefined)
  fresh = 3038.8
  tracker.hint = { pos: 200, t: 5, rate: 1 }
  assert.equal(tracker.confirmOpening(6.9), undefined)
  tracker.hint = null
  const match = tracker.confirmOpening(6.9)
  assert.equal(match.pos, fresh)
  assert.ok(Math.abs(match.rate - 1) < 0.001)
  assert.equal(tracker.opening.length, 0)
  vote(8, 0.2, 0.08)
  assert.equal(tracker.opening.length, 0)
  tracker.restart()
  vote(5, 0.2, 0.08)
  vote(5.9, 0.2, 0.08)
  vote(6.7, 0.2, 0.08)
  assert.equal(tracker.confirmOpening(6.9), undefined)
  tracker.restart()
  assert.equal(tracker.confirmOpening(7.4), undefined)
}
console.log('Disjoint initial confirmation, wrong scene and reset PASS')

// Long dialogue. Require two separated groups, each with its own repeated
// full-track alignment, plus short-window evidence for the newest group.
{
  const tracker = new Tracker({ reset() {} })
  const vote = (t, delta = 0) =>
    tracker.sparseStart(
      {
        pos: 1000 + t + delta,
        rate: 1,
        score: 0.073,
        gap: 0.015,
      },
      t,
    )
  const evidence = (t) =>
    (tracker.evidence = [
      { pos: 1001 + t, t, rate: 1, score: 0.095, gap: 0.012 },
    ])
  for (const t of [20, 21.2, 22.4, 23.6]) {
    evidence(t)
    assert.equal(vote(t, 1), undefined)
  }
  tracker.restart()
  vote(27.5)
  vote(28.7)
  vote(69.5, 1)
  assert.equal(vote(70.7, 1), undefined)
  evidence(71.5)
  const found = vote(71.9, 1)
  assert.ok(Math.abs(found.pos - 1072.9) < 0.001)
  assert.equal(tracker.sparse.length, 0)
  vote(80)
  assert.equal(tracker.sparse.length, 0)
  tracker.restart()
  vote(27.5)
  vote(28.7, 10)
  vote(69.5, 1)
  evidence(70.5)
  assert.equal(vote(70.7, 1), undefined)
  tracker.restart()
  tracker.hint = { pos: 15, rate: 1, t: 0 }
  vote(27.5)
  assert.equal(tracker.sparse.length, 0)
}
console.log('Independent bursts and conflicting positions PASS')

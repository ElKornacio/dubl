// Independent guard tests and a real WASM run with the standard local fixtures.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { engine, RecoveryTracker } from '../web/engine.js'

const origin = { pos: 30, t: 0, rate: 1 }
const features = (t, off = 0, z = 6) => [
  30 + t + off - 0.128,
  1,
  6,
  2,
  4,
  30 + t + off,
  1,
  z,
  2,
  4,
  0,
]
let sample = features(6)
const tracker = new RecoveryTracker({
  reset() {},
  detail() {
    return sample
  },
})
sample = features(6, 0, 4.9)
assert.equal(tracker.recoverDetail(origin, 6), undefined)
sample = features(7)
sample[0] += 1
assert.equal(tracker.recoverDetail(origin, 7), undefined)
tracker.restart()
for (const t of [6, 6.4, 6.8, 7.2]) {
  sample = features(t, 1)
  assert.equal(tracker.recoverDetail(origin, t), undefined)
}
sample = features(7.6, 1)
assert.equal(tracker.recoverDetail(origin, 7.6).detail, true)
tracker.restart()
assert.equal(tracker.votes.length, 0)
for (const t of [8, 9, 10, 11]) {
  sample = features(t, 3.2)
  assert.equal(tracker.recoverDetail(origin, t), undefined)
}
const file = fs.readFileSync('tests/tmp/dub.m4a')
const dsp = await engine(fs.readFileSync('web/dubl.wasm'), (o, n) =>
  file.subarray(o, o + n),
)
const index = dsp.prepare(file.length, 125)
dsp.restore(index)
assert(dsp.openDetail(file.length))
const mic = new Float32Array(
  new Uint8Array(fs.readFileSync('tests/tmp/hall.raw')).buffer,
)
for (const sr of [16000, 48000]) {
  dsp.reset()
  const input = new Float32Array(sr / 10)
  let matches = 0
  for (let i = 0; i < 100; i++) {
    for (let j = 0; j < input.length; j++)
      input[j] = mic[i * 1600 + Math.floor((j * 16000) / sr)]
    dsp.feed(input, sr)
    if (i < 52 || i % 4 !== 0) continue
    const target = (i + 1) / 10 + 32
    const v = dsp.detail(target - 1.5)
    assert(v?.every(Number.isFinite))
    if (Math.abs(v[5] + v[10] - target) < 0.12 && v[7] > 5) matches++
  }
  assert(matches > 5, 'missing detailed matches at ' + sr + ' Hz')
}
dsp.reset()
assert.equal(dsp.detail(40), null)
for (let j = 0; j < 60; j++) dsp.feed(new Float32Array(800), 8000)
const silence = dsp.detail(40)
assert.equal(silence[2], 0)
assert.equal(silence[7], 0)
console.log('Recovery, multi-rate input, restart and silence PASS')

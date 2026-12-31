// Resample the synthetic foreign-language mix across two opposite changes
// in playback speed. All expected positions come from the sample clock.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { engine, Tracker } from '../web/engine.js'
const hall = new Float32Array(
  new Uint8Array(fs.readFileSync('tests/tmp/hall.raw')).buffer,
)
const file = fs.readFileSync('tests/tmp/dub.m4a')
const dsp = await engine(fs.readFileSync('web/dubl.wasm'), (o, n) =>
  file.subarray(o, o + n),
)
dsp.prepare(file.length, 125)
const block = new Float32Array(1600)
for (const [first, second] of [
  [1.056, 0.926],
  [0.926, 1.056],
]) {
  const tracker = new Tracker(dsp)
  let cursor = 34 * 16000,
    start,
    back
  const errors = []
  for (let i = 0; i < 110; i++) {
    const rate = i < 56 ? first : second
    for (let j = 0; j < block.length; j++) {
      const n = Math.floor(cursor)
      block[j] = hall[n] + (cursor - n) * (hall[n + 1] - hall[n])
      cursor += rate
    }
    const t = (i + 1) / 10
    const h = tracker.push(block, 16000, t)
    if (h?.pos == null) continue
    const error = h.pos - cursor / 16000 - 29.2
    errors.push(Math.abs(error))
    start ??= t
    if (t > 6.6 && Math.abs(h.rate - second) < 0.03) back ??= t
  }
  console.log({
    first,
    second,
    start,
    back,
    measurements: errors.length,
    maxError: Math.max(...errors),
  })
  assert.ok(start < 5.6 && back <= 11)
  assert.ok(errors.length >= 8 && Math.max(...errors) < 0.15)
}

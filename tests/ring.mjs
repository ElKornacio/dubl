import { Ring } from '../web/diagnostics.js'
import assert from 'node:assert/strict'
const ring = new Ring()
for (let i = 0; i < 1301; i++) {
  const len = i % 2 === 0 ? 4800 : 4410
  ring.push(new Float32Array(len).fill((i - 650) / 1000))
  if (i === 9) assert.equal(ring.wav().byteLength, 16044)
}
const buf = ring.wav(),
  view = new DataView(buf)
assert.equal(view.byteLength, 1920044)
assert.equal(view.getUint32(24, true), 8000)
assert.equal(view.getUint32(40, true), 1920000)
assert.equal(Buffer.from(buf).toString('ascii', 0, 4), 'RIFF')
for (let i = 0; i < 1200; i++)
  assert.equal(
    view.getInt16(44 + 1600 * i, true),
    Math.round(((i + 101 - 650) / 1000) * 32767),
  )
console.log('Ring · last 120 seconds · 44.1/48 kHz · PASS')

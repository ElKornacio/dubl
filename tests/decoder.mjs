import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const binary = readFileSync('web/dubl.wasm')
const source = readFileSync(process.argv[2] ?? 'tests/tmp/dub.m4a')
const wasm = (
  await WebAssembly.instantiate(binary, {
    host: {
      progress() {},
      read_at(ptr, offset, n) {
        const chunk = source.subarray(offset, offset + n)
        new Uint8Array(wasm.memory.buffer, ptr, n).set(chunk)
        return chunk.length
      },
    },
  })
).instance.exports
const rate = wasm.player_open(source.length)
assert.ok(rate >= 8000)
function read(start, n) {
  assert(wasm.player_seek(start))
  const samples = new Float32Array(n)
  let got = 0
  while (got < n) {
    const len = wasm.player_read()
    assert.ok(len > 0)
    const count = Math.min(len, n - got)
    samples.set(
      new Float32Array(wasm.memory.buffer, wasm.player_data(), count),
      got,
    )
    got += count
  }
  return samples
}
// Sample-level alignment to a longer run after a non-packet-aligned seek.
for (const offset of process.argv.length > 3
  ? process.argv.slice(3).map(Number)
  : [1, 31, 59]) {
  const n = 2 * rate,
    jump = Math.round(0.375 * rate)
  const left = read(offset, n + 2 * jump).subarray(2 * jump)
  const right = read(offset + jump / rate, n)
  let energy = 0,
    diff = 0
  for (let i = 0; i < n; i++) {
    diff += (left[i] - right[i]) ** 2
    energy += left[i] ** 2
  }
  console.log('seek', offset, 'relative error', diff / (energy + 1e-12))
  let best = Infinity,
    lag
  for (let delta = -5000; delta < 5000; delta++) {
    let s = 0
    for (let j = 13000; j < n - 13000; j += 58)
      s += (left[j] - right[j + 2 * delta]) ** 2
    if (s < best) {
      best = s
      lag = delta
    }
  }
  console.log('lag frames', lag, 'ms', (lag * 1000) / rate)
  // AAC perceptual noise substitution can change sample amplitudes between
  // decoder resets. Test the temporal peak instead of bit-identical output.
  if (energy > 0.001) assert.ok(Math.abs(lag) <= 2, 'incorrect seek alignment')
}
console.log('Decoder continuity PASS')

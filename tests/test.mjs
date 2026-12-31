import fs from 'node:fs'
import assert from 'node:assert/strict'
import { Tracker, engine } from '../web/engine.js'
import { generate } from './fixtures.mjs'
const get = (name) => new Uint8Array(fs.readFileSync('tests/tmp/' + name))
const raw = (name) => new Float32Array(get(name + '.raw').buffer)
if (!fs.existsSync('tests/tmp/start.raw')) generate()
const wasm = fs.readFileSync('web/dubl.wasm')
const file = get(process.argv[2] || 'dub.m4a')
const dsp = await engine(wasm, (o, n) => file.subarray(o, o + n))
let ts = performance.now()
const index = dsp.prepare(file.length, Number(process.env.LENGTH || 125))
console.log(
  'Prepared',
  index.length,
  'bytes in',
  Math.round(performance.now() - ts),
  'ms',
)
const BASE = process.env.LENGTH ? 6750 : 0
dsp.restore(index)
function replay(data, verbose = true) {
  let tracker = new Tracker(dsp),
    last,
    points = [],
    cpu = 0
  for (let i = 0; i + 1600 <= data.length; i += 1600) {
    const t = i / 16000 + 0.1
    ts = performance.now()
    const hit = tracker.push(data.subarray(i, i + 1600), 16000, t)
    cpu += performance.now() - ts
    if (!hit) continue
    if (hit.pos !== undefined) last = hit
    const offset = last ? last.pos - last.t : 0
    if (
      verbose &&
      (hit.mode !== points.at(-1)?.mode ||
        hit.jump ||
        i % 32000 === 0 ||
        process.env.DEBUG)
    ) {
      const h = dsp.locate(3.6)
      console.log(
        t.toFixed(1),
        hit.mode,
        offset.toFixed(3),
        hit.score?.toFixed(2),
        'global',
        (h.pos - t).toFixed(2),
        h.score.toFixed(2),
        h.gap.toFixed(2),
      )
    }
    points.push({ t, offset, ...hit })
  }
  console.log('CPU ms per second:', (cpu / (data.length / 16000)).toFixed(2))
  return points
}
if (process.argv[3]) {
  replay(raw(process.argv[3]))
  process.exit()
}
const points = replay(raw('hall'))
for (const [start, end, want] of [
  [6, 10, 32],
  [12, 34, 33.4],
  [36, 46, 29.2],
  [48, 58, 31.2],
]) {
  const slice = points.filter((p) => p.t >= start && p.t < end)
  assert.ok(
    slice.length && slice.every((p) => Math.abs(p.offset - want - BASE) < 0.1),
    'offset at ' + start,
  )
}
assert(points.some((p) => p.t > 20 && p.t < 28 && p.mode === 'free'))
for (const input of [raw('other'), new Float32Array(200000)])
  assert(replay(input, false).every((p) => p.mode === 'search'))
assert(points.find((p) => p.mode === 'lock')?.t < 5)
assert.deepEqual(
  points.filter((p) => p.jump).map((p) => Math.floor(p.t)),
  [11, 35, 47],
)
const beginning = replay(raw('start'), false)
assert.ok(
  beginning.some(
    (p) => p.mode === 'lock' && p.t < 5 && Math.abs(p.offset - BASE) < 0.1,
  ),
  'cold start at zero',
)
console.log('PASS')

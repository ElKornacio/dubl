// Virtual time verifies background batching without needing a network.
import assert from 'node:assert/strict'
import { diagnostics } from '../web/diagnostics.js'
let ms = 0,
  online = true
const listeners = new Map()
const timers = [],
  posts = [],
  elements = new Map()
function element(id) {
  if (!elements.has(id))
    elements.set(id, {
      checked: true,
      open: false,
      classList: { toggle() {} },
      showModal() {
        this.open = true
      },
    })
  return elements.get(id)
}
Object.assign(globalThis, {
  performance: { now: () => ms },
  document: { getElementById: element },
  window: {
    addEventListener: (type, callback) => listeners.set(type, callback),
  },
  setInterval: (cb, period) => timers.push({ cb, period }),
  fetch: async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + 'x'.repeat(32))
    assert.equal(options.redirect, 'error')
    posts.push({ ms, body: JSON.parse(options.body) })
    return { ok: true, json: async () => ({ audio: true }) }
  },
})
Object.defineProperty(navigator, 'onLine', { get: () => online })
const d = diagnostics(() => ({ pos: ms / 1000, speed: 1 }))
const settle = () => new Promise((resolve) => setImmediate(resolve))
async function advance(dt, playing = true) {
  for (let j = 0; j < dt; j += 100) {
    ms += 100
    if (playing && ms % 600 === 0) d.note('sync', { time: ms })
    for (const t of timers)
      if (ms % t.period === 0) {
        t.cb()
        await settle()
      }
  }
}
d.start({})
await advance(10000)
assert.equal(posts.length, 0)
assert.equal(element('allowClip').disabled, true)
element('accessCode').value = 'x'.repeat(32)
element('sendStats').checked = true
element('sendStats').onchange()
await settle()
element('allowClip').checked = true
element('allowClip').onchange()
await settle()
ms = 0
posts.length = 0
d.start({})
await settle()
await advance(9000000)
const steady = posts.length
console.log('150 minutes, diagnostic POSTs incl. start:', steady)
assert.ok(steady < 525 && steady > 510)
const times = posts.flatMap((p) =>
  p.body.events.filter((e) => e[2] === 'sync').map((e) => e[3].time),
)
assert.deepEqual(
  times,
  Array.from({ length: times.length }, (_, i) => (i + 1) * 600),
)
assert.ok(ms - times.at(-1) < 18000)
d.note('visible', { visible: true })
await d.flush()
assert.equal(posts.at(-1).ms, ms)
await advance(17500)
assert.equal(posts.length, steady + 6)
await advance(35000)
const before = posts.length
element('diagIcon').onclick()
await settle()
await advance(17500)
assert.equal(posts.length, before + 6)
assert.equal(d.pcm(new Float32Array(4800)), false)
assert.equal(d.pcm(new Float32Array(4800).fill(0.01)), true)
d.stop()
await settle()
assert.equal(posts.at(-1).body.saved[0].seconds, 0.2)
console.log('Diagnostics: batch, return, live mode, archive PASS')
element('diagnostics').open = false
online = false
const initial = posts.length
d.start({})
await advance(9000000)
const pcm = new Float32Array(4800).fill(0.01)
for (let i = 0; i < 1300; ++i) d.pcm(pcm)
d.stop()
await advance(35000, false)
assert.equal(posts.length, initial)
online = true
listeners.get('online')()
await settle()
assert.equal(posts.length, initial + 1)
assert.equal(posts.at(-1).body.saved[0].seconds, 120)
assert.equal(posts.at(-1).body.active, false)
await advance(10500, false)
const queued = posts.slice(initial).flatMap((p) => p.body.events)
assert.equal(queued.length, 440)
assert.equal(queued.at(-1)[2], 'stop')
console.log(
  '150 min offline, zero POSTs, reconnect after stop, 120s archive PASS',
)

// Slow uplink: two 19 s chunks must not starve metrics or replace the
// captured interval when the server repeats the pending token.
const deadlines = new Map()
globalThis.setTimeout = (fn, delay) => {
  deadlines.set(fn, ms + delay)
  return fn
}
globalThis.clearTimeout = (key) => deadlines.delete(key)
let token = null,
  reports = 0
const chunks = []
globalThis.fetch = async (url, options) => {
  if (options.body instanceof ArrayBuffer) {
    return new Promise((resolve, reject) => {
      chunks.push({ url, options, resolve, reject })
      options.signal.addEventListener('abort', () => reject(Error('cancelled')))
    })
  }
  reports++
  return { ok: true, json: async () => ({ clip: token, audio: true }) }
}
d.start({})
await settle()
for (let i = 0; i < 1200; i++) d.pcm(pcm)
token = 'a'.repeat(24)
void d.flush()
await settle()
assert.equal(chunks.length, 1)
const count = reports
for (let i = 0; i < 2; i++) {
  ms += 19000
  for (const [fn, when] of deadlines) if (ms >= when) fn()
  void d.flush()
  await settle()
  assert.equal(reports, count + i + 1)
  assert.equal(chunks.length, i + 1)
  assert.ok(chunks[i].url.endsWith('/' + i))
  assert.equal(chunks[i].options.signal.aborted, false)
  chunks[i].resolve({ ok: true })
  await settle()
}
await d.flush()
assert.equal(chunks.length, 2)
token = 'b'.repeat(24)
void d.flush()
await settle()
assert.equal(chunks.length, 3)
element('allowClip').checked = false
element('allowClip').onchange()
await settle()
assert.ok(chunks[2].options.signal.aborted)
assert.equal(chunks.length, 3)
console.log(
  'Slow upload, uninterrupted telemetry, deduplication and cancellation PASS',
)
token = null
element('allowClip').checked = true
element('allowClip').onchange()
await settle()
d.pcm(pcm)
token = 'c'.repeat(24)
void d.flush()
await settle()
chunks[3].reject(Error('network'))
await settle()
assert.equal(chunks.length, 5)
assert.equal(chunks[3].options.body, chunks[4].options.body)
chunks[4].reject(Error('network'))
await settle()
await d.flush()
assert.equal(chunks.length, 5)
console.log('Retry of identical bytes only once PASS')
d.pcm(pcm)
d.stop()
assert.equal(element('deleteClips').hidden, false)
d.resetLocal()
for (const id of ['sendStats', 'allowClip'])
  assert.equal(element(id).checked, false)
assert.equal(element('deleteClips').hidden, true)
assert.equal(element('freeze').hidden, true)
assert.equal(element('savedClips').textContent, '')
assert.equal(element('accessCode').value, '')
console.log('Local session purge PASS')

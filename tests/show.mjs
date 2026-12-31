import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { Tempo, hardSync } from '../web/transport.js'
const js = readFileSync(process.env.DUBL_TEST_APP || 'web/app.js', 'utf8')
function func(name) {
  const start = js.indexOf('function ' + name + '(')
  assert(start >= 0)
  return js.slice(start, js.indexOf('\n}', start) + 2)
}
const out = [],
  sent = []
const s = {
  started: 0,
  prepared: true,
  blocks: 1,
  node: {},
  context: { currentTime: 7, state: 'running' },
  output: { port: { postMessage: (m) => out.push(m) } },
}
const origin = Date.now() - 1152000
const ctx = vm.createContext({
  resumePoint: null,
  resumeKey: 'test',
  text() {},
  sessionStorage: {
    value: null,
    setItem(k, v) {
      this.value = v
    },
    getItem() {
      return this.value
    },
    removeItem() {
      this.value = null
    },
  },
  mediaId: 'item',
  audio: { duration: 8504 },
  location: { hash: '' },
  now: () => 7,
  refresh() {},
  session: s,
  worker: { postMessage: (m) => sent.push(m) },
  diag: { note() {}, track() {} },
  offset: 0,
  outputDelay: () => 0.01,
  position: () => 1152,
  Tempo,
  hardSync,
  nativeTempo() {},
  mode: 'search',
  status(m) {
    ctx.mode = m
  },
})
vm.runInContext(
  [
    'recentShowing',
    'storeShowing',
    'forgetShowing',
    'rememberMatch',
    'restoreShowing',
    'showPosition',
    'tick',
    'follow',
  ]
    .map(func)
    .join('\n'),
  ctx,
)
ctx.tick()
assert.equal(out.length, 0)
ctx.location.hash = '#show=' + origin
ctx.mediaId = null
ctx.tick()
assert.equal(out.length, 0)
ctx.mediaId = 'item'
ctx.tick()
assert.equal(ctx.mode, 'free')
assert.equal(sent.length, 1)
assert(Math.abs(out[0].seek - 1152) < 0.15)
ctx.tick()
assert.equal(out.length, 1)
s.render = {}
ctx.follow({ pos: 1152.6, t: 7, rate: 1 })
assert.equal(ctx.mode, 'lock')
assert.equal(out[1].seek, null)
ctx.follow({ t: 7, pos: 1144, rate: 1 })
assert.equal(sent.at(-1).type, 'unconfirmed')
assert.ok(Math.abs(sent.at(-1).pos - 1151.99) < 0.0001)
assert.equal(out.length, 2)
console.log('Timed link, optional free playback and smooth acquisition PASS')
// A tab reload takes 10s. Apply the manual offset exactly once and
// retain neither microphone samples nor an invented fresh observation.
ctx.location.hash = ''
ctx.offset = 250
ctx.storeShowing()
const stored = JSON.parse(ctx.sessionStorage.value)
assert.deepEqual(Object.keys(stored).sort(), [
  'at',
  'mediaId',
  'offset',
  'pos',
  'rate',
])
assert.equal(stored.pos, 1152.6)
ctx.Date = { now: () => stored.at + 10000 }
ctx.offset = 0
ctx.resumePoint = null
ctx.restoreShowing()
assert.equal(ctx.offset, 250)
assert.equal(ctx.showPosition(), 1162.6)
ctx.session = { ...s, found: false, render: null }
ctx.tick()
assert.equal(ctx.mode, 'free')
assert.ok(Math.abs(out.at(-1).seek - 1162.86) < 0.001)
assert.equal(ctx.resumePoint.at, stored.at)
ctx.Date.now = () => stored.at + 91000
assert.equal(ctx.showPosition(), null)
ctx.restoreShowing()
assert.equal(ctx.sessionStorage.value, null)
// A reload 119 seconds into free playback used to discard a live clock.
// Retain the measured timestamp, cap the grace period and skip stale output.
ctx.session = s
ctx.resumePoint = stored
ctx.Date.now = () => stored.at + 119000
ctx.now = () => 126
ctx.position = () => 1271.86
s.lastBlock = s.lastRender = 126
ctx.tick()
const live = JSON.parse(ctx.sessionStorage.value)
assert.equal(live.at, stored.at)
assert.equal(live.playedAt, stored.at + 119000)
s.lastRender = 120
ctx.Date.now = () => stored.at + 122000
ctx.now = () => 129
s.lastBlock = 129
ctx.storeShowing()
assert.equal(JSON.parse(ctx.sessionStorage.value).playedAt, live.playedAt)
ctx.sessionStorage.value = JSON.stringify(live)
ctx.Date.now = () => stored.at + 129000
ctx.resumePoint = null
ctx.restoreShowing()
ctx.session = { ...s, found: false, render: null }
ctx.now = () => 7
ctx.tick()
assert.equal(ctx.mode, 'free')
assert.ok(Math.abs(out.at(-1).seek - 1281.86) < 0.001)
assert.equal(ctx.session.lastGood, -Infinity)
ctx.Date.now = () => stored.at + 150000
ctx.storeShowing()
assert.equal(JSON.parse(ctx.sessionStorage.value).playedAt, live.playedAt)
assert.equal(ctx.showPosition(), null)
ctx.sessionStorage.value = JSON.stringify({
  ...live,
  playedAt: stored.at + 179000,
})
ctx.Date.now = () => stored.at + 181000
ctx.restoreShowing()
assert.equal(ctx.showPosition(), null)
ctx.sessionStorage.value = 'invalid'
ctx.restoreShowing()
assert.equal(ctx.showPosition(), null)
ctx.sessionStorage.value = JSON.stringify({
  ...stored,
  at: ctx.Date.now(),
  mediaId: 'other',
})
ctx.restoreShowing()
assert.equal(ctx.resumePoint, null)
ctx.sessionStorage = null
ctx.restoreShowing()
assert.equal(ctx.showPosition(), null)
console.log(
  'Resume after refresh, trim, stale data and unavailable storage PASS',
)

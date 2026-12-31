import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { Tempo, hardSync } from '../web/transport.js'
import { archive } from '../web/archive.js'
const history = archive()
for (let i = 1; i <= 9; i++)
  history.update({ id: String(i), at: Date.now(), data: new ArrayBuffer(16) })
assert.equal(history.list.length, 6)
assert.equal(history.read('3'), undefined)
assert.equal(history.read('8').data.byteLength, 16)
history.update(null)
assert.equal(history.list.length, 0)
for (const sign of [-1, 1]) {
  const s = { lastSeek: -Infinity }
  for (const d of [0.28, 0.29, 2.99, 3, 3, 3.01])
    assert.equal(hardSync(s, d * sign, 1), false)
  assert.equal(hardSync(s, 3.02 * sign, 1.3), false)
  assert.equal(hardSync(s, 3.02 * sign, 2.2), true)
  assert.equal(hardSync(s, -3.02 * sign, 2.4), false)
}
{
  const s = { lastSeek: -Infinity }
  // Same transient matched twice in overlapping windows, then no further support.
  assert.equal(hardSync(s, -4.704, 29.096, 29.088), false)
  assert.equal(hardSync(s, -4.705, 29.291, 29.287), false)
  assert.equal(hardSync(s, -4.701, 30.75, 29.69), false)
  assert.equal(hardSync(s, -4.702, 32), false)
  // A real sustained shift reaches the confirmation point exactly once.
  for (let i = 0; i <= 6; i++)
    assert.equal(hardSync(s, 5.437 - i * 0.01, 89 + i * 0.2), i === 6)
  assert.equal(hardSync(s, 0.09, 90.4), false)
  assert.equal(s.large, null)
  for (let i = 0; i < 7; i++)
    assert.equal(hardSync(s, 4 + i * 0.2, 95 + i * 0.2), false)
}
const js = readFileSync('web/output.js', 'utf8').replace(/^import .*/, '')
function render(delta, sourceRate = 44100, manual = false, single = false) {
  const messages = []
  const sr = 48000
  const env = vm.createContext({
    sampleRate: sr,
    currentFrame: 0,
    Tempo,
    AudioWorkletProcessor: class {
      port = { postMessage: (m) => messages.push(m) }
    },
    registerProcessor(name, cls) {
      env.out = new cls()
    },
  })
  vm.runInContext(js, env)
  const w = env.out
  let start,
    source = 0
  const queue = []
  const input = {
    postMessage(msg) {
      queue.push(msg)
    },
    handle({ generation, seek, read }) {
      if (seek != null) {
        assert.equal(start, undefined)
        start = seek
      }
      for (let i = 0; i < read; i++) {
        const pcm = new Float32Array(sourceRate / 2)
        for (let j = 0; j < pcm.length; j += 2)
          pcm[j] = pcm[j + 1] =
            0.5 * Math.sin(2 * Math.PI * 440 * (source++ / sourceRate))
        input.onmessage({ data: { generation, pcm, rate: sourceRate } })
      }
    },
  }
  const send = (data) => w.port.onmessage({ data })
  send({ port: input })
  send({ seek: 99, pos: 99, time: 0, rate: 1 })
  const channels = [new Float32Array(128), new Float32Array(128)]
  let peak = 0,
    last = 0,
    lastError = Infinity,
    settle = 0
  for (let i = 0; i < sr * (single ? 9 : 4); i += 128) {
    env.currentFrame = i
    const time = i / sr
    if (manual) {
      // Lose matches, apply the trim in free run, reacquire, then reset.
      if (i === sr * 2) {
        for (let n = 0; n < Math.round(Math.abs(delta) * 100); n++)
          send({ adjust: Math.sign(delta) * 0.01 })
      }
      if (i === sr * 3.2) send({ adjust: -delta })
      if (i % 9600 === 0 && time >= 2.8)
        send({ pos: 99 + time + (time < 3.2 ? delta : 0), time, rate: 1 })
    } else if (i % 9600 === 0 && (!single || time <= 1))
      send({ pos: 99 + time + (time >= 1 ? delta : 0), time, rate: 1 })
    while (queue.length) input.handle(queue.shift())
    w.process([], [channels])
    for (let k = 0; k < 128; k++) {
      const v = channels[0][k]
      assert.equal(v, channels[1][k])
      peak = Math.max(peak, Math.abs(v - last))
      last = v
    }
    if (manual) {
      if ((time >= 2.55 && time < 3.2) || time > 3.8) {
        const measured =
          w.start + w.cursor / sourceRate - 99 - (time + 128 / sr)
        assert.ok(
          Math.abs(measured - (time < 3.2 ? delta : 0)) < 0.002,
          'manual ' + delta + ' measured ' + measured + ' at ' + time,
        )
      }
    } else if (time >= 1) {
      lastError = Math.abs(
        99 + time + delta - (w.start + w.cursor / sourceRate),
      )
      if (lastError > 0.03) settle = time - 1
    }
  }
  assert.ok(peak < 0.04, 'waveform discontinuity ' + peak)
  assert.ok(!messages.some((m) => m.underrun))
  if (manual) return
  assert.ok(lastError < 0.03, 'residual ' + lastError)
  if (single) {
    assert.equal(w.speed, 1, 'free playback must return to normal speed')
    assert.ok(settle <= Math.max(2.6, 2 * Math.abs(delta) + 0.55))
  } else assert.ok(settle <= 2, 'settling ' + settle)
  console.log(
    'step',
    delta,
    'settled within 30ms after',
    settle.toFixed(2),
    's; max sample change',
    peak.toFixed(4),
  )
}
for (const delta of [-0.3, -0.2, 0, 0.2, 0.275, 0.3, 1.4, 2]) render(delta)
render(-0.275, 48000)
// One measurement followed by dialogue. The 0.5x speed floor prevents
// a 1.606 s lead from being removed before tracking expires at 1.25 s.
for (const delta of [-1.606, -2.905, 2.99, -0.2])
  render(delta, 44100, false, true)
for (const delta of [-0.05, -0.01, 0.01, 0.04, 0.05]) render(delta, 44100, true)
console.log('Manual trim, reacquisition, reset, transport and archive PASS')

// Reproduce a slow first seek on iOS. The first two decoded chunks are
// already behind the playhead when they reach the render thread.
{
  const messages = []
  const env = vm.createContext({
    sampleRate: 48000,
    currentFrame: 49920,
    Tempo,
    AudioWorkletProcessor: class {
      port = { postMessage: (m) => messages.push(m) }
    },
    registerProcessor(name, cls) {
      env.out = cls
    },
  })
  vm.runInContext(js, env)
  const w = new env.out()
  w.port.onmessage({ data: { port: { postMessage() {} } } })
  w.port.onmessage({ data: { seek: 100, pos: 100, time: 0, rate: 1 } })
  const chunk = () =>
    w.append({
      generation: 1,
      rate: 48000,
      pcm: new Float32Array(24000).fill(0.25),
    })
  const out = [new Float32Array(128), new Float32Array(128)]
  chunk()
  chunk()
  w.process([], [out])
  assert.equal(w.started, false, 'obsolete startup samples are not playable')
  assert.equal(messages.length, 0)
  for (let i = 0; i < 3; i++) chunk()
  env.currentFrame += 128
  w.process([], [out])
  assert.equal(w.started, false)
  for (let i = 0; i < 3; i++) chunk()
  env.currentFrame += 128
  w.process([], [out])
  assert.equal(w.started, true)
  assert.ok(out[0][127] > 0)
  assert.ok(messages[0].ahead >= 0.45 && messages[0].ahead < 0.9)
  assert.ok(Math.abs(messages[0].pos - 100 - messages[0].time) < 0.001)
  console.log('Delayed decoder start PASS')
}

// Free run must not start or reverse corrections from stale observations.
for (const dt of [0.025, 0.1]) {
  const tempo = new Tempo()
  assert.equal(tempo.follow(-2, 0.94, 2, dt), 1)
  let actual = 0
  for (let i = 0; i < 9 / dt; i++) {
    const age = i * dt
    const goal = -1.606 + age - 0.006 * Math.min(1.25, age)
    const speed = tempo.follow(goal - actual, 0.994, age, dt)
    if (age > 5) assert.equal(speed, 1)
    assert.ok(speed >= 0.5 && speed <= 2.5)
    actual += speed * dt
  }
  assert.ok(Math.abs(actual - (9 - 1.606 - 1.25 * 0.006)) < 0.03)
  assert.equal(tempo.follow(2, 1.08, 9, dt), 1)
}
console.log('Single match at 0.994x and free-running clock PASS')

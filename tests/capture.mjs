import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
const js = fs.readFileSync(
  new URL('../web/capture.js', import.meta.url),
  'utf8',
)
function harness(sampleRate) {
  const messages = []
  const env = vm.createContext({
    sampleRate,
    currentFrame: 0,
    AudioWorkletProcessor: class {
      port = { postMessage: (m) => messages.push(m) }
    },
    registerProcessor(name, cls) {
      assert.equal(name, 'dubl-capture')
      env.processor = new cls()
    },
    input: new Float32Array(128),
  })
  vm.runInContext(js, env)
  return { env, messages }
}
for (const rate of [0, -1, 1, NaN, Infinity]) {
  const { env, messages } = harness(rate)
  const alive = vm.runInContext('processor.process([[input]])', env, {
    timeout: 100,
  })
  assert.equal(alive, false)
  assert.equal(messages[0].error, 'invalid_rate')
}
for (const rate of [8000, 16000, 24000, 44100, 48000, 96000]) {
  const { env, messages } = harness(rate)
  for (let i = 0; i < rate; i += 128) {
    env.currentFrame = i
    for (let n = 0; n < 128; n++) env.input[n] = i + n
    assert.equal(env.processor.process([[env.input]]), true)
  }
  assert.equal(messages.length, 10)
  for (const [i, block] of messages.entries()) {
    assert.equal(block.end, (i + 1) / 10)
    assert.equal(block.rate, rate)
    assert.equal(block.pcm.length, rate / 10)
    assert.equal(block.pcm[0], (i * rate) / 10)
    assert.equal(block.pcm.at(-1), ((i + 1) * rate) / 10 - 1)
  }
  env.sampleRate = 0
  assert.equal(env.processor.process([[env.input]]), false)
}
console.log('Worklet invalid rates, rate changes, timing and continuity PASS')

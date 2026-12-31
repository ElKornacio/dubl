// Invented sound effects, dialogue and independent noise, no copyrighted media.
import fs from 'node:fs'
import { execFileSync as run } from 'node:child_process'
const dir = 'tests/tmp/'
fs.mkdirSync(dir, { recursive: true })
const R = 16000
// Independent speech-like bursts with changing formants. No platform
// speech synthesizer or downloaded recordings are needed.
function voice(seed, pitch) {
  let phase = 0
  const voice = new Float32Array(7 * R)
  const random = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  for (let start = 0; start < voice.length; ) {
    const n = Math.floor((0.08 + random() * 0.25) * R)
    const f = pitch * (0.8 + 0.4 * random())
    const a = 2 + Math.floor(random() * 4),
      b = 7 + Math.floor(random() * 8)
    for (let i = 0; i < n && start + i < voice.length; i++) {
      const u = i / n
      phase += (2 * Math.PI * f * (1 + 0.08 * u)) / R
      voice[start + i] =
        0.13 *
        Math.sin(Math.PI * u) *
        (Math.sin(phase) +
          0.8 * Math.sin(a * phase) +
          0.5 * Math.sin(b * phase) +
          0.16 * (random() - 0.5))
    }
    start += n + Math.floor(random() * 0.09 * R)
  }
  return voice
}
const ru = voice(34, 173),
  en = voice(57, 116)
let seed = 7291
export function reseed(n) {
  seed = n
}
const rnd = () =>
  (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const noise = () => rnd() * 2 - 1
// Rain, passing engines, short uneven impacts, metallic resonances.
export function background(seconds) {
  const data = new Float32Array(seconds * R)
  let hum = 0,
    lp = 0,
    phase = 0,
    speed = 0
  for (let i = 0; i < data.length; i++) {
    if (i % 4000 === 0) speed = 120 + 260 * rnd()
    hum = hum * 0.999 + speed * 0.001
    phase += (hum * 6.283) / R
    lp = 0.96 * lp + 0.04 * noise()
    data[i] =
      0.15 * lp +
      0.015 * noise() +
      0.035 * Math.sin(phase) +
      0.02 * Math.sin(3 * phase)
  }
  for (let i = 0; i < data.length; i += Math.floor(R * (0.04 + rnd() * 0.22))) {
    const freq = 100 + rnd() * 2900,
      decay = 250 + 2200 * rnd(),
      level = 0.04 + 0.22 * rnd()
    for (let j = 0; j < decay * 3 && j + i < data.length; j++)
      data[i + j] +=
        level *
        Math.exp(-j / decay) *
        (0.6 * Math.sin((j * 6.283 * freq) / R) + 0.5 * noise())
  }
  return data
}
function encode(name, input, options = []) {
  run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'f32le',
      '-ar',
      String(R),
      '-ac',
      '1',
      '-i',
      '-',
      ...options,
      dir + name,
    ],
    { input: Buffer.from(input.buffer) },
  )
}
export function generate() {
  const bg = background(125)
  const dub = bg.map(
    (v, i) => (i >= R * 50 && i < R * 62 ? 0 : v) + ru[i % ru.length],
  )
  encode('dub.m4a', dub, ['-ar', '44100', '-ac', '2', '-b:a', '112k'])
  encode('dub.mp3', dub, ['-ar', '48000', '-b:a', '128k'])
  encode('dub.wav', dub)
  encode('dub.flac', dub)
  const hall = bg.map(
    (v, i) => (i >= R * 50 && i < R * 62 ? 0 : v) + en[i % en.length],
  )
  const live = new Float32Array(R * 58)
  let prev = 0
  for (let i = 0; i < live.length; i++) {
    const t = i / R,
      offset = t < 10 ? 32 : t < 34 ? 33.4 : t < 46 ? 29.2 : 31.2
    const k = i + Math.round(offset * R)
    let v =
      hall[k] +
      0.31 * hall[k - 181] +
      0.15 * hall[k - 469] +
      0.1 * hall[k - 1077] +
      0.014 * noise()
    prev = 0.52 * prev + 0.48 * v
    live[i] = prev
  }
  fs.writeFileSync(
    dir + 'start.raw',
    Buffer.from(hall.subarray(0, R * 10).slice().buffer),
  )
  encode('hall.wav', live)
  encode('physical.wav', live.subarray(0, 16 * R).slice())
  fs.writeFileSync(dir + 'hall.raw', Buffer.from(live.buffer))
  fs.writeFileSync(dir + 'other.raw', Buffer.from(background(24).buffer))
}
if (process.argv[1].endsWith('fixtures.mjs')) generate()

import { background, reseed } from './fixtures.mjs'
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
const dir = 'tests/tmp/'
const wav = execFileSync(
  'ffmpeg',
  ['-v', 'error', '-i', dir + 'dub.wav', '-f', 'f32le', '-'],
  { maxBuffer: 9e6 },
)
const fd = fs.openSync(dir + 'long.raw', 'w')
reseed(192837)
for (let i = 0; i < 72; i++) {
  const chunk = background(125)
  fs.writeSync(fd, i === 54 ? wav : Buffer.from(chunk.buffer))
}
fs.closeSync(fd)
execFileSync('ffmpeg', [
  '-v',
  'error',
  '-y',
  '-f',
  'f32le',
  '-ar',
  '16000',
  '-ac',
  '1',
  '-i',
  dir + 'long.raw',
  '-ar',
  '44100',
  '-b:a',
  '96k',
  dir + 'long.m4a',
])
fs.unlinkSync(dir + 'long.raw')

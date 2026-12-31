// Replay a diagnostic WAV locally, using the same tracker as the web app.
// Only timing metrics are printed. No source or microphone stream is exported.
import { engine, Tracker, RecoveryTracker } from '../web/engine.js'
import { clock } from '../web/media.js'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'

const configured =
  process.env.DUBL_DATA || path.join(homedir(), '.local/share/dubl')
const dataRoot = configured.replace(/^~(?=\/|$)/, () => homedir())
const data = path.resolve(dataRoot, 'indices')
const web = fs.realpathSync(fileURLToPath(new URL('../web', import.meta.url)))
let existing = data
while (!fs.existsSync(existing)) existing = path.dirname(existing)
const resolved = path.resolve(
  fs.realpathSync(existing),
  path.relative(existing, data),
)
if (resolved === web || resolved.startsWith(web + path.sep))
  throw Error('DUBL_DATA must be outside web/')
const [clip, source, ...options] = process.argv.slice(2)
const start = options.find((arg) => arg.startsWith('--start='))?.slice(8)
if (
  !clip ||
  !source ||
  (start != null && (!Number.isFinite(+start) || +start < 0))
)
  throw Error(
    'Usage: node tools/replay.mjs CLIP.wav TRACK [--start=SECONDS] [--base] [--json]',
  )
fs.mkdirSync(data, { recursive: true, mode: 0o700 })
const json = options.includes('--json')
const args = ['-v', 'error', '-protocol_whitelist', 'file', '-i']
const wave = execFileSync(
  'ffmpeg',
  [...args, path.resolve(clip), '-ar', '8000', '-ac', '1', '-f', 'f32le', '-'],
  { maxBuffer: 16 * 1024 * 1024 },
)
const signal = new Float32Array(wave.buffer, wave.byteOffset, wave.length / 4)
let max = 0,
  sum = 0,
  clipped = 0,
  quiet = 0
for (const v of signal) {
  max = Math.max(max, Math.abs(v))
  sum += v * v
  if (Math.abs(v) > 0.98) clipped++
  if (Math.abs(v) < 0.0001) quiet++
}
if (!json)
  console.log('Input', {
    seconds: signal.length / 8000,
    rmsDb: 10 * Math.log10(sum / signal.length),
    peak: max,
    clipped: clipped / signal.length,
    nearZero: quiet / signal.length,
  })
const wasm = fs.readFileSync(new URL('../web/dubl.wasm', import.meta.url))
const audio = fs.readFileSync(source)
const dsp = await engine(wasm, (o, n) => audio.subarray(o, o + n))
const key = createHash('sha256').update(wasm).update(audio).digest('hex')
const indexFile = path.join(data, 'replay-' + key + '.bin')
if (fs.existsSync(indexFile)) dsp.restore(fs.readFileSync(indexFile))
else {
  const duration = Number(
    execFileSync('ffprobe', [
      ...args,
      path.resolve(source),
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
    ]),
  )
  const index = dsp.prepare(audio.length, duration)
  fs.writeFileSync(indexFile, index, { mode: 0o600 })
}
const detail = !options.includes('--base') && !!dsp.openDetail(audio.length)
const tracker = detail ? new RecoveryTracker(dsp) : new Tracker(dsp)
if (start != null) tracker.accept({ pos: Number(start), rate: 1, score: 1 }, 0)
const summary = {
  seconds: signal.length / 8000,
  detail,
  firstMatch: null,
  measurements: 0,
  recovered: 0,
  longestUnconfirmed: 0,
}
let last = 0
let lastMode = '',
  lastPrint = -Infinity
for (let i = 0; i + 800 <= signal.length; i += 800) {
  const t = (i + 800) / 8000
  const hit = tracker.push(signal.subarray(i, i + 800), 8000, t)
  if (!hit) continue
  if (hit.pos != null) {
    summary.longestUnconfirmed = Math.max(summary.longestUnconfirmed, t - last)
    last = t
    summary.firstMatch ??= t
    summary.measurements++
    if (hit.detail) summary.recovered++
    if (json)
      console.log(
        JSON.stringify({
          type: 'match',
          t,
          position: hit.pos,
          rate: hit.rate,
          detail: !!hit.detail,
          jump: !!hit.jump,
        }),
      )
  }
  if (json) continue
  if (hit.mode !== lastMode || t - lastPrint > 1.99 || hit.jump) {
    const h = dsp.locate(4)
    console.log(
      t.toFixed(1),
      hit.mode,
      hit.jump ? 'JUMP' : '',
      hit.pos != null ? clock(hit.pos) : '-',
      'offset',
      hit.pos != null ? (hit.pos - t).toFixed(3) : '-',
      'score',
      hit.score?.toFixed(3) ?? '-',
      'global',
      clock(h.pos),
      h.score.toFixed(3),
      'margin',
      h.gap.toFixed(3),
    )
    lastPrint = t
  }
  lastMode = hit.mode
}

summary.longestUnconfirmed = Math.max(
  summary.longestUnconfirmed,
  summary.seconds - last,
)
console.log(JSON.stringify({ type: 'summary', ...summary }))

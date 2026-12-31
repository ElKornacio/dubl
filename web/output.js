import { Tempo } from './transport.js?v=2'

// A stereo time stretcher on the microphone's clock. At 1x the source
// is continuous. During correction, overlap correlated waveforms from
// both channels together. No media element rate changes or decoder seeks.
const mask = 524287
class Output extends AudioWorkletProcessor {
  constructor() {
    super()
    this.generation = 0
    this.l = new Float32Array(mask + 1)
    this.r = new Float32Array(mask + 1)
    this.port.onmessage = ({ data }) => {
      if (data.port) {
        this.decoder = data.port
        this.decoder.onmessage = (e) => this.append(e.data)
      } else if (data.seek != null) {
        this.target = data
        this.start = Math.max(0, data.seek - 0.12)
        this.decoder.postMessage({
          generation: ++this.generation,
          seek: this.start,
          read: 5,
        })
        this.write = this.report = this.hop = 0
        this.started = this.eof = this.stalled = false
        this.pending = 5
        this.tempo = new Tempo()
      } else if (data.pos != null) this.target = data
      else if (data.adjust && this.target) {
        this.target.pos += data.adjust
        if (this.started) this.tempo.nudge(data.adjust)
      }
    }
  }
  append({ pcm, rate, generation }) {
    if (generation !== this.generation) return
    this.pending--
    this.sr = rate
    this.step = rate / sampleRate
    this.fade = Math.round(rate * 0.012)
    if (!pcm.length) this.eof = true
    for (let i = 0; i < pcm.length; i += 2) {
      const k = this.write++ & mask
      this.l[k] = pcm[i]
      this.r[k] = pcm[i + 1]
    }
  }
  // Coarse-to-fine search within +/- 7 ms for a low-energy seam.
  align(old, expected) {
    if (Math.abs(expected - old) < 1.5) return old
    const base = Math.floor(old)
    const goal = Math.round(expected)
    const span = Math.round(this.sr * (this.finishNudge ? 0.001 : 0.007))
    const stride = Math.max(1, Math.round(this.sr / 12000))
    const decimate = Math.max(1, Math.round(this.sr / 6000))
    let best = goal,
      cost = Infinity
    for (let pass = 0; pass < 2; pass++) {
      const center = pass ? best : goal
      const range = pass ? stride : span
      for (
        let j = center - range;
        j <= center + range;
        j += pass ? 1 : stride
      ) {
        let diff = 0
        for (let k = 0; k < this.fade; k += decimate) {
          const a = (base + k) & mask,
            b = (j + k) & mask
          const l = this.l[a] - this.l[b],
            r = this.r[a] - this.r[b]
          diff += l * l + r * r
          if (diff >= cost) break
        }
        diff *= 1 + 0.25 * ((j - goal) / span) ** 2
        if (diff < cost) {
          cost = diff
          best = j
        }
      }
    }
    return best + (old - base)
  }
  goalAt(time) {
    const t = this.target
    const age = time - t.time
    return t.pos + Math.min(age, 1.25) * t.rate + Math.max(0, age - 1.25)
  }
  grain(time) {
    const t = this.target
    const age = time - t.time
    const goal = this.goalAt(time)
    if (!this.started) {
      this.cursor = this.ideal = Math.max(0, (goal - this.start) * this.sr)
      this.started = true
      this.fadeIn = true
    }
    const actual = this.start + this.ideal / this.sr
    const nudging = !!this.tempo.pending
    this.speed = this.tempo.follow(goal - actual, t.rate, age, 0.025)
    this.old = this.cursor
    this.cursor = this.align(this.old, this.ideal)
    if (this.finishNudge) this.ideal = this.cursor
    this.finishNudge = nudging && !this.tempo.pending
    this.blend = this.old !== this.cursor
    this.fadePos = 0
    this.hop = Math.round(sampleRate * 0.025)
    this.ideal += this.hop * this.step * this.speed
  }
  process(_, outputs) {
    if (!this.target || !this.sr) return true
    const out = outputs[0]
    const time = currentFrame / sampleRate
    // On a cold seek the decoder may spend a second opening the file.
    // Only decoded samples after the moving playhead are available to play.
    const cursor = this.started
      ? this.cursor
      : Math.max(0, (this.goalAt(time) - this.start) * this.sr)
    const ahead = this.write - cursor
    if (!this.eof && ahead < this.sr * 1.4 && this.pending < 2) {
      this.pending += 3
      this.decoder.postMessage({ generation: this.generation, read: 3 })
    }
    if (!this.started && !this.eof && ahead < this.sr * 0.45) return true
    if (ahead < this.sr * 0.06 && !this.eof) {
      if (!this.stalled) this.port.postMessage({ underrun: true })
      this.stalled = true
      return true
    }
    this.stalled = false
    // Keep the identical interpolation and sample order in the common
    // case, without testing fades or switching buffers for each sample.
    const n = out[0].length
    if (
      this.hop >= n &&
      !this.fadeIn &&
      !this.blend &&
      this.cursor + n * this.step < this.write - 2
    ) {
      const left = out[0],
        right = out[1]
      let cursor = this.cursor
      for (let i = 0; i < n; i++) {
        const k = Math.floor(cursor),
          f = cursor - k
        left[i] = cubic(this.l, k, f)
        right[i] = cubic(this.r, k, f)
        cursor += this.step
      }
      this.cursor = this.old = cursor
      this.hop -= n
    } else
      for (let i = 0; i < n; i++) {
        if (!this.hop) this.grain(time + i / sampleRate)
        if (this.cursor >= this.write) {
          if (this.eof) {
            this.target = null
            this.port.postMessage({ ended: true })
          }
          break
        }
        const k = Math.floor(this.cursor),
          f = this.cursor - k
        const mix =
          (this.fadeIn || this.blend) && this.fadePos < this.fade
            ? 0.5 - 0.5 * Math.cos((Math.PI * this.fadePos) / this.fade)
            : 1
        for (let ch = 0; ch < 2; ch++) {
          const buf = ch ? this.r : this.l
          let v = cubic(buf, k, f)
          if (mix < 1) {
            if (this.fadeIn) v *= mix
            else if (this.blend)
              v = v * mix + cubic(buf, Math.floor(this.old), f) * (1 - mix)
          }
          out[ch][i] = v
        }
        this.fadeIn = this.fadeIn && mix < 1
        this.cursor += this.step
        this.old += this.step
        this.fadePos += this.step
        this.hop--
      }
    if (time >= this.report) {
      this.report = time + 0.05
      this.port.postMessage({
        time: time + out[0].length / sampleRate,
        pos: this.start + this.cursor / this.sr,
        speed: this.speed,
        ahead: ahead / this.sr,
        generation: this.generation,
      })
    }
    return true
  }
}
function cubic(x, k, f) {
  const a = x[(k - 1) & mask],
    b = x[k & mask],
    c = x[(k + 1) & mask],
    d = x[(k + 2) & mask]
  return (
    b +
    0.5 *
      f *
      (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)))
  )
}
registerProcessor('dubl-output', Output)

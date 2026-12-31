// Shared by the Worker and the deterministic replay tests. All time units are seconds.
export async function engine(bytes, read, progress = () => {}) {
  let w
  const host = {
    progress,
    read_at(ptr, offset, n) {
      const part = read(offset >>> 0, n)
      new Uint8Array(w.memory.buffer, ptr, n).set(part)
      return part.length
    },
  }
  w = (await WebAssembly.instantiate(bytes, { host })).instance.exports
  return {
    prepare(size, duration) {
      const n = w.prepare(size, duration)
      if (!n)
        throw Error(
          'Не удалось прочитать звук. Нужен MP3, M4A (AAC), FLAC или WAV от 3 секунд.',
        )
      const seconds = n / 37 / 50 + 0.044
      if (Math.abs(seconds - duration) > Math.max(1, duration * 0.0005))
        throw Error(
          'Длина аудио и индекса расходится. Пересохрани дорожку в M4A или WAV.',
        )
      return new Uint8Array(w.memory.buffer, w.data(0), n).slice()
    },
    restore(bytes) {
      const ptr = w.data(bytes.length)
      if (!ptr || bytes.length < 37 * 145)
        throw Error('Индекс повреждён. Выбери файл заново.')
      new Uint8Array(w.memory.buffer, ptr, bytes.length).set(bytes)
      w.rebuild()
    },
    reset: w.reset,
    openDetail: w.detail_open,
    detail(position) {
      const ptr = w.detail_search(position)
      if (!ptr) return null
      return new Float32Array(w.memory.buffer, ptr, 11).slice()
    },
    scan(rate) {
      const ptr = w.scan(rate)
      const [pos, score, next] = new Float32Array(w.memory.buffer, ptr, 3)
      return { pos: pos + 0.044, score, gap: score - next, rate }
    },
    feed(data, rate) {
      const ptr = w.input(data.length)
      new Float32Array(w.memory.buffer, ptr, data.length).set(data)
      return w.push(rate) / 50
    },
    locate(window, position = -1, speed = 1, radius = 5) {
      // First FFT needs 512 samples, later frames only 160. Timestamp the right edge.
      const ptr = w.locate(
        window,
        position < 0 ? -1 : Math.max(0, position - 0.044),
        speed,
        radius,
      )
      const [pos, score, next, rate] = new Float32Array(w.memory.buffer, ptr, 4)
      return { pos: pos + 0.044, score, gap: score - next, rate }
    },
  }
}

const rates = [1, 0.97, 1.03, 0.94, 1.06, 0.91, 1.09]
// A competing speed at the same point is not an alternative scene.
function strongest(hits) {
  hits.sort((a, b) => b.score - a.score)
  const h = hits[0]
  const other = hits.find((x) => Math.abs(x.pos - h.pos) > 0.15)
  if (other) h.gap = Math.min(h.gap, h.score - other.score)
  return h
}
function good(h, threshold, margin) {
  return h.score >= threshold && h.gap >= margin
}
export class Tracker {
  constructor(dsp) {
    this.dsp = dsp
    this.restart()
  }
  restart() {
    this.dsp.reset()
    this.anchor = null
    this.hint = null
    this.pendingSeek = null
    this.proposal = null
    this.lastGlobal = -Infinity
    this.lastTick = -Infinity
    this.history = []
    this.lastInput = null
    this.lastWide = -Infinity
    this.evidence = []
    this.opening = []
    this.sparse = []
    this.lastVote = -Infinity
    this.lastAdapt = this.lastScan = -Infinity
    this.trial = null
  }
  // Never update the clock from silence or a single distant peak.
  consistent(h, t, delay) {
    let p = this.proposal
    if (
      !p ||
      t - p.t > 1.7 ||
      Math.abs(h.pos - p.pos - (t - p.t) * p.rate) > 0.105
    ) {
      this.proposal = { ...h, t }
      return false
    }
    return t - p.t >= delay
  }
  // Two overlapping windows can both be driven by the same brief transient.
  // Before moving the playback clock, check the newest 640 ms separately
  // against competing offsets throughout the entire local range.
  fresh(h) {
    const tail = this.dsp.locate(0.64, h.pos, h.rate, 5)
    return good(tail, 0.22, 0.065) && Math.abs(tail.pos - h.pos) < 0.065
  }
  // Escalate only while the inexpensive tracker is uncertain. A trial
  // never changes playback until corroborated by a fresh, distinct tail.
  // Require agreement across the whole film on disjoint input. Sparse
  // shared sounds can be reliable even when different dialogue dominates.
  // During cold acquisition only, long and short full-film searches can
  // agree briefly before a dialogue masks the scene. Use those votes to
  // schedule a separate global check on two seconds of entirely new audio.
  openingVote(h, t) {
    if (this.anchor || this.hint || !good(h, 0.11, 0.012) || h.pos < 3) return
    this.opening = this.opening.filter((p) => t - p.t <= 6)
    this.opening.push({ ...h, t })
  }
  confirmOpening(t) {
    if (this.anchor || this.hint || this.opening.length < 3) return
    for (const p of this.opening) {
      const dt = t - p.t
      if (dt < 2.1 || dt > 5) continue
      const votes = this.opening.filter(
        (q) =>
          q.t - p.t >= 0.5 &&
          t - q.t <= 2 &&
          Math.abs(q.pos - p.pos - (q.t - p.t)) <= 0.22,
      )
      if (votes.length < 2 || !votes.some((q) => good(q, 0.15, 0.035))) continue
      const last = votes.at(-1)
      if (last.t - votes[0].t < 0.35 || t - last.t > 0.85) continue
      const h = this.dsp.locate(2)
      if (
        !good(h, 0.14, 0.006) ||
        Math.abs(h.pos - p.pos - dt) > 0.19 ||
        Math.abs(h.pos - last.pos - (t - last.t)) > 0.105
      )
        return
      const rate = (h.pos - p.pos) / dt
      return this.accept({ ...h, rate }, t)
    }
  }
  // In long dialogue, two short bursts of shared audio may be tens of
  // seconds apart. Compare independent groups of full-film results only
  // before playback starts. Never authorize a seek from this history.
  sparseStart(h, t) {
    if (this.anchor || this.hint || h.pos < 8 || !good(h, 0.05, 0.005)) return
    this.sparse = this.sparse.filter((p) => t - p.t <= 65)
    this.sparse.push({ ...h, t })
    if (!good(h, 0.062, 0.007)) return
    const agrees = (p) =>
      Math.abs(h.pos - p.pos - (t - p.t)) < 0.16 + 0.06 * (t - p.t)
    const nearby = this.sparse.filter((p) => t - p.t <= 4 && agrees(p))
    if (
      nearby.length < 2 ||
      t - nearby[0].t < 0.9 ||
      !nearby.some((p) => p.gap >= 0.009)
    )
      return
    const short = this.evidence.find(
      (p) => t - p.t <= 2 && good(p, 0.082, 0.008) && agrees(p),
    )
    if (!short) return
    const earlier = this.sparse.filter(
      (p) =>
        t - p.t >= 13 &&
        Math.abs(h.pos - p.pos - (t - p.t)) < Math.min(3, 0.07 * (t - p.t)),
    )
    const pair = earlier.some((p, i) =>
      earlier.slice(i + 1).some((q) => {
        const dt = q.t - p.t
        return (
          dt >= 0.9 &&
          dt <= 4 &&
          Math.max(q.score, p.score) >= 0.065 &&
          Math.abs(q.pos - p.pos - dt) < 0.16 + 0.06 * dt
        )
      }),
    )
    if (!pair) return
    return this.accept(
      { ...short, pos: short.pos + (t - short.t) * short.rate },
      t,
    )
  }
  consensus(t, age) {
    if (age < 0.75 || t - this.lastVote < 0.79) return
    this.lastVote = t
    const a = this.anchor
    const h = this.dsp.locate(3.6)
    this.openingVote(h, t)
    if (h.score < 0.063 || h.pos < 2) return
    this.evidence = this.evidence.filter((p) => t - p.t <= 7)
    const point = { ...h, t }
    this.evidence.push(point)
    const prior = this.evidence.filter((p) => {
      const dt = t - p.t
      return dt >= 0.7 && Math.abs(h.pos - p.pos - dt) < 0.12 + 0.085 * dt
    })
    // A weak match cannot authorize a hard seek.
    const predicted = a && a.pos + age + (a.rate - 1) * Math.min(age, 1.25)
    if (a && Math.abs(predicted - h.pos) > 2.8) return
    const near = a && Math.abs(h.pos - a.pos - age * a.rate) < 0.12
    const old = prior.find((p) => t - p.t >= 3.65)
    if (
      !(near && age < 4 && h.score >= 0.085) &&
      (!old ||
        prior.length < 2 ||
        h.score < 0.078 ||
        Math.max(...prior.map((p) => p.score), h.score) < 0.096)
    )
      return
    const fresh = this.dsp.locate(2.0)
    if (fresh.score < 0.072 || Math.abs(fresh.pos - h.pos) > 0.095) return
    const rate = old ? (h.pos - old.pos) / (t - old.t) : a.rate
    if (Math.abs(rate - 1) > 0.099) return
    const hit = { ...h, pos: (h.pos + fresh.pos) / 2, rate }
    return this.accept(hit, t, !!a && !near)
  }
  recover(t, predicted, age) {
    const a = this.anchor
    const trial = this.trial
    if (trial && t - trial.t > 2) this.trial = null
    if (this.trial && t - trial.t >= 0.54) {
      const pos = trial.pos + (t - trial.t) * trial.rate
      const h = this.dsp.locate(1.22, pos, trial.rate, 5)
      if (good(h, 0.175, 0.048) && Math.abs(h.pos - pos) < 0.08) {
        const fresh = this.dsp.locate(0.66, h.pos, h.rate, 5)
        if (good(fresh, 0.19, 0.043) && Math.abs(fresh.pos - h.pos) < 0.065)
          return this.accept(h, t, !!a)
      }
    }
    if (age < 0.55 || t - this.lastAdapt < 0.55) return
    this.lastAdapt = t
    const origin = a || this.hint
    if (origin) {
      // Bound prediction drift after a cut. The free-running player returns
      // to 1x, so search around that clock when the last anchor is old.
      const elapsed = t - origin.t
      const center =
        origin.pos + elapsed + Math.min(elapsed, 3) * (origin.rate - 1)
      const radius = Math.min(12, 5 + age * 0.1)
      const h = strongest(
        rates.map((r) => this.dsp.locate(2.6, center, r, radius)),
      )
      if (good(h, 0.158, 0.052)) {
        const tail = this.dsp.locate(0.94, h.pos, h.rate, 5)
        if (
          a &&
          Math.abs(h.pos - predicted) < 0.115 &&
          good(tail, 0.14, 0.023) &&
          Math.abs(h.pos - tail.pos) < 0.075
        ) {
          h.pos = (h.pos + tail.pos) / 2
          return this.accept(h, t)
        }
        if (!this.trial && good(h, 0.185, 0.061)) this.trial = { ...h, t }
      }
    }
    if (this.trial || (a && age < 8) || t - this.lastScan < (a ? 4 : 1.15))
      return
    this.lastScan = t
    const h = strongest(rates.map((r) => this.dsp.scan(r)))
    if (good(h, 0.176, 0.052)) this.trial = { ...h, t }
  }
  deferSeek(t, pos) {
    if (this.anchor?.t === t && Number.isFinite(pos) && pos >= 0)
      this.pendingSeek = { t, pos, rate: 1 }
  }
  accept(h, t, jump = false) {
    this.opening.length = this.sparse.length = 0
    this.pendingSeek = null
    this.trial = null
    if (!this.anchor || jump) this.history = []
    this.history.push({ pos: h.pos, t })
    while (t - this.history[0].t >= 6) this.history.shift()
    let rate = jump ? h.rate : (this.anchor?.rate ?? h.rate)
    const oldest = this.history[0]
    if (t - oldest.t > 2.2) {
      const measured = (h.pos - oldest.pos) / (t - oldest.t)
      if (Math.abs(measured - 1) < 0.105) {
        const target = Math.abs(measured - 1) < 0.004 ? 1 : measured
        rate = rate * 0.75 + target * 0.25
      }
    }
    this.anchor = { pos: h.pos, t, rate }
    this.proposal = null
    return { ...this.anchor, mode: 'lock', score: h.score, jump }
  }
  push(pcm, sr, t) {
    if (
      this.lastInput !== null &&
      Math.abs(t - this.lastInput - pcm.length / sr) > 0.25
    ) {
      this.dsp.reset()
      this.evidence = []
      this.opening = []
      this.sparse = []
      this.trial = null
      this.proposal = null
    }
    this.lastInput = t
    const duration = this.dsp.feed(pcm, sr)
    if (t - this.lastTick < 0.195) return null
    this.lastTick = t
    // Give hardSync its full confirmation window. If the player never
    // moved, search around its free-running clock without inventing a lock.
    if (this.pendingSeek && t - this.pendingSeek.t >= 1.3) {
      this.hint = this.pendingSeek
      this.pendingSeek = this.anchor = this.trial = this.proposal = null
      this.history = []
      this.evidence = []
      this.opening = []
      this.sparse = []
      this.lastAdapt = -Infinity
    }
    const a = this.anchor,
      age = a ? t - a.t : Infinity
    const predicted = a ? a.pos + age * a.rate : 0
    if (a && duration >= 1.14) {
      const short = this.dsp.locate(1.12, predicted, a.rate)
      if (good(short, 0.245, 0.085)) {
        const delta = short.pos - predicted
        if (Math.abs(delta) < 0.115) {
          short.pos = predicted + delta * 0.52
          return this.accept(short, t)
        }
        if (this.consistent(short, t, 0.36) && this.fresh(short))
          return this.accept(short, t, true)
      } else if (duration >= 3 && t - this.lastWide > 0.55) {
        this.lastWide = t
        // Preserve the schedule even when the short score already rules
        // out the wide match. The global search below must still run.
        const wide =
          short.score >= 0.13 && this.dsp.locate(3.2, predicted, a.rate)
        if (
          wide &&
          good(wide, 0.155, 0.062) &&
          Math.abs(wide.pos - predicted) < 0.12 &&
          Math.abs(short.pos - wide.pos) < 0.1
        )
          return this.accept(wide, t)
      }
    }
    if (duration >= 3.35 && this.dsp.scan) {
      const match = this.recover(t, predicted, age) || this.consensus(t, age)
      if (match) return match
    }
    if (
      age > 6 &&
      duration >= 2.15 &&
      t - this.lastGlobal > (this.proposal?.global ? 0.55 : a ? 2 : 1)
    ) {
      this.lastGlobal = t
      const h = this.dsp.locate(Math.min(duration, 7.8))
      if (duration >= 3.6) this.openingVote(h, t)
      if (duration >= 7.8) {
        const sparse = this.sparseStart(h, t)
        if (sparse) return sparse
      }
      if (good(h, duration < 3.5 ? 0.21 : 0.14, 0.074)) {
        if (this.consistent({ ...h, global: true }, t, 0.48)) {
          // Fresh evidence prevents a stale, high-scoring overlap from confirming itself.
          const tail = this.dsp.locate(1.24, h.pos, h.rate, 1.5)
          if (
            good(tail, 0.16, 0.046) &&
            Math.abs(tail.pos - h.pos) < 0.12 &&
            (!a || this.fresh(h))
          )
            return this.accept(h, t, !!a)
        }
      }
    }
    // Sample the gaps between normal votes only during the first seconds.
    if (
      !a &&
      !this.hint &&
      duration >= 3.6 &&
      duration < 10 &&
      t - this.lastVote >= 0.39 &&
      t - this.lastVote < 0.58
    )
      this.openingVote(this.dsp.locate(3.6), t)
    const initial = this.confirmOpening(t)
    if (initial) return initial
    return {
      mode: !a ? 'search' : age > 1.2 ? 'free' : 'lock',
      t,
      age,
      duration,
    }
  }
}

// Fine spectral evidence supplements an existing clock. Keep it out of the
// primary tracker's search history and never let it authorize a hard seek.
export class RecoveryTracker extends Tracker {
  restart() {
    super.restart()
    this.clearDetail()
    this.unavailable = false
  }
  clearDetail() {
    this.votes = []
    this.point = null
    this.checked = -Infinity
  }
  deferSeek(t, pos) {
    if (this.point?.t === t && this.point.detail) {
      this.clearDetail()
      return
    }
    super.deferSeek(t, pos)
    this.clearDetail()
  }
  push(pcm, sr, t) {
    if (
      this.lastInput != null &&
      Math.abs(t - this.lastInput - pcm.length / sr) > 0.25
    )
      this.clearDetail()
    const hit = super.push(pcm, sr, t)
    if (!hit || this.unavailable) return hit
    if (hit.pos != null) {
      this.point = hit
      this.votes = []
      return hit
    }
    const primary = this.anchor || this.hint
    if (!primary || this.pendingSeek) return hit
    const point = this.point || primary
    const age = t - point.t
    if (
      t - primary.t > 1.25 &&
      t - this.checked >= 0.39 &&
      hit.duration >= 5.2
    ) {
      this.checked = t
      try {
        const result = this.recoverDetail(point, t)
        if (result) {
          this.point = result
          return result
        }
      } catch {
        this.unavailable = true
      }
    }
    if (point.detail) return { ...hit, age, mode: age > 1.2 ? 'free' : 'lock' }
    return hit
  }
  recoverDetail(previous, now) {
    const elapsed = now - previous.t
    const center =
      previous.pos + elapsed + Math.min(elapsed, 1.25) * (previous.rate - 1)
    const values = this.dsp.detail(center)
    if (!values || !values.every(Number.isFinite)) return
    const [ps, rs, zs, gs, hs, pos, rate, z, gap, tail, lag] = values
    const t = now - lag
    const projected = ps + 0.128 * rs
    if (
      Math.abs(pos - projected) > 0.13 ||
      Math.abs(rate - rs) > 0.061 ||
      Math.min(z, zs) < 3.7 ||
      Math.max(z, zs) < 4 ||
      Math.min(tail, hs) < 1.2 ||
      Math.max(gap, gs) < 0.5
    )
      return
    const h = { t, pos: (pos + projected) / 2, rate: (rate + rs) / 2 }
    let support = 0
    this.votes = this.votes.filter((p) => t - p.t <= 3.61)
    for (const p of this.votes) {
      const dt = t - p.t
      if (
        Math.abs(p.pos + dt * p.rate - h.pos) <= 0.13 &&
        Math.abs(p.pos + dt * h.rate - h.pos) <= 0.13
      )
        support = Math.max(support, dt)
    }
    this.votes.push(h)
    if ((z + zs) / 2 < 4 || (tail + hs) / 2 < 2 || (gap + gs) / 2 <= 0.6) return
    const age = t - previous.t
    if (age < 0 || (age > 5 && (z < 5 || gap < 0.8))) return
    const delta = Math.abs(h.pos - previous.pos - age)
    if (delta > 0.12 + 0.11 * age && support < 1.59) return
    const error = Math.abs(
      h.pos - previous.pos - age - Math.min(age, 1.25) * (previous.rate - 1),
    )
    const delay = error <= 0.16 ? 0 : error <= 0.5 ? 0.8 : 1.6
    if (support < delay - 0.01 || error > 2.6) return
    return {
      t: now,
      pos: h.pos + lag * h.rate,
      rate: h.rate,
      mode: 'lock',
      detail: true,
      score: (z + zs) / 2,
    }
  }
}

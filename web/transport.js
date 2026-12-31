// Compare only confirmed anchors. Never seek to fix a small residual,
// even when the matcher reports a new edit ("jump").
export function hardSync(s, error, time, captured = time) {
  if (!(Math.abs(error) > 3)) {
    s.large = null
    return false
  }
  // Tracker reports can be 200 ms apart and share most of the same
  // 1.12 s of sound. Wait for a full new short window. Use capture time
  // so a main-thread delay cannot turn duplicate audio into confirmation.
  const prev = s.large
  if (
    !prev ||
    captured <= prev.last ||
    captured - prev.last >= 1.3 ||
    Math.abs(error - prev.error) >= 0.65 ||
    Math.abs(error - prev.lastError) >= 0.65
  ) {
    s.large = { error, since: captured, last: captured, lastError: error }
    return false
  }
  prev.last = captured
  prev.lastError = error
  return captured - prev.since >= 1.14 && time - s.lastSeek > 1.4
}

// Ease into a bounded rate, brake as the remaining phase error approaches
// zero. Hysteresis avoids repeatedly changing speed due to 20 ms analysis bins.
export class Tempo {
  constructor() {
    this.extra = 0
    this.cap = 0
    this.pending = 0
  }
  // Explicit user input is independent of the anti-jitter threshold.
  nudge(seconds) {
    this.pending += seconds
    this.slew = Math.min(0.18, Math.abs(this.pending) / 0.45)
  }
  follow(error, rate, age, dt) {
    if (age <= 1.25) return this.step(error, rate, dt)
    // The reference now advances at 1x. Finish only a correction already
    // moving toward that clock, never start a new one from an old match.
    // At the 0.5x floor even a 3 s lead needs 6 s plus ramp time.
    const finishing =
      age < 7 && this.cap > 0 && (error - this.pending) * this.extra > 0
    return this.step(finishing ? error : null, 1, dt)
  }
  step(error, rate, dt) {
    error = error == null ? 0 : error - this.pending
    const gap = Math.abs(error)
    if (gap < 0.012) this.cap = 0
    if (gap > 0.032) this.cap = Math.max(this.cap, gap / 1.22)
    const want =
      Math.sign(error) *
      Math.min(this.cap, gap * 3.6, error < 0 ? rate - 0.5 : 2.5 - rate)
    const ramp =
      Math.max(0.5, Math.abs(this.extra) * 8, Math.abs(want) * 8) * dt
    this.extra += Math.min(ramp, Math.max(-ramp, want - this.extra))
    if (Math.abs(this.extra) < 0.001) this.extra = 0
    const base = rate + this.extra
    if (!this.pending) return base
    const shift =
      Math.sign(this.pending) * Math.min(this.slew, Math.abs(this.pending) / dt)
    const speed = Math.min(2.5, Math.max(0.5, base + shift))
    this.pending -= (speed - base) * dt
    if (Math.abs(this.pending) < 1e-7) this.pending = 0
    return speed
  }
}

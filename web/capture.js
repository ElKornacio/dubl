// Never enter a copy loop with a zero-sized block, even on a route change.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.rate = sampleRate
    this.valid = this.rate >= 8000 && this.rate <= 192000
    this.size = this.valid ? Math.round(this.rate / 10) : 0
    this.block = new Float32Array(this.size)
    this.cursor = 0
  }
  process(inputs) {
    if (!this.valid || sampleRate !== this.rate) {
      this.port.postMessage({ error: 'invalid_rate', rate: sampleRate })
      return false
    }
    const mono = inputs[0]?.[0]
    if (!mono) return true
    // Nearly every render quantum fits inside one 100 ms packet.
    if (this.cursor + mono.length < this.size) {
      this.block.set(mono, this.cursor)
      this.cursor += mono.length
      return true
    }
    for (let i = 0; i < mono.length; i++) {
      this.block[this.cursor++] = mono[i]
      if (this.cursor === this.size) {
        const pcm = this.block
        this.port.postMessage(
          { pcm, end: (currentFrame + i + 1) / this.rate, rate: this.rate },
          [pcm.buffer],
        )
        this.block = new Float32Array(this.size)
        this.cursor = 0
      }
    }
    return true
  }
}
registerProcessor('dubl-capture', Capture)

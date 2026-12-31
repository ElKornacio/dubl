import { engine, Tracker, RecoveryTracker } from './engine.js?v=2'
let candidate,
  activeId,
  tracker,
  source,
  reader,
  cache,
  start = 0
function read(offset, n) {
  if (!cache || offset < start || offset + n > start + cache.length) {
    start = offset
    cache = new Uint8Array(
      reader.readAsArrayBuffer(
        source.slice(start, start + Math.max(n, 1024 * 1024)),
      ),
    )
  }
  return cache.subarray(offset - start, offset - start + n)
}
onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'init') {
      const binary = await (await fetch('./dubl.wasm?v=2')).arrayBuffer()
      const dsp = await engine(binary, read, (frames) =>
        postMessage({
          type: 'progress',
          value: Math.min(99, Math.floor((frames * 2) / m.duration)),
        }),
      )
      source = m.file
      reader = new FileReaderSync()
      let index = m.index
      if (index) dsp.restore(index)
      else {
        index = dsp.prepare(source.size, m.duration)
      }
      // Expose the score and runner-up margin even when the tracker
      // rejects the match. Never include the input samples in telemetry.
      const locate = dsp.locate
      const round = (x) => Math.round(x * 1000) / 1000
      dsp.locate = (window, position, ...rest) => {
        const h = locate(window, position, ...rest)
        if (!candidate || position == null)
          candidate = {
            global: position == null,
            window: round(window),
            expected: position == null ? null : round(position),
            position: round(h.pos),
            score: round(h.score),
            margin: round(h.gap),
            rate: round(h.rate),
          }
        return h
      }
      // A format without seek support still gets the original index tracker.
      let detail = false
      try {
        detail = !!dsp.openDetail?.(source.size)
      } catch {}
      if (!detail) source = reader = cache = null
      tracker = detail ? new RecoveryTracker(dsp) : new Tracker(dsp)
      postMessage(
        { type: 'ready', index: m.index ? null : index },
        m.index ? [] : [index.buffer],
      )
    } else if (m.type === 'reset') {
      activeId = null
      tracker.restart()
    } else if (m.type === 'unconfirmed') {
      if (activeId === m.id) tracker.deferSeek(m.t, m.pos)
    } else if (m.type === 'hint') {
      tracker.hint = { pos: m.pos, t: m.t, rate: 1 }
    } else if (m.type === 'pcm') {
      activeId = m.id
      candidate = null
      const hit = tracker.push(m.pcm, m.rate, m.t)
      if (hit) postMessage({ ...hit, candidate, type: 'track', id: m.id })
    }
  } catch (e) {
    postMessage({ type: 'error', message: e.message })
  }
}

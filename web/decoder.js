// Private decoder worker, separate from fingerprint searches. Decode in
// quarter-second batches only when the render thread asks for more.
let file, reader, wasm, port, cache, start, generation
function read_at(ptr, offset, size) {
  offset >>>= 0
  if (!cache || offset < start || offset + size > start + cache.length) {
    start = offset
    cache = new Uint8Array(
      reader.readAsArrayBuffer(
        file.slice(start, start + Math.max(size, 524288)),
      ),
    )
  }
  const part = cache.subarray(offset - start, offset - start + size)
  new Uint8Array(wasm.memory.buffer, ptr, size).set(part)
  return part.length
}
async function init(data) {
  file = data.file
  reader = new FileReaderSync()
  port = data.port
  const bytes = await (await fetch('./dubl.wasm?v=2')).arrayBuffer()
  wasm = (
    await WebAssembly.instantiate(bytes, { host: { read_at, progress() {} } })
  ).instance.exports
  const rate = wasm.player_open(file.size)
  if (!rate) throw Error('unsupported output')
  port.onmessage = ({ data }) => {
    try {
      if (data.seek != null) {
        generation = data.generation
        if (!wasm.player_seek(data.seek)) throw Error('output seek')
      }
      if (generation !== data.generation) return
      for (let i = 0; i < data.read; i++) {
        const n = wasm.player_read()
        if (n < 0) throw Error('output decode')
        const pcm = new Float32Array(
          wasm.memory.buffer,
          wasm.player_data(),
          n,
        ).slice()
        port.postMessage({ pcm, generation, rate }, [pcm.buffer])
        if (!n) break
      }
    } catch (e) {
      postMessage({ error: e.message })
    }
  }
  postMessage({ ready: rate })
}
onmessage = ({ data }) =>
  init(data).catch((e) => postMessage({ error: e.message }))

export function captions(input) {
  const txt = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const re =
    /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/
  const seconds = ([h, m, s, ms]) =>
    Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number('0.' + ms)
  const lines = txt.split('\n'),
    cues = []
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i].trim())
    if (!m) continue
    const start = seconds(m.slice(1, 5)),
      end = seconds(m.slice(5))
    const body = []
    while (
      i + 1 < lines.length &&
      lines[i + 1].trim() &&
      !re.test(lines[i + 1].trim())
    )
      body.push(lines[++i].trim())
    const text = body
      .join('\n')
      .replace(/<[^>]*>|\{\\[^}]*\}/g, '')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .trim()
    if (text && end > start) cues.push({ start, end, text })
  }
  cues.sort((a, b) => a.start - b.start)
  let max = 0
  for (const c of cues) {
    max = Math.max(max, c.end)
    c.max = max
  }
  if (!cues.length)
    throw Error(
      'В файле нет реплик с отметками времени. Используй SRT или WebVTT.',
    )
  return cues
}
export function at(cues, t) {
  let l = 0,
    r = cues.length
  while (l < r) {
    const mid = (l + r) >> 1
    if (cues[mid].start <= t) l = mid + 1
    else r = mid
  }
  const lines = []
  for (let i = l - 1; i >= 0 && cues[i].max > t; i--)
    if (cues[i].end > t) lines.unshift(cues[i].text)
  return lines.join('\n')
}
export const clock = (t) =>
  [Math.floor(t / 3600), Math.floor(t / 60) % 60, Math.floor(t) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
export async function parseFile(file) {
  if (file.size > 8e6) throw Error('Файл субтитров слишком большой.')
  const bytes = await file.arrayBuffer()
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    const bom = new Uint8Array(bytes)[0]
    text = new TextDecoder(
      bom === 255 ? 'utf-16le' : bom === 254 ? 'utf-16be' : 'windows-1251',
    ).decode(bytes)
  }
  return captions(text)
}

// Store one prepared session. Blob, features and captions change atomically.
export async function saveOrRead(value, key = 'session') {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open(
      'dubl-local:' + new URL('.', import.meta.url).pathname,
      1,
    )
    req.onupgradeneeded = () => req.result.createObjectStore('last')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      'last',
      value === undefined ? 'readonly' : 'readwrite',
    )
    const store = tx.objectStore('last')
    const request =
      value === undefined
        ? store.get(key)
        : value
          ? store.put(value, key)
          : store.delete(key)
    tx.oncomplete = () => {
      db.close()
      resolve(request.result)
    }
    tx.onabort = () => {
      db.close()
      reject(tx.error)
    }
  })
}

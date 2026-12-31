import { archive } from './archive.js'
const $ = (id) => document.getElementById(id)
const sessionId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('')
export const version = '0.1.0'
// Keep the full event stream, but batch the radio traffic during playback.
// Start, return from chat, stop and failures need interactive latency.
const poll = 3500
const interactive = new Set([
  'start',
  'visible',
  'stop',
  'mark',
  'adjust',
  'clip',
  'underrun',
  'audio_clock',
  'mic_error',
  'native_fallback',
  'processor_error',
  'error',
])

const trim = (x) => (typeof x === 'number' ? Math.round(x * 1000) / 1000 : x)
const length = 8000 * 120
export class Ring {
  constructor() {
    this.buf = new Int16Array(length)
    this.n = 0
  }
  push(samples) {
    // The worklet transfers 100 ms of sound at the current device rate.
    let a = 0
    for (let i = 1; i <= 800; i++) {
      const b = Math.floor((i * samples.length) / 800)
      let sum = 0
      for (let j = a; j < b; j++) sum += samples[j]
      this.buf[this.n++ % length] = Math.max(
        -32768,
        Math.min(32767, Math.round((sum * 32767) / (b - a))),
      )
      a = b
    }
  }
  wav() {
    const n = Math.min(this.n, length)
    const buffer = new ArrayBuffer(44 + 2 * n),
      d = new DataView(buffer)
    const label = (i, t) => {
      for (let j = 0; j < t.length; j++) d.setUint8(i + j, t.charCodeAt(j))
    }
    label(0, 'RIFF')
    d.setUint32(4, 36 + 2 * n, true)
    label(8, 'WAVEfmt ')
    d.setUint32(16, 16, true)
    d.setUint16(20, 1, true)
    d.setUint16(22, 1, true)
    d.setUint32(24, 8000, true)
    d.setUint32(28, 16000, true)
    d.setUint16(32, 2, true)
    d.setUint16(34, 16, true)
    label(36, 'data')
    d.setUint32(40, n * 2, true)
    for (let i = 0; i < n; i++)
      d.setInt16(44 + 2 * i, this.buf[(this.n - n + i) % length], true)
    return buffer
  }
}
export function diagnostics(read) {
  let id = sessionId(),
    events = [],
    active = false,
    ring = null,
    last = '',
    sent = 0,
    upload = null,
    request = null
  let fastUntil = 0,
    lastAttempt = -Infinity
  const saved = archive()
  let frozen = null
  let pending = false,
    level = -100,
    peak = 0,
    stats = {},
    next = 0,
    seq = 0
  const allow = $('allowClip')
  const statsBox = $('sendStats')
  const code = $('accessCode')
  // No remembered consent, ambient credentials or external collector URL.
  const attempted = new Set()
  let access = ''
  const headers = () => ({ Authorization: 'Bearer ' + access })
  function disable() {
    access = ''
    id = sessionId()
    request?.abort()
    clear()
    upload = null
    saved.update(null)
    events = []
    attempted.clear()
    last = ''
    sent = 0
    statsBox.checked = allow.checked = false
    allow.disabled = true
    code.disabled = false
    code.value = ''
    $('clipAlert').hidden = true
    $('clipAlert').textContent = ''
  }
  disable()
  function render() {
    $('diagId').textContent = id.slice(0, 8)
    $('linkState').textContent = !access
      ? 'Отключено'
      : !sent
        ? 'Нет связи'
        : Date.now() - sent > 25000
          ? 'Ожидание сети'
          : 'На связи'
    const seconds = ring ? Math.min(120, Math.floor(ring.n / 8000)) : 0
    $('ringState').textContent = allow.checked
      ? active
        ? 'В памяти · ' + seconds + ' с'
        : 'После запуска микрофона'
      : 'Буфер выключен'
    $('diagIcon').textContent = ring ? 'Буфер 120 с' : 'Диагностика'
    $('freeze').hidden = !ring
    $('freeze').disabled = !seconds
    if (frozen && Date.now() - frozen.at > 300000) {
      frozen = null
      last = 'Срок хранения фрагмента истёк'
    }
    $('freeze').textContent = frozen
      ? 'Снять отметку'
      : 'Зафиксировать последние ' + seconds + ' с'
    $('diagIcon').classList.toggle('enabled', !!ring)
    $('nightRec').hidden = !ring
    $('clipStatus').textContent = last
    const newest = saved.list[0]
    $('deleteClips').hidden = !newest
    $('savedClips').textContent = newest
      ? 'В памяти вкладки · ' +
        saved.list.length +
        ' · последний фрагмент ' +
        newest.seconds.toFixed(1) +
        ' с · ' +
        new Date(newest.at).toLocaleTimeString()
      : ''
    const state = read()
    $('liveData').textContent = active
      ? [
          'Микрофон ' + level + ' дБFS',
          'Позиция ' + state.pos.toFixed(2) + ' с',
          'Скорость ' + state.speed.toFixed(3) + '×',
          stats.score == null ? 'Поиск совпадения' : 'Сходство ' + stats.score,
          stats.errorMs == null ? '' : 'Ошибка ' + stats.errorMs + ' мс',
        ]
          .filter(Boolean)
          .join(' · ')
      : 'Микрофон выключен'
  }
  function note(kind, fields = {}) {
    if (!access || !statsBox.checked) return
    if (interactive.has(kind)) fastUntil = performance.now() + 21000
    events.push([++seq, Date.now(), kind, fields])
    if (events.length > 440) events.shift()
  }
  $('freeze').onclick = () => {
    if (!ring || !ring.n) return
    frozen = frozen ? null : { data: ring.wav(), at: Date.now() }
    last = frozen
      ? 'Фрагмент отмечен на 5 минут. Передача только по запросу.'
      : 'Отметка снята'
    note('mark', { at: frozen?.at })
    render()
    flush()
  }
  function updateArchive(entry) {
    saved.update(entry)
    if (entry) {
      last = 'Запись сохранена до закрытия вкладки'
      note('saved_clip', { seconds: entry.seconds })
    }
    render()
  }
  $('deleteClips').onclick = () => {
    upload?.abort()
    last = ''
    updateArchive(null)
  }
  function clear(abort = true) {
    frozen = null
    ring?.buf.fill(0)
    ring = null
    if (abort) upload?.abort()
  }
  function setRing() {
    clear()
    if (active && allow.checked) ring = new Ring()
    last = ''
    render()
  }
  // A slow uplink must not block telemetry or sample a new time range
  // each time the server repeats the same outstanding request.
  async function transmit({
    sid,
    clip,
    archived,
    body,
    capturedAt,
    seconds,
    mark,
  }) {
    upload = new AbortController()
    const token = upload
    try {
      // Keep each POST under 1 MiB, including through the mTLS proxy.
      const path = './diag/' + (archived || sid) + '/' + clip
      const split = body.byteLength > 960044
      const parts = split ? [body.slice(0, 960044), body.slice(960044)] : [body]
      for (const [i, part] of parts.entries()) {
        const timer = setTimeout(() => token.abort(), 50000)
        try {
          const send = () =>
            fetch(path + (split ? '/' + i : ''), {
              method: 'POST',
              redirect: 'error',
              credentials: 'omit',
              headers: { ...headers(), 'Content-Type': 'audio/wav' },
              body: part,
              signal: token.signal,
            })
          // A network retry is bounded to one repeat of this same part.
          const res = await send().catch((error) => {
            if (token.signal.aborted || !navigator.onLine) throw error
            return send()
          })
          if (!res.ok) throw Error('upload')
        } finally {
          clearTimeout(timer)
        }
      }
      if (token.signal.aborted) return
      last = 'Отправлено ' + seconds + ' с · ' + new Date().toLocaleTimeString()
      if (mark === frozen) frozen = null
      note('clip', { seconds, capturedAt, clip, archived })
    } catch {
      if (token.signal.aborted && upload !== token) return
      last = 'Передача прервана'
      note('clip_failed', { clip, archived, capturedAt })
    } finally {
      if (upload === token) {
        upload = null
        $('clipAlert').textContent = last
        setTimeout(() => {
          if (!upload) $('clipAlert').hidden = true
        }, 6000)
      }
    }
  }
  async function flush() {
    if (
      pending ||
      !access ||
      !statsBox.checked ||
      (!active && !events.length && !saved.list.length) ||
      !navigator.onLine
    )
      return
    pending = true
    lastAttempt = performance.now()
    const sid = id,
      upto = seq,
      buffer = ring
    const batch = events.slice(0, 160)
    const controller = (request = new AbortController())
    const timeout = setTimeout(() => controller.abort(), 8500)
    try {
      const state = {
        v: version,
        ...read(),
        frozen: frozen?.at,
        saved: allow.checked ? saved.list : [],
        level,
        peak: trim(peak),
        active,
        allow: !!ring,
        buffer: Math.min(120, (ring?.n || 0) / 8000),
        at: Date.now(),
        events: batch,
      }
      peak = 0
      const r = await fetch('./diag/' + sid, {
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        headers: { ...headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify(state),
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted) return
      if (r.status === 413) {
        events = events.slice(150)
        return
      }
      if (!r.ok) {
        if ([401, 403, 404, 405].includes(r.status)) {
          disable()
          last = 'Проверьте код и доступность сервера диагностики.'
        }
        return
      }
      const { clip, archived, audio } = await r.json()
      if (id !== sid || !$('sendStats').checked) return
      events = events.filter((e) => e[0] > (batch.at(-1)?.[0] ?? upto))
      sent = Date.now()
      allow.disabled = audio !== true
      if (allow.disabled && allow.checked) {
        allow.checked = false
        clear()
        saved.update(null)
      }
      if (
        allow.checked &&
        !upload &&
        /^[0-9a-f]{24}$/.test(clip) &&
        !attempted.has(clip)
      ) {
        const recording = archived ? await saved.read(archived) : null
        if (sid !== id || !$('sendStats').checked || !allow.checked) return
        if (archived && !recording) return
        if (!archived && (!active || !buffer || buffer !== ring || !ring.n))
          return
        const mark =
          !archived && frozen && Date.now() - frozen.at < 300000 ? frozen : null
        const body = recording?.data ?? mark?.data ?? ring.wav()
        const capturedAt = recording?.at ?? mark?.at ?? Date.now()
        const seconds = Math.round((body.byteLength - 44) / 16000)
        last = 'Отправляю ' + seconds + ' с звука по запросу…'
        render()
        $('clipAlert').hidden = false
        $('clipAlert').textContent = last
        attempted.add(clip)
        void transmit({ sid, clip, archived, body, capturedAt, seconds, mark })
      }
    } catch {
    } finally {
      clearTimeout(timeout)
      request = null
      pending = false
      if ($('diagnostics').open) render()
      if (id !== sid) flush()
    }
  }
  allow.onchange = () => {
    if (!access || allow.disabled) allow.checked = false
    setRing()
    if (!allow.checked) updateArchive(null)
    note('consent', { allow: allow.checked })
    flush()
  }
  statsBox.onchange = () => {
    if (!statsBox.checked) disable()
    else if (!/^[A-Za-z0-9_-]{32,128}$/.test(code.value.trim())) {
      statsBox.checked = false
      last = 'Введите код сервера диагностики.'
    } else {
      access = code.value.trim()
      code.value = ''
      code.disabled = true
      last = ''
      note('enabled')
      flush()
    }
    render()
  }
  $('diagIcon').onclick = () => {
    render()
    $('diagnostics').showModal()
    flush()
  }
  window.addEventListener('pageshow', flush)
  setInterval(() => saved.update(), 300000)
  window.addEventListener('online', () => {
    // On iOS network reachability can precede a usable cellular route.
    fastUntil = performance.now() + 21000
    flush()
  })
  setInterval(() => {
    const open = $('diagnostics').open
    const now = performance.now()
    const fast = open || now < fastUntil || events.length >= 150
    if (fast || now - lastAttempt >= 5 * poll - 100) flush()
    if (open) render()
  }, poll)
  return {
    note,
    flush,
    resetLocal() {
      active = false
      disable()
      stats = {}
      level = -100
      next = peak = seq = fastUntil = 0
      render()
    },
    start(data) {
      if (active) clear()
      active = true
      id = sessionId()
      sent = 0
      stats = {}
      peak = 0
      level = -100
      next = 0
      setRing()
      note('start', { ...data, bufferEnabled: !!ring })
      flush()
    },
    stop() {
      if (!active) return
      active = false
      if (allow.checked && ring?.n) {
        const at = Date.now()
        if (frozen && at - frozen.at < 300000)
          updateArchive({
            ...frozen,
            id: sessionId(),
            seconds: (frozen.data.byteLength - 44) / 16000,
          })
        updateArchive({
          id,
          at,
          data: ring.wav(),
          seconds: Math.min(120, ring.n / 8000),
        })
      }
      clear(false)
      note('stop')
      render()
      flush()
    },
    pcm(samples) {
      ring?.push(samples)
      let sum = 0,
        blockPeak = 0
      for (let i = 0; i < samples.length; i += 16) {
        const v = samples[i]
        sum += v * v
        blockPeak = Math.max(blockPeak, Math.abs(v))
      }
      peak = Math.max(peak, blockPeak)
      level = Math.round(10 * Math.log10((sum * 16) / samples.length + 1e-10))
      return blockPeak > 0.00003
    },
    track(m, lag, error) {
      if (m.candidate?.global) note('global', m.candidate)
      stats = {
        score: trim(m.score),
        errorMs: error == null ? null : Math.round(error * 1000),
      }
      if (m.t >= next || m.jump || Math.abs(error) > 3) {
        note('sync', {
          ...read(),
          ...stats,
          candidate: m.candidate,
          detail: m.detail,
          target: trim(m.pos),
          referenceRate: trim(m.rate),
          delayMs: Math.round(lag * 1000),
          age: trim(m.age),
          jump: m.jump,
          level,
        })
        next = m.t + 0.45
      }
    },
  }
}

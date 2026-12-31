import { Tempo, hardSync } from './transport.js?v=2'
import { at, clock, parseFile, saveOrRead } from './media.js?v=2'
import { diagnostics, version } from './diagnostics.js?v=2'
import { draw } from './art.js'
const INDEX_VERSION = 1
const $ = (id) => document.getElementById(id),
  audio = $('audio')
const now = () => performance.now() / 1000
function text(id, value) {
  if ($(id).textContent !== value) $(id).textContent = value
}
function icon(id, name) {
  $(id).setAttribute('href', '#' + name)
}
function notice(message = '') {
  if (message) {
    diag.note('notice')
    diag.flush()
  }
  text('notice', message)
  $('notice').hidden = !message
  if (message) $('curtain').hidden = true
}
let file,
  url,
  worker,
  index,
  cues = [],
  subName = '',
  ready = false,
  busy = false,
  saved = false,
  offline = false
let session,
  mode = 'idle',
  offset = 0,
  serial = 0,
  clockTimer,
  wake,
  dragging = false
// Each new local file gets an opaque identifier. A reload may reuse
// the last match only for the exact saved media record.
let mediaId = null
let resumePoint = null
const resumeKey = 'dubl-' + new URL('.', import.meta.url).pathname + '-resume'
const compact = (n) => Math.round(n * 1000) / 1000
const diag = diagnostics(() => ({
  mode,
  pos: compact(position()),
  output: session?.prepared ? 'worklet' : 'native',
  ahead: compact(session?.render?.ahead || 0),
  clockRate: session?.clockRate,
  outputDelayMs: session?.context
    ? Math.round(outputDelay(session.context) * 1000)
    : 0,
  speed: compact(session?.render?.speed ?? audio.playbackRate),
  offset,
  paused: !session?.render && audio.paused,
  seeking: audio.seeking,
  context: session?.context?.state,
  visible: !document.hidden,
  wake: !!wake,
  ready: audio.readyState,
}))
const states = {
  idle: [
    'Перед сеансом',
    'Кино на своём языке',
    'Добавь дорожку на своём языке. В зале телефон найдёт нужный момент по звуку фильма.',
  ],
  prepare: [
    'Подготовка',
    'Изучаю дорожку',
    'Файл обрабатывается на устройстве. Держи приложение открытым.',
  ],
  ready: [
    'Всё готово',
    'Можно начинать',
    'Подключи наушники. Когда начнётся фильм, включи микрофон.',
  ],
  search: [
    'Микрофон включён',
    'Ищу момент',
    'Слушаю зал. Музыка и звуковые эффекты помогут найти совпадение.',
  ],
  lock: ['Микрофон включён', 'Синхронно', 'Дорожка следует за звуком в зале.'],
  free: [
    'Микрофон включён',
    'Свободный ход',
    'Играю на скорости 1×. Подстроюсь, когда снова услышу знакомый звук.',
  ],
  manual: [
    'Микрофон выключен',
    'Воспроизведение',
    'Чтобы найти позицию в фильме, включи микрофон.',
  ],
}
function status(next) {
  if (mode !== next) diag.note('mode', { from: mode, to: next })
  mode = next
  const [tag, title, hint] = states[mode]
  text('mode', tag)
  text('title', title)
  text(
    'hint',
    next === 'ready' && showPosition() != null
      ? 'При запуске сразу включу звук с примерного места сеанса и продолжу искать точное совпадение.'
      : hint,
  )
  document.body.classList.toggle('ready', ready)
  document.body.dataset.mode = mode
  $('display').hidden = $('buttons').hidden = !ready
  $('primary').disabled = busy
  text(
    'action',
    busy
      ? 'Подготовка…'
      : !file
        ? 'Добавить дорожку'
        : session
          ? 'Остановить'
          : 'Слушать зал',
  )
  icon('actionIcon', !file ? 'add' : session ? 'pause' : 'mic')
  $('seek').disabled = mode === 'search'
  $('clear').hidden = !file && !subName
  playIcon()
  footer()
}
function playIcon() {
  icon('playIcon', audio.paused && !session ? 'play' : 'pause')
  $('playPause').setAttribute(
    'aria-label',
    session ? 'Остановить' : audio.paused ? 'Воспроизвести' : 'Пауза',
  )
}
function footer() {
  text(
    'offline',
    saved
      ? offline
        ? 'Доступно офлайн'
        : 'Файлы сохранены'
      : ready
        ? 'Только в этом сеансе'
        : 'Аудио хранится на устройстве',
  )
}
function subLabel() {
  $('clear').hidden = !file && !subName
  text('sub', subName || 'Субтитры')
  text(
    'subMeta',
    subName ? 'Реплик — ' + cues.length : 'SRT или VTT · по желанию',
  )
  icon('subIcon', subName ? 'change' : 'add')
  $('removeSub').hidden = !subName
  $('caption').hidden = !subName
  refresh()
}
let saveSequence = Promise.resolve(),
  revision = 0,
  subtitleChange = 0
function persist() {
  if (file && !ready) return
  const record = file
    ? { file, index, subName, cues, mediaId, version: INDEX_VERSION }
    : null
  const id = ++revision
  saved = false
  footer()
  saveSequence = saveSequence
    .then(() => saveOrRead(record))
    .then(() => {
      if (id === revision) {
        saved = !!record
        footer()
      }
    })
    .catch(() => {
      if (id === revision)
        notice(
          'Не получилось обновить сохранённые файлы. Проверь свободное место. Для просмотра оставь страницу открытой.',
        )
    })
}
function reset() {
  stop()
  subtitleChange++
  revision++
  dragging = false
  worker?.terminate()
  worker = null
  audio.onloadedmetadata = audio.onerror = null
  audio.removeAttribute('src')
  audio.load()
  if (url) URL.revokeObjectURL(url)
  mediaId = null
  file = url = index = null
  ready = busy = saved = false
  offset = 0
  text('offset', '0 мс')
  text('name', 'Аудиодорожка')
  text('meta', 'M4A, MP3, WAV или FLAC')
  icon('fileIcon', 'add')
  notice()
  status('idle')
}
function failure(message) {
  reset()
  notice(message)
}
function prepare(input, stored, existingId = null) {
  reset()
  mediaId = existingId || crypto.randomUUID()
  if (existingId) restoreShowing()
  else forgetShowing()
  diag.note('prepare', { bytes: input.size, cached: !!stored })
  if (input.size > 0xffffffff || !input.size)
    return notice('Выбери непустой аудиофайл меньше 4 ГБ.')
  file = input
  busy = true
  const subVersion = subtitleChange
  text('name', file.name)
  icon('fileIcon', 'change')
  text('meta', 'Проверяю формат…')
  status('prepare')
  let restoreAt = null
  let lastRecovery = -Infinity
  audio.onloadedmetadata = () => {
    if (file !== input) return
    const duration = audio.duration
    if (worker && restoreAt === null) return
    if (!Number.isFinite(duration) || duration < 3.1 || duration > 18000)
      return failure('Длительность должна быть от 4 секунд до 5 часов.')
    if (restoreAt !== null) {
      const pos = restoreAt
      restoreAt = null
      ready = true
      busy = false
      seek(pos)
      status('ready')
      diag.note('decoder_restored', { pos })
      notice('Дорожка восстановлена. Снова нажми «Слушать зал» или ▶.')
      return
    }
    text('length', clock(duration))
    $('seek').max = duration
    const current = (worker = new Worker('./worker.js?v=2', {
      type: 'module',
    }))
    worker.onerror = () =>
      current === worker &&
      failure(
        'Не удалось запустить обработку. Обнови страницу с подключением к интернету.',
      )
    worker.onmessage = ({ data: m }) => {
      if (current !== worker) return
      if (m.type === 'error') {
        if (stored) {
          diag.note('index_rebuild')
          prepare(input, null, mediaId)
          return
        }
        return failure(m.message)
      }
      if (m.type === 'progress') text('meta', 'Подготовка · ' + m.value + ' %')
      if (m.type === 'ready') {
        index = m.index || stored
        diag.note('ready', {
          duration,
          indexBytes: index.byteLength,
          cues: cues.length,
        })
        diag.flush()
        busy = false
        ready = true
        text(
          'meta',
          clock(duration) + ' · ' + Math.ceil(file.size / 1e6) + ' МБ',
        )
        status('ready')
        refresh()
        if (stored && existingId && subtitleChange === subVersion) {
          saved = true
          footer()
        } else persist()
      }
      if (m.type === 'track' && session?.id === m.id) follow(m)
    }
    worker.postMessage({ type: 'init', file, duration, index: stored })
  }
  audio.onerror = () => {
    if (file !== input) return
    if (ready && audio.error?.code === 3 && now() - lastRecovery > 30) {
      lastRecovery = now()
      restoreAt = audio.currentTime || Number($('seek').value) || 0
      diag.note('decoder_retry', { pos: restoreAt })
      stop()
      ready = false
      busy = true
      status('prepare')
      const old = url
      url = URL.createObjectURL(input)
      audio.src = url
      audio.load()
      URL.revokeObjectURL(old)
      return
    }
    failure('Браузер не смог открыть звук. Попробуй M4A (AAC) или MP3.')
  }
  url = URL.createObjectURL(file)
  audio.src = url
}
let shownSecond = null
function refresh() {
  const t = dragging
    ? Number($('seek').value)
    : position() - (session?.render ? outputDelay(session.context) : 0)
  if (
    !dragging &&
    ready &&
    $('curtain').hidden &&
    Math.abs(Number($('seek').value) - t) > 0.04
  )
    $('seek').value = t
  const normal = $('curtain').hidden
  if (normal && shownSecond !== Math.floor(t)) {
    shownSecond = Math.floor(t)
    text('current', clock(t))
  }
  text(normal ? 'caption' : 'nightText', cues.length ? at(cues, t) : '')
}
async function keepAwake() {
  if (!wake && navigator.wakeLock && document.visibilityState === 'visible') {
    try {
      const lock = await navigator.wakeLock.request('screen')
      if (!clockTimer || wake) return lock.release()
      wake = lock
      lock.onrelease = () => {
        if (wake === lock) wake = null
      }
    } catch {}
  }
}
let manualGoal = null,
  manualTempo,
  manualAt
// Keep only a measured reference, without Bluetooth compensation or trim.
// A reload must never turn an estimate into a new observation.
function recentShowing(point, at) {
  const age = at - point.at
  // An older observation is usable only for a quick reload while audio
  // was still running. The estimate must never renew either deadline.
  return (
    age >= 0 &&
    (age <= 90000 ||
      (age <= 180000 &&
        Number.isFinite(point.playedAt) &&
        point.playedAt >= point.at &&
        point.playedAt <= at &&
        at - point.playedAt <= 30000))
  )
}
function storeShowing() {
  if (!mediaId || !resumePoint) return
  try {
    const point = { ...resumePoint, mediaId, offset }
    const s = session
    const at = Date.now()
    const age = (at - point.at) / 1000
    if (
      age >= 60 &&
      age <= 180 &&
      s?.found &&
      Number.isFinite(s.lastGood) &&
      s.context.state === 'running' &&
      now() - s.lastBlock < 2 &&
      (s.prepared
        ? s.render && now() - s.lastRender < 2
        : !audio.paused && !audio.seeking && audio.readyState >= 2)
    ) {
      const elapsed = now() - s.lastGood
      const expected = point.pos + age + 1.25 * (point.rate - 1)
      if (
        Math.abs(elapsed - age) < 1 &&
        Math.abs(position(s) - offset / 1000 - expected) < 3
      )
        // A later visibility event may arrive after Safari has suspended
        // rendering. Keep the last verified time, without extending it.
        point.playedAt = resumePoint.playedAt = at
    }
    sessionStorage.setItem(resumeKey, JSON.stringify(point))
  } catch {}
}
function forgetShowing() {
  resumePoint = null
  try {
    sessionStorage.removeItem(resumeKey)
  } catch {}
}
function restoreShowing() {
  try {
    const point = JSON.parse(sessionStorage.getItem(resumeKey))
    if (
      point &&
      point.mediaId === mediaId &&
      Number.isFinite(point.at) &&
      recentShowing(point, Date.now()) &&
      Number.isFinite(point.pos) &&
      point.pos >= 0 &&
      Number.isFinite(point.rate) &&
      Math.abs(point.rate - 1) <= 0.11 &&
      Number.isInteger(point.offset) &&
      Math.abs(point.offset) <= 5000
    ) {
      resumePoint = point
      offset = point.offset
      text('offset', (offset > 0 ? '+' : '') + offset + ' мс')
      return
    }
  } catch {}
  forgetShowing()
}
function rememberMatch(s, pos, rate) {
  if (!mediaId || !Number.isFinite(pos) || !Number.isFinite(rate)) return
  const at = Date.now()
  resumePoint = { pos, at, rate }
  if (!s.storedAt || at - s.storedAt >= 5000) {
    s.storedAt = at
    storeShowing()
  }
}
// Optional link for an ongoing showing. The fragment is local to Safari.
// It supplies an approximate clock only, never a measured match.
function showPosition() {
  if (!mediaId) return null
  if (resumePoint) {
    const at = Date.now()
    if (recentShowing(resumePoint, at)) {
      const age = (at - resumePoint.at) / 1000
      const pos =
        resumePoint.pos + age + Math.min(1.25, age) * (resumePoint.rate - 1)
      if (pos > 0 && pos < audio.duration - 1) return pos
    }
  }
  if (!/^#show=\d{13}$/.test(location.hash)) return null
  const pos = (Date.now() - Number(location.hash.slice(6))) / 1000
  return pos > 0 && pos < audio.duration - 1 ? pos : null
}
function tick() {
  refresh()
  const s = session
  if (!s) {
    if (manualGoal != null && !audio.paused) {
      manualGoal += now() - manualAt
      manualAt = now()
      const difference = manualGoal - audio.currentTime
      audio.playbackRate = manualTempo.step(difference, 1, 0.1)
      if (Math.abs(difference) < 0.032 && audio.playbackRate === 1)
        manualGoal = manualTempo = null
    }
    return
  }
  if (!s.node) {
    if (now() - s.started > 15) {
      diag.note('mic_timeout', { stage: s.stage })
      interrupted(
        s,
        'Микрофон не запустился за 15 секунд. Проверь разрешение и нажми «Слушать зал» снова.',
      )
    }
    return
  }
  if (!s.found && s.blocks && (s.prepared || now() - s.started > 3)) {
    const pos = showPosition()
    if (pos != null) {
      const t = now()
      worker.postMessage({ type: 'hint', pos, t })
      follow({ pos, t, rate: 1, estimate: true })
    }
  }
  if (s.silentSince && now() - s.silentSince > 6 && !s.silenceWarning) {
    s.silenceWarning = true
    text(
      'hint',
      'Микрофон передаёт тишину. Проверь, не закрыт ли он и какой вход используют наушники.',
    )
  }
  if (now() - s.lastBlock > 4)
    return interrupted(
      s,
      'Микрофон перестал передавать звук. Включи его снова.',
    )
  if (
    s.found &&
    s.prepared &&
    now() - s.lastRender > 2 &&
    s.context.state === 'running' &&
    !document.hidden
  )
    fallback(s, 'timeout')
  if (s.found && now() - s.lastGood > 1.25 && mode !== 'free') status('free')
  if (mediaId && s.found && Number.isFinite(s.lastGood)) {
    const elapsed = now() - s.lastGood
    if (
      elapsed >= 60 &&
      elapsed <= 180 &&
      now() - (s.lastCheckpoint || 0) >= 10
    ) {
      s.lastCheckpoint = now()
      storeShowing()
    }
  }
  nativeTempo(s)
}
function running() {
  if (session || !audio.paused) {
    if (!clockTimer) {
      clockTimer = setInterval(tick, 100)
      keepAwake()
    }
  } else {
    clearInterval(clockTimer)
    clockTimer = null
    wake?.release().catch(() => {})
    wake = null
  }
  playIcon()
  refresh()
}
function detach() {
  manualGoal = manualTempo = null
  const s = session
  session = null
  if (s) {
    diag.note('detach', { stage: s.stage, blocks: s.blocks })
    if (s.node) s.node.port.onmessage = null
    s.stream?.getTracks().forEach((x) => x.stop())
    const resumeAt = s.render ? position(s) : null
    teardownOutput(s)
    diag.stop()
    if (resumeAt != null && ready && Number.isFinite(audio.duration))
      seek(resumeAt)
    s.source?.disconnect()
    s.node?.disconnect()
    s.context.onstatechange = null
    s.context.close().catch(() => {})
    worker?.postMessage({ type: 'reset' })
  }
  audio.playbackRate = 1
}
function stop() {
  detach()
  audio.pause()
  $('curtain').hidden = true
  if (ready) status('ready')
  running()
}
function interrupted(s, message) {
  if (session !== s) return
  detach()
  status(audio.paused ? 'ready' : 'manual')
  running()
  notice(message)
}
function play() {
  const owner = file
  audio.play().catch((e) => {
    if (owner !== file || e.name === 'AbortError') return
    stop()
    notice(
      'Воспроизведение прервано. Проверь наушники и нажми ▶ для запуска с найденного места.',
    )
  })
}
function seek(t) {
  audio.currentTime = Math.min(audio.duration, Math.max(0, t))
  refresh()
}
function position(s = session) {
  if (!s?.render) return audio.currentTime || 0
  const r = s.render
  return Math.max(0, r.pos + (s.context.currentTime - r.time) * r.speed)
}
function outputDelay(context) {
  const reported = Number(context.outputLatency)
  return reported > 0 && reported < 0.6 ? reported : 0
}
function teardownOutput(s) {
  if (s.decoder) s.decoder.onerror = null
  if (s.output) s.output.onprocessorerror = null
  s.decoder?.terminate()
  s.output?.disconnect()
  s.output?.port.close()
  s.decoder = s.output = s.render = null
  s.prepared = false
}
function fallback(s, reason) {
  if (session !== s) return
  const resume = s.render ? position(s) : s.anchor?.pos
  diag.note('native_fallback', { reason })
  teardownOutput(s)
  if (s.found && resume != null) {
    seek(resume)
    play()
  }
}
async function setupOutput(s) {
  const ctx = s.context
  try {
    await ctx.audioWorklet.addModule('./output.js?v=2')
    if (session !== s || s.found) return
    const node = (s.output = new AudioWorkletNode(ctx, 'dubl-output', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    }))
    const decoder = (s.decoder = new Worker('./decoder.js?v=2', {
      type: 'module',
    }))
    const pair = new MessageChannel()
    node.port.postMessage({ port: pair.port1 }, [pair.port1])
    decoder.postMessage({ file, port: pair.port2 }, [pair.port2])
    node.onprocessorerror = () => fallback(s, 'processor')
    decoder.onerror = () => fallback(s, 'worker')
    decoder.onmessage = ({ data }) => {
      if (session !== s || s.decoder !== decoder) return
      if (data.error) {
        const known = ['unsupported output', 'output seek', 'output decode']
        return fallback(s, known.includes(data.error) ? data.error : 'decoder')
      }
      if (s.found) return teardownOutput(s)
      s.prepared = true
      diag.note('decoder_ready', {
        rate: data.ready,
        outputLatency: outputDelay(ctx),
      })
    }
    node.port.onmessage = ({ data }) => {
      if (session !== s || s.output !== node) return
      if (data.ended) return stop()
      if (data.underrun) return diag.note('underrun')
      if (data.generation !== s.generation) return
      if (!s.render)
        diag.note('first_audio', { pos: data.pos, delay: now() - s.lastSeek })
      s.render = data
      s.lastRender = now()
    }
    // Respect explicit mute in the integration harness.
    if (!audio.muted) node.connect(ctx.destination)
    else {
      const silent = ctx.createGain()
      silent.gain.value = 0
      node.connect(silent).connect(ctx.destination)
    }
  } catch {
    fallback(s, 'setup')
  }
}
function nativeTempo(s) {
  if (!s.anchor || s.prepared || audio.paused || audio.seeking) return
  const age = now() - s.anchor.at
  const rate = s.anchor.rate
  const goal = s.anchor.pos + age + Math.min(age, 1.25) * (rate - 1)
  const speed = s.tempo.follow(goal - audio.currentTime, rate, age, 0.1)
  if (
    Math.abs(speed - audio.playbackRate) > 0.006 ||
    (speed === 1 && audio.playbackRate !== 1)
  )
    audio.playbackRate = speed
}
function follow(m) {
  const s = session
  const at = now()
  const lag = at - m.t
  if (m.pos === undefined) {
    diag.track(m, lag, null)
    if (m.mode === 'free' && mode !== 'free') status('free')
    return
  }
  if (lag > 1) {
    diag.note('slow', { lag: compact(lag) })
    return
  }
  const goal =
    m.pos +
    lag * m.rate +
    offset / 1000 +
    (s.prepared ? outputDelay(s.context) * m.rate : 0)
  const error = goal - position()
  diag.track(m, lag, s.found ? error : null)
  const first = !s.found
  if (m.detail && (!s.found || Math.abs(error) > 2.8)) {
    worker.postMessage({
      type: 'unconfirmed',
      t: m.t,
      pos: m.pos - error,
      id: s.id,
    })
    return
  }
  const jump =
    !first &&
    (!s.prepared || !!s.render) &&
    !audio.seeking &&
    hardSync(s, error, at, m.t)
  if (Math.abs(error) > 3 && !first && !jump) {
    // Undo the lag, trim and output compensation to give the worker a
    // playhead estimate in the same time frame as this observation.
    if (!audio.seeking && (!s.prepared || s.render))
      worker.postMessage({
        type: 'unconfirmed',
        t: m.t,
        pos: m.pos - error,
        id: s.id,
      })
    return
  }
  s.anchor = { pos: goal, at, rate: m.rate }
  if (first || jump) {
    s.large = null
    s.lastSeek = at
    s.tempo = new Tempo()
    diag.note(first ? 'start_audio' : 'seek', {
      pos: position(),
      goal,
      worklet: s.prepared,
    })
    if (s.prepared) {
      s.generation = (s.generation || 0) + 1
      s.render = null
      s.lastRender = at
    } else {
      teardownOutput(s)
      seek(goal)
      audio.playbackRate = m.rate
      if (first) play()
    }
  }
  if (s.prepared)
    s.output.port.postMessage({
      pos: goal,
      time: s.context.currentTime,
      rate: m.rate,
      seek: first || jump ? Math.max(0, goal) : null,
    })
  s.found = true
  if (m.estimate) {
    diag.note('estimated_start', { pos: m.pos })
    s.lastGood = -Infinity
    status('free')
    return
  }
  rememberMatch(s, m.pos + lag * m.rate, m.rate)
  s.lastGood = at
  if (mode !== 'lock') status('lock')
}
function validRate(rate) {
  return Number.isFinite(rate) && rate >= 8000 && rate <= 192000
}
function openContext() {
  try {
    return new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
  } catch {
    return new AudioContext({ latencyHint: 'interactive' })
  }
}
async function listen() {
  notice()
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
    return notice(
      'Для микрофона открой приложение в Safari через HTTPS или на localhost.',
    )
  const unlock = audio.paused && !audio.played.length
  stop()
  let context
  try {
    context = openContext()
  } catch {
    return notice(
      'Не удалось открыть звуковое устройство. Проверь наушники и повтори попытку.',
    )
  }
  const s = (session = {
    id: ++serial,
    context,
    lastSeek: -Infinity,
    started: now(),
    stage: 'permission',
    blocks: 0,
  })
  diag.start({
    rate: context.sampleRate,
    device: navigator.platform,
    baseLatency: context.baseLatency,
    outputLatency: context.outputLatency,
  })
  status('search')
  running()
  // Unlock the media element in the same user gesture. It stays paused until a match.
  if (unlock) {
    audio.play().catch(() => {})
    audio.pause()
  }
  try {
    // Resume during the tap. Wait for iOS to settle the microphone route
    // before loading the worklet. An invalid context must never run a node.
    if (validRate(context.sampleRate)) context.resume().catch(() => {})
    const mic = navigator.mediaDevices
      .getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
      })
      .then((stream) => {
        if (session !== s) stream.getTracks().forEach((x) => x.stop())
        else s.stream = stream
      })
    await mic
    if (session !== s) return
    const track = s.stream.getAudioTracks()[0]
    track.onended = () =>
      interrupted(
        s,
        'Микрофон отключён. Нажми «Слушать зал» для нового поиска.',
      )
    const {
      latency: inputDelay,
      channelCount,
      sampleRate,
      autoGainControl,
      noiseSuppression,
      echoCancellation,
    } = track.getSettings()
    const latency = Number(inputDelay) || 0
    diag.note('input', {
      latency,
      channelCount,
      sampleRate,
      autoGainControl,
      noiseSuppression,
      echoCancellation,
    })
    track.onmute = () => diag.note('muted')
    track.onunmute = () => diag.note('unmuted')
    s.stage = 'context'
    if (!validRate(context.sampleRate)) {
      diag.note('reopen_context', { rate: context.sampleRate })
      context.close().catch(() => {})
      context = s.context = openContext()
    }
    if (!validRate(context.sampleRate))
      throw Error('Invalid audio context rate')
    context.onstatechange = () =>
      diag.note('context', { state: context.state, rate: context.sampleRate })
    if (context.state !== 'running') await context.resume()
    if (session !== s) return
    s.stage = 'worklet'
    await context.audioWorklet.addModule('./capture.js?v=2')
    if (session !== s) return
    if (!validRate(context.sampleRate)) throw Error('Invalid worklet rate')
    diag.note('worklet', { rate: context.sampleRate, state: context.state })
    const node = (s.node = new AudioWorkletNode(context, 'dubl-capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
      outputChannelCount: [1],
    }))
    node.onprocessorerror = () => {
      if (session !== s) return
      diag.note('processor_error')
      interrupted(s, 'Сбой обработки звука. Нажми «Слушать зал» снова.')
    }
    s.stage = 'first_block'
    s.lastBlock = now()
    node.port.onmessage = ({ data: { pcm, end, rate, error } }) => {
      if (session !== s) return
      if (
        error ||
        !validRate(rate) ||
        !Number.isFinite(end) ||
        pcm?.length !== Math.round(rate / 10)
      ) {
        diag.note('bad_block', { error, rate, samples: pcm?.length })
        return interrupted(s, 'Изменился аудиовход. Нажми «Слушать зал» снова.')
      }
      s.lastBlock = now()
      if (++s.blocks === 1) {
        s.stage = 'stream'
        diag.note('first_block', {
          rate,
          samples: pcm.length,
          delay: s.lastBlock - s.started,
        })
      }
      // Measure whether the capture/render clock keeps up with wall time.
      if (!s.clock) s.clock = { at: s.lastBlock, end }
      const elapsed = s.lastBlock - s.clock.at
      if (elapsed >= 3) {
        s.clockRate = compact((end - s.clock.end) / elapsed)
        if (Math.abs(s.clockRate - 1) > 0.05)
          diag.note('audio_clock', {
            ratio: s.clockRate,
            elapsed: compact(elapsed),
            state: context.state,
            visible: !document.hidden,
            ahead: compact(s.render?.ahead || 0),
          })
        s.clock = { at: s.lastBlock, end }
      }
      const loud = diag.pcm(pcm)
      if (loud) {
        s.silentSince = 0
        if (s.silenceWarning) {
          s.silenceWarning = false
          text('hint', states[mode][2])
        }
      } else s.silentSince ||= s.lastBlock
      const t = s.lastBlock - Math.max(0, context.currentTime - end) - latency
      worker.postMessage({ type: 'pcm', pcm, rate, t, id: s.id }, [pcm.buffer])
    }
    s.source = context.createMediaStreamSource(s.stream)
    s.source.connect(node).connect(context.destination)
    setupOutput(s)
    if (context.state !== 'running') await context.resume()
  } catch (e) {
    if (session !== s) return
    diag.note('mic_error', {
      stage: s.stage,
      name: e.name,
      state: context.state,
    })
    stop()
    notice(
      e.name === 'NotAllowedError'
        ? 'Разреши доступ к микрофону в настройках сайта Safari. Можно запустить дорожку вручную.'
        : 'Не удалось включить микрофон. Проверь доступ и подключение наушников. Можно запустить дорожку вручную.',
    )
  }
}
audio.onplay = running
audio.onpause = () => {
  if (session?.found && !session.prepared && audio.paused && !audio.ended)
    stop()
  running()
}
audio.onended = stop
audio.onseeked = refresh
document.addEventListener('visibilitychange', () => {
  diag.note('visible', { visible: !document.hidden })
  if (document.hidden) storeShowing()
  else diag.flush()
  if (!document.hidden && clockTimer) {
    keepAwake()
    session?.context.resume().catch(() => {})
    if (session?.node) {
      session.lastBlock = session.lastRender = now()
      session.clock = null
    }
  }
})
$('primary').onclick = () => {
  if (session) {
    forgetShowing()
    diag.note('stop_tap')
    return stop()
  }
  if (!file) return $('audioFile').click()
  listen()
}
$('choose').onclick = () => $('audioFile').click()
$('audioFile').onchange = (e) => {
  const next = e.target.files[0]
  e.target.value = ''
  if (next) {
    if (file) {
      cues = []
      subName = ''
      subLabel()
    }
    prepare(next)
  }
}
$('chooseSub').onclick = () => $('subFile').click()
$('subFile').onchange = async (e) => {
  const sub = e.target.files[0]
  e.target.value = ''
  if (!sub) return
  try {
    const order = ++subtitleChange
    const parsed = await parseFile(sub)
    if (order !== subtitleChange) return
    cues = parsed
    subName = sub.name
    notice()
    subLabel()
    if (ready) persist()
  } catch (e) {
    notice(e.message)
  }
}
$('removeSub').onclick = () => {
  subtitleChange++
  cues = []
  subName = ''
  subLabel()
  if (ready) persist()
}
$('resetData').onclick = () => {
  $('resetDialog').showModal()
}
$('cancelReset').onclick = () => $('resetDialog').close()
$('confirmReset').onclick = () => {
  $('resetDialog').close()
  $('diagnostics').close()
  if (busy) return notice('Дождись подготовки дорожки и повтори сброс.')
  // Never remove the IndexedDB session. It owns the local media and its index.
  diag.resetLocal()
  let ok = true
  resumePoint = null
  try {
    sessionStorage.removeItem(resumeKey)
  } catch {
    ok = false
  }
  if (location.hash.startsWith('#show=')) {
    try {
      history.replaceState(
        history.state,
        '',
        location.pathname + location.search,
      )
    } catch {
      ok = false
    }
  }
  dragging = false
  stop()
  offset = 0
  text('offset', '0 мс')
  if (ready) seek(0)
  $('seek').value = '0'
  text('nightText', '')
  status(ready ? 'ready' : 'idle')
  refresh()
  notice(
    ok
      ? 'Данные сеанса сброшены. Файлы и индексы сохранены.'
      : 'Сеанс остановлен. Браузер не разрешил удалить часть настроек.',
  )
}
$('clear').onclick = () => {
  forgetShowing()
  reset()
  cues = []
  subName = ''
  subLabel()
  persist()
}
$('playPause').onclick = () => {
  if (session) forgetShowing()
  if (!audio.paused || session) return stop()
  notice()
  status('manual')
  play()
}
$('seek').oninput = () => {
  dragging = true
  refresh()
}
$('seek').onchange = () => {
  const t = Number($('seek').value)
  dragging = false
  forgetShowing()
  detach()
  seek(t)
  status(audio.paused ? 'ready' : 'manual')
  running()
}
function adjust(by) {
  const before = offset
  diag.note('adjust', { before, by })
  offset = Math.min(5000, Math.max(-5000, offset + by))
  text('offset', (offset > 0 ? '+' : '') + offset + ' мс')
  storeShowing()
  const delta = (offset - before) / 1000
  if (session?.found) {
    session.anchor.pos += delta
    if (!session.prepared) session.tempo.nudge(delta)
    session.output?.port.postMessage({ adjust: delta })
  } else if (!session && audio.paused) seek(audio.currentTime + delta)
  else if (!session) {
    manualGoal =
      (manualGoal == null ? audio.currentTime : manualGoal + now() - manualAt) +
      delta
    manualAt = now()
    if (!manualTempo) manualTempo = new Tempo()
    manualTempo.nudge(delta)
  }
}
$('forward').onclick = () => adjust(10)
$('back').onclick = () => adjust(-10)
$('offset').onclick = () => adjust(-offset)
$('night').onclick = () => {
  $('curtain').hidden = false
  refresh()
}
$('curtain').onclick = () => {
  $('curtain').hidden = true
  refresh()
}
$('help').onclick = () => {
  text(
    'details',
    [
      navigator.wakeLock
        ? 'Удержание экрана: ' + (wake ? 'включено' : 'неактивно')
        : 'Автоблокировку экрана лучше отключить.',
      offline
        ? 'Приложение загружено для работы офлайн.'
        : 'Офлайн-режим пока недоступен.',
    ].join(' '),
  )
  $('guide').showModal()
}
draw($('art'))
subLabel()
status('idle')

for (const name of [
  'waiting',
  'stalled',
  'playing',
  'pause',
  'seeked',
  'ended',
  'error',
]) {
  audio.addEventListener(name, () =>
    diag.note(name, {
      t: compact(audio.currentTime || 0),
      code: audio.error?.code,
    }),
  )
}
async function restore() {
  const record = await saveOrRead()
  if (!record?.file || file || subName || revision || subtitleChange) return
  subName = record.subName
  cues = record.cues
  subLabel()
  prepare(
    record.file,
    record.version === INDEX_VERSION ? record.index : null,
    record.mediaId,
  )
}
restore().catch(() =>
  notice('Сохранённая дорожка недоступна. Выбери файл заново.'),
)
let registration
text('build', 'Версия ' + version)
function showUpdate() {
  $('apply').hidden = $('applyInDialog').hidden = false
  text('build', 'Готова новая версия')
}
async function register() {
  if (!navigator.serviceWorker) return
  registration = await navigator.serviceWorker.register('./sw.js', {
    updateViaCache: 'none',
  })
  function watch() {
    const sw = registration.installing
    if (sw)
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && registration.active) showUpdate()
      })
  }
  watch()
  registration.addEventListener('updatefound', watch)
  if (registration.waiting) showUpdate()
  await navigator.serviceWorker.ready
  offline = true
  footer()
}
$('update').onclick = async () => {
  if (!registration) return text('build', 'Открой приложение через HTTPS')
  try {
    text('build', 'Проверяю…')
    await registration.update()
    if (registration.waiting) showUpdate()
    else
      text(
        'build',
        registration.installing
          ? 'Обновление загружается…'
          : 'Версия ' + version + ' · актуальна',
      )
  } catch {
    text('build', 'Нет связи с сервером')
  }
}
$('apply').onclick = async () => {
  if (busy) return notice('Сначала дождись подготовки файлов.')
  if (
    (session || !audio.paused) &&
    !confirm(
      'Остановить воспроизведение и обновить приложение? Файлы останутся на устройстве.',
    )
  )
    return
  storeShowing()
  stop()
  await saveSequence
  if (!registration?.waiting) return location.reload()
  navigator.serviceWorker.addEventListener(
    'controllerchange',
    () => location.reload(),
    { once: true },
  )
  registration.waiting.postMessage('apply')
}
$('applyInDialog').onclick = () => {
  $('diagnostics').close()
  $('apply').click()
}
register().catch(() => text('build', 'Версия ' + version + ' · кэш недоступен'))

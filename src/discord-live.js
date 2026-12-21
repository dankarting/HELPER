// Live listening for Discord calls, like talking to ChatGPT's voice mode: no button, no fixed pause.
//
// The owner's voice is streamed as it is spoken to ElevenLabs' realtime speech-to-text (Scribe v3 Live). The model
// itself predicts when he has finished his turn (from the words, not only the silence), so a pause to think does not
// cut a sentence in two, and a short "כן" or "לא" is heard like any other turn. Hebrew is the main language and
// English the second one, so English words inside Hebrew (a vocabulary drill, a name) come out in English letters.
// The words Helper should hear right (his name, Helper's, people and places he talks about) go along as keyterms.
//
// DISCORD_LIVE_PROVIDER=gemini hears him with Gemini's live transcription (gemini-transcribe-live-1, GEMINI_API_KEY)
// instead: Hebrew and English, his words as custom vocabulary; the turn ends on the pause (Gemini has no turn prediction).
//
// DISCORD_LIVE=on turns it on (off by default). Without it, or if the live service refuses (key, quota, network),
// a call goes on with the older way: each burst of speech is recorded and sent as one file.
//
// Privacy: like the older way, only the owner's audio is ever sent. The stream is opened when he starts talking and
// closed after DISCORD_LIVE_IDLE_S seconds of quiet (10 by default), so silence is not streamed (or billed) all call.

import { frameText } from './discord-sts.js'

const ELEVEN_WS = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime'
const ELEVEN_TOKEN = 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe'
// Gemini live transcription (DISCORD_LIVE_PROVIDER=gemini): the Live API's dedicated speech-to-text model.
const GEMINI_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const BCP47 = { he: 'he-IL', en: 'en-US', ar: 'ar-IL', ru: 'ru-RU', fr: 'fr-FR', es: 'es-ES' }
const TICK_MS = 100
const SILENCE_100MS = Buffer.alloc(3200) // 100 ms of 16 kHz mono 16-bit silence
const MAX_CHUNK = 32000 // 1 s of audio per message at most
// Errors after which live listening is given up for this call (the older way takes over).
const FATAL = new Set(['auth_error', 'quota_exceeded', 'unaccepted_terms', 'invalid_request', 'input_error'])

export const liveOn = () => /^(on|1|true|yes)$/i.test(String(process.env.DISCORD_LIVE || '').trim())

const num = (name, min, max, dflt) => {
  const n = Number(process.env[name])
  return process.env[name] !== undefined && process.env[name] !== '' && Number.isFinite(n) && n >= min && n <= max ? n : dflt
}

// Which live service hears him: elevenlabs (Scribe v3 Live, the default) or gemini (gemini-transcribe-live-1).
export function liveProvider() {
  return /^gemini$/i.test(String(process.env.DISCORD_LIVE_PROVIDER || '').trim()) ? 'gemini' : 'elevenlabs'
}

export function liveConfig() {
  const lang = String(process.env.DISCORD_LIVE_LANGUAGE ?? 'he').trim()
  const also = String(process.env.DISCORD_LIVE_ALSO ?? 'en').trim()
  const provider = liveProvider()
  return {
    provider,
    model: String(process.env.DISCORD_LIVE_MODEL || (provider === 'gemini' ? 'gemini-transcribe-live-1' : 'scribe_v3_live')).trim(),
    language: /^(auto|off)$/i.test(lang) ? '' : lang,
    also: /^(off|none)$/i.test(also) ? [] : also.split(/[\s,]+/).filter(Boolean),
    // How sure the model must be that he finished before Helper answers (0.7 sooner, 0.95 more patient).
    endOfTurn: num('DISCORD_LIVE_END_OF_TURN', 0.7, 0.95, 0.85),
    // Silence that ends a turn even when the model is unsure (a long pause to think).
    silenceS: num('DISCORD_LIVE_SILENCE_S', 0.3, 3, 1.5),
    idleMs: num('DISCORD_LIVE_IDLE_S', 3, 60, 10) * 1000,
  }
}

// Keyterms: up to 100, each at most 50 characters and 5 words, 1000 characters in all (the realtime limits).
export function liveKeyterms(words = []) {
  const out = []
  let total = 0
  const seen = new Set()
  for (const w of words) {
    const t = String(w || '').replace(/\s+/g, ' ').trim()
    if (!t || t.length > 50 || t.split(' ').length > 5 || seen.has(t)) continue
    if (out.length >= 100 || total + t.length > 1000) break
    seen.add(t)
    out.push(t)
    total += t.length
  }
  return out
}

export function liveUrl(cfg = liveConfig(), { token = '', keyterms = [] } = {}) {
  const q = new URLSearchParams()
  q.set('model_id', cfg.model)
  q.set('audio_format', 'pcm_16000')
  if (token) q.set('token', token)
  if (cfg.language) q.set('language_code', cfg.language)
  for (const l of cfg.also) if (l !== cfg.language) q.append('secondary_languages', l)
  if (/v3_live/.test(cfg.model)) {
    q.set('commit_strategy', 'turn_prediction')
    q.set('end_of_turn_threshold', String(cfg.endOfTurn))
  } else {
    q.set('commit_strategy', 'vad')
  }
  q.set('vad_silence_threshold_secs', String(cfg.silenceS))
  for (const k of liveKeyterms(keyterms)) q.append('keyterms', k)
  return `${ELEVEN_WS}?${q}`
}

// Gemini: the first message on the socket says what the session is. Hebrew first and English second (BCP-47), his
// words as custom vocabulary (up to 1000), verbatim text, and the server's own voice activity detection with the
// same pause that ends a turn as the ElevenLabs setting.
export function geminiSetup(cfg = liveConfig(), { keyterms = [] } = {}) {
  const code = (l) => BCP47[l] || l
  const langs = [cfg.language, ...cfg.also].filter(Boolean).map(code)
  const transcription = { languageCodes: [...new Set(langs)] }
  const vocab = liveKeyterms(keyterms)
  if (vocab.length) transcription.customVocabulary = vocab
  return {
    setup: {
      model: `models/${cfg.model}`,
      generationConfig: { responseModalities: ['TEXT'] },
      realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: Math.round(cfg.silenceS * 1000), prefixPaddingMs: 200 } },
      inputAudioTranscription: transcription,
    },
  }
}

// The Gemini key goes in the address (that is how the Live API takes it from a server). The address is never logged.
export const geminiUrl = (key) => `${GEMINI_WS}?key=${encodeURIComponent(key)}`

// A single-use token, so the socket can be opened without putting the API key in a header (Node's WebSocket has none).
export async function elevenLiveToken({ apiKey, fetchImpl = globalThis.fetch } = {}) {
  if (!apiKey) throw new Error('חסר ELEVENLABS_API_KEY')
  const res = await fetchImpl(ELEVEN_TOKEN, { method: 'POST', headers: { 'xi-api-key': apiKey }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) throw new Error(`live token HTTP ${res.status}`)
  const { token } = await res.json()
  if (!token) throw new Error('live token: empty answer')
  return token
}

// 48 kHz stereo 16-bit PCM (Discord's decoder) into 16 kHz mono 16-bit PCM, chunk by chunk, with the same 7 kHz
// windowed-sinc low-pass as the recorded path. The filter's history carries over from one 20 ms chunk to the next.
export function createDownsampler(taps) {
  const half = (taps.length - 1) / 2
  let hist = new Float32Array(0) // mono samples not yet fully used
  let phase = 0 // index in hist of the next output sample's centre
  return {
    push(pcm) {
      const frames = Math.floor(pcm.length / 4)
      const buf = new Float32Array(hist.length + frames)
      buf.set(hist)
      for (let k = 0; k < frames; k++) buf[hist.length + k] = (pcm.readInt16LE(k * 4) + pcm.readInt16LE(k * 4 + 2)) / 65536
      const out = []
      let c = phase
      while (c + half < buf.length) {
        let acc = 0
        for (let t = 0; t < taps.length; t++) {
          const i = c + t - half
          if (i >= 0) acc += taps[t] * buf[i]
        }
        out.push(acc)
        c += 3
      }
      const keepFrom = Math.max(0, c - half)
      hist = buf.slice(keepFrom)
      phase = c - keepFrom
      const res = Buffer.alloc(out.length * 2)
      for (let k = 0; k < out.length; k++) res.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out[k] * 32767))), k * 2)
      return res
    },
  }
}

// One live "ear" per call. feed() takes 16 kHz mono PCM as it arrives; the ear opens the stream on the first audio,
// fills the gaps (Discord sends nothing while he is quiet) with silence so the model can hear the pause, and closes
// the stream after idleMs of quiet. onPartial(text) and onCommit(text) carry what it hears.
export function createLiveEar({ getToken, keyterms = () => [], previousText = () => '', onPartial = () => {}, onCommit = () => {}, onFatal = () => {}, log = () => {}, cfg = liveConfig(), WebSocketImpl = globalThis.WebSocket, now = () => Date.now(), tickMs = TICK_MS }) {
  let ws = null
  let open = false
  let first = true
  let queue = []
  let lastAudio = 0
  let uncommitted = ''
  let dead = false
  let timer = null
  let nextToken = null
  let tokenAt = 0
  let opening = false

  const token = () => {
    if (!nextToken || now() - tokenAt > 13 * 60000) {
      tokenAt = now()
      nextToken = Promise.resolve().then(getToken)
      nextToken.catch(() => {})
    }
    const t = nextToken
    nextToken = null
    return t
  }
  const prefetch = () => {
    if (nextToken || dead) return
    tokenAt = now()
    nextToken = Promise.resolve().then(getToken)
    nextToken.catch(() => (nextToken = null))
  }

  const gemini = cfg.provider === 'gemini'
  const raw = (msg) => {
    try {
      ws.send(JSON.stringify(msg))
    } catch (e) {
      log(`live send: ${e.message}`)
    }
  }
  function send(audio, commit = false) {
    if (!ws || !open) return
    if (gemini) {
      raw({ realtimeInput: { audio: { data: audio.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } })
      // The end of the stream makes Gemini finish the turn it is still holding.
      if (commit) raw({ realtimeInput: { audioStreamEnd: true } })
      return
    }
    const msg = { message_type: 'input_audio_chunk', audio_base_64: audio.toString('base64'), commit, sample_rate: 16000 }
    if (first) {
      const prev = String(previousText() || '').replace(/\s+/g, ' ').trim().slice(-300)
      if (prev) msg.previous_text = prev
      first = false
    }
    raw(msg)
  }

  function tick() {
    if (!ws || !open) return
    if (queue.length) {
      let all = Buffer.concat(queue)
      queue = []
      while (all.length) {
        send(all.subarray(0, MAX_CHUNK))
        all = all.subarray(MAX_CHUNK)
      }
      return
    }
    if (now() - lastAudio < cfg.idleMs) return send(SILENCE_100MS)
    // Quiet for a while: finish what is still open, then close the stream until he talks again.
    if (uncommitted) send(SILENCE_100MS, true)
    close()
  }

  async function connect() {
    if (opening || ws || dead) return
    opening = true
    first = true
    let t
    try {
      t = await token()
    } catch (e) {
      opening = false
      log(`live: no token (${e.message})`)
      dead = true
      queue = []
      return onFatal(e.message)
    }
    prefetch()
    let sock
    try {
      sock = new WebSocketImpl(gemini ? geminiUrl(t) : liveUrl(cfg, { token: t, keyterms: keyterms() }))
    } catch (e) {
      opening = false
      dead = true
      return onFatal(e.message)
    }
    ws = sock
    opening = false
    let started = false
    sock.onopen = () => {
      if (ws !== sock) return
      // Gemini takes audio only after it answers the setup (setupComplete).
      if (gemini) {
        try {
          sock.send(JSON.stringify(geminiSetup(cfg, { keyterms: keyterms() })))
        } catch (e) {
          log(`live setup: ${e.message}`)
        }
        return
      }
      open = true
      tick()
    }
    // Gemini sends binary frames, which Node's WebSocket gives as a Blob that Buffer.from() cannot read (every
    // message was dropped). Binary now comes as an ArrayBuffer; a Blob is still read, in order (src/discord-sts.js).
    try {
      sock.binaryType = 'arraybuffer'
    } catch {}
    let order = Promise.resolve()
    sock.onmessage = (ev) => {
      if (ws !== sock) return
      if (ev?.data && typeof ev.data !== 'string' && typeof ev.data.text === 'function' && !(ev.data instanceof ArrayBuffer) && !ArrayBuffer.isView(ev.data)) {
        order = order.then(() => ev.data.text()).then((t) => ws === sock && onFrame(t)).catch(() => {})
        return
      }
      onFrame(frameText(ev?.data))
    }
    const onFrame = (text) => {
      let m
      try {
        m = JSON.parse(text)
      } catch {
        return
      }
      if (gemini) return onGemini(m)
      const type = m.message_type
      if (type === 'session_started') started = true
      else if (type === 'partial_transcript') {
        uncommitted = String(m.text || '').trim()
        onPartial(uncommitted, m.turn_probability)
      } else if (type === 'committed_transcript') {
        const text = String(m.text || '').trim()
        uncommitted = ''
        if (text) onCommit(text)
      } else if (m.error || /error|exceeded|limited|throttled|overflow|exhausted|activity/.test(String(type))) {
        log(`live: ${type}: ${String(m.error || '').slice(0, 160)}`)
        if (FATAL.has(type)) {
          dead = true
          onFatal(type)
        }
      }
    }
    function onGemini(m) {
      if (m.setupComplete) {
        started = true
        open = true
        return tick()
      }
      const sc = m.serverContent
      if (sc?.interimInputTranscription) {
        uncommitted = String(sc.interimInputTranscription.text || '').trim()
        onPartial(uncommitted)
      }
      if (sc?.inputTranscription) {
        const text = String(sc.inputTranscription.text || '').trim()
        uncommitted = ''
        if (text) onCommit(text)
      }
      // The server is about to end the session (its time limit): close now, the next words open a new one.
      if (m.goAway) close()
      if (m.error) log(`live: gemini error: ${String(m.error.message || m.error).slice(0, 160)}`)
    }
    sock.onerror = () => {}
    sock.onclose = (ev) => {
      if (ws !== sock) return
      ws = null
      open = false
      uncommitted = ''
      // Closed before the session even started: the service refused us (bad key, no access to the model).
      if (!started && !dead) {
        dead = true
        log(`live: the stream closed before it started (code ${ev?.code ?? '?'}${ev?.reason ? `, ${String(ev.reason).slice(0, 120)}` : ''})`)
        onFatal('closed')
      }
    }
  }

  function close() {
    const s = ws
    ws = null
    open = false
    uncommitted = ''
    if (s) {
      try {
        s.close(1000)
      } catch {}
    }
  }

  return {
    feed(pcm16) {
      if (dead || !pcm16?.length) return
      queue.push(pcm16)
      lastAudio = now()
      if (!timer) {
        timer = setInterval(tick, tickMs)
        timer.unref?.()
      }
      if (!ws) connect()
    },
    warm: prefetch,
    stop() {
      clearInterval(timer)
      timer = null
      queue = []
      close()
    },
    get dead() {
      return dead
    },
    get streaming() {
      return Boolean(ws)
    },
  }
}

// A reply in pieces, so the first sentence is spoken while the next ones are still being turned into sound.
// Short pieces are joined so the voice does not stop and start every few words.
export function speechPieces(text, { min = 60, max = 260 } = {}) {
  const parts = String(text || '')
    .split(/(?<=[.!?…:;])\s+|\n+/u)
    .map((s) => s.trim())
    .filter(Boolean)
  const out = []
  for (const p of parts) {
    const i = out.length - 1
    const want = i === 0 ? 25 : min // the first piece may be short: it is what he hears first
    if (i >= 0 && out[i].length < want && out[i].length + p.length + 1 <= max) out[i] = `${out[i]} ${p}`
    else out.push(p)
  }
  return out
}

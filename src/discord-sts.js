// A Discord call straight with Gemini Live (speech to speech), like a ChatGPT voice chat: Gemini hears his voice and
// answers in its own voice in real time, with no transcribe-then-speak steps in between, and stops by itself when
// he talks over it. Anything that needs Helper (memory, reminders, messages, calendar, mail, the house, the news, any
// action) goes to Helper through one tool, ask_helper, and Gemini says the answer.
//
// DISCORD_STS=gemini turns it on (off by default), with GEMINI_API_KEY. Gemini Live is used only while he is alone
// with the bot in the room; with someone else there, the call goes back to the usual way (Helper answers only when
// called by name). If Gemini refuses (key, quota, model), the call goes on the usual way too.
//
// Privacy: only his audio is sent, as with the other ways. The session is opened when he starts talking and closed
// after DISCORD_STS_IDLE_S seconds of quiet (30 by default); the next words reopen it and the conversation goes on
// (session resumption), so silence is not streamed all call long.

const GEMINI_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
const TICK_MS = 100
const SILENCE_100MS = Buffer.alloc(3200) // 100 ms of 16 kHz mono 16-bit silence
const MAX_CHUNK = 32000
const SETUP_WAIT_MS = 10000

// The text of a WebSocket frame: a string as it is, binary (ArrayBuffer, Buffer, a typed array) as UTF-8.
export const frameText = (data) => (typeof data === 'string' ? data : data instanceof ArrayBuffer ? Buffer.from(new Uint8Array(data)).toString() : ArrayBuffer.isView(data) ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString() : '')

export const stsOn = () => /^gemini$/i.test(String(process.env.DISCORD_STS || '').trim())

const num = (name, min, max, dflt) => {
  const v = process.env[name]
  const n = Number(v)
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= min && n <= max ? n : dflt
}

export function stsConfig() {
  return {
    model: String(process.env.DISCORD_STS_MODEL || 'gemini-live-1').trim(),
    voice: String(process.env.DISCORD_STS_VOICE || '').trim(), // a Gemini preset voice name; empty = Gemini's default
    language: String(process.env.DISCORD_STS_LANGUAGE || 'he-IL').trim(),
    silenceMs: Math.round(num('DISCORD_STS_SILENCE_S', 0.3, 3, 0.8) * 1000),
    idleMs: num('DISCORD_STS_IDLE_S', 10, 110, 30) * 1000, // under the server's 120 s inactivity limit
  }
}

export const ASK_HELPER = {
  name: 'ask_helper',
  description:
    'Ask Helper, the owner\'s personal assistant, to answer or do something: anything about his life, memory, people, reminders, ' +
    'tasks, calendar, mail, WhatsApp, school, the house and lights, the TV, his computer, news, weather, prices, or any action. ' +
    'Pass his request in full, in his words (Hebrew). Helper answers with text: say it to him briefly, in your own words.',
  parameters: { type: 'OBJECT', properties: { request: { type: 'STRING', description: 'What he asked, in full, in Hebrew.' } }, required: ['request'] },
}

export function stsInstructions(owner = '') {
  const who = owner ? `${owner}` : 'the owner'
  return [
    `You are Helper (הלפר), ${who}'s personal assistant, in a live voice call on Discord.`,
    'Speak Hebrew, short and natural, like a close friend on the phone: one or two sentences, no lists, no markdown, no emoji.',
    'English words he uses stay in English.',
    'You know nothing about his life yourself. For anything that needs his memory, his accounts or an action (reminders, messages,',
    'calendar, mail, school, the house, the TV, the computer, current news, weather, prices), call ask_helper with his request in full and',
    'then say what Helper answered. Never invent such facts. If Helper asks a question back, ask him.',
    'Helper can also manage his Discord servers (channels, roles, messages, members) and much more: never say you cannot do something,',
    'pass it to ask_helper and let Helper answer.',
    'If you hear your own last sentence again, it is an echo from his speakers: ignore it and do not answer it.',
    'Small talk, jokes and general knowledge you may answer yourself.',
    'While waiting for Helper you may say a very short "רגע, בודק".',
  ].join(' ')
}

export function stsSetup(cfg = stsConfig(), { instructions = stsInstructions(), handle = '' } = {}) {
  const speechConfig = { languageCode: cfg.language }
  if (cfg.voice) speechConfig.voiceConfig = { prebuiltVoiceConfig: { voiceName: cfg.voice } }
  const setup = {
    model: `models/${cfg.model}`,
    generationConfig: { responseModalities: ['AUDIO'], speechConfig },
    systemInstruction: { parts: [{ text: instructions }] },
    tools: [{ functionDeclarations: [ASK_HELPER] }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: cfg.silenceMs, prefixPaddingMs: 200 } },
    contextWindowCompression: { slidingWindow: {} },
    sessionResumption: handle ? { handle } : {},
  }
  return { setup }
}

export const stsUrl = (key) => `${GEMINI_WS}?key=${encodeURIComponent(key)}`

// Gemini speaks 24 kHz mono 16-bit PCM; Discord plays 48 kHz stereo. Each sample becomes two (the second halfway to
// the next sample), on both channels. The last sample of a chunk is kept for the next one.
export function createUpsampler() {
  let prev = null
  return {
    push(pcm24) {
      const n = Math.floor(pcm24.length / 2)
      const out = Buffer.alloc(n * 8)
      for (let i = 0; i < n; i++) {
        const x = pcm24.readInt16LE(i * 2)
        const a = prev === null ? x : prev
        const mid = Math.round((a + x) / 2)
        const o = i * 8
        out.writeInt16LE(mid, o)
        out.writeInt16LE(mid, o + 2)
        out.writeInt16LE(x, o + 4)
        out.writeInt16LE(x, o + 6)
        prev = x
      }
      return out
    },
    reset() {
      prev = null
    },
  }
}

// One Gemini Live conversation per call. feed() takes his voice (16 kHz mono PCM) as it arrives.
// onAudio(pcm24) for Gemini's voice, onTurnEnd() when it finished speaking, onInterrupted() when he cut it off,
// onHeard(text) and onSaid(text) for the log, onFatal(why) when Gemini cannot be used for this call.
export function createGeminiCall({ apiKey, askHelper, instructions = stsInstructions(), onAudio = () => {}, onTurnEnd = () => {}, onInterrupted = () => {}, onHeard = () => {}, onSaid = () => {}, onFatal = () => {}, log = () => {}, cfg = stsConfig(), WebSocketImpl = globalThis.WebSocket, now = () => Date.now(), tickMs = TICK_MS }) {
  let ws = null
  let open = false
  let dead = false
  let queue = []
  let pendingText = []
  let lastActive = 0
  let handle = ''
  let timer = null
  let speaking = false
  let heard = ''
  let said = ''
  const cancelled = new Set()

  const raw = (msg) => {
    try {
      ws?.send(JSON.stringify(msg))
    } catch (e) {
      log(`sts send: ${e.message}`)
    }
  }
  const audio = (buf) => raw({ realtimeInput: { audio: { data: buf.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } })

  function tick() {
    if (!ws || !open) return
    for (const t of pendingText.splice(0)) raw({ realtimeInput: { text: t } })
    if (queue.length) {
      let all = Buffer.concat(queue)
      queue = []
      while (all.length) {
        audio(all.subarray(0, MAX_CHUNK))
        all = all.subarray(MAX_CHUNK)
      }
      return
    }
    if (now() - lastActive < cfg.idleMs || speaking) return audio(SILENCE_100MS)
    close()
  }

  function ensureTimer() {
    if (timer) return
    timer = setInterval(tick, tickMs)
    timer.unref?.()
  }

  function connect() {
    if (ws || dead) return
    let sock
    try {
      sock = new WebSocketImpl(stsUrl(apiKey))
    } catch (e) {
      dead = true
      return onFatal(e.message)
    }
    ws = sock
    log('sts: connecting to Gemini Live')
    let started = false
    sock.onopen = () => {
      if (ws !== sock) return
      try {
        sock.send(JSON.stringify(stsSetup(cfg, { instructions, handle })))
      } catch (e) {
        log(`sts setup: ${e.message}`)
      }
    }
    // Gemini sends its JSON in binary frames. Node's WebSocket hands those over as a Blob, which
    // Buffer.from() cannot read: every message, setupComplete included, was dropped, so the session never
    // started and the call stayed silent. Frames now come as an ArrayBuffer, and a Blob is still read (in order).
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
    // Gemini answers the setup within seconds. Without that answer the call is not left silent: it goes the usual way.
    const setupTimer = setTimeout(() => {
      if (ws !== sock || started || dead) return
      dead = true
      log('sts: Gemini did not answer the setup in time')
      close()
      onFatal('no setup answer')
    }, SETUP_WAIT_MS)
    setupTimer.unref?.()
    const onFrame = (text) => {
      if (ws !== sock) return
      let m
      try {
        m = JSON.parse(text)
      } catch {
        return
      }
      if (m.setupComplete) {
        started = true
        open = true
        clearTimeout(setupTimer)
        log(`sts: Gemini Live ready${handle ? ' (conversation resumed)' : ''}`)
        return tick()
      }
      if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) handle = m.sessionResumptionUpdate.newHandle
      const sc = m.serverContent
      if (sc) {
        lastActive = now()
        if (sc.interrupted) {
          speaking = false
          onInterrupted()
        }
        for (const part of sc.modelTurn?.parts || []) {
          if (part.inlineData?.data && /audio/i.test(part.inlineData.mimeType || 'audio/pcm')) {
            if (!speaking) log('sts: Gemini is answering aloud')
            speaking = true
            onAudio(Buffer.from(part.inlineData.data, 'base64'))
          }
        }
        if (sc.inputTranscription?.text) heard += sc.inputTranscription.text
        if (sc.outputTranscription?.text) said += sc.outputTranscription.text
        if (sc.turnComplete) {
          if (heard.trim()) onHeard(heard.trim())
          if (said.trim()) onSaid(said.trim())
          heard = ''
          said = ''
          speaking = false
          onTurnEnd()
        }
      }
      if (m.toolCall?.functionCalls?.length) {
        lastActive = now()
        for (const fc of m.toolCall.functionCalls) runTool(fc)
      }
      for (const id of m.toolCallCancellation?.ids || []) cancelled.add(id)
      if (m.goAway) close()
      if (m.error) log(`sts: Gemini error: ${String(m.error.message || JSON.stringify(m.error)).slice(0, 160)}`)
    }
    sock.onerror = () => {}
    sock.onclose = (ev) => {
      if (ws !== sock) return
      log(`sts: Gemini session closed (code ${ev?.code ?? '?'}${ev?.reason ? `, ${String(ev.reason).slice(0, 120)}` : ''})`)
      ws = null
      open = false
      speaking = false
      if (!started && !dead) {
        dead = true
        log(`sts: Gemini closed before the session started (code ${ev?.code ?? '?'}${ev?.reason ? `, ${String(ev.reason).slice(0, 120)}` : ''})`)
        onFatal('closed')
      }
    }
  }

  async function runTool(fc) {
    let result
    if (fc.name !== 'ask_helper') result = { error: `no such tool: ${fc.name}` }
    else {
      const request = String(fc.args?.request || '').trim()
      log(`sts: ask_helper "${request.slice(0, 120)}"`)
      try {
        result = { result: String((await askHelper(request)) || 'אין תשובה') }
      } catch (e) {
        result = { error: `Helper could not answer: ${e.message}` }
      }
    }
    if (cancelled.has(fc.id)) return cancelled.delete(fc.id)
    lastActive = now()
    if (!ws) {
      // The session closed while Helper worked: the answer goes in as text when he talks again.
      pendingText.push(`(Helper's answer to "${String(fc.args?.request || '').slice(0, 200)}": ${result.result || result.error})`)
      return
    }
    raw({ toolResponse: { functionResponses: [{ id: fc.id, name: fc.name, response: result, scheduling: 'INTERRUPT' }] } })
  }

  function close() {
    const s = ws
    ws = null
    open = false
    speaking = false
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
      lastActive = now()
      ensureTimer()
      if (!ws) connect()
    },
    // Text for Gemini (a greeting at the start of the call), sent when the session is ready.
    say(text) {
      if (dead) return
      pendingText.push(text)
      lastActive = now()
      ensureTimer()
      if (!ws) connect()
    },
    stop() {
      clearInterval(timer)
      timer = null
      queue = []
      pendingText = []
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

// Offline checks for live listening in Discord calls (src/discord-live.js and its use in src/discord-voice.js).
// A stand-in for ElevenLabs' realtime socket and for the Discord voice library: no network, no real Discord.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
process.env.HELPER_ENV_FILE = '/nonexistent/.env'
process.env.HELPER_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'helper-discord-live-'))
for (const k of Object.keys(process.env)) if (k.startsWith('DISCORD_LIVE')) delete process.env[k]
const { liveOn, liveConfig, liveUrl, liveKeyterms, createDownsampler, createLiveEar, speechPieces, elevenLiveToken, liveProvider, geminiSetup, geminiUrl } = await import('./discord-live.js')
const { createVoice, TAPS, rms, BARGE_IN_FRAMES } = await import('./discord-voice.js')

let passed = 0
const ok = (cond, msg) => {
  assert.ok(cond, msg)
  passed++
}
const eq = (a, b, msg) => {
  assert.deepEqual(a, b, msg)
  passed++
}
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 2000) => {
  for (let t = 0; t < ms && !fn(); t += 5) await wait(5)
  return fn()
}

// 48 kHz stereo 16-bit PCM: a tone, in 20 ms frames like Discord's decoder gives them.
function tone(freq, seconds, amp) {
  const n = Math.round(48000 * seconds)
  const b = Buffer.alloc(n * 4)
  for (let i = 0; i < n; i++) {
    const x = Math.round(amp * 32767 * Math.sin((2 * Math.PI * freq * i) / 48000))
    b.writeInt16LE(x, i * 4)
    b.writeInt16LE(x, i * 4 + 2)
  }
  return b
}
const frames = (count, amp, freq = 220) => Array.from({ length: count }, () => tone(freq, 0.02, amp))
const level16 = (b) => {
  let s = 0
  const n = b.length / 2
  for (let i = 0; i < n; i++) s += (b.readInt16LE(i * 2) / 32768) ** 2
  return Math.sqrt(s / Math.max(1, n))
}

// A stand-in for the realtime socket (the browser-style WebSocket Node has).
const sockets = []
class FakeSocket {
  constructor(url) {
    this.url = url
    this.sent = []
    this.closed = false
    sockets.push(this)
  }
  send(raw) {
    this.sent.push(JSON.parse(raw))
  }
  close(code = 1000) {
    if (this.closed) return
    this.closed = true
    setImmediate(() => this.onclose?.({ code }))
  }
  open() {
    this.onopen?.()
    this.msg({ message_type: 'session_started', session_id: 's', config: {} })
  }
  msg(m) {
    this.onmessage?.({ data: JSON.stringify(m) })
  }
  audio() {
    return this.sent.filter((m) => m.message_type === 'input_audio_chunk')
  }
}

// ---------- 1. settings and the socket address ----------
{
  ok(!liveOn(), 'off by default')
  process.env.DISCORD_LIVE = 'on'
  ok(liveOn(), 'DISCORD_LIVE=on turns it on')
  delete process.env.DISCORD_LIVE
  const c = liveConfig()
  eq([c.model, c.language, c.also, c.endOfTurn, c.silenceS, c.idleMs], ['scribe_v3_live', 'he', ['en'], 0.85, 1.5, 10000], 'defaults: Scribe v3 Live, Hebrew with English')
  const u = new URL(liveUrl(c, { token: 'sutkn_1', keyterms: ['נאור', 'הלפר'] }))
  eq(u.origin + u.pathname, 'wss://api.elevenlabs.io/v1/speech-to-text/realtime')
  eq(u.searchParams.get('model_id'), 'scribe_v3_live')
  eq(u.searchParams.get('audio_format'), 'pcm_16000')
  eq(u.searchParams.get('language_code'), 'he', 'Hebrew first')
  eq(u.searchParams.getAll('secondary_languages'), ['en'], 'English words inside Hebrew are allowed')
  eq(u.searchParams.get('commit_strategy'), 'turn_prediction', 'the model decides when he finished')
  eq(u.searchParams.get('end_of_turn_threshold'), '0.85')
  eq(u.searchParams.getAll('keyterms'), ['נאור', 'הלפר'], 'his words go along')
  eq(u.searchParams.get('token'), 'sutkn_1', 'a single-use token, never the API key')
  ok(!u.search.includes('xi-api-key'))
  process.env.DISCORD_LIVE_LANGUAGE = 'auto'
  process.env.DISCORD_LIVE_ALSO = 'off'
  process.env.DISCORD_LIVE_MODEL = 'scribe_v2_realtime'
  process.env.DISCORD_LIVE_END_OF_TURN = '2'
  process.env.DISCORD_LIVE_SILENCE_S = '0.8'
  const c2 = liveConfig()
  const u2 = new URL(liveUrl(c2))
  ok(!u2.searchParams.has('language_code') && !u2.searchParams.has('secondary_languages'), 'auto language: no hint')
  eq(u2.searchParams.get('commit_strategy'), 'vad', 'an older live model ends turns on silence')
  ok(!u2.searchParams.has('end_of_turn_threshold'), 'turn settings only go with turn prediction')
  eq(u2.searchParams.get('vad_silence_threshold_secs'), '0.8')
  eq(c2.endOfTurn, 0.85, 'an out-of-range setting is ignored')
  for (const k of Object.keys(process.env)) if (k.startsWith('DISCORD_LIVE')) delete process.env[k]

  const many = Array.from({ length: 300 }, (_, i) => `מילה${i}`)
  const k = liveKeyterms(['הלפר', 'הלפר', '', 'x'.repeat(51), 'one two three four five six', ...many])
  ok(k.length <= 100 && k.join('').length <= 1000, 'keyterms stay inside the realtime limits')
  eq(k.slice(0, 2), ['הלפר', 'מילה0'], 'duplicates, empty, too long and too many words are dropped')
}

// ---------- 2. the token call ----------
{
  const calls = []
  const t = await elevenLiveToken({ apiKey: 'k', fetchImpl: async (url, o) => (calls.push({ url, o }), { ok: true, json: async () => ({ token: 'sutkn_x' }) }) })
  eq(t, 'sutkn_x')
  eq(calls[0].url, 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe')
  eq([calls[0].o.method, calls[0].o.headers['xi-api-key']], ['POST', 'k'], 'the key goes in a header to ElevenLabs only')
  await assert.rejects(elevenLiveToken({ apiKey: '' }), /ELEVENLABS_API_KEY/)
  passed++
  await assert.rejects(elevenLiveToken({ apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 401 }) }), /401/)
  passed++
}

// ---------- 3. 48 kHz stereo to 16 kHz mono, chunk by chunk ----------
{
  const whole = tone(300, 1, 0.5)
  const one = createDownsampler(TAPS).push(whole)
  const d = createDownsampler(TAPS)
  const parts = []
  for (let i = 0; i < whole.length; i += 3840) parts.push(d.push(whole.subarray(i, i + 3840)))
  const chunked = Buffer.concat(parts)
  ok(Math.abs(chunked.length / 2 - 16000) < 40, 'a third of the samples')
  eq(chunked.length, one.length, 'chunked and whole give the same length')
  ok(chunked.equals(one), 'and the same samples: the filter carries over between 20 ms chunks')
  ok(level16(chunked) > 0.3, 'speech-band sound is kept')
  ok(level16(createDownsampler(TAPS).push(tone(12000, 1, 0.5))) < 0.02, 'hiss above 8 kHz does not fold into speech')
  eq(createDownsampler(TAPS).push(Buffer.alloc(0)).length, 0)
}

// ---------- 4. a reply in pieces ----------
{
  eq(speechPieces(''), [])
  eq(speechPieces('בטח.'), ['בטח.'])
  const p = speechPieces('בטח. השעה עכשיו שמונה וחצי בערב, ויש לך עוד שתי משימות פתוחות להיום. רוצה שאזכיר לך אותן? אפשר גם לדחות למחר.')
  ok(p.length >= 2, 'a long answer is said in more than one piece')
  ok(p[0].length < 90, 'the first piece is short, so he hears Helper start quickly')
  eq(p.join(' ').replace(/\s+/g, ' '), 'בטח. השעה עכשיו שמונה וחצי בערב, ויש לך עוד שתי משימות פתוחות להיום. רוצה שאזכיר לך אותן? אפשר גם לדחות למחר.', 'nothing is lost or reordered')
  ok(speechPieces('שורה אחת\nשורה שתיים').join(' ').includes('שורה שתיים'))
}

// ---------- 5. the live ear ----------
{
  sockets.length = 0
  let clock = 1000
  const partials = []
  const commits = []
  const fatal = []
  let tokens = 0
  const ear = createLiveEar({
    getToken: async () => `sutkn_${++tokens}`,
    keyterms: () => ['נאור'],
    previousText: () => 'מה תרצה?',
    onPartial: (t) => partials.push(t),
    onCommit: (t) => commits.push(t),
    onFatal: (w) => fatal.push(w),
    cfg: { ...liveConfig(), idleMs: 500 },
    WebSocketImpl: FakeSocket,
    now: () => clock,
    tickMs: 10,
  })
  ok(!ear.streaming, 'nothing is opened before he talks')
  ear.feed(Buffer.alloc(640, 1))
  await until(() => sockets.length === 1)
  const s = sockets[0]
  ok(s.url.includes('token=sutkn_') && s.url.includes('keyterms=%D7%A0%D7%90%D7%95%D7%A8'), 'opened with a token and his words')
  s.open()
  await until(() => s.audio().length >= 1)
  const first = s.audio()[0]
  eq([first.sample_rate, first.commit, first.previous_text], [16000, false, 'מה תרצה?'], 'the first chunk carries what Helper said last, for context')
  eq(Buffer.from(first.audio_base_64, 'base64').length, 640, 'his audio is sent as it came')
  // He is quiet: Discord sends nothing, the ear sends silence so the model hears the pause.
  await until(() => s.audio().length >= 4)
  ok(s.audio().slice(1).every((m) => !m.previous_text), 'context goes only with the first chunk')
  ok(Buffer.from(s.audio()[2].audio_base_64, 'base64').every((x) => x === 0), 'gaps are filled with silence')
  s.msg({ message_type: 'partial_transcript', text: 'מה ה', turn_probability: 0.1 })
  s.msg({ message_type: 'committed_transcript', text: 'מה השעה?' })
  eq([partials, commits], [['מה ה'], ['מה השעה?']], 'partials and turns are passed on')
  // Quiet longer than idleMs: the stream is closed (silence is not streamed all call long).
  s.msg({ message_type: 'partial_transcript', text: 'ו' })
  clock += 600
  await until(() => s.closed)
  ok(s.closed && !ear.streaming, 'closed after a quiet while')
  ok(s.audio().at(-1).commit === true, 'what was still open is finished before closing')
  // He talks again: a new stream (with a fresh token, fetched ahead).
  ear.feed(Buffer.alloc(320, 2))
  await until(() => sockets.length === 2)
  ok(sockets[1].url.includes('token=sutkn_2'), 'a new token for the new stream')
  sockets[1].open()
  await until(() => sockets[1].audio().length >= 1)
  ok(sockets[1].audio()[0].previous_text, 'the new stream gets the context too')
  // The service refuses (bad key): live listening gives up and says so.
  sockets[1].msg({ message_type: 'auth_error', error: 'bad key' })
  ok(ear.dead && fatal.includes('auth_error'), 'an auth error stops live listening')
  const n = sockets.length
  ear.feed(Buffer.alloc(320))
  await wait(30)
  eq(sockets.length, n, 'nothing is reopened after that')
  ear.stop()

  // A stream that closes before it starts (no access to the model) also gives up, rather than retrying forever.
  sockets.length = 0
  const fatal2 = []
  const ear2 = createLiveEar({ getToken: async () => 't', onFatal: (w) => fatal2.push(w), WebSocketImpl: FakeSocket, tickMs: 10 })
  ear2.feed(Buffer.alloc(320))
  await until(() => sockets.length === 1)
  sockets[0].close(1008)
  await until(() => ear2.dead)
  ok(ear2.dead && fatal2.length === 1, 'closed before start: back to the recorded way')
  ear2.stop()
  // No token (network or key): the same.
  const ear3 = createLiveEar({ getToken: async () => { throw new Error('HTTP 401') }, WebSocketImpl: FakeSocket, tickMs: 10 })
  ear3.feed(Buffer.alloc(320))
  await until(() => ear3.dead)
  ok(ear3.dead, 'no token: back to the recorded way')
  ear3.stop()
}

// ---------- 5b. the same ear on Gemini's live transcription ----------
{
  eq(liveProvider(), 'elevenlabs', 'ElevenLabs by default')
  process.env.DISCORD_LIVE_PROVIDER = 'gemini'
  const c = liveConfig()
  eq([c.provider, c.model], ['gemini', 'gemini-transcribe-live-1'], 'DISCORD_LIVE_PROVIDER=gemini')
  const setup = geminiSetup(c, { keyterms: ['נאור', 'הלפר'] }).setup
  eq(setup.model, 'models/gemini-transcribe-live-1')
  eq(setup.generationConfig.responseModalities, ['TEXT'], 'text only: Gemini hears, Helper answers')
  eq(setup.inputAudioTranscription.languageCodes, ['he-IL', 'en-US'], 'Hebrew first, English second')
  eq(setup.inputAudioTranscription.customVocabulary, ['נאור', 'הלפר'], 'his words as custom vocabulary')
  eq(setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 1500, 'the same pause ends a turn')
  ok(geminiUrl('k y').endsWith('BidiGenerateContent?key=k%20y'), 'the key goes in the address, encoded')
  process.env.DISCORD_LIVE_LANGUAGE = 'auto'
  process.env.DISCORD_LIVE_ALSO = 'off'
  eq(geminiSetup(liveConfig()).setup.inputAudioTranscription.languageCodes, [], 'auto: Gemini detects the language')
  delete process.env.DISCORD_LIVE_LANGUAGE
  delete process.env.DISCORD_LIVE_ALSO

  sockets.length = 0
  let clock = 1000
  const partials = []
  const commits = []
  const fatal = []
  const ear = createLiveEar({
    getToken: async () => 'gkey',
    keyterms: () => ['נאור'],
    previousText: () => 'מה תרצה?',
    onPartial: (t) => partials.push(t),
    onCommit: (t) => commits.push(t),
    onFatal: (w) => fatal.push(w),
    cfg: { ...liveConfig(), idleMs: 500 },
    WebSocketImpl: FakeSocket,
    now: () => clock,
    tickMs: 10,
  })
  ear.feed(Buffer.alloc(640, 1))
  await until(() => sockets.length === 1)
  const s = sockets[0]
  ok(s.url.includes('generativelanguage.googleapis.com') && s.url.endsWith('?key=gkey'), 'opens Gemini Live with the key')
  s.onopen()
  eq(Object.keys(s.sent[0]), ['setup'], 'the setup goes first')
  eq(s.sent[0].setup.inputAudioTranscription.customVocabulary, ['נאור'])
  await wait(40)
  eq(s.sent.length, 1, 'no audio before Gemini answers the setup')
  s.msg({ setupComplete: {} })
  await until(() => s.sent.length >= 2)
  const a1 = s.sent[1].realtimeInput.audio
  eq([a1.mimeType, Buffer.from(a1.data, 'base64').length], ['audio/pcm;rate=16000', 640], 'his audio, 16 kHz PCM')
  ok(!JSON.stringify(s.sent).includes('previous_text'), 'no ElevenLabs fields go to Gemini')
  await until(() => s.sent.length >= 4)
  ok(Buffer.from(s.sent[3].realtimeInput.audio.data, 'base64').every((x) => x === 0), 'gaps are filled with silence')
  s.msg({ serverContent: { interimInputTranscription: { text: 'מה ה' } } })
  s.msg({ serverContent: { inputTranscription: { text: 'מה השעה?' } } })
  eq([partials, commits], [['מה ה'], ['מה השעה?']], 'interim and final text are passed on')
  s.msg({ serverContent: { interimInputTranscription: { text: 'ו' } } })
  clock += 600
  await until(() => s.closed)
  ok(s.sent.some((m) => m.realtimeInput?.audioStreamEnd), 'a pending turn is finished before closing')
  // Gemini asks to go away (session time limit): closed now, reopened on the next words.
  ear.feed(Buffer.alloc(320, 2))
  await until(() => sockets.length === 2)
  sockets[1].onopen()
  sockets[1].msg({ setupComplete: {} })
  sockets[1].msg({ goAway: { timeLeft: '10s' } })
  ok(sockets[1].closed && !ear.dead, 'goAway closes without giving up')
  ear.feed(Buffer.alloc(320, 2))
  await until(() => sockets.length === 3)
  eq(sockets.length, 3, 'and a new session opens when he talks')
  // Refused at setup (bad key, no access to the model): closed before setupComplete, back to the recorded way.
  sockets[2].onopen()
  sockets[2].close(1008)
  await until(() => ear.dead)
  ok(ear.dead && fatal.length === 1, 'a refused setup gives up live listening')
  ear.stop()
  delete process.env.DISCORD_LIVE_PROVIDER
}

// ---------- 6. a live call ----------
{
  const OWNER = '42'
  const G = 'g1'
  const log = { subs: [], plays: [], stops: 0, streams: [] }
  const lib = {
    VoiceConnectionStatus: { Ready: 'ready', Destroyed: 'destroyed', Disconnected: 'disconnected', Signalling: 'signalling', Connecting: 'connecting' },
    AudioPlayerStatus: { Playing: 'playing', Idle: 'idle' },
    NoSubscriberBehavior: { Pause: 'pause' },
    EndBehaviorType: { Manual: 0, AfterSilence: 1 },
    joinVoiceChannel(o) {
      o.adapterCreator({ onVoiceServerUpdate() {}, onVoiceStateUpdate() {}, destroy() {} })
      const conn = Object.assign(new EventEmitter(), {
        destroy() {
          this.emit('stateChange', {}, { status: 'destroyed' })
        },
        subscribe() {},
        receiver: {
          speaking: new EventEmitter(),
          subscribe(uid, opts) {
            log.subs.push({ uid, behavior: opts.end.behavior })
            log.stream = new PassThrough()
            log.streams.push(log.stream)
            return log.stream
          },
        },
      })
      log.conn = conn
      return conn
    },
    // The player "plays" for a moment, so a barge-in can land while Helper is talking.
    entersState: async (x, status) => {
      if (x === log.player && status === 'idle') await until(() => x.state.status === 'idle', 3000)
      return x
    },
    createAudioPlayer: () =>
      (log.player = {
        state: { status: 'idle' },
        play(r) {
          log.plays.push(r)
          this.state.status = 'playing'
          setTimeout(() => (this.state.status = 'idle'), log.playMs ?? 30)
        },
        stop() {
          log.stops++
          this.state.status = 'idle'
        },
      }),
    createAudioResource: (stream) => ({ stream }),
    prism: { opus: { Decoder: class extends PassThrough {} } },
  }
  sockets.length = 0
  const heard = []
  const spoken = []
  const transcribed = []
  let reply = 'בטח. השעה עכשיו שמונה וחצי בערב, ויש לך עוד שתי משימות פתוחות להיום. רוצה שאזכיר לך אותן?'
  let askDelay = 0
  const v = createVoice({
    sendGateway: () => true,
    botId: () => 'bot',
    ownerId: () => OWNER,
    ask: async (t) => {
      heard.push(t)
      if (askDelay) await wait(askDelay)
      return reply
    },
    speakMp3: async (t) => (spoken.push(t), Buffer.from('mp3')),
    transcribe: async () => (transcribed.push(1), 'מוקלט'),
    rest: async () => ({}),
    load: async () => lib,
    checkEvery: 100000,
    live: { getToken: async () => 'sutkn', keyterms: () => ['נאור'], WebSocketImpl: FakeSocket },
  })
  v.onGuildCreate({ id: G, name: 'שרת', channels: [{ id: 'vc1', name: 'קול', type: 2 }], voice_states: [{ user_id: OWNER, channel_id: 'vc1' }] })
  await v.call({})
  ok(v.status().live, 'the call listens live')
  await until(() => spoken.length && log.player.state.status === 'idle')
  // Someone else in the room: never subscribed, never streamed.
  log.conn.receiver.speaking.emit('start', '99')
  eq(log.subs, [], 'only the owner is heard')
  // He starts talking: one stream for as long as it lasts (not one per sentence).
  log.conn.receiver.speaking.emit('start', OWNER)
  log.conn.receiver.speaking.emit('start', OWNER)
  eq(log.subs, [{ uid: OWNER, behavior: 0 }], 'one open stream of his voice')
  for (const f of frames(10, 0.2)) log.stream.write(f)
  await until(() => sockets.length === 1)
  const s = sockets[0]
  s.open()
  await until(() => s.audio().length >= 1)
  const pcm = Buffer.from(s.audio()[0].audio_base_64, 'base64')
  ok(pcm.length > 0 && rms(Buffer.concat([pcm, pcm])) > 0, 'his voice reaches the live model as 16 kHz audio')
  // The model closes a short turn ("כן" counts: no minimum length).
  spoken.length = 0
  s.msg({ message_type: 'committed_transcript', text: 'כן' })
  await until(() => heard.length === 1)
  eq(heard, ['כן'], 'a one-word answer is a turn')
  await until(() => spoken.length >= 2 && log.player.state.status === 'idle')
  ok(spoken.length >= 2 && spoken.join(' ').replace(/\s+/g, ' ') === reply, 'the answer is said in pieces, all of it')
  // A pause mid-sentence: the model closes "תגיד לי", but he goes on, so it is one question.
  s.msg({ message_type: 'committed_transcript', text: 'תגיד לי' })
  await wait(50)
  s.msg({ message_type: 'partial_transcript', text: 'מה השעה' })
  await wait(400)
  eq(heard.length, 1, 'not answered while he is still talking')
  s.msg({ message_type: 'committed_transcript', text: 'מה השעה' })
  await until(() => heard.length === 2)
  eq(heard[1], 'תגיד לי מה השעה', 'the two halves are one turn')
  await until(() => log.player.state.status === 'idle' && spoken.length >= 4, 3000)
  await wait(100)
  // He cuts in while Helper is talking: Helper stops at once, the rest of the answer is not said.
  log.playMs = 2000
  spoken.length = 0
  const stops = log.stops
  s.msg({ message_type: 'committed_transcript', text: 'ספר לי בדיחה' })
  await until(() => log.player.state.status === 'playing')
  s.msg({ message_type: 'partial_transcript', text: 'רגע רגע' })
  eq(log.stops, stops + 1, 'Helper stops when he talks over it')
  await wait(100)
  eq(spoken.length <= 2, true, 'the rest of the answer is dropped')
  log.playMs = 30
  // A sound label in the partial ("(רעש)") does not cut Helper off.
  log.playMs = 300
  s.msg({ message_type: 'committed_transcript', text: 'תודה' })
  await until(() => log.player.state.status === 'playing')
  const st0 = log.stops
  s.msg({ message_type: 'partial_transcript', text: '(רעש)' })
  eq(log.stops, st0, 'a noise does not interrupt')
  log.playMs = 30
  await until(() => log.player.state.status === 'idle' && heard.at(-1) === 'תודה', 3000)
  await wait(400)
  // He says more while Helper is still thinking: only the newest answer is read out.
  await until(() => log.player.state.status === 'idle')
  askDelay = 150
  const n = heard.length
  spoken.length = 0
  reply = 'תשובה ראשונה.'
  s.msg({ message_type: 'committed_transcript', text: 'מה מזג האוויר' })
  await wait(350)
  reply = 'תשובה שנייה.'
  s.msg({ message_type: 'committed_transcript', text: 'ובתל אביב' })
  await until(() => heard.length === n + 2 && spoken.length >= 1, 3000)
  await wait(100)
  eq(spoken, ['תשובה שנייה.'], 'the older answer is not read out over him')
  askDelay = 0
  // Loud talking over Helper also cuts it (before any words come back).
  log.playMs = 2000
  reply = 'תשובה ארוכה מאוד. עם הרבה משפטים. ועוד אחד.'
  s.msg({ message_type: 'committed_transcript', text: 'עוד משהו' })
  await until(() => log.player.state.status === 'playing')
  const st2 = log.stops
  for (const f of frames(BARGE_IN_FRAMES + 2, 0.3)) log.stream.write(f)
  await until(() => log.stops > st2)
  eq(log.stops, st2 + 1, 'half a second of loud speech over Helper stops it')
  log.playMs = 30
  await until(() => log.player.state.status === 'idle')
  // The stream ends (he left the channel and came back): the next time he talks, a new one opens.
  log.stream.end()
  await wait(20)
  log.conn.receiver.speaking.emit('start', OWNER)
  eq(log.subs.length, 2, 'a new stream after the old one ended')
  // The service refuses mid-call: the call goes on the recorded way, nothing is lost.
  s.msg({ message_type: 'quota_exceeded', error: 'no credit' })
  ok(!v.status().live, 'live listening is off for the rest of the call')
  await wait(20)
  log.conn.receiver.speaking.emit('start', OWNER)
  eq(log.subs.at(-1).behavior, 1, 'back to one recording per sentence')
  for (const f of frames(50, 0.2)) log.stream.write(f)
  log.stream.end()
  await until(() => transcribed.length === 1)
  eq(transcribed.length, 1, 'and that recording is transcribed as before')
  ok(v.hangup() && !v.connected(), 'hangup')
  ok(sockets.every((x) => x.closed || x === s), 'no stream is left open')
}

// ---------- 6b. Gemini Live, speech to speech ----------
{
  const { stsOn, stsConfig, stsSetup, stsInstructions, createUpsampler, createGeminiCall, ASK_HELPER } = await import('./discord-sts.js')
  ok(!stsOn(), 'Gemini Live is off by default')
  process.env.DISCORD_STS = 'gemini'
  ok(stsOn(), 'DISCORD_STS=gemini')
  delete process.env.DISCORD_STS
  const c = stsConfig()
  eq([c.model, c.language, c.silenceMs, c.idleMs], ['gemini-live-1', 'he-IL', 800, 30000], 'defaults')
  const st = stsSetup(c, { instructions: stsInstructions('נאור'), handle: 'h1' }).setup
  eq(st.model, 'models/gemini-live-1')
  eq(st.generationConfig.responseModalities, ['AUDIO'], 'Gemini answers in its own voice')
  eq(st.generationConfig.speechConfig.languageCode, 'he-IL', 'in Hebrew')
  ok(!st.generationConfig.speechConfig.voiceConfig, 'default voice unless one is chosen')
  eq(st.tools[0].functionDeclarations[0].name, 'ask_helper', 'one tool: ask Helper')
  ok(/נאור/.test(st.systemInstruction.parts[0].text) && /ask_helper/.test(st.systemInstruction.parts[0].text), 'it knows who he is and to ask Helper')
  eq(st.sessionResumption, { handle: 'h1' }, 'the conversation goes on after a reconnect')
  ok(st.contextWindowCompression && st.inputAudioTranscription && st.outputAudioTranscription)
  eq(ASK_HELPER.parameters.required, ['request'])
  process.env.DISCORD_STS_VOICE = 'Kore'
  eq(stsSetup(stsConfig()).setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore', 'a chosen voice')
  delete process.env.DISCORD_STS_VOICE

  // 24 kHz mono to 48 kHz stereo.
  const up = createUpsampler()
  const mono = Buffer.alloc(8)
  ;[0, 1000, 2000, 3000].forEach((x, i) => mono.writeInt16LE(x, i * 2))
  const out = up.push(mono)
  eq(out.length, 32, 'twice the samples, two channels')
  const at = (i) => out.readInt16LE(i * 2)
  eq([at(0), at(1), at(2), at(3), at(4), at(6)], [0, 0, 0, 0, 500, 1000], 'halfway samples in between, both channels')
  const next = Buffer.alloc(2)
  next.writeInt16LE(4000)
  eq(up.push(next).readInt16LE(0), 3500, 'carries over between chunks')

  // The conversation with a stand-in Gemini.
  sockets.length = 0
  let clock = 1000
  const heardG = []
  const saidG = []
  const audio = []
  let interrupted = 0
  let turnEnds = 0
  const fatal = []
  const asks = []
  const g = createGeminiCall({
    apiKey: 'gk',
    askHelper: async (r) => (asks.push(r), 'יש לך פגישה בשמונה'),
    onAudio: (b) => audio.push(b),
    onTurnEnd: () => turnEnds++,
    onInterrupted: () => interrupted++,
    onHeard: (t) => heardG.push(t),
    onSaid: (t) => saidG.push(t),
    onFatal: (w) => fatal.push(w),
    cfg: { ...stsConfig(), idleMs: 500 },
    WebSocketImpl: FakeSocket,
    now: () => clock,
    tickMs: 10,
  })
  g.say('שלום')
  await until(() => sockets.length === 1)
  const s = sockets[0]
  ok(s.url.endsWith('BidiGenerateContent?key=gk'), 'Gemini Live with the key')
  s.onopen()
  eq(s.sent[0].setup.model, 'models/gemini-live-1', 'setup first')
  s.msg({ setupComplete: {} })
  await until(() => s.sent.some((m) => m.realtimeInput?.text))
  eq(s.sent.find((m) => m.realtimeInput?.text).realtimeInput.text, 'שלום', 'the greeting goes in as text')
  g.feed(Buffer.alloc(640, 3))
  ok(await until(() => s.sent.some((m) => m.realtimeInput?.audio && Buffer.from(m.realtimeInput.audio.data, 'base64')[0] === 3)), 'his audio goes to Gemini')
  s.msg({ sessionResumptionUpdate: { resumable: true, newHandle: 'H2' } })
  // Gemini answers in voice.
  s.msg({ serverContent: { inputTranscription: { text: 'מה יש לי ' } } })
  s.msg({ serverContent: { inputTranscription: { text: 'היום?' } } })
  s.msg({ toolCall: { functionCalls: [{ id: 'c1', name: 'ask_helper', args: { request: 'מה יש לי היום?' } }] } })
  await until(() => s.sent.some((m) => m.toolResponse))
  eq(asks, ['מה יש לי היום?'], 'Gemini asks Helper')
  const tr = s.sent.find((m) => m.toolResponse).toolResponse.functionResponses[0]
  eq([tr.id, tr.name, tr.response.result], ['c1', 'ask_helper', 'יש לך פגישה בשמונה'], "Helper's answer goes back to Gemini")
  s.msg({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(480).toString('base64') } }] }, outputTranscription: { text: 'יש לך פגישה בשמונה.' } } })
  eq(audio.length, 1, 'its voice is passed on to be played')
  s.msg({ serverContent: { turnComplete: true } })
  eq([heardG, saidG], [['מה יש לי היום?'], ['יש לך פגישה בשמונה.']], 'what he said and what Gemini said, for the log')
  eq(turnEnds, 1)
  s.msg({ serverContent: { interrupted: true } })
  eq(interrupted, 1, 'he cut it off: playback stops')
  // A tool call Gemini cancelled is not answered.
  let release
  const slow = createGeminiCall({ apiKey: 'k', askHelper: () => new Promise((r) => (release = r)), WebSocketImpl: FakeSocket, tickMs: 10 })
  slow.feed(Buffer.alloc(320))
  await until(() => sockets.length === 2)
  sockets[1].onopen()
  sockets[1].msg({ setupComplete: {} })
  sockets[1].msg({ toolCall: { functionCalls: [{ id: 'x', name: 'ask_helper', args: { request: 'משהו' } }] } })
  sockets[1].msg({ toolCallCancellation: { ids: ['x'] } })
  await until(() => typeof release === 'function')
  release('תשובה')
  await wait(30)
  ok(!sockets[1].sent.some((m) => m.toolResponse), 'a cancelled call gets no answer')
  slow.stop()
  // Quiet for a while: closed; the next words reopen it and the conversation resumes.
  clock += 600
  await until(() => s.closed)
  ok(s.closed && !g.dead, 'closed after a quiet while')
  g.feed(Buffer.alloc(320))
  await until(() => sockets.length === 3)
  sockets[2].onopen()
  eq(sockets[2].sent[0].setup.sessionResumption, { handle: 'H2' }, 'the next session resumes the conversation')
  // Refused (bad key): gives up for the call.
  sockets[2].close(1008)
  await until(() => g.dead)
  ok(g.dead && fatal.length === 1, 'refused: back to the usual way')
  g.stop()

  // In a call: alone with the bot, Gemini Live; it plays Gemini's voice and stops when he cuts in.
  const OWNER = '42'
  const log = { subs: [], plays: [], stops: 0 }
  const lib = {
    VoiceConnectionStatus: { Ready: 'ready', Destroyed: 'destroyed' },
    AudioPlayerStatus: { Playing: 'playing', Idle: 'idle' },
    NoSubscriberBehavior: { Pause: 'pause' },
    EndBehaviorType: { Manual: 0, AfterSilence: 1 },
    StreamType: { Raw: 'raw' },
    joinVoiceChannel(o) {
      log.joins = [o]
      o.adapterCreator({ onVoiceServerUpdate() {}, onVoiceStateUpdate() {}, destroy() {} })
      return (log.conn = Object.assign(new EventEmitter(), {
        destroy() {
          this.emit('stateChange', {}, { status: 'destroyed' })
        },
        subscribe() {},
        receiver: {
          speaking: new EventEmitter(),
          subscribe: (uid, o2) => {
            log.subs.push(o2.end.behavior)
            log.stream = new PassThrough()
            return log.stream
          },
        },
      }))
    },
    entersState: async (x) => x,
    createAudioPlayer: () => (log.player = { state: { status: 'idle' }, play: (r) => log.plays.push(r), stop: () => log.stops++ }),
    createAudioResource: (stream, opts) => ({ stream, opts }),
    prism: { opus: { Decoder: class extends PassThrough {} } },
  }
  sockets.length = 0
  const spokenTts = []
  const asked = []
  const v = createVoice({
    sendGateway: () => true,
    botId: () => 'bot',
    ownerId: () => OWNER,
    ask: async (t) => (asked.push(t), 'תשובת הלפר'),
    speakMp3: async (t) => (spokenTts.push(t), Buffer.from('mp3')),
    transcribe: async () => 'מוקלט',
    rest: async () => ({}),
    load: async () => lib,
    checkEvery: 100000,
    sts: { apiKey: 'gk', WebSocketImpl: FakeSocket },
  })
  v.onGuildCreate({ id: 'g', name: 's', channels: [{ id: 'vc', name: 'v', type: 2 }], voice_states: [{ user_id: OWNER, channel_id: 'vc' }] })
  await v.call({})
  ok(v.status().gemini, 'the call talks with Gemini Live')
  await until(() => sockets.length === 1)
  const gs = sockets[0]
  gs.onopen()
  gs.msg({ setupComplete: {} })
  await until(() => gs.sent.some((m) => m.realtimeInput?.text))
  eq(spokenTts, [], 'Gemini says hello itself, not the TTS voice')
  log.conn.receiver.speaking.emit('start', OWNER)
  eq(log.subs, [0], 'one open stream of his voice')
  for (const f of frames(5, 0.2)) log.stream.write(f)
  ok(await until(() => gs.sent.filter((m) => m.realtimeInput?.audio).length >= 1), 'his voice reaches Gemini')
  gs.msg({ toolCall: { functionCalls: [{ id: 't', name: 'ask_helper', args: { request: 'תזכיר לי מחר' } }] } })
  await until(() => asked.length === 1)
  eq(asked, ['תזכיר לי מחר'], "Helper does the work, through Helper's usual answer")
  gs.msg({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(960).toString('base64') } }] } } })
  eq(log.plays.length, 1, "Gemini's voice is played")
  eq(log.plays[0].opts.inputType, 'raw', 'as raw 48 kHz PCM')
  const chunks = []
  log.plays[0].stream.on('data', (d) => chunks.push(d))
  gs.msg({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(960).toString('base64') } }] } } })
  await wait(10)
  eq(log.plays.length, 1, 'one playback per answer')
  eq(Buffer.concat(chunks).length, 3840 * 2, 'each 24 kHz mono chunk is played as 48 kHz stereo')
  gs.msg({ serverContent: { interrupted: true } })
  eq(log.stops, 1, 'he talked over it: stops at once')
  gs.msg({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(96).toString('base64') } }] } } })
  eq(log.plays.length, 2, 'the next answer plays again')
  // A packet that could not be decrypted broke his stream: the bot listens again at once, without a new "speaking".
  const subsBefore = log.subs.length
  log.stream.destroy(new Error('Failed to decrypt: DecryptionFailed(UnencryptedWhenPassthroughDisabled)'))
  ok(await until(() => log.subs.length === subsBefore + 1, 1500), 'listens again after a broken stream')
  ok(log.joins?.[0]?.decryptionFailureTolerance >= 100, "tolerates a burst of undecryptable packets at call start")
  // Someone joins the room: not Gemini Live any more; his next words go the usual way.
  v.onVoiceStateUpdate({ guild_id: 'g', user_id: '77', channel_id: 'vc' })
  ok(!v.status().gemini, 'not with someone else in the room')
  log.stream.write(frames(1, 0.2)[0])
  await wait(20)
  log.conn.receiver.speaking.emit('start', OWNER)
  eq(log.subs.at(-1), 1, 'the usual recorded way (Helper only when called by name)')
  v.onVoiceStateUpdate({ guild_id: 'g', user_id: '77', channel_id: null })
  ok(v.status().gemini, 'alone again: Gemini Live again')
  ok(v.hangup() && !v.connected())
  ok(gs.closed, 'the Gemini session is closed on hangup')
}

// ---------- 6c. Gemini sends binary frames: a Blob or an ArrayBuffer is read like text ----------
{
  const { createGeminiCall, frameText } = await import('./discord-sts.js')
  const { createLiveEar } = await import('./discord-live.js')
  ok(frameText('{"a":1}') === '{"a":1}' && frameText(new TextEncoder().encode('{"b":2}').buffer) === '{"b":2}' && frameText(Buffer.from('{"c":3}')) === '{"c":3}', 'frame text from a string, an ArrayBuffer and a Buffer')
  // Node's WebSocket gives binary frames as a Blob unless binaryType is set; Gemini sends its JSON that way.
  class BinarySocket extends FakeSocket {
    msg(m) {
      const bytes = new TextEncoder().encode(JSON.stringify(m))
      this.onmessage?.({ data: this.binaryType === 'arraybuffer' ? bytes.buffer : new Blob([bytes]) })
    }
  }
  for (const asBlob of [false, true]) {
    sockets.length = 0
    const audio = []
    const fatal = []
    const g = createGeminiCall({ apiKey: 'k', askHelper: async () => 'x', onAudio: (b) => audio.push(b), onFatal: (w) => fatal.push(w), WebSocketImpl: BinarySocket, tickMs: 10 })
    g.say('שלום')
    await until(() => sockets.length === 1)
    const s = sockets[0]
    ok(s.binaryType === 'arraybuffer', 'binary frames are asked for as an ArrayBuffer')
    if (asBlob) s.binaryType = 'blob'
    s.onopen()
    s.msg({ setupComplete: {} })
    ok(await until(() => s.sent.some((m) => m.realtimeInput?.text === 'שלום')), `${asBlob ? 'a Blob' : 'an ArrayBuffer'}: the setup answer is read and the greeting goes out`)
    s.msg({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(480).toString('base64') } }] } } })
    ok(await until(() => audio.length === 1), `${asBlob ? 'a Blob' : 'an ArrayBuffer'}: Gemini's voice is played`)
    eq(fatal, [], 'nothing failed')
    g.stop()
  }
  // No answer to the setup: the call is not left silent, it goes the usual way.
  {
    const { stsConfig } = await import('./discord-sts.js')
    sockets.length = 0
    const fatal = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, ms >= 10000 ? 20 : ms, ...a)
    const g = createGeminiCall({ apiKey: 'k', askHelper: async () => 'x', onFatal: (w) => fatal.push(w), WebSocketImpl: FakeSocket, cfg: stsConfig(), tickMs: 10 })
    g.say('שלום')
    await until(() => sockets.length === 1)
    sockets[0].onopen()
    globalThis.setTimeout = realSetTimeout
    ok(await until(() => fatal.length === 1) && g.dead, 'no setup answer: Gemini is given up for this call')
  }
  // The Gemini live ear (DISCORD_LIVE_PROVIDER=gemini) reads binary frames too.
  {
    process.env.DISCORD_LIVE_PROVIDER = 'gemini'
    sockets.length = 0
    const commits = []
    const ear = createLiveEar({ getToken: async () => 'k', onCommit: (t) => commits.push(t), WebSocketImpl: BinarySocket, tickMs: 10 })
    ear.feed(Buffer.alloc(640, 1))
    await until(() => sockets.length === 1)
    const s = sockets[0]
    s.onopen?.()
    s.msg({ setupComplete: {} })
    s.msg({ serverContent: { inputTranscription: { text: 'מה השעה' } } })
    ok(await until(() => commits.includes('מה השעה')), 'the Gemini ear hears through binary frames')
    ear.stop?.()
    delete process.env.DISCORD_LIVE_PROVIDER
  }
}

// ---------- 7. without DISCORD_LIVE the call is exactly as before ----------
{
  const log = { subs: [] }
  const lib = {
    VoiceConnectionStatus: { Ready: 'ready', Destroyed: 'destroyed' },
    AudioPlayerStatus: { Playing: 'playing', Idle: 'idle' },
    NoSubscriberBehavior: { Pause: 'pause' },
    EndBehaviorType: { Manual: 0, AfterSilence: 1 },
    joinVoiceChannel(o) {
      o.adapterCreator({ onVoiceServerUpdate() {}, onVoiceStateUpdate() {}, destroy() {} })
      return (log.conn = Object.assign(new EventEmitter(), {
        destroy() {},
        subscribe() {},
        receiver: { speaking: new EventEmitter(), subscribe: (uid, o2) => (log.subs.push(o2.end.behavior), new PassThrough()) },
      }))
    },
    entersState: async (x) => x,
    createAudioPlayer: () => ({ state: { status: 'idle' }, play() {}, stop() {} }),
    createAudioResource: (stream) => ({ stream }),
    prism: { opus: { Decoder: class extends PassThrough {} } },
  }
  sockets.length = 0
  const v = createVoice({ sendGateway: () => true, botId: () => 'bot', ownerId: () => '42', ask: async () => '', speakMp3: async () => null, transcribe: async () => '', rest: async () => ({}), load: async () => lib, checkEvery: 100000 })
  v.onGuildCreate({ id: 'g', name: 's', channels: [{ id: 'vc', name: 'v', type: 2 }], voice_states: [{ user_id: '42', channel_id: 'vc' }] })
  await v.call({})
  ok(!v.status().live, 'not live')
  log.conn.receiver.speaking.emit('start', '42')
  eq(log.subs, [1], 'records each sentence, as before')
  eq(sockets.length, 0, 'no live stream is ever opened')
  v.hangup()
}

console.log(`discord live selftest: ${passed} passed`)
process.exit(0)

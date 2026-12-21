// Voice calls with HELPER on Discord. /call puts the bot in the owner's voice channel (or opens a private call room
// for the two of them), listens to the owner only, turns his speech into text, asks Helper, and answers aloud.
//
// Privacy: the bot hears everyone in the room, but only the owner's audio is ever decoded or sent for
// transcription. Nothing from a call is written to any channel.
//
// The audio stack is @discordjs/voice (which also handles Discord's end-to-end voice encryption, DAVE) with
// opusscript and ffmpeg. It is loaded only when a call starts; without it, everything else still works.
import { PassThrough, Readable, Transform } from 'node:stream'
import { writeFile } from 'node:fs/promises'
import { createLiveEar, createDownsampler, speechPieces } from './discord-live.js'
import { createGeminiCall, createUpsampler } from './discord-sts.js'
import { wakeGate, wakeWindowMs } from './voice-wake.js'

const ROOM_NAME = '📞 שיחה עם הלפר'
const MAX_UTTERANCE_S = 30
const MIN_UTTERANCE_S = 0.5
// Discord says "speaking" on any sound from the mic: a key press, a breath, a chair. Real speech is louder than
// SPEECH_LEVEL (RMS) for a while. Helper is interrupted only after BARGE_IN_FRAMES loud 20 ms frames (0.5 s), and an
// utterance with fewer than MIN_SPEECH_FRAMES loud frames (0.3 s) is not sent for transcription at all.
export const SPEECH_LEVEL = 0.02
export const BARGE_IN_FRAMES = 25
export const MIN_SPEECH_FRAMES = 15
// A pause this long ends the sentence. Shorter pauses (thinking mid-sentence) stay in the same utterance.
const END_SILENCE_MS = 1200
// Live listening (DISCORD_LIVE=on, src/discord-live.js): after the model closes a turn, a moment to see whether he
// goes on talking, so "תגיד לי... מה השעה" is one question, not two.
const LIVE_GRACE_MS = 300
// In live listening, packets further apart than this are separate bursts of sound (for the barge-in count).
const BURST_GAP_MS = 300
const DECRYPT_TOLERANCE = 500
// After his open stream broke (a packet it could not decrypt), listen again this soon, without waiting for Discord to
// say he started talking again.
const RESUBSCRIBE_MS = 300

// What speech-to-text writes for a sound that is not words: "[צליל של מקלדת]", "(רעש)", "♪". Not a turn.
export function isRealSpeech(text) {
  const words = String(text || '').replace(/\[[^\]]*\]|\([^)]*\)|<[^>]*>|[♪*]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, '')
  return words.length >= 2
}
const ALONE_CHECKS = 4 // x 30 s: the bot leaves after two minutes without the owner in the room
const P = { VIEW: 1n << 10n, CONNECT: 1n << 20n, SPEAK: 1n << 21n, VAD: 1n << 25n, STREAM: 1n << 9n, SEND: 1n << 11n, HISTORY: 1n << 16n }

// A DAVE (end-to-end) frame that was not decrypted still ends with the protocol's 0xFAFA marker. Fed to the Opus
// decoder it turns into loud noise, which is exactly what Whisper then "hears". Such frames are dropped and counted.
export const isDaveFrame = (b) => Buffer.isBuffer(b) && b.length > 2 && b[b.length - 1] === 0xfa && b[b.length - 2] === 0xfa

// Loudness of 16-bit PCM, 0..1 (root mean square). Tells silence, speech and noise apart in the log.
export function rms(pcm) {
  const n = Math.floor(pcm.length / 2)
  if (!n) return 0
  let sum = 0
  for (let k = 0; k < n; k += 2) {
    const x = pcm.readInt16LE(k * 2) / 32768
    sum += x * x
  }
  return Math.sqrt(sum / Math.ceil(n / 2))
}

async function defaultLoad() {
  const voice = await import('@discordjs/voice')
  const prism = (await import('prism-media')).default
  return { ...voice, prism }
}

// 48 kHz stereo 16-bit PCM (what Discord's Opus decodes to) into a 16 kHz mono WAV, small enough to send fast.
// Averaging three samples is a crude low-pass before dropping two of them; plenty for speech recognition.
// DISCORD_CLEAN_AUDIO=off goes back to the plain conversion below. DISCORD_END_SILENCE_MS (500 to 4000) is how long a
// pause ends a sentence, for someone who pauses to think mid-sentence.
export const cleanAudioOn = () => String(process.env.DISCORD_CLEAN_AUDIO || '').toLowerCase() !== 'off'
export function endSilenceMs() {
  const n = Number(process.env.DISCORD_END_SILENCE_MS)
  return Number.isFinite(n) && n >= 500 && n <= 4000 ? n : END_SILENCE_MS
}

// A real low-pass before going from 48 kHz to 16 kHz: a 63-tap windowed-sinc filter at 7 kHz. Averaging three
// samples (below) lets the hiss of "ש", "ס", "צ" and the mic's noise above 8 kHz fold down into the speech band,
// which is part of why Discord calls were misheard more than WhatsApp voice notes.
export const TAPS = (() => {
  const N = 63
  const fc = 7000 / 48000
  const taps = []
  let sum = 0
  for (let i = 0; i < N; i++) {
    const m = i - (N - 1) / 2
    const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m)
    const win = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (N - 1))
    taps.push(sinc * win)
    sum += sinc * win
  }
  return taps.map((x) => x / sum)
})()

function wavOf(samples) {
  const out = Buffer.alloc(44 + samples.length * 2)
  for (let k = 0; k < samples.length; k++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[k] * 32767))), 44 + k * 2)
  out.write('RIFF', 0)
  out.writeUInt32LE(36 + samples.length * 2, 4)
  out.write('WAVE', 8)
  out.write('fmt ', 12)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(16000, 24)
  out.writeUInt32LE(32000, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(samples.length * 2, 40)
  return out
}

// What speech-to-text hears best: 16 kHz mono, filtered properly, the silence before and after cut (a quarter second
// kept on each side), and a quiet mic brought up to a normal level (at most 8 times louder, never quieter).
export function speechWav(pcm) {
  const frames = Math.floor(pcm.length / 4)
  const mono = new Float32Array(frames)
  for (let k = 0; k < frames; k++) mono[k] = (pcm.readInt16LE(k * 4) + pcm.readInt16LE(k * 4 + 2)) / 65536
  const n = Math.floor(frames / 3)
  const half = (TAPS.length - 1) / 2
  let out = new Float32Array(n)
  for (let k = 0; k < n; k++) {
    const c = k * 3
    let acc = 0
    for (let t = 0; t < TAPS.length; t++) {
      const i = c + t - half
      if (i >= 0 && i < frames) acc += TAPS[t] * mono[i]
    }
    out[k] = acc
  }
  // Trim: 20 ms windows, "speech" is louder than a tenth of the loudest window (and than a floor for hiss).
  const W = 320
  const levels = []
  for (let k = 0; k < n; k += W) {
    let e = 0
    const end = Math.min(n, k + W)
    for (let i = k; i < end; i++) e += out[i] * out[i]
    levels.push(Math.sqrt(e / Math.max(1, end - k)))
  }
  const top = Math.max(0, ...levels)
  const floor = Math.max(0.004, top * 0.1)
  const first = levels.findIndex((l) => l >= floor)
  if (first >= 0) {
    const last = levels.length - 1 - [...levels].reverse().findIndex((l) => l >= floor)
    const pad = 4000
    out = out.slice(Math.max(0, first * W - pad), Math.min(n, (last + 1) * W + pad))
  }
  let peak = 0
  for (const x of out) peak = Math.max(peak, Math.abs(x))
  if (peak > 0.003 && peak < 0.89) {
    const gain = Math.min(8, 0.89 / peak)
    for (let k = 0; k < out.length; k++) out[k] *= gain
  }
  return wavOf(out)
}

export function toWav16kMono(pcm) {
  const frames = Math.floor(pcm.length / 4)
  const n = Math.floor(frames / 3)
  const out = Buffer.alloc(44 + n * 2)
  for (let k = 0; k < n; k++) {
    let sum = 0
    for (let j = 0; j < 3; j++) {
      const at = (k * 3 + j) * 4
      sum += (pcm.readInt16LE(at) + pcm.readInt16LE(at + 2)) / 2
    }
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sum / 3))), 44 + k * 2)
  }
  out.write('RIFF', 0)
  out.writeUInt32LE(36 + n * 2, 4)
  out.write('WAVE', 8)
  out.write('fmt ', 12)
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20) // PCM
  out.writeUInt16LE(1, 22) // mono
  out.writeUInt32LE(16000, 24)
  out.writeUInt32LE(32000, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36)
  out.writeUInt32LE(n * 2, 40)
  return out
}

// live: null for the recorded way only, or { getToken, keyterms, WebSocketImpl?, cfg? } to listen live (discord-live.js).
// sts: null, or { apiKey, instructions?, WebSocketImpl?, cfg? } to talk straight with Gemini Live (discord-sts.js).
export function createVoice({ sendGateway, botId, ownerId, ask, speakMp3, transcribe, canHear = () => true, rest, state = {}, save = () => {}, log = () => {}, load = defaultLoad, checkEvery = 30000, debugWav = '', live = null, sts = null }) {
  const guilds = new Map() // id -> { id, name, channels: Map(id -> { name, type }), voice: Map(userId -> channelId) }
  const adapters = new Map()
  let lib = null
  let libError = ''
  let call = null // { guildId, channelId, conn, player, capturing, alone, timer }
  let turns = Promise.resolve()

  async function library() {
    if (lib) return lib
    try {
      lib = await load()
      libError = ''
      return lib
    } catch (e) {
      libError = 'ספריית הקול לא מותקנת (npm install)'
      throw new Error(libError)
    }
  }

  // ---------- what the gateway tells us ----------
  function onGuildCreate(d) {
    if (!d?.id || d.unavailable) return
    const g = { id: d.id, name: d.name || '', channels: new Map(), voice: new Map() }
    for (const c of d.channels || []) g.channels.set(c.id, { name: c.name, type: c.type })
    for (const v of d.voice_states || []) if (v.channel_id) g.voice.set(v.user_id, v.channel_id)
    guilds.set(d.id, g)
  }
  function onGuildDelete(d) {
    guilds.delete(d?.id)
    if (call?.guildId === d?.id) hangup()
  }
  function onChannel(d, gone = false) {
    const g = guilds.get(d?.guild_id)
    if (!g) return
    if (gone) g.channels.delete(d.id)
    else g.channels.set(d.id, { name: d.name, type: d.type })
  }
  function onVoiceStateUpdate(d) {
    const g = guilds.get(d.guild_id)
    if (g) {
      if (d.channel_id) g.voice.set(d.user_id, d.channel_id)
      else g.voice.delete(d.user_id)
    }
    if (d.user_id === botId()) adapters.get(d.guild_id)?.onVoiceStateUpdate(d)
    // Someone else joined the call room: what he says next is for them, so the follow-up window closes.
    if (call && d.guild_id === call.guildId && d.channel_id === call.channelId && d.user_id !== ownerId() && d.user_id !== botId()) call.wakeUntil = 0
    // The owner moved to another room in the same server: the call follows him.
    if (call && d.user_id === ownerId() && d.guild_id === call.guildId && d.channel_id && d.channel_id !== call.channelId) {
      join(d.guild_id, d.channel_id, { greet: false }).catch((e) => log(`voice follow: ${e.message}`))
    }
  }
  function onVoiceServerUpdate(d) {
    adapters.get(d.guild_id)?.onVoiceServerUpdate(d)
  }

  function adapterFor(guildId) {
    return (methods) => {
      adapters.set(guildId, methods)
      return {
        sendPayload: (payload) => sendGateway(payload),
        destroy: () => adapters.delete(guildId),
      }
    }
  }

  const ownerVoice = () => {
    const owner = ownerId()
    if (!owner) return null
    for (const g of guilds.values()) {
      const channelId = g.voice.get(owner)
      if (channelId) return { guildId: g.id, channelId }
    }
    return null
  }

  // ---------- the call ----------
  async function join(guildId, channelId, { greet = true } = {}) {
    const v = await library()
    if (call && call.guildId !== guildId) hangup()
    // A call often starts with packets that are not end-to-end encrypted yet (his client is still joining DAVE). The
    // library gives up on the stream after 36 such packets in a row; with a long open stream (live, Gemini) that meant
    // the bot heard nothing more. A higher tolerance rides out the start; packets it cannot read are still dropped.
    const conn = v.joinVoiceChannel({ guildId, channelId, adapterCreator: adapterFor(guildId), selfDeaf: false, selfMute: false, decryptionFailureTolerance: DECRYPT_TOLERANCE })
    try {
      await v.entersState(conn, v.VoiceConnectionStatus.Ready, 20000)
    } catch {
      conn.destroy()
      if (call?.conn === conn) call = null
      throw new Error('Discord לא אישר את החיבור לקול תוך 20 שניות (הרשאת Connect/Speak?)')
    }
    if (call?.conn === conn) {
      call.channelId = channelId
      return call
    }
    const player = v.createAudioPlayer({ behaviors: { noSubscriber: v.NoSubscriberBehavior.Pause } })
    conn.subscribe(player)
    call = { guildId, channelId, conn, player, capturing: false, alone: 0, timer: null }
    if (live && canHear()) startEar(call)
    if (sts) startSts(call, v)
    state.discordCallGuild = guildId
    save()
    conn.on('stateChange', (_, next) => {
      if (next.status === v.VoiceConnectionStatus.Destroyed && call?.conn === conn) cleanup()
      if (next.status === v.VoiceConnectionStatus.Disconnected) {
        // Moved or a network blip: give Discord five seconds to reconnect before calling it over.
        Promise.race([v.entersState(conn, v.VoiceConnectionStatus.Signalling, 5000), v.entersState(conn, v.VoiceConnectionStatus.Connecting, 5000)]).catch(() => conn.destroy())
      }
    })
    if (canHear()) conn.receiver.speaking.on('start', (userId) => onSpeaking(userId))
    let lastDebug = 0
    conn.on('debug', (m) => {
      if (!/dave|decrypt|transition|epoch/i.test(String(m)) || Date.now() - lastDebug < 2000) return
      lastDebug = Date.now()
      log(`voice debug: ${String(m).slice(0, 200)}`)
    })
    call.timer = setInterval(() => {
      if (!call) return
      const here = guilds.get(call.guildId)?.voice.get(ownerId()) === call.channelId
      call.alone = here ? 0 : call.alone + 1
      if (call.alone >= ALONE_CHECKS) {
        log('voice: the owner left, hanging up')
        hangup()
      }
    }, checkEvery)
    call.timer.unref?.()
    // With Gemini Live, Gemini says hello in its own voice (and the session is ready when he answers).
    if (greet && stsReady(call)) {
      call.stsGreet = true
      call.sts.say('השיחה בדיסקורד התחילה עכשיו. תגיד לו שלום קצר בעברית ותשאל מה הוא צריך.')
    }
    else if (greet) speak(canHear() ? 'היי, אני כאן. מה תרצה?' : 'היי, אני כאן. אני יכול לדבר, אבל עוד לא מוגדר לי זיהוי דיבור.').catch(() => {})
    log(`voice: joined ${channelId} (${stsReady(call) ? 'Gemini Live' : call.ear ? 'live listening' : 'recorded sentences'})`)
    return call
  }

  function cleanup() {
    if (!call) return
    clearInterval(call.timer)
    clearTimeout(call.grace)
    call.ear?.stop()
    call.sts?.stop()
    try {
      call.stsStream?.destroy?.()
    } catch {}
    try {
      call.liveStream?.destroy?.()
    } catch {}
    try {
      call.player.stop(true)
    } catch {}
    call = null
  }

  function hangup() {
    if (!call) return false
    const conn = call.conn
    cleanup()
    try {
      conn.destroy()
    } catch {}
    return true
  }

  // ---------- live listening (DISCORD_LIVE=on) ----------
  function startEar(here) {
    here.lastReply = ''
    here.pending = ''
    here.turnSeq = 0
    here.ear = createLiveEar({
      getToken: live.getToken,
      keyterms: live.keyterms || (() => []),
      previousText: () => here.lastReply,
      WebSocketImpl: live.WebSocketImpl,
      cfg: live.cfg,
      log,
      onPartial: (text) => {
        if (call !== here || !isRealSpeech(text)) return
        // He is talking: Helper stops, and a turn the model just closed waits for the rest of the sentence.
        if (here.player.state?.status === lib?.AudioPlayerStatus?.Playing) cut(here)
        if (here.grace) {
          clearTimeout(here.grace)
          here.grace = null
        }
      },
      onCommit: (text) => {
        if (call !== here) return
        log(`voice: understood (live) "${text.slice(0, 120)}"`)
        if (!isRealSpeech(text)) return
        here.pending = here.pending ? `${here.pending} ${text}` : text
        clearTimeout(here.grace)
        here.grace = setTimeout(() => {
          here.grace = null
          const said = here.pending
          here.pending = ''
          if (!said || call !== here) return
          const seq = ++here.turnSeq
          turns = turns.then(() => liveTurn(here, said, seq)).catch((e) => log(`voice turn: ${e.message}`))
        }, LIVE_GRACE_MS)
        here.grace.unref?.()
      },
      onFatal: (why) => {
        if (call !== here) return
        log(`voice: live listening stopped (${why}); back to recording each sentence`)
        try {
          here.liveStream?.destroy?.()
        } catch {}
        here.liveStream = null
      },
    })
    here.ear.warm()
  }

  function cut(here) {
    here.cut = true
    try {
      here.player.stop(true)
    } catch {}
  }

  // ---------- Gemini Live, speech to speech (DISCORD_STS=gemini) ----------
  // Only while he is alone with the bot: with someone else in the room, Helper answers only when called by name.
  const stsReady = (here) => Boolean(here?.sts && !here.sts.dead && othersInRoom() === 0)

  function startSts(here, v) {
    const up = createUpsampler()
    const endPlayback = (cutOff) => {
      const st = here.stsStream
      here.stsStream = null
      if (!st) return
      if (cutOff) {
        try {
          here.player.stop(true)
        } catch {}
        st.destroy()
      } else st.end()
    }
    here.sts = createGeminiCall({
      apiKey: sts.apiKey,
      askHelper: (request) => ask(request),
      instructions: sts.instructions,
      WebSocketImpl: sts.WebSocketImpl,
      cfg: sts.cfg,
      log,
      onAudio: (pcm) => {
        if (call !== here) return
        here.stsSpoke = true
        if (!here.stsStream) {
          up.reset()
          here.stsStream = new PassThrough()
          here.player.play(v.createAudioResource(here.stsStream, { inputType: v.StreamType?.Raw ?? 'raw' }))
        }
        here.stsStream.write(up.push(pcm))
      },
      onTurnEnd: () => endPlayback(false),
      onInterrupted: () => endPlayback(true),
      onHeard: (text) => log(`voice: understood (gemini) "${text.slice(0, 120)}"`),
      onSaid: (text) => {
        here.lastReply = text
        log(`voice: gemini said "${text.slice(0, 120)}"`)
      },
      onFatal: (why) => {
        if (call !== here) return
        log(`voice: Gemini Live stopped (${why}); back to the usual way`)
        endPlayback(true)
        // Gemini was to say hello and never spoke: the usual greeting, so the call does not start in silence.
        if (here.stsGreet && !here.stsSpoke) {
          here.stsGreet = false
          speak(canHear() ? 'היי, אני כאן. מה תרצה?' : 'היי, אני כאן. אני יכול לדבר, אבל עוד לא מוגדר לי זיהוי דיבור.').catch(() => {})
        }
        if (here.liveMode === 'sts') {
          try {
            here.liveStream?.destroy?.()
          } catch {}
          here.liveStream = null
        }
      },
    })
  }

  // One stream of his voice for as long as it lasts, fed as it arrives to Gemini Live (mode 'sts') or to the live ear.
  function liveListen(userId, mode = 'ear') {
    const v = lib
    const here = call
    if (here.liveStream) return
    const opus = here.conn.receiver.subscribe(userId, { end: { behavior: v.EndBehaviorType.Manual ?? v.EndBehaviorType.AfterSilence, duration: 60000 } })
    here.liveStream = opus
    here.liveMode = mode
    const decoder = new v.prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 })
    const down = createDownsampler(TAPS)
    let loud = 0
    let lastAt = 0
    decoder.on('data', (c) => {
      if (call !== here) return
      if (mode === 'sts') {
        // Someone joined: this stream ends, and his next words go the usual way (Helper only when called).
        if (!stsReady(here)) {
          try {
            opus.destroy?.()
          } catch {}
          return
        }
        return here.sts.feed(down.push(c))
      }
      if (!here.ear || here.ear.dead) return
      here.ear.feed(down.push(c))
      const t = Date.now()
      if (t - lastAt > BURST_GAP_MS) loud = 0
      lastAt = t
      if (rms(c) >= SPEECH_LEVEL) loud++
      if (loud === BARGE_IN_FRAMES && here.player.state?.status === v.AudioPlayerStatus.Playing) cut(here)
    })
    const stats = { packets: 0, dave: 0 }
    const filter = new Transform({
      objectMode: true,
      transform(packet, _enc, cb) {
        stats.packets++
        if (isDaveFrame(packet)) {
          stats.dave++
          return cb()
        }
        cb(null, packet)
      },
    })
    const ended = () => {
      if (here.liveStream === opus) here.liveStream = null
      if (stats.dave) log(`voice: ${stats.dave}/${stats.packets} packets were still end-to-end encrypted (DAVE) and were dropped`)
      if (!filter.writableEnded) {
        try {
          filter.end()
        } catch {}
      }
    }
    decoder.once('error', (e) => {
      log(`voice decode: ${e.message}`)
      ended()
      try {
        opus.destroy?.()
      } catch {}
    })
    opus.once?.('error', (e) => {
      log(`voice receive: ${e.message}`)
      ended()
      // Listen again at once, so one bad packet does not leave the call deaf until Discord says he speaks again.
      const t = setTimeout(() => {
        if (call === here && !here.liveStream && (mode === 'sts' ? stsReady(here) : here.ear && !here.ear.dead)) {
          log('voice: listening again after a broken stream')
          liveListen(userId, mode)
        }
      }, RESUBSCRIBE_MS)
      t.unref?.()
    })
    opus.once?.('close', ended)
    opus.once?.('end', ended)
    opus.pipe(filter).pipe(decoder)
  }

  // People in the call room besides him and the bot: with any, a sentence must call Helper by name (src/voice-wake.js).
  function othersInRoom() {
    if (!call) return 0
    const g = guilds.get(call.guildId)
    let n = 0
    for (const [uid, ch] of g?.voice || []) if (ch === call.channelId && uid !== botId() && uid !== ownerId()) n++
    return n
  }
  // The sentence after the wake check: null when it was not for Helper, '' when he only called it.
  function forHelper(here, text) {
    const gate = wakeGate(text, { others: othersInRoom(), until: here.wakeUntil || 0 })
    if (!gate.answer) {
      log('voice: someone else is in the room and Helper was not called by name; staying quiet')
      return null
    }
    return gate.text
  }
  const LISTENING = 'כן, אני מקשיב.'

  async function liveTurn(here, text, seq) {
    if (call !== here) return
    const said = forHelper(here, text)
    if (said === null) return
    const reply = said ? await ask(said) : LISTENING
    // He said more while Helper was thinking: that newer turn gets the answer; this one is not read out over him.
    if (call !== here || seq !== here.turnSeq || here.pending) return log('voice: a newer turn came in; skipping the older answer aloud')
    if (reply) {
      here.lastReply = String(reply)
      await speak(reply)
      if (call === here) here.wakeUntil = Date.now() + wakeWindowMs()
    }
  }

  function onSpeaking(userId) {
    // Only the owner is ever heard. Other people in the room are not decoded, recorded or transcribed.
    if (!call || userId !== ownerId()) return
    if (stsReady(call)) return liveListen(userId, 'sts')
    if (call.ear && !call.ear.dead) return liveListen(userId)
    if (call.capturing) return
    const v = lib
    const here = call
    here.capturing = true
    const opus = here.conn.receiver.subscribe(userId, { end: { behavior: v.EndBehaviorType.AfterSilence, duration: cleanAudioOn() ? endSilenceMs() : END_SILENCE_MS } })
    const decoder = new v.prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 })
    const chunks = []
    let size = 0
    const max = 48000 * 4 * MAX_UTTERANCE_S
    let loud = 0
    decoder.on('data', (c) => {
      if (size < max) {
        chunks.push(c)
        size += c.length
      }
      if (rms(c) >= SPEECH_LEVEL) loud++
      // He is really talking over Helper (not a click or a breath): Helper stops and listens.
      if (loud === BARGE_IN_FRAMES && here.player.state?.status === v.AudioPlayerStatus.Playing) here.player.stop(true)
    })
    let finished = false
    const done = () => {
      if (finished) return
      finished = true
      clearTimeout(guard)
      here.capturing = false
      const seconds = size / (48000 * 4)
      const st = here.stats || { packets: 0, dave: 0 }
      if (st.dave) log(`voice: ${st.dave}/${st.packets} packets were still end-to-end encrypted (DAVE) and were dropped`)
      if (seconds < MIN_UTTERANCE_S) return
      if (loud < MIN_SPEECH_FRAMES) return log(`voice: ignored ${seconds.toFixed(1)}s of quiet sound (no speech)`)
      const pcm = Buffer.concat(chunks)
      const wav = cleanAudioOn() ? speechWav(pcm) : toWav16kMono(pcm)
      const level = rms(pcm)
      log(`voice: heard ${seconds.toFixed(1)}s, ${st.packets} packets, level ${level.toFixed(3)}`)
      // The last utterance only, overwritten each time and inside the container: for checking what the bot heard.
      if (debugWav) writeFile(debugWav, wav).catch(() => {})
      turns = turns.then(() => turn(wav)).catch((e) => log(`voice turn: ${e.message}`))
    }
    decoder.once('end', done)
    decoder.once('error', (e) => {
      finished = true
      clearTimeout(guard)
      here.capturing = false
      log(`voice decode: ${e.message}`)
    })
    const stats = { packets: 0, dave: 0 }
    const filter = new Transform({
      objectMode: true,
      transform(packet, _enc, cb) {
        stats.packets++
        if (isDaveFrame(packet)) {
          stats.dave++
          return cb()
        }
        cb(null, packet)
      },
    })
    // A packet the receiver cannot read destroys its stream without ending the decoder. Before, that left the call
    // "capturing" forever, so nothing he said afterwards was heard until /call again. Now what was heard so far is
    // used, and the next sentence is heard as usual. A stream that never ends is cut at the limit.
    // Ending the filter (not the decoder) lets every packet already on its way reach the decoder first.
    const close = () => {
      if (!filter.writableEnded) {
        try {
          filter.end()
        } catch {}
      }
    }
    const guard = setTimeout(() => {
      log('voice: an utterance ran past the limit; using what was heard')
      try {
        opus.destroy?.()
      } catch {}
      close()
    }, (MAX_UTTERANCE_S + 5) * 1000)
    guard.unref?.()
    opus.once?.('error', (e) => {
      log(`voice receive: ${e.message}`)
      if (cleanAudioOn()) close()
    })
    if (cleanAudioOn()) opus.once?.('close', close)
    here.stats = stats
    opus.pipe(filter).pipe(decoder)
  }

  async function turn(wav) {
    if (!call) return
    let text = ''
    try {
      text = String((await transcribe(wav)) || '').trim()
    } catch (e) {
      log(`voice stt: ${e.message}`)
      return
    }
    log(`voice: understood "${text.slice(0, 120)}"`)
    if (!isRealSpeech(text)) return
    const here = call
    const said = forHelper(here, text)
    if (said === null) return
    const reply = said ? await ask(said) : LISTENING
    if (reply && call) {
      await speak(reply)
      if (call === here) here.wakeUntil = Date.now() + wakeWindowMs()
    }
  }

  async function speak(text) {
    if (!call) return false
    const v = await library()
    if (call.ear && !call.ear.dead) return speakInPieces(v, text)
    const mp3 = await speakMp3(text)
    if (!mp3 || !call) return false
    const player = call.player
    // MP3 goes through ffmpeg into Opus inside @discordjs/voice.
    player.play(v.createAudioResource(Readable.from([mp3])))
    try {
      await v.entersState(player, v.AudioPlayerStatus.Playing, 10000)
      await v.entersState(player, v.AudioPlayerStatus.Idle, 180000)
    } catch {}
    return true
  }

  // Live mode: the first sentence is said while the rest is still being made into sound, and he can cut in anywhere.
  async function speakInPieces(v, text) {
    const here = call
    here.cut = false
    const pieces = speechPieces(text)
    if (!pieces.length) return false
    const make = (t) => Promise.resolve().then(() => speakMp3(t)).catch(() => null)
    let next = make(pieces[0])
    for (let i = 0; i < pieces.length; i++) {
      const mp3 = await next
      next = i + 1 < pieces.length ? make(pieces[i + 1]) : null
      if (call !== here || here.cut) break
      if (!mp3) continue
      here.player.play(v.createAudioResource(Readable.from([mp3])))
      try {
        await v.entersState(here.player, v.AudioPlayerStatus.Playing, 10000)
        await v.entersState(here.player, v.AudioPlayerStatus.Idle, 180000)
      } catch {}
      if (here.cut) break
    }
    return true
  }

  // A private room only the owner and the bot can see, made once per server and reused.
  async function callRoom(guildId) {
    const g = guilds.get(guildId)
    for (const [id, c] of g?.channels || []) if (c.type === 2 && c.name === ROOM_NAME) return { channelId: id, created: false }
    const owner = ownerId()
    const made = await rest('POST', `/guilds/${guildId}/channels`, {
      name: ROOM_NAME,
      type: 2,
      permission_overwrites: [
        { id: guildId, type: 0, allow: '0', deny: String(P.VIEW | P.CONNECT) },
        { id: owner, type: 1, allow: String(P.VIEW | P.CONNECT | P.SPEAK | P.VAD | P.STREAM | P.SEND | P.HISTORY), deny: '0' },
        { id: botId(), type: 1, allow: String(P.VIEW | P.CONNECT | P.SPEAK | P.SEND), deny: '0' },
      ],
    }, 'Helper: private call room for the owner')
    g?.channels.set(made.id, { name: ROOM_NAME, type: 2 })
    return { channelId: made.id, created: true }
  }

  // /call: the given room, else where the owner is, else the private call room in this (or the last) server.
  async function startCall({ guildId = '', channelId = '' } = {}) {
    await library()
    let where = null
    if (channelId) {
      const g = [...guilds.values()].find((x) => x.channels.has(channelId))
      where = { guildId: g?.id || guildId, channelId, created: false }
    }
    if (!where) {
      const mine = ownerVoice()
      if (mine && (!guildId || mine.guildId === guildId)) where = { ...mine, created: false }
    }
    if (!where) {
      const target = guildId || (guilds.has(state.discordCallGuild) ? state.discordCallGuild : '') || (guilds.size === 1 ? [...guilds.keys()][0] : '')
      if (!target) throw new Error(guilds.size ? 'תיכנס לערוץ קול באחד השרתים, או תריץ /call מתוך השרת שבו רוצים לדבר' : 'אני לא נמצא באף שרת. צריך להזמין אותי לשרת קודם (/status)')
      where = { guildId: target, ...(await callRoom(target)) }
    }
    if (!where.guildId) throw new Error('לא מצאתי את השרת של הערוץ הזה')
    await join(where.guildId, where.channelId)
    return { ...where, listening: canHear(), reason: canHear() ? '' : 'עוד לא מוגדר זיהוי דיבור (STT_MODEL), אז כרגע אני רק מדבר.' }
  }

  return {
    onGuildCreate,
    onGuildDelete,
    onChannel,
    onVoiceStateUpdate,
    onVoiceServerUpdate,
    call: startCall,
    hangup,
    speak: (text) => speak(text),
    connected: () => Boolean(call),
    guilds: () => [...guilds.values()].map((g) => ({ id: g.id, name: g.name })),
    ownerVoice,
    status: () => ({ available: !libError, reason: libError, guildId: call?.guildId || '', channelId: call?.channelId || '', listening: Boolean(call) && canHear(), live: Boolean(call?.ear && !call.ear.dead), gemini: stsReady(call) }),
    _turn: turn,
    _speaking: onSpeaking,
  }
}

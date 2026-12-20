// Hearing Discord calls with the PC's Hebrew ear: whisper.cpp with ivrit.ai's Hebrew model on the home PC's graphics
// card (desktop/src/speech.js), the same one HELPER for Windows hears him with. About 0.2 s a sentence there; on the
// server's CPU the same model takes over ten seconds, so it runs on the PC and the audio goes over the home bridge.
//
// DISCORD_HEARING=pc turns it on (off by default: ElevenLabs as before). While the PC bridge is connected, a call is
// heard sentence by sentence (a pause of DISCORD_END_SILENCE_MS ends a turn) and each sentence is transcribed on the
// PC. When the PC is off, or it fails or is slow on a sentence, that sentence goes to the usual cloud transcription,
// and a call that starts with the PC off listens live with ElevenLabs (DISCORD_LIVE=on) as before.
//
// Privacy: only the owner's audio is sent, as before, and to his own PC over the sealed bridge.
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

export const pcHearingOn = (env = process.env) => /^(pc|ivrit|on)$/i.test(String(env.DISCORD_HEARING || '').trim())

// A sentence the PC has not answered by then goes to the cloud (the first one also loads the model, about 2 s).
export const PC_HEARING_TIMEOUT_MS = 12000

// Cloud side: transcribe(wav) on the PC when the bridge is up, else (or on any failure) with fallback(wav).
export function pcTranscriber({ remoteCall, connected, fallback, prompt = () => '', log = () => {}, timeoutMs = PC_HEARING_TIMEOUT_MS }) {
  return async (wav) => {
    if (connected()) {
      try {
        const res = await remoteCall('hearHebrew', [{ wav, prompt: String(prompt() || '') }], { timeoutMs })
        return String(res?.text || '').trim()
      } catch (e) {
        log(`voice: PC hearing failed (${String(e.message || e).slice(0, 120)}); this sentence goes to the cloud`)
      }
    }
    return fallback(wav)
  }
}

// PC side (the home bridge process): the handler the cloud calls. Silence and noise never reach Whisper (it makes
// up subtitle credits over them), and its usual inventions are dropped (speech.js clean).
export function pcHearHandler({ speech = loadSpeech(), root = desktopRoot() } = {}) {
  return async (body) => {
    const wav = body?.wav
    if (!Buffer.isBuffer(wav) || wav.length < 44) throw new Error('no audio')
    if (!speech.available(root)) throw new Error('the Hebrew speech engine is not installed on this PC (desktop/vendor)')
    if (!speech.hasSpeech(wav)) return { text: '' }
    const text = await speech.transcribe(root, wav, String(body?.prompt || ''), { snapWords: false })
    return { text: String(text || '').trim() }
  }
}

function desktopRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop')
}

function loadSpeech() {
  return createRequire(import.meta.url)('../desktop/src/speech.js')
}

// "הלפר" from across the room and the better voice, without a microphone, a graphics card or the network.
// Run: node test/wake-check.js
'use strict'
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const wake = require('../src/wake')
const speech = require('../src/speech')

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed++ } catch (e) { failed++; console.log('FAIL', name, '-', e.message) }
}

/** A 16 kHz mono WAV: quiet room noise, with a voice-like tone of the given loudness in the middle. */
function wav(voiceLevel, noise = 0.001, seconds = 1.5) {
  const n = Math.floor(16000 * seconds)
  const out = Buffer.alloc(44 + n * 2)
  out.write('RIFF', 0); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8)
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(16000, 24)
  out.writeUInt32LE(32000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40)
  let seed = 7
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5 }
  for (let i = 0; i < n; i++) {
    const inVoice = i > n * 0.3 && i < n * 0.7
    const v = rnd() * noise * 3.4 + (inVoice ? voiceLevel * 1.41 * Math.sin(i * 2 * Math.PI * 180 / 16000) : 0)
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2)
  }
  return out
}

;(async () => {
  // The name, as the speech model writes it.
  await check('name alone', () => assert.deepStrictEqual(wake.matchWake('הלפר'), { rest: '' }))
  await check('name with comma', () => assert.deepStrictEqual(wake.matchWake('הלפר, תפתח את כרום'), { rest: 'תפתח את כרום' }))
  await check('hey + name', () => assert.deepStrictEqual(wake.matchWake('היי הלפר מה השעה?'), { rest: 'מה השעה?' }))
  await check('english', () => assert.deepStrictEqual(wake.matchWake('Helper, תנגן שיר'), { rest: 'תנגן שיר' }))
  await check('split name', () => assert.deepStrictEqual(wake.matchWake('הל פר תעצור'), { rest: 'תעצור' }))
  await check('one letter off', () => assert.ok(wake.matchWake('הלפרר תדליק אור')))
  await check('alef spelling', () => assert.ok(wake.matchWake('האלפר!')))
  await check('extra name', () => assert.deepStrictEqual(wake.matchWake("ג'רוויס תפתח", ["ג'רוויס"]), { rest: 'תפתח' }))
  // Ordinary talk in the room is not a call.
  await check('talk', () => assert.strictEqual(wake.matchWake('אמרתי לו שהלפר לא עובד'), null))
  await check('name in the middle', () => assert.strictEqual(wake.matchWake('תגיד להלפר לפתוח'), null))
  await check('near word', () => assert.strictEqual(wake.matchWake('הלכתי הביתה'), null))
  await check('empty', () => assert.strictEqual(wake.matchWake(''), null))
  await check('tv subtitles', () => assert.strictEqual(wake.matchWake('תודה רבה'), null))
  await check('short word not snapped', () => assert.strictEqual(wake.matchWake('הלך'), null))
  await check('filler is not an ask', () => assert.strictEqual(wake.hasAsk('אה'), false))
  await check('an ask', () => assert.strictEqual(wake.hasAsk('תפתח את כרום'), true))

  // Across the room: a quiet voice counts in far mode, not in the usual one; silence never does.
  await check('far voice heard', () => assert.strictEqual(speech.hasSpeech(wav(0.007), { far: true }), true))
  await check('far voice not near', () => assert.strictEqual(speech.hasSpeech(wav(0.007)), false))
  await check('far silence', () => assert.strictEqual(speech.hasSpeech(wav(0, 0.002), { far: true }), false))
  await check('far hiss', () => assert.strictEqual(speech.hasSpeech(wav(0, 0.006), { far: true }), false))
  await check('near voice still', () => assert.strictEqual(speech.hasSpeech(wav(0.05)), true))

  // The Google voice: the request it makes (key in a header, never in the address), the cache, and a failure.
  process.env.GOOGLE_TTS_API_KEY = 'test-key'
  process.env.GOOGLE_TTS_VOICE = 'he-IL-Chirp3-HD-Aoede'
  const voice = require('../src/voice')
  const text = 'שלום, זה מבחן ' + Date.now()
  let sent = null
  const fakeMp3 = Buffer.alloc(2000, 7)
  const okFetch = async (url, init) => { sent = { url, init }; return { ok: true, json: async () => ({ audioContent: fakeMp3.toString('base64') }) } }
  await check('google voice', async () => {
    const mp3 = await voice.google(text, { fetch: okFetch })
    assert.ok(mp3 && mp3.equals(fakeMp3))
    assert.strictEqual(sent.url, 'https://texttospeech.googleapis.com/v1/text:synthesize')
    assert.ok(!/key/i.test(sent.url))
    assert.strictEqual(sent.init.headers['X-Goog-Api-Key'], 'test-key')
    const body = JSON.parse(sent.init.body)
    assert.strictEqual(body.voice.name, 'he-IL-Chirp3-HD-Aoede')
    assert.strictEqual(body.voice.languageCode, 'he-IL')
    assert.strictEqual(body.input.text, text)
  })
  await check('google cached', async () => {
    let called = false
    const mp3 = await voice.google(text, { fetch: async () => { called = true; throw new Error('no') } })
    assert.ok(mp3 && mp3.equals(fakeMp3)); assert.strictEqual(called, false)
  })
  await check('google refused', async () => {
    const mp3 = await voice.google(text + ' x', { fetch: async () => ({ ok: false, status: 403 }) })
    assert.strictEqual(mp3, null)
  })
  await check('google without key', async () => {
    delete process.env.GOOGLE_TTS_API_KEY
    let called = false
    const mp3 = await voice.google(text + ' y', { fetch: async () => { called = true; return okFetch() } })
    if (require('../src/config').googleTtsApiKey) return   // this PC's own .env has a key: nothing to prove here
    assert.strictEqual(mp3, null); assert.strictEqual(called, false)
  })
  // Clean the test's cache files.
  try { for (const f of fs.readdirSync(path.join(os.tmpdir(), 'helper-voice-cache'))) if (fs.statSync(path.join(os.tmpdir(), 'helper-voice-cache', f)).size === 2000) fs.unlinkSync(path.join(os.tmpdir(), 'helper-voice-cache', f)) } catch { }

  console.log(`wake-check: ${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()

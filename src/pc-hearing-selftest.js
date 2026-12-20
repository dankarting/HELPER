// Offline checks for hearing Discord calls with the PC's Hebrew Whisper (src/pc-hearing.js). No bridge, no Whisper:
// stand-ins for both. With the real engine on the PC: node src/pc-hearing-selftest.js path\to\clip.wav
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pcHearingOn, pcTranscriber, pcHearHandler } from './pc-hearing.js'
import { pack, unpack } from './pc-bridge.js'

let passed = 0
const ok = (c, m) => (assert.ok(c, m), passed++)
const eq = (a, b, m) => (assert.deepEqual(a, b, m), passed++)

// ---------- the switch ----------
eq(pcHearingOn({}), false, 'off by default')
eq(pcHearingOn({ DISCORD_HEARING: 'pc' }), true, 'pc turns it on')
eq(pcHearingOn({ DISCORD_HEARING: ' PC ' }), true, 'case and spaces do not matter')
eq(pcHearingOn({ DISCORD_HEARING: 'eleven' }), false, 'any other value leaves ElevenLabs')

// ---------- cloud side ----------
const wav = Buffer.alloc(44 + 3200, 1)
{
  const calls = []
  const cloud = []
  const t = pcTranscriber({ remoteCall: async (name, args, opts) => (calls.push({ name, args, opts }), { text: ' שלום הלפר ' }), connected: () => true, fallback: async () => (cloud.push(1), 'ענן'), prompt: () => 'רמז' })
  eq(await t(wav), 'שלום הלפר', 'the PC hears it when the bridge is up')
  eq(calls[0].name, 'hearHebrew', 'calls the PC handler')
  ok(calls[0].args[0].wav === wav && calls[0].args[0].prompt === 'רמז', 'sends the audio and the hint')
  ok(calls[0].opts.timeoutMs > 0 && calls[0].opts.timeoutMs <= 15000, 'a short wait, not the default minute')
  eq(cloud.length, 0, 'the cloud is not asked as well')
}
{
  const logs = []
  const t = pcTranscriber({ remoteCall: async () => { throw new Error('timeout') }, connected: () => true, fallback: async () => 'ענן', log: (m) => logs.push(m) })
  eq(await t(wav), 'ענן', 'a PC failure falls back to the cloud for that sentence')
  ok(/PC hearing failed/.test(logs[0]), 'and says so in the log')
}
{
  let asked = false
  const t = pcTranscriber({ remoteCall: async () => (asked = true), connected: () => false, fallback: async () => 'ענן' })
  eq(await t(wav), 'ענן', 'PC off: the cloud hears it')
  eq(asked, false, 'nothing is sent to a PC that is not there')
}
{
  const t = pcTranscriber({ remoteCall: async () => ({ text: '' }), connected: () => true, fallback: async () => 'ענן' })
  eq(await t(wav), '', 'silence heard on the PC stays silence (not sent again to the cloud)')
}

// ---------- the audio survives the bridge ----------
{
  const back = unpack(JSON.parse(JSON.stringify(pack([{ wav, prompt: 'x' }]))))
  ok(Buffer.isBuffer(back[0].wav) && back[0].wav.equals(wav), 'the WAV crosses the bridge as bytes')
}

// ---------- PC side ----------
const fakeSpeech = (over = {}) => {
  const seen = []
  return { seen, available: () => true, hasSpeech: () => true, transcribe: async (root, w, prompt, opts) => (seen.push({ root, prompt, opts }), ' טקסט '), ...over }
}
{
  const s = fakeSpeech()
  const h = pcHearHandler({ speech: s, root: 'R' })
  eq(await h({ wav, prompt: 'רמז' }), { text: 'טקסט' }, 'transcribes on the PC')
  eq(s.seen[0], { root: 'R', prompt: 'רמז', opts: { snapWords: false } }, 'conversation is not snapped to command words')
}
eq(await pcHearHandler({ speech: fakeSpeech({ hasSpeech: () => false, transcribe: async () => 'כתוביות' }), root: 'R' })({ wav }), { text: '' }, 'silence never reaches Whisper')
await assert.rejects(pcHearHandler({ speech: fakeSpeech({ available: () => false }), root: 'R' })({ wav }), /not installed/)
passed++
await assert.rejects(pcHearHandler({ speech: fakeSpeech(), root: 'R' })({ wav: 'nope' }), /no audio/)
passed++

// ---------- optional: the real engine on this PC ----------
const clip = process.argv[2]
if (clip) {
  const h = pcHearHandler()
  const t0 = Date.now()
  const a = await h({ wav: fs.readFileSync(clip), prompt: 'שיחה בעברית עם העוזר האישי הלפר.' })
  const t1 = Date.now()
  const b = await h({ wav: fs.readFileSync(clip), prompt: 'שיחה בעברית עם העוזר האישי הלפר.' })
  console.log(`real engine: "${a.text}" (${t1 - t0} ms, then ${Date.now() - t1} ms)`)
  ok(a.text === b.text, 'the real engine answers the same twice')
}

console.log(`pc hearing selftest: ${passed} passed`)
process.exit(0)

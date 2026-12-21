// node src/hearing-selftest.js
// Hearing him right: Hebrew hint, his names for Whisper, cleaning what models invent, unsure parts, corrections.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-hearing-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })
delete process.env.HEARING_BOOST
delete process.env.STT_LANGUAGE

const { state } = await import('./store.js')
const { config } = await import('./config.js')
const h = await import('./hearing.js')
const { prepare, transcribeAudio, listenForTest } = await import('./media.js')

let passed = 0
let failed = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL ', name)))

// 1. Hebrew by default; auto and the off switch drop the hint.
ok(h.sttLanguage() === 'he', 'Hebrew hint by default')
process.env.STT_LANGUAGE = 'auto'
ok(h.sttLanguage() === '', 'STT_LANGUAGE=auto drops the hint')
delete process.env.STT_LANGUAGE

// 2. The word list: corrections first, then his name and Helper's, then the people he talked about most recently.
state.entities = [
  { name: 'תומאס', aliases: ['טום'], lastUsed: 100 },
  { name: 'דן קארטינג', aliases: [], lastUsed: 900 },
]
state.hearing = { fixes: [] }
let terms = h.vocabulary({ owner: 'נאור' })
ok(terms[0] === 'נאור' && terms[1] === 'הלפר', 'his name and Helper first')
ok(terms.indexOf('דן קארטינג') < terms.indexOf('תומאס') && terms.includes('טום'), 'recent people first, aliases kept')
const prompt = h.hearingPrompt({ owner: 'נאור' })
ok(prompt.includes('נאור') && prompt.includes('דן קארטינג') && prompt.length <= 220, 'prompt names them and stays short')
state.entities = Array.from({ length: 80 }, (_, i) => ({ name: `שם ארוך מספר ${i}`, lastUsed: i }))
ok(h.hearingPrompt({ owner: 'נאור' }).length <= 220, 'many names still fit Whisper')

// 3. What models invent: subtitle credits, a loop, its own prompt.
ok(h.cleanHeard('תזכיר לי לקנות חלב. תרגום וכתוביות על ידי רונית') === 'תזכיר לי לקנות חלב.', 'subtitle credit dropped')
ok(h.cleanHeard('תודה רבה לצפייה') === '', 'credit-only transcript is empty')
ok(h.cleanHeard('תודה רבה, זה עזר לי') === 'תודה רבה, זה עזר לי', 'a real thanks stays')
ok(h.cleanHeard('כן כן כן כן כן כן כן כן כן אני בדרך') === 'כן אני בדרך', 'a loop is kept once')
ok(h.cleanHeard('תבדוק את הטיסה שלי לאילת מחר') === 'תבדוק את הטיסה שלי לאילת מחר', 'a normal sentence is untouched')
ok(h.cleanHeard('הודעה קולית בעברית מנאור להלפר. שמות: נאור, הלפר.') === '', 'its own prompt written back is dropped')

// 4. Whisper's sureness: silence dropped, unsure parts named.
const seg = h.readSegments([
  { text: ' תזכיר לי מחר', avg_logprob: -0.3, no_speech_prob: 0.01, compression_ratio: 1.2 },
  { text: ' להתקשר לאיציק', avg_logprob: -1.3, no_speech_prob: 0.05, compression_ratio: 1.1 },
  { text: ' תודה רבה', avg_logprob: -1.2, no_speech_prob: 0.9, compression_ratio: 1 },
])
ok(seg.text === 'תזכיר לי מחר להתקשר לאיציק', 'silent piece dropped')
ok(seg.unclear.length === 1 && seg.unclear[0] === 'להתקשר לאיציק', 'unsure piece named')

// 5. Corrections: kept, shown when the same word comes again, removable.
h.addFix('נהור', 'נאור', 1)
ok(state.hearing.fixes.length === 1, 'fix kept')
h.addFix('נהור', 'נאור', 2)
ok(state.hearing.fixes.length === 1, 'same fix not doubled')
ok(h.vocabulary({ owner: '' })[0] === 'נאור', 'a corrected word leads the word list')
const notes = h.heardNotes('תשלח לנהור הודעה', { unclear: ['הודעה'] })
ok(notes.includes('"נאור"') && notes.includes('לא היה ברור') && notes.includes('שאל'), 'notes name the fix and the unsure part')
ok(h.heardNotes('מה שלומך', { unclear: [] }) === '', 'nothing to say, no note')
let threw = false
try { h.addFix('א', '') } catch { threw = true }
ok(threw, 'a fix needs both words')
ok(h.removeFix('נהור') && state.hearing.fixes.length === 0, 'fix removed')

// 6. The voice note path end to end: Hebrew and names sent to Whisper, verbose answer read, notes added.
config.voice.sttModel = 'whisper-large-v3-turbo'
config.voice.baseUrl = 'http://fake.invalid'
config.voice.apiKey = 'k'
state.entities = [{ name: 'איציק', lastUsed: 5 }]
let sent = null
globalThis.fetch = async (url, init) => {
  sent = Object.fromEntries([...init.body.entries()].filter(([k]) => k !== 'file'))
  return new Response(JSON.stringify({ text: 'x', segments: [
    { text: ' תתקשר לאיציק', avg_logprob: -0.2, no_speech_prob: 0.01 },
    { text: ' בשמונה ורבע', avg_logprob: -1.4, no_speech_prob: 0.02 },
  ] }), { status: 200, headers: { 'content-type': 'application/json' } })
}
const out = await prepare({ text: '', media: { kind: 'audio', buffer: Buffer.from('ogg'), mime: 'audio/ogg' } })
ok(sent.language === 'he' && sent.prompt.includes('איציק') && sent.response_format === 'verbose_json', 'Whisper gets Hebrew, names and verbose')
ok(out.voice && out.text.includes('[הודעה קולית, תמלול] תתקשר לאיציק בשמונה ורבע'), 'transcript kept with its label')
ok(out.text.includes('"בשמונה ורבע"'), 'unsure time pointed out')

// 7. A provider that refuses verbose gets the plain request; a non-Whisper model is never asked for it.
let calls = 0
globalThis.fetch = async (url, init) => {
  calls++
  const f = Object.fromEntries([...init.body.entries()].filter(([k]) => k !== 'file'))
  if (f.response_format) return new Response('bad', { status: 400 })
  return new Response(JSON.stringify({ text: 'שלום' }), { status: 200 })
}
ok((await transcribeAudio(Buffer.from('x'), 'audio/ogg', { language: 'he' })) === 'שלום' && calls === 2, 'verbose refused, plain works')
config.voice.sttModel = 'gpt-4o-transcribe'
calls = 0
ok((await transcribeAudio(Buffer.from('x'))) === 'שלום' && calls === 1, 'non-Whisper model asked plainly')

// 7b. ElevenLabs: Scribe v3 by default, an older Scribe when the account refuses it, no retry on other failures.
{
  const { transcriber } = await import('./media.js')
  const keepModel = config.voice.sttModel
  const keepKey = config.elevenlabs.apiKey
  config.voice.sttModel = ''
  config.elevenlabs.apiKey = 'test-eleven-key'
  const asked = []
  globalThis.fetch = async (url, init) => {
    const f = Object.fromEntries([...init.body.entries()].filter(([k]) => k !== 'file'))
    asked.push(f.model_id)
    if (f.model_id === 'scribe_v3' && globalThis.__refuseV3) return new Response('{"detail":"model not available"}', { status: 422 })
    if (globalThis.__down) return new Response('down', { status: 500 })
    return new Response(JSON.stringify({ text: 'שלום' }), { status: 200 })
  }
  ok(config.elevenlabs.sttModel === 'scribe_v3', 'Scribe v3 is the default')
  ok((await transcribeAudio(Buffer.from('x'), 'audio/ogg', { language: 'he' })) === 'שלום' && asked.join() === 'scribe_v3', 'asked with scribe_v3 only')
  ok(transcriber().model === 'scribe_v3' && !transcriber().old && !transcriber().fallback, '/doctor: v3, not old, no fallback')
  asked.length = 0
  globalThis.__refuseV3 = true
  ok((await transcribeAudio(Buffer.from('x'), 'audio/ogg', { language: 'he' })) === 'שלום' && asked.join() === 'scribe_v3,scribe_v2', 'v3 refused: v2 answers, the voice note is not lost')
  ok(transcriber().fallback === 'scribe_v2', '/doctor says the older model is the one working')
  asked.length = 0
  globalThis.__refuseV3 = false
  globalThis.__down = true
  let threw = ''
  try { await transcribeAudio(Buffer.from('x'), 'audio/ogg', { language: 'he' }) } catch (e) { threw = e.message }
  ok(threw && asked.length >= 1 && asked.every((m) => m === 'scribe_v3'), 'a server failure is not retried on other models')
  globalThis.__down = false
  config.voice.sttModel = keepModel
  config.elevenlabs.apiKey = keepKey
}

// 8. The off switch: no hint, no prompt, no cleaning, no notes, and the tool disappears.
process.env.HEARING_BOOST = 'off'
ok(h.sttLanguage() === '' && h.hearingPrompt() === '' && h.cleanHeard('תודה רבה לצפייה') === 'תודה רבה לצפייה', 'off switch turns it all off')
ok(h.heardNotes('x', { unclear: ['y'] }) === '', 'off: no notes')
const { tools } = await import('./tools.js')
const fix = tools.find((t) => t.name === 'heard_fix')
ok(fix && !fix.enabled(), 'off: heard_fix hidden')
delete process.env.HEARING_BOOST
ok(fix.enabled(), 'on with transcription set up: heard_fix offered')
ok((await listenForTest({}, { once: async () => ({ text: 'שלום', unclear: ['x'] }) })).unclear[0] === 'x', 'unsure parts pass through')

// 9. The live call worker gets his names at the start of a call, with the worker's secret only.
{
  Object.assign(process.env, { LIVE_VOICE: 'on', LIVEKIT_API_KEY: 'k1', LIVEKIT_API_SECRET: 's'.repeat(32) })
  const { Readable } = await import('node:stream')
  const { liveHttpForTest } = await import('./ui.js')
  state.entities = [{ name: 'יוסי הספר', lastUsed: 9 }]
  const ask = async (secret) => {
    const req = Readable.from([Buffer.from(JSON.stringify({ text: 'words' }))])
    req.headers = { authorization: `Bearer ${secret}` }
    let got = null
    await liveHttpForTest(req, {}, new URL('http://x/internal/live/words'), { bridgeToken: 't', liveTurn: null, send: (_res, status, body) => (got = { status, body }) })
    return got
  }
  const good = await ask('s'.repeat(32))
  ok(good.status === 200 && good.body.terms.includes('יוסי הספר') && good.body.prompt.includes('יוסי הספר'), 'worker gets his names')
  const bad = await ask('wrong')
  ok(bad.status === 404 && !bad.body.terms, 'wrong secret gets nothing')
  process.env.HEARING_BOOST = 'off'
  const off = await ask('s'.repeat(32))
  ok(off.status === 200 && off.body.terms.length === 0 && off.body.prompt === '', 'off: no names sent')
  delete process.env.HEARING_BOOST
}

console.log(`hearing: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

// node src/taste-guard-selftest.js
// Offline replay of the real 5 Dec 2026 case: "תפתח לי שיר במחשב" answered "איזה שיר תרצה?". With a scripted model
// that asks first, the turn now gets one nudge, the model picks and acts, and he gets the action, not the question.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-taste-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })

const { runTurn, resetHistory } = await import('./agent.js')
const { tools } = await import('./tools.js')
const { config } = await import('./config.js')
const { state } = await import('./store.js')
const G = await import('./taste-guard.js').catch(() => ({}))
const tasteQuestion = G.tasteQuestion || (() => null)

let passed = 0
let failed = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL ', name)))

// ── which replies are the robotic "which one?" ──
const robotic = [
  ['תפתח לי שיר במחשב', 'איזה שיר תרצה?'],
  ['תשים משהו בטלוויזיה', 'מה בא לך לראות?'],
  ['תמליץ לי על מסעדה', 'איזה סוג אוכל אתה מעדיף?'],
  ['שים מוזיקה', 'יש לך העדפה לז׳אנר מסוים?'],
]
for (const [s, r] of robotic) ok(tasteQuestion(s, r) === true, `robotic: "${s}" -> "${r}"`)
const fine = [
  ['תשלח הודעה לאמא', 'מה לכתוב לה?'], // not taste: content is his
  ['תפתח לי שיר של עומר אדם', 'איזה שיר של עומר אדם?'], // he named it
  ['מה השעה?', 'איזו שעה?'],
  ['תפתח לי שיר במחשב', 'שמתי לך את "Shape of You" של אד שירן, בא לך משהו אחר?'], // already acted
  ['תזמין לי טיסה לרומא', 'לאיזה תאריך?'], // money and dates: a real question
]
for (const [s, r] of fine) ok(tasteQuestion(s, r) === false, `not robotic: "${s}" -> "${r}"`)

// ── the loop, with a scripted model ──
config.llm.apiKey = 'test-key'
config.llm.model = 'fake-model'
config.llm.fallbackModels = []
config.llm.cheapModel = ''
config.llm.baseUrl = 'http://fake.invalid'
config.llm.backup = { apiKey: '', model: '' }
config.llm.light = false
config.memoryLearn = false
let script = []
let requests = []
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('http://fake.invalid')) return realFetch(url, init)
  const body = JSON.parse(init.body)
  requests.push(body)
  const next = script.shift()
  return { ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: next || { role: 'assistant', content: 'סוף' } }] }) }
}
const played = []
tools.push({ name: 'zz_play', description: 'plays a song on the PC', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: [] }, run: ({ q }) => (played.push(q), `playing ${q}`) })
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content?.find?.((p) => p.type === 'text')?.text || '')
const say = (content) => ({ role: 'assistant', content })
const play = (q) => ({ role: 'assistant', content: '', tool_calls: [{ id: 'p1', type: 'function', function: { name: 'zz_play', arguments: JSON.stringify({ q }) } }] })

// 1. The exact 5 Dec request.
{
  resetHistory()
  requests = []
  script = [say('איזה שיר תרצה?'), play('Blinding Lights'), say('שמתי לך את Blinding Lights, בא לך משהו אחר?')]
  const reply = await runTurn('תפתח לי שיר במחשב', { source: 'whatsapp', confirm: async () => true, say: () => {} })
  ok(!/איזה שיר/.test(reply), 'replay: he does not get "איזה שיר תרצה?" — got: ' + reply)
  ok(/Blinding Lights/.test(reply) && played.length === 1, 'replay: a song was picked and actually played')
  ok(requests.length === 3 && /Do not ask which one/.test(textOf(requests[1].messages.at(-1))), 'replay: one nudge, after the question')
  ok(!state.history.some((m) => /איזה שיר תרצה/.test(textOf(m)) || /בדיקה לפני תשובה/.test(textOf(m))), 'replay: neither the question nor the nudge stays in the history')
}

// 2. Only once: a model that asks again is not pushed twice.
{
  resetHistory()
  requests = []
  script = [say('איזה שיר תרצה?'), say('באמת אין לי מושג מה אתה אוהב, איזה סגנון?')]
  const reply = await runTurn('תפתח לי שיר במחשב', { source: 'whatsapp', confirm: async () => true, say: () => {} })
  ok(requests.length === 2 && /סגנון/.test(reply), 'the nudge is given once only')
}

// 3. A real question passes untouched, with no extra model call.
{
  resetHistory()
  requests = []
  script = [say('מה לכתוב לה?')]
  const reply = await runTurn('תשלח הודעה לאמא', { source: 'whatsapp', confirm: async () => true, say: () => {} })
  ok(requests.length === 1 && reply === 'מה לכתוב לה?', 'a real question is not nudged')
}

// 4. TASTE_GUARD=off: as before.
{
  process.env.TASTE_GUARD = 'off'
  resetHistory()
  requests = []
  script = [say('איזה שיר תרצה?')]
  const reply = await runTurn('תפתח לי שיר במחשב', { source: 'whatsapp', confirm: async () => true, say: () => {} })
  ok(requests.length === 1 && /איזה שיר/.test(reply), 'TASTE_GUARD=off turns it off')
  delete process.env.TASTE_GUARD
}

globalThis.fetch = realFetch
console.log(`taste-guard: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

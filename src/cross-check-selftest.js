// node src/cross-check-selftest.js
// A price, hours or a date he will act on, answered from one search: the turn checks one more source first.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-cross-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })

const { runTurn, resetHistory } = await import('./agent.js')
const { tools } = await import('./tools.js')
const { config } = await import('./config.js')
const { state } = await import('./store.js')
const { needsCrossCheck, hostOf } = await import('./cross-check.js')

let passed = 0
let failed = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL ', name)))

// ── when ──
const one = [{ name: 'web_search', host: '' }]
ok(needsCrossCheck('כמה עולה כרטיס לפארק המים?', 'כרטיס עולה 89 ₪.', one) === true, 'price from one search')
ok(needsCrossCheck('מתי נפתח הקניון בשבת?', 'הקניון נפתח ב-20:00 במוצאי שבת.', [{ name: 'fetch_page', host: 'example.co.il' }]) === true, 'hours from one page')
ok(needsCrossCheck('מה שעות הפתיחה של הסניף?', 'פתוח 9:00 עד 21:00.', [...one, { name: 'fetch_page', host: 'a.co.il' }]) === true, 'one search and its page count as one source')
ok(needsCrossCheck('כמה עולה כרטיס?', 'כרטיס עולה 89 ₪.', [...one, { name: 'fetch_page', host: 'a.co.il' }, { name: 'fetch_page', host: 'b.co.il' }]) === false, 'two sites: already checked')
ok(needsCrossCheck('כמה עולה כרטיס?', 'כרטיס עולה 89 ₪.', [...one, ...one]) === false, 'two searches: already checked')
ok(needsCrossCheck('כמה עולה כרטיס?', 'כרטיס עולה 89 ₪.', []) === false, 'no lookup: nothing to check')
ok(needsCrossCheck('תספר לי בדיחה', 'יש לי 3 בדיחות.', one) === false, 'not a fact he acts on')
ok(needsCrossCheck('כמה עולה כרטיס?', 'לא מצאתי מחיר.', one) === false, 'no number in the answer')
ok(needsCrossCheck('כמה עולה כרטיס?', 'לאיזה תאריך, 24 או 25?', one) === false, 'a question back is not checked')
ok(hostOf('https://www.ynet.co.il/x') === 'ynet.co.il' && hostOf('nonsense') === '', 'hostOf')
process.env.CROSS_CHECK = 'off'
ok(needsCrossCheck('כמה עולה כרטיס?', 'כרטיס עולה 89 ₪.', one) === false, 'CROSS_CHECK=off')
delete process.env.CROSS_CHECK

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
const ran = []
for (const t of tools) {
  if (t.name === 'web_search') t.run = ({ query }) => (ran.push(['web_search', query]), `results for ${query}: ticket 89 NIS (blog, 2024)`)
  if (t.name === 'fetch_page') t.run = ({ url }) => (ran.push(['fetch_page', url]), `page ${url}: ticket 95 NIS`)
}
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content?.find?.((p) => p.type === 'text')?.text || '')
const say = (content) => ({ role: 'assistant', content })
let n = 0
const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ id: `c${++n}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const run = (text) => runTurn(text, { source: 'whatsapp', confirm: async () => true, say: () => {} })

// 1. One search, a price: the turn checks the official site, and he gets the newer price.
{
  resetHistory()
  requests = []
  ran.length = 0
  script = [call('web_search', { query: 'מחיר כרטיס פארק המים' }), say('כרטיס עולה 89 ₪.'), call('fetch_page', { url: 'https://www.water-park.example/prices' }), say('באתר הרשמי כרטיס עולה 95 ₪ (בבלוג מ-2024 כתוב 89).')]
  const reply = await run('כמה עולה כרטיס לפארק המים?')
  ok(/95/.test(reply), 'he gets the checked price — got: ' + reply)
  ok(requests.length === 4 && /בדיקה לפני תשובה/.test(textOf(requests[2].messages.at(-1))), 'one nudge, after the one-source draft')
  ok(ran.length === 2 && ran[1][0] === 'fetch_page', 'a second source was read')
  ok(!state.history.some((m) => /בדיקה לפני תשובה/.test(textOf(m)) || textOf(m) === 'כרטיס עולה 89 ₪.'), 'neither the draft nor the nudge stays in the history')
}

// 2. Once only.
{
  resetHistory()
  requests = []
  script = [call('web_search', { query: 'שעות פתיחה' }), say('פתוח 9:00 עד 21:00.'), say('פתוח 9:00 עד 21:00, לפי מקור אחד.')]
  const reply = await run('מה שעות הפתיחה של הסניף?')
  ok(requests.length === 3 && /מקור אחד/.test(reply), 'the nudge is given once only')
}

// 3. No lookup, or not a fact: no extra call.
{
  resetHistory()
  requests = []
  script = [say('יש לי 3 בדיחות טובות.')]
  await run('תספר לי בדיחה')
  ok(requests.length === 1, 'not a fact: no nudge')
}

// 4. Off.
{
  process.env.CROSS_CHECK = 'off'
  resetHistory()
  requests = []
  script = [call('web_search', { query: 'מחיר' }), say('כרטיס עולה 89 ₪.')]
  const reply = await run('כמה עולה כרטיס לפארק המים?')
  ok(requests.length === 2 && /89/.test(reply), 'CROSS_CHECK=off turns it off')
  delete process.env.CROSS_CHECK
}

globalThis.fetch = realFetch
console.log(`cross-check: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

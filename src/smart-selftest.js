// Smart mode (src/llm.js): conversation turns think with the strong model and fall back to the fast one, live calls
// stay fast, and Anthropic models get the fixed part of the instructions from the prompt cache. Plus the persona
// changes: taste is Helper's to pick, and the notification test goes only into turns where Helper writes first.
// HELPER_MODEL=legacy here: this file checks the old smart-mode chain (src/model-select-selftest.js checks HELPER_MODEL).
// Offline: fetch is a stub, no real model is called.
import assert from 'node:assert/strict'
process.env.DATA_DIR ||= (await import('node:fs')).mkdtempSync((await import('node:os')).tmpdir() + '/smart-')
const { config } = await import('./config.js')
const { state } = await import('./store.js')
const L = await import('./llm.js')
const A = await import('./agent.js')
const D = await import('./domains.js')

let passed = 0
const ok = (name, fn) => Promise.resolve().then(fn).then(() => passed++, (e) => { console.log('FAIL', name, '\n  ', e.message); process.exitCode = 1 })

Object.assign(config.llm, {
  baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'test', model: 'anthropic/claude-haiku-5.5', strongModel: 'anthropic/claude-sonnet-5.5',
  cheapModel: '', fallbackModels: [], helperModel: 'legacy', smart: true, smartLive: false, promptCache: true,
  primary: { baseUrl: '', apiKey: '', model: '', live: true }, backup: { baseUrl: '', apiKey: '', model: '' },
})
state.modelOverride = ''

await ok('smart: conversation turns use the strong model', () => {
  assert.equal(L.chatModel(), 'anthropic/claude-sonnet-5.5')
  assert.equal(L.turnModel({ source: 'whatsapp' }), 'anthropic/claude-sonnet-5.5')
})
await ok('smart: live calls stay on the fast model unless LLM_SMART_LIVE', () => {
  assert.equal(L.turnModel({ source: 'live' }), 'anthropic/claude-haiku-5.5')
  config.llm.smartLive = true
  assert.equal(L.turnModel({ source: 'live' }), 'anthropic/claude-sonnet-5.5')
  config.llm.smartLive = false
})
await ok('smart off, or no strong model: the old LLM_MODEL', () => {
  config.llm.smart = false
  assert.equal(L.chatModel(), 'anthropic/claude-haiku-5.5')
  config.llm.smart = true
  config.llm.strongModel = ''
  assert.equal(L.chatModel(), 'anthropic/claude-haiku-5.5')
  config.llm.strongModel = 'anthropic/claude-sonnet-5.5'
})
await ok('/model pin and the primary provider still win', () => {
  state.modelOverride = 'x/pinned'
  assert.equal(L.chatModel(), 'x/pinned')
  assert.equal(L.turnModel({ source: 'live' }), 'x/pinned')
  state.modelOverride = ''
  config.llm.primary = { baseUrl: 'https://p.example/v1', apiKey: 'k', model: 'p/opus', live: false }
  assert.equal(L.chatModel(), 'p/opus')
  assert.equal(L.turnModel({ source: 'live' }), 'anthropic/claude-haiku-5.5')
  config.llm.primary = { baseUrl: '', apiKey: '', model: '', live: true }
})

const realFetch = globalThis.fetch
const calls = []
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
await ok('strong model failing: the turn falls back to the fast one at once', async () => {
  calls.length = 0
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    return body.model.includes('sonnet') ? reply(503, { error: 'overloaded' }) : reply(200, { choices: [{ message: { role: 'assistant', content: 'היי' } }] })
  }
  const msg = await L.llm([{ role: 'system', content: 'fixed' + L.CACHE_BREAK + 'now' }, { role: 'user', content: 'היי' }], null, L.chatModel(), 0)
  assert.equal(msg.content, 'היי')
  assert.deepEqual(calls.map((c) => c.model), ['anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5'])
  globalThis.fetch = realFetch
})

await ok('prompt cache: Anthropic gets the fixed part marked for caching, the rest after it', async () => {
  const [sys] = L.withPromptCache([{ role: 'system', content: 'FIXED' + L.CACHE_BREAK + 'NOW' }], 'anthropic/claude-sonnet-5.5')
  assert.deepEqual(sys.content, [{ type: 'text', text: 'FIXED', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'NOW' }])
  const [whole] = L.withPromptCache([{ role: 'system', content: 'ALL' }], 'anthropic/claude-haiku-5.5')
  assert.deepEqual(whole.content, [{ type: 'text', text: 'ALL', cache_control: { type: 'ephemeral' } }])
})
await ok('prompt cache: other models and LLM_PROMPT_CACHE=off see plain text, no marker', () => {
  const [g] = L.withPromptCache([{ role: 'system', content: 'FIXED' + L.CACHE_BREAK + 'NOW' }], 'openai/gpt-oss-120b')
  assert.equal(g.content, 'FIXED\n\nNOW')
  config.llm.promptCache = false
  const [c] = L.withPromptCache([{ role: 'system', content: 'FIXED' + L.CACHE_BREAK + 'NOW' }], 'anthropic/claude-sonnet-5.5')
  assert.equal(c.content, 'FIXED\n\nNOW')
  config.llm.promptCache = true
  const msgs = [{ role: 'system', content: 'x' }, { role: 'user', content: 'u' + L.CACHE_BREAK }]
  assert.equal(L.withPromptCache(msgs, 'anthropic/claude-sonnet-5.5')[1], msgs[1], 'only the system message is touched')
})
await ok('prompt cache: what is sent on the wire, usage still recorded', async () => {
  calls.length = 0
  globalThis.fetch = async (url, init) => (calls.push(JSON.parse(init.body)), reply(200, { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 5 } }))
  const r = await L.llmOnce({ messages: [{ role: 'system', content: 'F' + L.CACHE_BREAK + 'N' }], model: 'anthropic/claude-sonnet-5.5', maxTokens: 10 })
  assert.deepEqual(r.usage, { prompt_tokens: 5 })
  assert.equal(calls[0].messages[0].content[0].cache_control.type, 'ephemeral')
  assert.ok(!JSON.stringify(calls[0]).includes('<<fixed-end>>'))
  globalThis.fetch = realFetch
})

await ok('system prompt: time, memory and plan come after the fixed part', () => {
  for (const light of [false, true]) {
    config.llm.light = light
    const sys = A._test.systemPrompt('זיכרון-בדיקה', '', 'תוכנית-בדיקה', D.pickDomains('מה נשמע'), false)
    const parts = sys.split(L.CACHE_BREAK)
    assert.equal(parts.length, 2, 'exactly one break')
    assert.ok(!/עכשיו:|Now:/.test(parts[0]), 'no clock in the cached part')
    assert.match(parts[1], light ? /Now:/ : /עכשיו:/)
    assert.ok(parts[1].includes('זיכרון-בדיקה') && parts[1].includes('תוכנית-בדיקה'))
  }
  config.llm.light = false
})
await ok('system prompt: same fixed part two minutes apart (cache can hit)', () => {
  const a = A._test.systemPrompt('m1', '', '', D.pickDomains('מה נשמע'), false).split(L.CACHE_BREAK)[0]
  const b = A._test.systemPrompt('m2', '', 'plan', D.pickDomains('מה נשמע'), false).split(L.CACHE_BREAK)[0]
  assert.equal(a, b)
})
await ok('persona: notification test only when Helper writes first', () => {
  const doms = D.pickDomains('מה נשמע')
  assert.ok(!A.persona(doms, false).includes('## 4. Messaging him first'))
  assert.ok(A.persona(doms, true).includes('## 4. Messaging him first'))
})
await ok('persona: taste is his to pick, think past the words', () => {
  const p = A.persona(D.pickDomains('תפתח לי שיר במחשב'), false)
  assert.match(p, /only taste is yours to fill/)
  assert.match(p, /Think one step past the words/)
  config.llm.light = true
  assert.match(A.persona(undefined, false), /only taste/)
  config.llm.light = false
})

console.log(process.exitCode ? 'smart: FAILED' : `smart: ${passed}/${passed} passed`)
process.exit(process.exitCode || 0)

// node src/self-learn-selftest.js
// Offline: no model and no network are reached (fetch is a stub), temp data folder. Covers the free-model call
// Helper learns with (llm.js askFree) and the learning loop built on it (self-learn.js).
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

process.env.HELPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-selflearn-'))
process.env.LLM_BASE_URL = 'https://openrouter.ai/api/v1'
process.env.LLM_API_KEY = 'test-key'
process.env.FREE_MODEL = ''
process.env.FREE_FALLBACK = ''

const { config } = await import('./config.js')
const llm = await import('./llm.js')

let passed = 0
const check = (cond, name) => {
  assert.ok(cond, name)
  passed++
}

// ── the free model ──
check(config.llm.free === 'openrouter/free', 'free router is the default')
check(llm.freeRoute()?.url === 'https://openrouter.ai/api/v1/chat/completions', 'through the main provider when it is OpenRouter')

const calls = []
const reply = (status, body, headers = {}) => async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body) })
  return { ok: status === 200, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => '' }
}
check((await llm.askFree('sys', 'hi', { fetchFn: reply(200, { choices: [{ message: { content: ' שלום ' } }] }) })) === 'שלום', 'answer trimmed')
check(calls[0].body.model === 'openrouter/free', 'asks the free model')
check(calls[0].body.messages[0].content === 'sys', 'system prompt sent')

// Busy: rests, returns null, and the next call does not even try.
check((await llm.askFree('s', 'u', { fetchFn: reply(429, {}, { 'retry-after': '30' }) })) === null, 'busy free model -> null')
check(llm._freeRested(), 'busy free model rests')
const before = calls.length
check((await llm.askFree('s', 'u', { fetchFn: reply(200, { choices: [{ message: { content: 'x' } }] }) })) === null, 'resting -> skipped')
check(calls.length === before, 'resting model is not called')
llm._resetFree()
check((await llm.askFree('s', 'u', { fetchFn: async () => { throw new Error('net') } })) === null, 'network error -> null')
llm._resetFree()

// No paid fallback unless asked for.
config.llm.free = ''
check(llm.freeRoute() === null, 'FREE_MODEL=off -> no route')
check((await llm.askFree('s', 'u', { fetchFn: reply(200, {}) })) === null, 'off -> null, no paid call')
config.llm.free = 'openrouter/free'

// Another provider as main: only with OPENROUTER_API_KEY.
const base = config.llm.baseUrl
config.llm.baseUrl = 'https://api.openai.com/v1'
check(llm.freeRoute() === null, 'no OpenRouter -> no free route')
process.env.OPENROUTER_API_KEY = 'or-key'
check(llm.freeRoute()?.url === llm.OPENROUTER_ENDPOINT, 'OPENROUTER_API_KEY route')
delete process.env.OPENROUTER_API_KEY
config.llm.baseUrl = base

console.log(`self-learn-selftest: ${passed} checks passed`)

// HELPER_MODEL (src/llm.js brainModel): which model the chat turns and the agent's planning use. Default Sonnet 5.5,
// one env line to flip to Opus, LLM_MODEL alone still works, an unknown value falls back to the default with a
// warning. Offline: no model is called.
import assert from 'node:assert/strict'
process.env.DATA_DIR ||= (await import('node:fs')).mkdtempSync((await import('node:os')).tmpdir() + '/model-select-')
const { config } = await import('./config.js')
const { state } = await import('./store.js')
const L = await import('./llm.js')

let passed = 0
const ok = (name, fn) => Promise.resolve().then(fn).then(() => passed++, (e) => { console.log('FAIL', name, '\n  ', e.message); process.exitCode = 1 })

const reset = (llm = {}) => {
  Object.assign(config.llm, {
    baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'test', model: 'anthropic/claude-haiku-5.5', strongModel: '', helperModel: '',
    cheapModel: '', fallbackModels: [], smart: true, smartLive: false,
    primary: { baseUrl: '', apiKey: '', model: '', live: true }, backup: { baseUrl: '', apiKey: '', model: '' }, ...llm,
  })
  state.modelOverride = ''
}
const planner = () => L.turnModel({ source: 'whatsapp' })

await ok('default: nothing set = Sonnet 5.5 for chat and planner, LLM_MODEL stays for live calls', () => {
  reset()
  assert.deepEqual(L.brainModel(), { model: 'anthropic/claude-sonnet-5.5', from: 'default' })
  assert.equal(L.chatModel(), 'anthropic/claude-sonnet-5.5')
  assert.equal(planner(), 'anthropic/claude-sonnet-5.5')
  assert.equal(L.turnModel({ source: 'live' }), 'anthropic/claude-haiku-5.5')
  assert.match(L.modelsLine(), /chat: anthropic\/claude-sonnet-5\.5 \| planner: anthropic\/claude-sonnet-5\.5 \(default\) \| live calls: anthropic\/claude-haiku-5\.5/)
})
await ok('override: HELPER_MODEL=opus is one env line, and wins over LLM_MODEL and LLM_STRONG_MODEL', () => {
  reset({ helperModel: 'opus', strongModel: 'anthropic/claude-sonnet-5.5' })
  assert.equal(L.chatModel(), 'anthropic/claude-opus-5.5')
  assert.equal(planner(), 'anthropic/claude-opus-5.5')
  assert.match(L.modelsLine(), /\(HELPER_MODEL\)/)
  for (const spelled of ['Opus', 'opus-5.5', 'claude-opus-5.5', 'Opus 5.5']) assert.equal(L.brainModel(spelled).model, 'anthropic/claude-opus-5.5', spelled)
  assert.equal(L.brainModel('anthropic/claude-sonnet-5.5:batch').model, 'anthropic/claude-sonnet-5.5:batch')
  config.llm.baseUrl = 'https://api.anthropic.com/v1'
  assert.equal(L.chatModel(), 'claude-opus-5-5')
  assert.equal(L.brainModel('sonnet').model, 'claude-sonnet-5-5')
})
await ok('fallback: only LLM_MODEL set still runs, LLM_MODEL is the backup in the lineup, legacy keeps the old chain', async () => {
  reset()
  const seen = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body)
    seen.push(model)
    return model.includes('sonnet')
      ? new Response('{"error":"overloaded"}', { status: 503 })
      : new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }), { status: 200 })
  }
  try {
    assert.equal((await L.llm([{ role: 'user', content: 'hi' }], null, L.chatModel(), 0)).content, 'ok')
  } finally {
    globalThis.fetch = real
  }
  assert.deepEqual(seen, ['anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5'])
  reset({ helperModel: 'legacy' })
  assert.equal(L.chatModel(), 'anthropic/claude-haiku-5.5')
  reset({ helperModel: 'legacy', strongModel: 'x/strong' })
  assert.equal(L.chatModel(), 'x/strong')
  reset({ helperModel: 'opus' })
  state.modelOverride = 'x/pinned'
  assert.equal(L.chatModel(), 'x/pinned', '/model still wins')
  state.modelOverride = ''
  config.llm.primary = { baseUrl: 'https://p.example/v1', apiKey: 'k', model: 'p/primary', live: true }
  assert.equal(L.chatModel(), 'p/primary', 'LLM_PRIMARY_MODEL still wins')
})
await ok('fallback: a provider with no Claude keeps LLM_STRONG_MODEL / LLM_MODEL, as before', () => {
  reset({ baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b' })
  assert.deepEqual(L.brainModel(), { model: 'openai/gpt-oss-120b', from: 'legacy' })
  assert.equal(planner(), 'openai/gpt-oss-120b')
  reset({ baseUrl: 'http://127.0.0.1:5000/v1', model: 'local', helperModel: 'opus' })
  assert.equal(L.chatModel(), 'local')
  assert.match(L.brainModel().warning, /לא מגיש Claude/)
  reset({ baseUrl: 'http://127.0.0.1:5000/v1', model: 'local', helperModel: 'vendor/full-id' })
  assert.equal(L.chatModel(), 'vendor/full-id', 'a full id is always used as written')
})
await ok('unknown value: falls back to Sonnet 5.5 with a warning, never sends the bad name', () => {
  for (const bad of ['banana', 'gpt five', 'sonet']) {
    reset({ helperModel: bad })
    const b = L.brainModel()
    assert.equal(b.model, 'anthropic/claude-sonnet-5.5', bad)
    assert.equal(b.from, 'default')
    assert.match(b.warning, new RegExp(bad))
    assert.equal(L.chatModel(), 'anthropic/claude-sonnet-5.5')
  }
})

console.log(`model-select selftest: ${passed} passed${process.exitCode ? ', some FAILED' : ''}`)

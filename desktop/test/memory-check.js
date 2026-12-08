// The API brain (src/direct-llm.js) remembers the conversation: "תחפש X" then "תלחץ עליו" reaches the model with
// the first ask, what was done and its result. A long pause starts over. Smart mode tries the strong model first.
// No Electron, no network: fetch and the PC hands are stand-ins.
'use strict'
const assert = require('assert')
const os = require('os')
const fs = require('fs')
const path = require('path')
const Module = require('module')
const load = Module._load
Module._load = function (request, ...rest) {
  if (/^(electron|koffi)$/.test(request)) return {}
  if (/(^|\/)hands$/.test(request)) return { run: async () => 'ok' }
  return load.call(this, request, ...rest)
}
process.env.APPDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hd-'))
process.env.LLM_API_KEY = 'test'
process.env.LLM_MODEL = 'anthropic/claude-haiku-5.5'
process.env.LLM_STRONG_MODEL = 'anthropic/claude-sonnet-5.5'
const store = require('../src/store')
if (store.init) try { store.init(process.env.APPDATA) } catch { }
const llm = require('../src/direct-llm')

const sent = []
let step = 0
global.fetch = async (url, init) => {
  const body = JSON.parse(init.body)
  sent.push(body)
  step++
  // 1st ask: a search tool call, then an answer. 2nd ask: a plain answer.
  const msg = step === 1
    ? { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: llm.TOOLS[0].function.name, arguments: '{"q":"X"}' } }] }
    : { role: 'assistant', content: step === 2 ? 'מצאתי את X, התוצאה הראשונה היא X Official' : 'לוחץ על X Official' }
  return { ok: true, json: async () => ({ choices: [{ message: msg }] }), text: async () => '' }
}

;(async () => {
  let n = 0
  const r1 = await llm.ask('תחפש X')
  assert.equal(r1.text, 'מצאתי את X, התוצאה הראשונה היא X Official'); n++
  assert.equal(sent[0].model, 'anthropic/claude-sonnet-5.5', 'smart mode: strong model first'); n++
  const r2 = await llm.ask('תלחץ עליו')
  assert.equal(r2.text, 'לוחץ על X Official'); n++
  const ctx = JSON.stringify(sent[2].messages)
  assert.ok(ctx.includes('תחפש X'), 'first ask in context'); n++
  assert.ok(ctx.includes('X Official'), 'first answer in context'); n++
  assert.ok(ctx.includes('מה עשיתי') && ctx.includes(llm.TOOLS[0].function.name), 'what was done in context'); n++
  assert.equal(sent[2].messages.at(-1).content, 'תלחץ עליו', 'his new words last'); n++
  // A long pause: a new conversation.
  llm._test.remembered(Date.now() + llm._test.CONTINUE_MS + 1000)
  assert.equal(llm._test.remembered().length, 0); n++
  // Many exchanges: only the last 6 kept, and it starts with his words.
  for (let i = 0; i < 10; i++) llm._test.keep('שאלה ' + i, [], 'תשובה ' + i)
  const kept = llm._test.remembered()
  assert.equal(kept.length, 12); n++
  assert.equal(kept[0].role, 'user'); n++
  console.log(`memory-check: ${n}/${n} ok`)
})().catch((e) => { console.log('FAIL', e.message); process.exit(1) })

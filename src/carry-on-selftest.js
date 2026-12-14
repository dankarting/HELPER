// node src/carry-on-selftest.js
// A message that made a plan and ran out of steps with steps open: the rest goes on as a long mission, with the plan
// and what was found, and his answer says so instead of stopping halfway.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-carry-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })

const { runTurn, resetHistory } = await import('./agent.js')
const { tools } = await import('./tools.js')
const { config } = await import('./config.js')
const { state } = await import('./store.js')
const { shouldCarryOn, CARRY_ON_NOTE } = await import('./carry-on.js')

let passed = 0
let failed = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL ', name)))

// ── when ──
const plan = { goal: 'להשוות 5 חברות ביטוח רכב', steps: [{ text: 'חיפוש', status: 'done' }, { text: 'השוואה', status: 'pending' }] }
const base = { source: 'whatsapp', planTouched: true, plan }
ok(shouldCarryOn(base) === true, 'whatsapp, plan with open steps, out of steps')
ok(shouldCarryOn({ ...base, source: 'live' }) === false, 'not on a live call')
ok(shouldCarryOn({ ...base, source: 'job' }) === false, 'not inside a background run')
ok(shouldCarryOn({ ...base, loopStopped: true }) === false, 'not when it kept finding nothing new')
ok(shouldCarryOn({ ...base, isolated: true }) === false, 'not on the remote panel')
ok(shouldCarryOn({ ...base, planTouched: false }) === false, 'not without a plan made this turn')
ok(shouldCarryOn({ ...base, plan: { goal: 'x', steps: [{ text: 'a', status: 'done' }, { text: 'b', status: 'blocked' }] } }) === false, 'not when only a blocked step is left')
process.env.CARRY_ON = 'off'
ok(shouldCarryOn(base) === false, 'CARRY_ON=off')
delete process.env.CARRY_ON
config.missions = false
ok(shouldCarryOn(base) === false, 'MISSIONS=off turns it off too')
config.missions = true
state.missions = [{ id: 'm0', goal: 'להשוות 5 חברות ביטוח רכב', status: 'running', plan: [], answers: [], deferred: [] }]
ok(shouldCarryOn(base) === false, 'not twice for the same goal')
state.missions = []

// ── the loop, with a scripted model ──
config.llm.apiKey = 'test-key'
config.llm.model = 'fake-model'
config.llm.fallbackModels = []
config.llm.cheapModel = ''
config.llm.baseUrl = 'http://fake.invalid'
config.llm.backup = { apiKey: '', model: '' }
config.llm.light = false
config.memoryLearn = false
config.agent.maxSteps = 3
config.agent.quickSteps = 2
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
tools.push({ name: 'zz_look', description: 'looks up an insurer', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: [] }, run: ({ q }) => `quote for ${q}: 2,400 NIS` })
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content?.find?.((p) => p.type === 'text')?.text || '')
let n = 0
const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ id: `c${++n}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const steps = (done) => ['הראל', 'מגדל', 'כלל', 'הפניקס', 'מנורה'].map((t, i) => ({ text: `הצעה מ${t}`, status: i < done ? 'done' : 'pending' }))
const run = (text, source = 'whatsapp') => runTurn(text, { source, confirm: async () => true, say: () => {} })

// 1. Out of steps with three insurers left: a mission takes the rest.
{
  resetHistory()
  requests = []
  script = [
    call('update_plan', { goal: 'להשוות ביטוח רכב בחמש חברות', done_when: 'טבלה עם 5 הצעות', steps: steps(0) }),
    call('zz_look', { q: 'הראל' }),
    call('zz_look', { q: 'מגדל' }),
    { role: 'assistant', content: 'מצאתי שתי הצעות: הראל ומגדל, 2,400 ₪ כל אחת. ממשיך עם השאר ואעדכן.' },
  ]
  const reply = await run('תשווה לי ביטוח רכב בחמש חברות')
  const closing = textOf(requests.at(-1).messages.at(-1))
  ok(closing.includes(CARRY_ON_NOTE.he), 'the closing answer is told the rest goes on')
  const m = (state.missions || []).find((x) => x.status === 'running')
  ok(m && m.goal === 'להשוות ביטוח רכב בחמש חברות' && m.doneWhen === 'טבלה עם 5 הצעות', 'a mission runs with his goal')
  ok(m && m.plan.length === 5 && /הראל/.test(m.plan[0].step), 'the mission starts from the same plan')
  ok(m && /quote for/.test(m.details), 'what was found goes with it')
  ok(!state.plan, 'the chat plan is handed over, so "תמשיך" does not start it twice')
  ok(/ממשיך/.test(reply), 'he gets what was found and that the rest is under way')
}

// 2. The same goal again: no second mission.
{
  requests = []
  script = [
    call('update_plan', { goal: 'להשוות ביטוח רכב בחמש חברות', steps: steps(0) }),
    call('zz_look', { q: 'כלל' }),
    call('zz_look', { q: 'הפניקס' }),
    { role: 'assistant', content: 'עוד שתיים.' },
  ]
  await run('תשווה לי ביטוח רכב בחמש חברות')
  ok(state.missions.filter((x) => x.status === 'running').length === 1, 'no second mission for the same goal')
  ok(!textOf(requests.at(-1).messages.at(-1)).includes(CARRY_ON_NOTE.he), 'and the answer does not say it goes on twice')
}

// 3. A live call keeps its old ending.
{
  resetHistory()
  state.missions = []
  requests = []
  script = [call('update_plan', { goal: 'משהו אחר', steps: steps(0) }), call('zz_look', { q: 'א' }), call('zz_look', { q: 'ב' }), { role: 'assistant', content: 'זה מה שיש.' }]
  await run('תבדוק לי משהו אחר', 'live')
  ok(!state.missions.length, 'a live call starts no mission')
}

globalThis.fetch = realFetch
console.log(`carry-on: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

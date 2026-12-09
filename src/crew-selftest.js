// Offline checks for Helper's own agent teams (src/crew.js), with a scripted model: Helper plans the team itself from
// a plain goal, the roster reaches him, agents that depend on others wait and the rest run together, each agent
// gets its own goal and tasks and the reports it needs, agents cannot book/send/remember, a failed agent does not
// sink the team, a bad plan falls back to one agent, and CREW=off hides it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
process.env.HELPER_ENV_FILE = '/nonexistent/.env'
process.env.HELPER_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'crew-'))
delete process.env.CREW
const { tools, activeTools } = await import('./tools.js')
const crew = await import('./crew.js')
await crew.loadDeps()
let passed = 0
const ok = (cond, name) => {
  assert.ok(cond, name)
  passed++
}
const tool = tools.find((t) => t.name === 'team_up')

ok(tool?.enabled() && activeTools(new Set(), new Set()).includes(tool), 'on by default, and offered on every message (no need to say "team")')
process.env.CREW = 'off'
ok(!tool.enabled(), 'CREW=off hides it')
delete process.env.CREW

// The plan is cleaned: max agents, unique names, only known "after", no loops, no empty goals.
const messy = `here you go \`\`\`json
{"title":"טיול לטוקיו","understood":"טיול של שבוע","assumptions":["שבוע באפריל"],"agents":[
 {"name":"טיסות","goal":"למצוא טיסה","after":["מלון"]},
 {"name":"מלון","goal":"למצוא מלון","after":["טיסות","רוח"]},
 {"name":"טיסות","goal":"כפול"},
 {"name":"ריק","goal":""},
 {"name":"מסלול","goal":"מסלול יומי","after":["טיסות","מלון"],"tasks":["א","ב"]},
 {"name":"5","goal":"x"},{"name":"6","goal":"x"},{"name":"7","goal":"x"}]}
\`\`\``
const plan = crew.cleanPlan(messy, 5)
ok(plan && plan.agents.length === 5, 'at most the max agents')
ok(new Set(plan.agents.map((a) => a.name)).size === 5 && plan.agents.some((a) => a.name === 'טיסות*'), 'names kept unique')
ok(!plan.agents.some((a) => a.goal === ''), 'an agent with no goal is dropped')
const by = (n) => plan.agents.find((a) => a.name === n)
ok(!by('מלון').after.includes('רוח'), 'after only names agents in the team')
ok(!(by('טיסות').after.includes('מלון') && by('מלון').after.includes('טיסות')), 'a loop is broken')
ok(crew.cleanPlan('not json') === null && crew.cleanPlan('{"agents":[]}') === null, 'nothing usable = null')

// Waves: dependents after their inputs, the rest together, capped.
const w = crew.waves(plan.agents, 3)
const waveOf = (n) => w.findIndex((x) => x.some((a) => a.name === n))
ok(waveOf('מסלול') > waveOf('טיסות') && waveOf('מסלול') > waveOf('מלון'), 'an agent waits for the ones it needs')
ok(w.every((x) => x.length <= 3) && w.flat().length === 5, 'every agent runs once, at most 3 at a time')

// The gate: lookups yes, anything that acts or talks or keeps no.
ok(crew.agentGate('web_search') === '' || crew.agentGate('web_search').includes('אישור') === false, 'a lookup is allowed')
for (const n of ['send_whatsapp', 'send_whatsapp_to', 'remember', 'add_reminder', 'team_up', 'start_background_task', 'gmail_send', 'schedule_task', 'claude_code'])
  ok(crew.agentGate(n) !== '', `${n} refused to an agent`)
const approvalTool = tools.find((t) => t.risk === 'write')
if (approvalTool) ok(crew.agentGate(approvalTool.name) !== '', 'any tool that needs his approval is refused')

// A whole run with a scripted model.
const planJson = JSON.stringify({
  title: 'טיול לטוקיו',
  understood: 'שבוע בטוקיו באפריל',
  assumptions: ['שבוע באפריל', 'מתל אביב'],
  done_when: 'טיסה, מלון ומסלול',
  agents: [
    { name: 'טיסות', emoji: '✈️', role: 'מומחה טיסות', goal: 'טיסה זולה', tasks: ['לחפש טיסות'], deliver: 'שלוש אפשרויות' },
    { name: 'מלון', emoji: '🏨', role: 'מומחה לינה', goal: 'מלון בשינג\'וקו', tasks: ['לחפש מלונות'], deliver: 'שלושה מלונות' },
    { name: 'מסלול', emoji: '🗺️', role: 'מתכנן', goal: 'מסלול יומי', tasks: ['יום יום'], deliver: 'מסלול', after: ['טיסות', 'מלון'] },
  ],
})
const calls = []
let merged = ''
crew._test.setThink(async (messages) => {
  calls.push(messages)
  if (/design the small team/.test(messages[0].content)) return { content: planJson }
  merged = messages[1].content
  return { content: 'התוכנית: טיסה ב-1200$, מלון בשינג\'וקו, 7 ימים.' }
})
const ran = []
let running = 0
let peak = 0
crew._test.setWork(async (prompt, ctx) => {
  running++
  peak = Math.max(peak, running)
  ran.push({ prompt, ctx })
  await new Promise((r) => setTimeout(r, 20))
  running--
  if (prompt.includes('אתה: 🏨')) throw new Error('האתר לא ענה')
  if (prompt.includes('אתה: ✈️')) return 'טיסה ב-1200$ באל על'
  return 'יום 1: אסאקוסה'
})
let started = null
const said = []
const ctx = {
  say: async (t) => said.push(t),
  background: (title, instruction, run) => {
    started = run(new AbortController().signal, () => {})
    return { title }
  },
}
const r = await tool.run({ goal: 'אני רוצה טיול לטוקיו', details: 'בלי ילדים' }, ctx)
ok(/התחיל/.test(r), 'starts in the background and tells the chat model to answer in one line')
const answer = await started
ok(/design the small team/.test(calls[0][0].content) && /טוקיו/.test(calls[0][1].content) && /בלי ילדים/.test(calls[0][1].content), 'Helper plans the team itself from the goal and what it knows')
ok(said.length === 1 && /✈️ \*טיסות\*/.test(said[0]) && /אחרי טיסות, מלון/.test(said[0]) && /הנחתי: שבוע באפריל/.test(said[0]), 'he gets the roster: who, their goal, who waits, the assumptions')
const p = (e) => ran.find((x) => x.prompt.includes(`אתה: ${e}`)).prompt
ok(/המטרה שלך: טיסה זולה/.test(p('✈️')) && /1\. לחפש טיסות/.test(p('✈️')) && /מה להחזיר: שלוש אפשרויות/.test(p('✈️')), 'each agent gets its own goal, tasks and deliverable')
ok(/טיסה ב-1200\$/.test(p('🗺️')) && /נכשל: האתר לא ענה/.test(p('🗺️')), 'a dependent agent gets the reports it needs, a failure included')
ok(peak === 2, 'independent agents ran at the same time, the dependent one after')
ok(ran.every((x) => x.ctx.gate === crew.agentGate && x.ctx.source === 'job'), 'every agent works behind the gate')
ok(ran.every((x) => typeof x.ctx.confirm === 'function'), 'agents have a confirm that always says no')
ok(/טיסה ב-1200\$/.test(merged) && /נכשל/.test(merged) && /שבוע באפריל/.test(merged), 'the merge reads every report and the assumptions')
ok(answer === 'התוכנית: טיסה ב-1200$, מלון בשינג\'וקו, 7 ימים.', 'he gets one merged answer')
ok(await ran[0].ctx.confirm('x') === false, 'an agent can never get a yes')

// A model that cannot write a plan: one agent with the whole goal.
crew._test.setThink(async (messages) => ({ content: /design/.test(messages[0].content) ? 'sorry' : '' }))
ran.length = 0
said.length = 0
await tool.run({ goal: 'לתכנן מסיבה' }, ctx)
const fb = await started
ok(ran.length === 1 && /לתכנן מסיבה/.test(ran[0].prompt), 'bad plan twice: one agent does the whole goal')
ok(/לא הצלחתי לאחד/.test(fb) && /יום 1/.test(fb), 'empty merge: he still gets the reports')

ok(/חסרה מטרה/.test(await tool.run({ goal: '' }, ctx)) && /אי אפשר/.test(await tool.run({ goal: 'x' }, {})), 'no goal, or no background: explained')

console.log(`crew selftest: ${passed} passed`)

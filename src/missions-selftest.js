// node src/missions-selftest.js
// Offline: the round's agent run is a stub, temp data folder. Covers long missions (src/missions.js): start, rounds,
// the plan and notes kept between rounds, resume after a restart, a question to him and his answer, approvals in
// quiet hours, the limits, stop, and what a mission may not call.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'

process.env.HELPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-missions-'))
process.env.HELPER_OFFLINE = '1'

const { state } = await import('./store.js')
const { config } = await import('./config.js')
const ms = await import('./missions.js')

let n = 0
const ok = (cond, name) => {
  assert.ok(cond, name)
  n++
}

const sent = []
const notify = async (text, urgent, key) => {
  sent.push({ text, key })
}
const json = (o) => `עבדתי.\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``
let replies = []
const prompts = []
const ctxs = []
ms._test.setWork(async (prompt, ctx) => {
  prompts.push(prompt)
  ctxs.push(ctx)
  const next = replies.shift()
  if (typeof next === 'function') return next(ctx)
  return next
})
config.quiet = null
const noted = []
ms.setMissionHooks({ confirm: async () => true, noteDone: (t, msg) => noted.push(msg) })

// Parsing the round's JSON.
ok(ms.parseRound(json({ plan: [{ step: 'א', done: true }, { step: 'ב' }], notes: 'מצאתי', finished: false })).plan.length === 2, 'the JSON block is read')
ok(ms.parseRound('בלי JSON') === null && ms.parseRound('```json\n{nope\n```') === null, 'no JSON or broken JSON: null')

// Start.
state.missions = []
const { mission: m } = ms.startMission({ title: 'מחקר מחשבים', goal: 'למצוא את המחשב הנייד הכי טוב עד 4000 ש"ח', details: 'לתכנות', done_when: '3 המלצות עם מחירים' })
ok(m && m.status === 'running' && state.missions.length === 1, 'a mission starts and is saved')
ok(ms.startMission({ goal: '' }).error, 'no goal: refused')

// Round 1: makes a plan and notes.
replies = [json({ plan: [{ step: 'לאסוף דגמים', done: true }, { step: 'להשוות מחירים' }, { step: 'לכתוב המלצה' }], notes: 'נמצאו 6 דגמים', finished: false })]
await ms.runRound(m, notify)
ok(prompts[0].includes('עוד אין תוכנית') && prompts[0].includes('4000'), 'the first round gets the goal and is told to plan')
ok(m.round === 1 && m.plan.length === 3 && m.plan[0].done && m.notes.includes('6 דגמים') && m.status === 'running', `after round 1: plan and notes kept (${m.notes})`)
ok(sent.length === 0, 'nothing is sent to him between rounds')
ok(ctxs[0].gate('team_up') && ctxs[0].gate('long_goal') && ctxs[0].gate('start_background_task') && !ctxs[0].gate('web_search') && !ctxs[0].gate('send_whatsapp_to'), 'no nested long work; approval tools stay, through the approval')

// The scheduler starts the next round only when it is due, and one at a time.
replies = [json({ plan: m.plan, notes: 'x', finished: false })]
ms.missionTick(notify, Date.now())
ok(prompts.length === 1, 'not due yet (a minute between rounds): no round')

// A restart: the state is all there is. The next round sees the plan and the notes.
const saved = JSON.parse(JSON.stringify(state.missions))
state.missions = saved
const m2 = state.missions[0]
m2.nextAt = 0
replies = [json({ plan: [{ step: 'לאסוף דגמים', done: true }, { step: 'להשוות מחירים', done: true }, { step: 'לכתוב המלצה' }], notes: 'הכי זול: 3200', blocked: 'מק או ווינדוס?' })]
ms.missionTick(notify, Date.now())
await new Promise((r) => setTimeout(r, 20))
ok(prompts[1].includes('[בוצע] לאסוף דגמים') && prompts[1].includes('6 דגמים'), 'after a restart the round picks up the plan and the notes')
ok(m2.status === 'asking' && m2.question === 'מק או ווינדוס?' && sent.at(-1).text.includes('מק או ווינדוס?'), 'a real question goes to him once, and the mission waits')
ok(ms.missionsBlock().includes('מחכה לתשובה שלך') && ms.missionsBlock().includes(`#${m2.id}`), 'the prompt knows a mission waits for his answer')
ms.missionTick(notify, Date.now())
ok(prompts.length === 2, 'waiting for him: no rounds')

// His answer.
ok(ms.answerMission(m2.id, 'ווינדוס') && m2.status === 'running', 'his answer resumes it')
replies = [json({ plan: m2.plan.map((s) => ({ ...s, done: true })), notes: 'סיים', finished: true, result: 'הכי טוב: דגם X ב-3800 ש"ח' })]
await ms.runRound(m2, notify)
ok(prompts[2].includes('מק או ווינדוס? → ווינדוס'), 'the next round has his answer')
ok(m2.status === 'done' && sent.at(-1).text.includes('סיימתי') && sent.at(-1).text.includes('3800') && noted.length === 1, 'finished: one message with the result, and it joins the conversation')
ok(!ms.missionsBlock(), 'nothing open: nothing in the prompt')

// Quiet hours: an approval is not asked; the action waits for the first round after quiet hours.
{
  const { mission: q } = ms.startMission({ goal: 'לשלוח לדני את הסיכום' })
  let asked = 0
  ms.setMissionHooks({ confirm: async () => (asked++, true) })
  config.quiet = { from: 0, to: 24 * 60 } // all day
  let answer
  replies = [async (ctx) => ((answer = await ctx.confirm('לשלוח לדני?')), json({ plan: [{ step: 'לשלוח' }], notes: 'מחכה לאישור', finished: false }))]
  await ms.runRound(q, notify)
  ok(answer === false && asked === 0 && q.deferred.length === 1, 'in quiet hours the question is not sent, and the action waits')
  config.quiet = null
  replies = [async (ctx) => ((answer = await ctx.confirm('לשלוח לדני?')), json({ plan: [{ step: 'לשלוח', done: true }], notes: 'נשלח', finished: true, result: 'שלחתי' }))]
  await ms.runRound(q, notify)
  ok(prompts.at(-1).includes('עכשיו הוא ער') && answer === true && asked === 1 && q.deferred.length === 0, 'after quiet hours it asks him the usual way')
}

// Limits: the last round writes the answer from what was found.
{
  const { mission: l } = ms.startMission({ goal: 'משהו ארוך' })
  l.round = config.missionMaxRounds - 1
  replies = ['כתבתי בלי JSON בכלל']
  await ms.runRound(l, notify)
  ok(prompts.at(-1).includes('הסבב האחרון') && l.status === 'done' && sent.at(-1).text.includes('כתבתי בלי JSON'), 'at the round limit the mission ends with what it has')
}

// Failures: three in a row and it stops, saying what it got to.
{
  const { mission: f } = ms.startMission({ goal: 'נכשל' })
  ms._test.setWork(async () => {
    throw new Error('boom')
  })
  for (let i = 0; i < 3; i++) await ms.runRound(f, notify)
  ok(f.status === 'failed' && sent.at(-1).text.includes('נתקעתי'), 'three failures in a row: stopped, and he hears once')
}

// Stop, and the tool.
{
  const { mission: s } = ms.startMission({ goal: 'לעצור' })
  ok(ms.stopMission(s.id)?.status === 'stopped' && !ms.stopMission(s.id), 'stop works once')
  const said = ms.missionTool.run({ action: 'start', goal: 'בדיקה', title: 'בדיקה' })
  ok(said.includes('התחילה') && ms.missionTool.run({ action: 'status' }).includes('בדיקה'), 'the tool starts and lists')
  ok(ms.missionTool.run({ action: 'answer', id: '999', answer: 'x' }).includes('אין משימה'), 'an answer for nothing is refused')
}

// /status shows open missions, and nothing when none is open.
{
  const { status } = await import('./status.js')
  const { mission: m } = ms.startMission({ title: 'בדיקת סטטוס', goal: 'x' })
  ok(status(null).includes('*משימות ארוכות') && status(null).includes('בדיקת סטטוס'), '/status lists an open mission')
  ms.stopMission(m.id)
  ok(!status(null).includes('בדיקת סטטוס'), 'a stopped mission is no longer listed')
}

// Off.
config.missions = false
ok(!ms.missionsBlock() && ms.missionTool.enabled() === false, 'MISSIONS=off: no tool, nothing in the prompt')
ok(ms.openMissions().length === 0, 'MISSIONS=off: nothing in /status')
config.missions = true

console.log(`OK: ${n} mission checks passed`)

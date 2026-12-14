// node src/job-resume-selftest.js
// A background task cut by a restart goes on as a long mission, instead of "it was cut, ask me again".
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-resume-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })

const { state } = await import('./store.js')
const { config } = await import('./config.js')
const { startJob, interruptedJobs, stopJobs } = await import('./jobs.js')
const { resumeCut, resumedLine, RESUME_NOTE, RESUME_HOURS } = await import('./job-resume.js')
const { recoverConversation } = await import('./agent.js')

let passed = 0
let failed = 0
const ok = (cond, name) => (cond ? passed++ : (failed++, console.log('FAIL ', name)))

// 1. A running task keeps its instruction where a restart can read it; one run by something else does not.
{
  let release
  const wait = new Promise((r) => (release = r))
  startJob('השוואת ביטוח רכב', () => wait, () => {}, { resume: 'תשווה ביטוח רכב בחמש חברות ותשלח טבלה' })
  startJob('Claude Code', () => wait, () => {})
  ok(state.jobs.length === 2 && state.jobs[0].resume === 'תשווה ביטוח רכב בחמש חברות ותשלח טבלה', 'the instruction is kept with the task')
  ok(!('resume' in state.jobs[1]), 'a task run by something else keeps none')
  stopJobs()
  release('x')
  await new Promise((r) => setTimeout(r, 20))
}

// 2. After a restart: the fresh task goes on as a mission, the rest are reported as before.
{
  const now = Date.now()
  state.missions = []
  state.jobs = [
    { id: 1, title: 'השוואת ביטוח רכב', startedAt: now - 10 * 60000, resume: 'תשווה ביטוח רכב בחמש חברות' },
    { id: 2, title: 'Claude Code', startedAt: now - 5 * 60000 },
    { id: 3, title: 'מחקר ישן', startedAt: now - (RESUME_HOURS + 1) * 3600000, resume: 'מחקר ישן' },
  ]
  const cut = interruptedJobs()
  ok(!state.jobs.length, 'the list is read once and cleared')
  const { resumed, lost } = resumeCut(cut, now)
  ok(resumed.length === 1 && resumed[0].title === 'השוואת ביטוח רכב', 'the fresh task is resumed')
  ok(lost.map((j) => j.id).join() === '2,3', 'an external task and an old one are not')
  const m = state.missions[0]
  ok(m && m.status === 'running' && m.goal === 'תשווה ביטוח רכב בחמש חברות' && m.details === RESUME_NOTE, 'it runs as a mission with his request')
  ok(/בדוק קודם אם היא כבר נעשתה/.test(m.details), 'the mission is told to check what was already done')
  ok(/ממשיך אותה/.test(resumedLine(resumed)) && /2 משימות/.test(resumedLine([{ title: 'א' }, { title: 'ב' }])), 'he is told it goes on')
  state.history = []
  recoverConversation(cut)
  const said = state.history.filter((x) => x.role === 'assistant').map((x) => x.content)
  ok(said.length === 3 && /ממשיך אותה כמשימה ארוכה/.test(said[0]) && /לא התחלתי אותה שוב/.test(said[1]), 'the conversation knows which one goes on')
}

// 3. Off.
{
  process.env.JOB_RESUME = 'off'
  state.missions = []
  const { resumed } = resumeCut([{ id: 1, title: 'x', startedAt: Date.now(), resume: 'x' }])
  ok(!resumed.length && !state.missions.length, 'JOB_RESUME=off: nothing resumed')
  delete process.env.JOB_RESUME
  config.missions = false
  ok(!resumeCut([{ id: 1, title: 'x', startedAt: Date.now(), resume: 'x' }]).resumed.length, 'MISSIONS=off: nothing resumed')
  config.missions = true
}

console.log(`job-resume: ${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

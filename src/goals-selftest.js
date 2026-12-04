// node src/goals-selftest.js: long goals (src/goals.js) offline, with a scripted model.
// Starting, updating and pausing a goal; drift; the daily cap and pacing of work sessions; the gate that keeps a
// session to tools that only read or touch Helper's own state; and the rules and goals in the prompt.
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-goals-'))
fs.writeFileSync(path.join(dir, '.env'), '')
Object.assign(process.env, { HELPER_DATA_DIR: dir, HELPER_ENV_FILE: path.join(dir, '.env'), HELPER_OFFLINE: '1' })

const G = await import('./goals.js')
const P = await import('./proactive.js')
const { runTurn, runTask, resetHistory } = await import('./agent.js')
const { tools } = await import('./tools.js')
const { config } = await import('./config.js')
const { state } = await import('./store.js')
const { BASE } = await import('./domains.js')
const { _test: sched } = await import('./scheduler.js')

let passed = 0
let failed = 0
const ok = (cond, name) => {
  if (cond) passed++
  else {
    failed++
    console.log(`FAIL  ${name}`)
  }
}
const D = 86400000
const reset = () => {
  state.goals = []
  state.goalRuns = undefined
  state.proactive = undefined
}
const tool = tools.find((t) => t.name === 'long_goal')
ok(!!tool && BASE.has('long_goal'), 'long_goal is a base tool')

// ── starting and updating ────────────────────────────────────────────────────
{
  reset()
  const out = tool.run({ action: 'start', goal: 'ללמוד ספרדית לפני הטיול', success: 'שיחה של 5 דקות', boundaries: 'בלי לקנות קורס', deadline: '2099-06-01', cadence: 'daily', milestones: [{ text: 'מילים בסיסיות', due: '2099-01-15' }, { text: 'זמן הווה' }] }, {})
  const g = state.goals[0]
  ok(/נפתחה/.test(out) && g?.status === 'active' && g.milestones.length === 2 && g.cadence === 'daily', 'a goal starts with its milestones and cadence')
  ok(g.boundaries === 'בלי לקנות קורס' && g.deadline.startsWith('2099-06-01'), 'boundaries and deadline are kept')
  ok(Date.parse(g.nextRunAt) > Date.now(), 'the first session is set a little later')
  ok(/כבר קיימת/.test(tool.run({ action: 'start', goal: 'ללמוד ספרדית לפני הטיול' }, {})) && state.goals.length === 1, 'the same goal twice is one goal')

  tool.run({ action: 'progress', id: 'ספרדית', note: 'השיעורים קלים לו מדי', milestones: [{ text: 'מילים בסיסיות', status: 'done' }, { text: 'זמן הווה', status: 'doing' }, { text: 'שיחות קצרות', due: '2099-03-01' }] }, {})
  ok(g.milestones[0].status === 'done' && g.milestones[0].due?.startsWith('2099-01-15'), 'progress keeps a milestone date it did not restate')
  ok(g.milestones.length === 3 && g.log.at(-1).text === 'השיעורים קלים לו מדי', 'milestones change as it goes, the note is logged')

  ok(/הושהתה/.test(tool.run({ action: 'pause', id: String(g.id) }, {})) && g.status === 'paused', 'he can pause it')
  ok(/ממשיכים/.test(tool.run({ action: 'resume', id: String(g.id) }, {})) && g.status === 'active', 'and resume it')
  ok(/מושהית|ספרדית/.test(tool.run({ action: 'list' }, {})), 'list shows it')

  for (let i = 0; i < G.MAX_ACTIVE - 1; i++) G.startGoal({ goal: `מטרה ${i}` })
  ok(/כבר 5/.test(tool.run({ action: 'start', goal: 'עוד אחת' }, {})), `no more than ${G.MAX_ACTIVE} active goals`)
  ok(/בוטלה/.test(tool.run({ action: 'drop', id: 'מטרה 0' }, {})), 'a goal can be dropped')
  ok(/לא ברור|אין/.test(tool.run({ action: 'progress', id: 'לא קיימת' }, {})), 'an unknown goal is not guessed')
}

// ── drift ────────────────────────────────────────────────────────────────────
{
  reset()
  const now = Date.now()
  const { goal: g } = G.startGoal({ goal: 'לחסוך לטיסה', deadline: new Date(now + 10 * D).toISOString().slice(0, 10), milestones: [{ text: 'יעד חודשי', due: new Date(now - 2 * D).toISOString().slice(0, 10) }, { text: 'התראת מחיר' }] }, now - 30 * D)
  const drift = G.driftOf(g, now)
  ok(drift.some((l) => /יעד חודשי/.test(l)) && drift.some((l) => /מהזמן/.test(l)), 'a late milestone and a close deadline are both called out')
  ok(/מאחור/.test(G.goalWorkPrompt(g, now)), 'the session is told it is behind')
  ok(/מאחור/.test(G.goalsBlock(false, now)), 'and so is the prompt')
}

// ── sessions: pacing, cap, gate ─────────────────────────────────────────────
{
  reset()
  config.goals.runsPerDay = 2
  const sent = []
  const notify = async (text, urgent, key) => sent.push({ text, key })
  const { goal: g } = G.startGoal({ goal: 'לגנן באביב', first_run_when: new Date(Date.now() - 60000).toISOString() })
  let opts = null
  let asked = ''
  await sched.goalWork(notify, async (instruction, o) => ((asked = instruction), (opts = o), 'מצאתי לוח שתילה לאזור שלך 🌱 רוצה שאקבע תזכורת לשתול עגבניות באפריל?'))
  ok(/לגנן באביב/.test(asked) && /SKIP/.test(asked) && /long_goal progress/.test(asked), 'a due goal gets a work session')
  ok(opts?.noAsk === true && opts.gate === G.goalRunGate && opts.goalRun === g.id, 'the session runs with no approvals and behind the gate')
  ok(sent.length === 1 && /^goal:/.test(sent[0].key) && state.proactive.unanswered === 1, 'its message goes out once and counts as unanswered')
  ok(Date.parse(g.nextRunAt) > Date.now() + D, 'the next session is booked by the cadence before it runs')

  let ran = false
  g.nextRunAt = new Date(Date.now() - 1000).toISOString()
  await sched.goalWork(notify, async () => ((ran = true), 'x'))
  ok(!ran, 'not within an hour of its own last message')

  state.proactive = undefined
  ran = false
  await sched.goalWork(notify, async () => ((ran = true), ''))
  ok(ran && sent.length === 1 && !state.proactive.unanswered, 'a session with nothing to say sends nothing')
  g.nextRunAt = new Date(Date.now() - 1000).toISOString()
  ran = false
  await sched.goalWork(notify, async () => ((ran = true), 'x'))
  ok(!ran, 'GOAL_RUNS_PER_DAY caps sessions')

  state.goalRuns = undefined
  P.noteUserMessage()
  await sched.goalWork(notify, async () => ((ran = true), 'x'))
  ok(!ran, 'nothing while he is mid-conversation')
  state.proactive = undefined
  const h = new Date().getHours()
  const quiet = config.quiet
  config.quiet = { from: h * 60, to: ((h + 2) % 24) * 60 }
  await sched.goalWork(notify, async () => ((ran = true), 'x'))
  ok(!ran, 'nothing in quiet hours')
  config.quiet = quiet

  g.status = 'paused'
  await sched.goalWork(notify, async () => ((ran = true), 'x'))
  ok(!ran, 'a paused goal is not worked on')

  config.goals.runsPerDay = 3
  g.status = 'active'
  g.updatedAt = Date.now() - G.STALE_AFTER - 1000
  G.pauseStale()
  ok(g.status === 'paused', 'a goal nobody touched for weeks is paused, not deleted')

  ok(G.goalRunGate('web_search') === '' && G.goalRunGate('long_goal') === '', 'research and its own record pass the gate')
  for (const name of ['send_whatsapp_to', 'gmail_send', 'calendar_add', 'run_errand', 'use_computer', 'pc_type', 'phone_tap', 'start_background_task', 'remember', 'tool_install'])
    ok(G.goalRunGate(name) !== '', `${name} is refused in a session`)
}

// ── through the real agent loop, with a scripted model ──────────────────────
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
  requests.push(JSON.parse(init.body))
  const next = script.shift()
  return { ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: next || { role: 'assistant', content: 'סוף' } }] }) }
}
let id = 1
const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ id: `c${id++}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
const say = (content) => ({ role: 'assistant', content })
const systemOf = (body) => body.messages[0].content
const toolResults = (body) => body.messages.filter((m) => m.role === 'tool').map((m) => m.content)

{
  reset()
  resetHistory()
  requests = []
  script = [call('long_goal', { action: 'start', goal: 'להתכונן לריצת 5 ק"מ', success: 'לרוץ 5 ק"מ בלי לעצור', cadence: 'every2', milestones: [{ text: 'שבוע 1: הליכה-ריצה' }, { text: 'שבוע 4: 3 ק"מ' }] }), say('סגור, אעבוד על זה איתך ואעדכן כל יומיים 🏃')]
  const reply = await runTurn('כן, תעזור לי להגיע ל-5 ק"מ עד הקיץ', { source: 'whatsapp', confirm: async () => true })
  ok(/עבודה כמו סוכן/.test(systemOf(requests[0])), 'the agent rules are in the prompt')
  ok(state.goals.length === 1 && /אעבוד/.test(reply), 'the goal is started from the chat')

  requests = []
  script = [say('מעולה')]
  await runTurn('איך הולך עם הריצה?', { source: 'whatsapp', confirm: async () => true })
  ok(/המטרות הארוכות שלו/.test(systemOf(requests[0])) && /להתכונן לריצת 5/.test(systemOf(requests[0])), 'his long goals are in the prompt')

  // A session: tries to send and to touch the calendar, both refused by the gate; then records progress.
  const g = state.goals[0]
  g.runs = 1
  requests = []
  script = [
    call('calendar_add', { title: 'ריצה', start: '2099-01-01T07:00' }),
    call('send_whatsapp_to', { to: 'דנה', text: 'בואי לרוץ' }),
    call('long_goal', { action: 'start', goal: 'מטרה אחרת' }),
    call('long_goal', { action: 'progress', id: String(g.id), note: 'הכנתי תוכנית לשבוע 1', milestones: [{ text: 'שבוע 1: הליכה-ריצה', status: 'doing' }, { text: 'שבוע 4: 3 ק"מ' }] }),
    say('הכנתי לך תוכנית לשבוע הראשון 🏃 רוצה שאכניס את האימונים ליומן?'),
  ]
  const out = await runTask(G.goalWorkPrompt(g), { source: 'task', confirm: async () => false, gate: G.goalRunGate, goalRun: g.id, patient: true })
  const results = toolResults(requests.at(-1))
  ok(results.filter((r) => /לא זמין בעבודה עצמאית/.test(r)).length === 2, 'sending and the calendar are refused inside a session')
  ok(results.some((r) => /לא פותחים מטרה חדשה/.test(r)) && state.goals.length === 1, 'a session cannot open another goal')
  ok(g.milestones[0].status === 'doing' && g.log.at(-1).text === 'הכנתי תוכנית לשבוע 1', 'the session records its progress')
  ok(/רוצה שאכניס/.test(out), 'and brings him the next step to approve')

  config.llm.light = true
  requests = []
  script = [say('hi')]
  await runTurn('היי', { source: 'whatsapp', confirm: async () => true })
  ok(/Working like an agent/.test(systemOf(requests[0])), 'light prompt carries the rules in English')
  ok(requests[0].tools.some((t) => t.function.name === 'long_goal' && /long goals/.test(t.function.description)), 'long_goal is offered, briefly described')
  config.llm.light = false

  config.goals.enabled = false
  requests = []
  script = [say('hi')]
  await runTurn('היי', { source: 'whatsapp', confirm: async () => true })
  ok(!requests[0].tools.some((t) => t.function.name === 'long_goal') && !/המטרות הארוכות/.test(systemOf(requests[0])), 'GOALS=off removes the tool and the block')
  config.goals.enabled = true
  resetHistory()
}

globalThis.fetch = realFetch
fs.rmSync(dir, { recursive: true, force: true })
console.log(`${passed} בדיקות עברו, ${failed} נכשלו`)
if (failed) process.exit(1)
process.exit(0)
